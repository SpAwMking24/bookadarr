import logging
import re
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import String, and_, cast, exists, func, or_, select, text, tuple_
from sqlalchemy.orm import aliased

from app.api.dependencies import CurrentUser, Database, Member
from app.api.operations import OperationView
from app.api.quick_add_feedback import QuickAddView, quick_add_view
from app.db.models import (
    AcquisitionIntent,
    AcquisitionReason,
    AcquisitionSelection,
    AcquisitionTarget,
    AssetContains,
    AuditEvent,
    AutomaticImport,
    AutomaticImportContinuation,
    BookList,
    DownloadAttempt,
    DownloadHandoff,
    DownloadMembership,
    DownloadRecovery,
    DownloadRepair,
    FrozenImportPlan,
    ImportEntry,
    ImportRun,
    Integration,
    Library,
    LibraryAsset,
    LibraryGrant,
    Operation,
    User,
    Version,
    Work,
)
from app.domain.acquisition import (
    RequestOptions,
    RequestReason,
    RequestSpec,
    assess,
    evaluate,
    submit,
    validate_request,
)
from app.domain.availability import owned_coverage
from app.domain.display_requests import ExistingCopyHint, existing_copy_hints
from app.domain.existing_files import REVIEW_COPY
from app.domain.list_policies import LIST_AUTHORITY_HOLD
from app.domain.list_series import SeriesPlanView
from app.domain.permissions import (
    AUTO_APPROVE,
    AUTO_APPROVE_AUDIO,
    AUTO_APPROVE_EBOOK,
    MANAGE_REQUESTS,
    auto_approves,
    effective_permissions,
    has,
)
from app.domain.release_profiles import ProfileSnapshot
from app.domain.request_approvals import approval_download_started
from app.domain.request_preferences import PreferenceChoice, resolve
from app.domain.work_graph import acquisition_lock, canonical_map, canonical_work, family_ids

router = APIRouter(prefix="/requests", tags=["requests"])
logger = logging.getLogger(__name__)
# One filter page projects at most this many candidates. The rest resume from next_offset.
_FILTER_SCAN_LIMIT = 40


class RequestInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    work_id: UUID
    specification: RequestOptions
    reason: RequestReason = Field(default_factory=RequestReason)
    release_preferences: PreferenceChoice | None = None
    expected_preference_revision: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


class TargetView(BaseModel):
    slot: str
    state: str
    message: str
    source_artifact_id: UUID | None = None
    next_action: Literal["none", "search", "selected-release", "downloads", "book"] = "none"
    progress: float | None = None
    download_speed: int | None = None
    eta_seconds: int | None = None
    client_state: str | None = None
    import_state: str | None = None
    processing_stage: str | None = None
    processing_percent: int | None = None
    selection_status: str | None = None
    retry_at: datetime | None = None
    retry_reason: str | None = None
    attempt_state: str | None = None
    attempt_id: UUID | None = None
    can_view_download_history: bool = False
    can_cancel: bool = False
    can_recheck: bool = False
    needs_review: bool = False
    review_asset_id: UUID | None = None
    shared_download: bool = False
    can_claim: bool = False
    review_revision: str | None = None
    inspection_id: UUID | None = None
    review_retry: bool = False
    review_reassignment: bool = False
    review_message: str | None = None
    attempt_message: str | None = None
    repair_message: str | None = None
    can_repair: bool = False
    shared_books: list[str] = Field(default_factory=list)
    transfer_notes: list[str] = Field(default_factory=list)


class ReasonView(BaseModel):
    label: str
    id: UUID
    kind: str
    active: bool
    list_id: UUID | None
    approval_status: str = "approved"
    decision_note: str | None = None
    release_policy: ProfileSnapshot | None = None


class RequestView(BaseModel):
    id: UUID
    work_id: UUID
    work_title: str
    owner_name: str = ""
    can_open_book: bool = False
    can_decide: bool = False
    can_start_download: bool = False
    can_withdraw: bool = False
    approval_status: str = "approved"
    cover_url: str | None = None
    authors: list[str] = Field(default_factory=list)
    created_at: datetime | None = None
    specification: RequestSpec
    targets: list[TargetView]
    reasons: list[ReasonView]
    description: str
    release_policy: ProfileSnapshot | None = None


class PreviewView(BaseModel):
    existing_copies: list[ExistingCopyHint] = Field(default_factory=list)
    specification: RequestSpec
    targets: list[TargetView]
    download_available: bool = False
    release_policy: ProfileSnapshot | None = None
    series_scope: SeriesPlanView | None = None


class SubmittedView(BaseModel):
    request: RequestView
    operation: OperationView


class RequestPage(BaseModel):
    items: list[RequestView]
    total: int
    offset: int
    limit: int
    next_offset: int | None = None
    total_bounded: bool = False


async def owned_intent(db, user, intent_id):
    intent = await db.scalar(
        select(AcquisitionIntent).where(
            AcquisitionIntent.id == intent_id,
            AcquisitionIntent.owner_id == user.id,
        )
    )
    if not intent:
        raise HTTPException(404, "Request not found")
    return intent


async def readable_intent(db, user, intent_id):
    intent = await db.get(AcquisitionIntent, intent_id)
    if intent and (intent.owner_id == user.id or has(user, MANAGE_REQUESTS)):
        return intent
    raise HTTPException(404, "Request not found")


def _download_modes(user) -> list[str] | None:
    """None covers every medium. An empty list cannot start an approval download."""
    if not has(user, MANAGE_REQUESTS):
        return []
    perms = effective_permissions(user)
    if user.role == "admin" or perms & AUTO_APPROVE:
        return None
    ebook = bool(perms & AUTO_APPROVE_EBOOK)
    audio = bool(perms & AUTO_APPROVE_AUDIO)
    if ebook and audio:
        return None
    if ebook:
        return ["ebook"]
    if audio:
        return ["audio"]
    return []


def _ready_for_download():
    mode = func.coalesce(AcquisitionIntent.specification["mode"].astext, "")
    perms = User.permissions
    umbrella = perms.bitwise_and(AUTO_APPROVE) != 0
    ebook = perms.bitwise_and(AUTO_APPROVE_EBOOK) != 0
    audio = perms.bitwise_and(AUTO_APPROVE_AUDIO) != 0
    specific = or_(
        and_(mode == "ebook", ebook),
        and_(mode == "audio", audio),
        and_(mode.not_in(["ebook", "audio"]), ebook, audio),
    )
    owner_can = and_(
        User.active.is_(True),
        or_(
            User.role == "admin",
            and_(User.role != "viewer", User.permissions.is_(None)),
            and_(User.role != "viewer", or_(umbrella, specific)),
        ),
    )
    return [
        exists(
            select(AcquisitionReason.id).where(
                AcquisitionReason.intent_id == AcquisitionIntent.id,
                AcquisitionReason.active.is_(True),
                AcquisitionReason.approval_status == "approved",
            )
        ),
        ~exists(
            select(AcquisitionReason.id).where(
                AcquisitionReason.intent_id == AcquisitionIntent.id,
                AcquisitionReason.active.is_(True),
                AcquisitionReason.approval_status == "pending",
            )
        ),
        ~exists(select(User.id).where(User.id == AcquisitionIntent.owner_id, owner_can)),
        ~exists(
            select(Operation.id).where(
                Operation.kind == "acquisition.quick-add",
                Operation.status.in_(["queued", "running", "completed"]),
                Operation.payload["approval_dispatch"].astext == "true",
                Operation.payload["command"]["work_id"].astext
                == cast(AcquisitionIntent.work_id, String),
            )
        ),
    ]


def approval_of(reasons) -> str:
    active = [reason for reason in reasons if reason.active]
    if any(reason.approval_status == "pending" for reason in active):
        return "pending"
    if any(reason.approval_status == "approved" for reason in active):
        return "approved"
    if any(reason.approval_status == "declined" for reason in active):
        return "declined"
    return "approved"


_LIVE_DOWNLOADS = ("queued", "preflight", "submitting", "uncertain", "downloading", "held")
RequestStatus = Literal[
    "pending",
    "downloading",
    "library",
    "declined",
    "withdrawn",
    "review",
    # Simplified views: everything unfinished, what needs the user, and what was closed.
    "open",
    "attention",
    "closed",
]


def _active_reasons(*extra):
    return select(AcquisitionReason.id).where(
        AcquisitionReason.intent_id == AcquisitionIntent.id,
        AcquisitionReason.active.is_(True),
        *extra,
    )


def _import_entries(*states):
    return (
        select(ImportEntry.id)
        .join(ImportRun, ImportRun.id == ImportEntry.run_id)
        .join(FrozenImportPlan, FrozenImportPlan.id == ImportRun.plan_id)
        .where(
            FrozenImportPlan.inspection_id == DownloadAttempt.inspection_id,
            ImportEntry.state.in_(states),
        )
        .correlate(DownloadAttempt)
        .exists()
    )


def _checking_files():
    return exists().where(
        AutomaticImport.attempt_id == DownloadAttempt.id,
        AutomaticImport.state == "held",
        AutomaticImport.import_run_id.is_(None),
        AutomaticImport.evidence["preview_unavailable"].as_boolean().is_(True),
    )


def _review_clause():
    """Completed transfers still waiting for an administrator import review."""
    active_handoff = exists().where(
        DownloadHandoff.attempt_id == DownloadAttempt.id,
        DownloadHandoff.active.is_(True),
    )
    committed_member = (
        select(DownloadMembership.selection_id)
        .join(AcquisitionSelection, AcquisitionSelection.id == DownloadMembership.selection_id)
        .where(
            DownloadMembership.attempt_id == DownloadAttempt.id,
            AcquisitionSelection.state == "committed",
        )
        .correlate(DownloadAttempt)
        .exists()
    )
    return and_(
        DownloadAttempt.state == "complete",
        ~_checking_files(),
        or_(
            committed_member,
            select(AcquisitionSelection.id)
            .where(
                AcquisitionSelection.id == DownloadAttempt.selection_id,
                AcquisitionSelection.state == "committed",
            )
            .correlate(DownloadAttempt)
            .exists(),
        ),
        or_(
            _import_entries("held", "cancel-held"),
            and_(
                ~exists().where(
                    AutomaticImport.attempt_id == DownloadAttempt.id,
                    AutomaticImport.state.in_(["queued", "inspecting", "importing", "complete"]),
                ),
                ~_import_entries(
                    "queued", "publishing", "awaiting-library", "cancelling", "confirmed"
                ),
                or_(
                    DownloadAttempt.inspection_id.is_(None),
                    active_handoff,
                    exists().where(
                        AutomaticImport.attempt_id == DownloadAttempt.id,
                        AutomaticImport.state == "held",
                    ),
                ),
            ),
        ),
    )


def _attempt_exists(*extra, wanted_target: bool = False):
    """True when this request's selection is the transfer or one of its members.

    wanted_target keeps the match on that selection's own target. A finished ebook
    then stays out of Downloading while a different format is still wanted.
    """

    def linked(statement):
        conditions = [AcquisitionSelection.intent_id == AcquisitionIntent.id, *extra]
        if wanted_target:
            statement = statement.join(
                AcquisitionTarget, AcquisitionTarget.id == AcquisitionSelection.target_id
            )
            conditions.append(AcquisitionTarget.state == "wanted")
        return exists(statement.where(*conditions))

    member = linked(
        select(DownloadAttempt.id)
        .join(DownloadMembership, DownloadMembership.attempt_id == DownloadAttempt.id)
        .join(AcquisitionSelection, AcquisitionSelection.id == DownloadMembership.selection_id)
    )
    direct = linked(
        select(DownloadAttempt.id).join(
            AcquisitionSelection, AcquisitionSelection.id == DownloadAttempt.selection_id
        )
    )
    return or_(member, direct)


def _selection_review(*, queue=False, automatic=(), exhausted=()):
    """Latest held selection for an unfulfilled slot belongs in Requests → Review."""
    # Rank once rather than scanning operation history for every wanted slot.
    intent = Operation.payload["command"]["intent_id"].astext
    slot = Operation.payload["command"]["slot"].astext
    latest = (
        select(
            Operation.owner_id,
            intent.label("intent"),
            slot.label("slot"),
            Operation.status,
            func.row_number()
            .over(
                partition_by=(Operation.owner_id, intent, slot),
                order_by=(Operation.created_at.desc(), Operation.id.desc()),
            )
            .label("position"),
        )
        .where(Operation.kind == "acquisition.auto-select")
        .cte("ranked_selections")
        .prefix_with("MATERIALIZED")
    )
    key = tuple_(
        AcquisitionIntent.owner_id, cast(AcquisitionIntent.id, String), AcquisitionTarget.slot
    )
    latest_slots = select(latest.c.owner_id, latest.c.intent, latest.c.slot).where(
        latest.c.position == 1
    )
    blocked = key.in_(
        latest_slots.where(latest.c.status.in_(["held", "failed"] if queue else ["held"]))
    )
    if exhausted:
        blocked = or_(
            blocked,
            and_(
                AcquisitionTarget.id.in_(exhausted),
                ~key.in_(latest_slots.where(latest.c.status.in_(["queued", "running"]))),
            ),
        )
    prepared = (
        select(AcquisitionSelection.id)
        .where(
            AcquisitionSelection.target_id == AcquisitionTarget.id,
            AcquisitionSelection.state.in_(["prepared", "committed"]),
        )
        .correlate(AcquisitionTarget)
        .exists()
    )
    return (
        select(AcquisitionTarget.id)
        .where(
            AcquisitionTarget.intent_id == AcquisitionIntent.id,
            AcquisitionTarget.state == "wanted",
            blocked,
            ~prepared,
            AcquisitionTarget.id.not_in(automatic) if automatic else True,
        )
        .correlate(AcquisitionIntent)
        .exists()
    )


def _partial_collection_member():
    """A requested book omitted from a partial import still needs file review."""
    roots, imported = canonical_map(), canonical_map()
    root = (
        select(roots.c.work_id)
        .where(roots.c.origin_id == AcquisitionIntent.work_id)
        .correlate(AcquisitionIntent)
        .scalar_subquery()
    )
    planned = (
        select(ImportEntry.id)
        .join(Version, Version.id == ImportEntry.version_id)
        .join(imported, imported.c.origin_id == Version.work_id)
        .join(ImportRun, ImportRun.id == ImportEntry.run_id)
        .join(FrozenImportPlan, FrozenImportPlan.id == ImportRun.plan_id)
        .where(
            FrozenImportPlan.inspection_id == AutomaticImport.inspection_id,
            imported.c.work_id == root,
            Version.medium == AcquisitionSelection.frozen["requirements"]["medium"].astext,
            ImportEntry.state != "cancelled",
        )
        .correlate(AutomaticImport, AcquisitionIntent, AcquisitionSelection)
        .exists()
    )
    partial = (
        select(AutomaticImport.id)
        .where(
            AutomaticImport.attempt_id == DownloadAttempt.id,
            AutomaticImport.import_run_id.is_not(None),
            AutomaticImport.evidence["held_groups"] != [],
            ~planned,
        )
        .correlate(DownloadAttempt, AcquisitionIntent, AcquisitionSelection)
        .exists()
    )
    return partial


def _partial_collection_review():
    return _attempt_exists(
        DownloadAttempt.state == "complete", _partial_collection_member(), wanted_target=True
    )


def _existing_copy_review():
    return exists().where(
        AcquisitionTarget.intent_id == AcquisitionIntent.id,
        AcquisitionTarget.state == "awaiting-inventory",
        AcquisitionTarget.message == REVIEW_COPY,
    )


def _status_filters(status: RequestStatus):
    if status in {"open", "attention"}:
        return [exists(_active_reasons(AcquisitionReason.approval_status != "declined"))]
    if status == "closed":
        return [or_(and_(*_status_filters("declined")), *_status_filters("withdrawn"))]
    if status == "pending":
        return [exists(_active_reasons(AcquisitionReason.approval_status == "pending"))]
    if status == "declined":
        return [
            exists(_active_reasons(AcquisitionReason.approval_status == "declined")),
            ~exists(_active_reasons(AcquisitionReason.approval_status == "pending")),
            ~exists(_active_reasons(AcquisitionReason.approval_status == "approved")),
        ]
    if status == "withdrawn":
        return [~exists(_active_reasons())]
    if status == "library":
        return [_library_candidate()]
    if status == "downloading":
        return [
            or_(
                _attempt_exists(DownloadAttempt.state.in_(_LIVE_DOWNLOADS)),
                _attempt_exists(DownloadAttempt.state == "complete", wanted_target=True),
                _committed_selection(),
            )
        ]
    return [
        or_(
            _attempt_exists(_review_clause()),
            _selection_review(),
            _partial_collection_review(),
            _existing_copy_review(),
        )
    ]


def _committed_selection():
    """A committed release stays under Downloading before any transfer exists."""
    return exists(
        select(AcquisitionSelection.id).where(
            AcquisitionSelection.intent_id == AcquisitionIntent.id,
            AcquisitionSelection.state == "committed",
        )
    )


def _stored_satisfied():
    return exists(
        select(AcquisitionTarget.id).where(
            AcquisitionTarget.intent_id == AcquisitionIntent.id,
            AcquisitionTarget.state == "satisfied",
        )
    )


def _owner_visible_library():
    """A present copy the request owner can see. Rules are applied after this candidate set."""
    return exists(
        select(LibraryAsset.id)
        .join(Library, Library.id == LibraryAsset.library_id)
        .join(Integration, Integration.id == Library.integration_id)
        .join(AssetContains, AssetContains.asset_id == LibraryAsset.id)
        .join(User, User.id == AcquisitionIntent.owner_id)
        .where(
            AssetContains.work_id.in_(family_ids(AcquisitionIntent.work_id)),
            LibraryAsset.state == "present",
            owned_coverage(),
            Library.accessible.is_(True),
            Integration.enabled.is_(True),
            or_(
                User.role == "admin",
                exists(
                    select(LibraryGrant.library_id).where(
                        LibraryGrant.library_id == Library.id,
                        LibraryGrant.user_id == User.id,
                    )
                ),
            ),
        )
    )


def _library_candidate():
    return or_(_stored_satisfied(), _owner_visible_library())


def _title_sort():
    """Sort by the canonical title the card shows, then the original work title."""
    mapping = canonical_map()
    canonical = aliased(Work)
    origin = aliased(Work)
    canonical_title = (
        select(canonical.title)
        .join(mapping, mapping.c.work_id == canonical.id)
        .where(mapping.c.origin_id == AcquisitionIntent.work_id)
        .limit(1)
        .scalar_subquery()
    )
    origin_title = (
        select(origin.title).where(origin.id == AcquisitionIntent.work_id).scalar_subquery()
    )
    return func.coalesce(canonical_title, origin_title)


def _chip(card, target) -> str:
    """Same order as the request card status label."""
    if not any(reason.active for reason in card.reasons):
        return "withdrawn"
    if card.approval_status == "declined" or target.message == "Request declined":
        return "declined"
    if card.approval_status == "pending" or target.message == "Waiting for approval":
        return "pending"
    if target.state != "satisfied" and getattr(target, "needs_review", False):
        return "review"
    if getattr(target, "retry_at", None) or getattr(target, "selection_status", None) == "waiting":
        return "preparing-download"
    if target.attempt_state in _LIVE_DOWNLOADS:
        return "downloading"
    if target.state == "awaiting-inventory":
        return "check-inventory"
    if target.state == "paused":
        return "paused"
    if target.attempt_state == "complete" and target.state != "satisfied":
        return "importing"
    if target.state == "satisfied":
        return "in-library"
    if target.next_action == "downloads" and target.attempt_state != "cancelled":
        return "preparing-download"
    if getattr(target, "selection_status", None) == "held":
        return "needs-review"
    if getattr(target, "selection_status", None) == "failed":
        return "download-not-started"
    if getattr(target, "selection_status", None) in {
        "queued",
        "running",
        "searching",
        "waiting",
        "scheduled",
    }:
        return "preparing-download"
    if target.state == "wanted":
        return "wanted"
    if target.state == "cancelled":
        return "withdrawn"
    return target.state


def _matches_card(card, status: str) -> bool:
    chips = [_chip(card, target) for target in card.targets]
    if status == "review":
        return "review" in chips or "needs-review" in chips
    if status == "library":
        return "in-library" in chips
    if status == "downloading":
        return any(chip in {"downloading", "importing", "preparing-download"} for chip in chips)
    if status == "open":
        return not chips or any(chip != "in-library" for chip in chips)
    if status == "attention":
        return bool(
            card.can_decide
            or card.can_start_download
            or any(chip in {"review", "needs-review", "download-not-started"} for chip in chips)
            or any(
                target.state != "satisfied" and target.next_action == "search"
                for target in card.targets
            )
        )
    return True


async def _import_progress(db, run_id, work_id, target: TargetView):
    # A series pack may be converting a different book or format in the same run.
    query = (
        select(ImportEntry.state, ImportEntry.message)
        .join(Version, Version.id == ImportEntry.version_id)
        .where(
            ImportEntry.run_id == run_id,
            Version.work_id.in_(family_ids(work_id)),
            ImportEntry.state.in_(["publishing", "awaiting-library", "queued"]),
        )
    )
    if target.slot in {"ebook", "audio"}:
        query = query.where(Version.medium == target.slot)
    entries = dict((await db.execute(query)).all())
    if "publishing" in entries:
        progress = re.fullmatch(
            r"(Converting|Importing|Verifying|Preparing import)(?: (\d{1,2})%)?",
            entries["publishing"],
        )
        if progress:
            target.processing_stage = progress[1]
            target.processing_percent = int(progress[2]) if progress[2] else None
    elif "awaiting-library" in entries:
        target.processing_stage = "Confirming library"
    elif "queued" in entries:
        target.processing_stage = "Import queued"


async def _decorate_target(db, user, intent, target: TargetView, *, row) -> None:
    if not row:
        return
    current = (
        await db.execute(
            select(AcquisitionSelection.id, DownloadRecovery.state)
            .outerjoin(DownloadRecovery, DownloadRecovery.selection_id == AcquisitionSelection.id)
            .where(
                or_(
                    AcquisitionSelection.target_id == row.id,
                    # Two requests for one book share a download, so both show its progress.
                    (AcquisitionSelection.reservation_id == row.reservation_id)
                    & (AcquisitionSelection.state == "committed")
                    & (AcquisitionSelection.owner_id == intent.owner_id),
                ),
                or_(
                    AcquisitionSelection.state.in_(["prepared", "committed", "fulfilled"]),
                    DownloadRecovery.id.is_not(None),
                ),
            )
            .order_by(
                (AcquisitionSelection.state == "committed").desc(),
                AcquisitionSelection.created_at.desc(),
            )
            .limit(1)
        )
    ).first()
    # Do not decorate a fresh list search with the rejected download's old hold.
    if not current or current.state == "superseded":
        return
    selection_id = current.id
    attempt = await db.scalar(
        select(DownloadAttempt)
        .join(DownloadMembership, DownloadMembership.attempt_id == DownloadAttempt.id)
        .where(DownloadMembership.selection_id == selection_id)
        .order_by(DownloadAttempt.created_at.desc())
        .limit(1)
    )
    if not attempt:
        attempt = await db.scalar(
            select(DownloadAttempt)
            .where(DownloadAttempt.selection_id == selection_id)
            .order_by(DownloadAttempt.created_at.desc())
            .limit(1)
        )
    if not attempt:
        return
    raw = (attempt.observation or {}).get("progress")
    now = datetime.now(UTC)
    repair = await db.scalar(
        select(DownloadRepair)
        .where(DownloadRepair.attempt_id == attempt.id, DownloadRepair.state == "pending")
        .limit(1)
    )
    members = list(
        await db.scalars(
            select(AcquisitionSelection)
            .join(DownloadMembership, DownloadMembership.selection_id == AcquisitionSelection.id)
            .where(DownloadMembership.attempt_id == attempt.id)
            .order_by(AcquisitionSelection.id)
        )
    )
    target.attempt_id = attempt.id
    target.attempt_state = attempt.state
    target.progress = (
        float(raw) if isinstance(raw, int | float) and not isinstance(raw, bool) else None
    )
    from app.adapters.qbittorrent import optional_metric

    observation = attempt.observation or {}
    target.download_speed = optional_metric(observation.get("download_speed"))
    target.eta_seconds = optional_metric(observation.get("eta_seconds"), maximum=8640000)
    target.client_state = observation.get("state")
    if attempt.state == "downloading" and (attempt.recovery_observation or {}).get("stalled"):
        target.client_state = "stalledDL"
        target.eta_seconds = None
    if (
        attempt.state == "held"
        and target.state != "satisfied"
        and await db.scalar(
            select(DownloadRecovery.id).where(
                DownloadRecovery.selection_id == selection_id,
                DownloadRecovery.state == "held",
                DownloadRecovery.evidence["observed_stall"].astext.is_not(None),
            )
        )
    ):
        target.client_state = "stalledDL"
        target.message = "Stalled. Watching the original download for progress."
    automatic = await db.scalar(
        select(AutomaticImport).where(AutomaticImport.attempt_id == attempt.id)
    )
    if automatic:
        target.import_state = automatic.state
        if target.state != "satisfied":
            if (
                attempt.state == "complete"
                and automatic.state == "held"
                and not automatic.import_run_id
                and automatic.evidence.get("preview_unavailable")
            ):
                target.import_state = target.attempt_state = None
                target.next_action, target.selection_status = "none", "waiting"
                target.message = "Bookadarr will check the downloaded files again."
                return
            target.message = automatic.message
            if automatic.state == "importing" and automatic.import_run_id:
                await _import_progress(db, automatic.import_run_id, intent.work_id, target)
            if automatic.state == "held":
                target.needs_review = True
                target.review_message = automatic.message
            elif automatic.import_run_id and automatic.evidence.get("held_groups"):
                selected = await db.get(AcquisitionSelection, selection_id)
                planned = await db.scalar(
                    select(ImportEntry.id)
                    .join(Version, Version.id == ImportEntry.version_id)
                    .join(ImportRun, ImportRun.id == ImportEntry.run_id)
                    .join(FrozenImportPlan, FrozenImportPlan.id == ImportRun.plan_id)
                    .where(
                        FrozenImportPlan.inspection_id == automatic.inspection_id,
                        Version.work_id.in_(family_ids(intent.work_id)),
                        Version.medium == selected.frozen["requirements"]["medium"],
                        ImportEntry.state != "cancelled",
                    )
                    .limit(1)
                )
                if not planned:
                    target.import_state = "held"
                    target.needs_review = True
                    target.message = target.review_message = (
                        "This book's files need review; other books in the collection were imported"
                    )
                    if user.role == "admin":
                        target.inspection_id = automatic.inspection_id
    target.shared_download = len(members) > 1
    target.shared_books = [
        label for item in members if item.id != selection_id and (label := _shared_book(item))
    ]
    if attempt.state in {"held", "uncertain"} and attempt.message:
        target.attempt_message = attempt.message
    if repair:
        target.repair_message = repair.message
    target.transfer_notes = [
        (
            "Additional books need attention: " + item.message
            if item.state == "held"
            else "Additional books: " + item.message
        )
        for item in await db.scalars(
            select(AutomaticImportContinuation)
            .where(
                AutomaticImportContinuation.attempt_id == attempt.id,
                AutomaticImportContinuation.state != "complete",
            )
            .order_by(AutomaticImportContinuation.created_at, AutomaticImportContinuation.id)
        )
    ]
    owns = attempt.owner_id == user.id
    target.can_view_download_history = owns
    if target.state == "satisfied":
        return
    recovering = (
        await db.execute(
            select(
                DownloadRecovery.selection_id,
                DownloadRecovery.state,
                DownloadRecovery.reason,
                DownloadRecovery.evidence["recheck_reason"].astext.label("recheck_reason"),
                DownloadRecovery.evidence["retry_at"].astext.label("retry_at"),
                DownloadRecovery.message,
            )
            .where(DownloadRecovery.attempt_id == attempt.id)
            .order_by((DownloadRecovery.selection_id == selection_id).desc())
            .limit(1)
        )
    ).first()
    if attempt.state == "held" and target.client_state != "stalledDL":
        from app.domain.download_recovery import OPEN

        own_recovery = recovering and recovering.selection_id == selection_id
        if (
            own_recovery
            and recovering.state == "held"
            and recovering.message == LIST_AUTHORITY_HOLD
            and recovering.reason.startswith("Inspected release rejected:")
        ):
            target.needs_review = False
            target.import_state = target.review_message = None
            target.next_action = "none"
            target.selection_status = "waiting"
            target.message = target.attempt_message = "Waiting for automatic list downloads."
            return
        replacing = own_recovery and recovering.state in OPEN
        if own_recovery and recovering.state == "approval":
            target.message = target.review_message = recovering.message
            target.needs_review = True
        if replacing and target.state == "wanted":
            # A rejected inspection is intentionally closed. Its old import hold
            # is not an action for the reader while another search is pending.
            target.needs_review = False
            target.import_state = target.review_message = None
            target.message = target.attempt_message = "Bookadarr is looking for another copy."
        if own_recovery and recovering.state == "held" and target.needs_review:
            from app.domain.reconsider_imports import TITLE_REJECTION, recheck_message

            # The replacement can be blocked on access or a route even when
            # the rejected file itself had a different problem.
            if not recovering.message.startswith(
                ("Tried ", "No release", "No suitable", "No eligible")
            ):
                target.message = target.review_message = recovering.message
            elif recovering.reason.startswith(TITLE_REJECTION):
                message = recheck_message(recovering.recheck_reason)
                if message:
                    target.message = target.review_message = message
        if replacing or repair or attempt.next_check_at:
            target.selection_status = "waiting"
            target.next_action = "none"
            target.retry_at = attempt.next_check_at
        else:
            target.selection_status = "held"
    if (
        recovering
        and recovering.selection_id == selection_id
        and recovering.state == "queued"
        and recovering.retry_at
        and not target.needs_review
    ):
        target.selection_status, target.next_action = "waiting", "none"
        target.retry_at = datetime.fromisoformat(recovering.retry_at)
        target.retry_reason = "no_match"
        target.message = target.attempt_message = recovering.message
    target.can_cancel = owns and not attempt.external_may_exist and attempt.state != "cancelled"
    target.can_recheck = (
        owns
        and not recovering
        and attempt.state != "cancelled"
        and not repair
        and (not attempt.lease_until or attempt.lease_until <= now)
        and (not attempt.next_check_at or attempt.next_check_at <= now)
    )
    if (
        not recovering
        and not repair
        and attempt.external_may_exist
        and attempt.state not in {"complete", "cancelled"}
    ):
        from app.domain import download_repairs

        selection = await db.get(AcquisitionSelection, attempt.selection_id)
        if selection and await download_repairs.changed_route(db, attempt, selection):
            target.can_recheck = target.can_repair = False
            if attempt.state == "held" and target.state == "wanted":
                help_needed = attempt.message == download_repairs.ROUTE_HELP
                target.needs_review = help_needed
                target.next_action = "none"
                target.selection_status = "held" if help_needed else "waiting"
                target.message = target.attempt_message = (
                    download_repairs.ROUTE_HELP if help_needed else download_repairs.ROUTE_WAIT
                )
                target.review_message = target.message if help_needed else None
                target.retry_at = None if help_needed else attempt.next_check_at
            return
    target.can_repair = not recovering and await _can_repair(db, user, attempt, repair, now)
    if attempt.state != "complete":
        return
    queued = await db.scalar(
        select(DownloadAttempt.id).where(DownloadAttempt.id == attempt.id, _review_clause())
    )
    if not queued:
        if automatic and automatic.state == "held" and automatic.inspection_id:
            # A manual import can supersede the original automatic hold. Match
            # this book and format, not a sibling in the same collection.
            entry = await db.scalar(
                select(ImportEntry)
                .join(Version, Version.id == ImportEntry.version_id)
                .join(ImportRun, ImportRun.id == ImportEntry.run_id)
                .join(FrozenImportPlan, FrozenImportPlan.id == ImportRun.plan_id)
                .where(
                    FrozenImportPlan.inspection_id == automatic.inspection_id,
                    Version.work_id.in_(family_ids(intent.work_id)),
                    Version.medium == target.slot if target.slot != "either" else True,
                    ImportEntry.state.in_(
                        ["queued", "publishing", "awaiting-library", "confirmed", "cancelling"]
                    ),
                )
                .limit(1)
            )
            if entry:
                target.needs_review, target.review_message = False, None
                target.import_state = "complete" if entry.state == "confirmed" else "importing"
                target.message = (
                    "Import confirmed" if entry.state == "confirmed" else "Import in progress"
                )
                await _import_progress(db, entry.run_id, intent.work_id, target)
        if not target.needs_review:
            return
    target.needs_review = True
    if automatic and automatic.import_run_id:
        blocked = await db.scalar(
            select(ImportEntry)
            .where(
                ImportEntry.run_id == automatic.import_run_id,
                ImportEntry.state.in_(["held", "cancel-held"]),
            )
            .limit(1)
        )
        if blocked:
            target.import_state = "held"
            from app.importing.folder_status import entry_message

            target.review_message = entry_message(blocked)
    if user.role != "admin":
        target.review_message = (
            target.review_message or "An administrator needs to review this download"
        )
        return
    from app.domain.download_reviews import queue_view

    selection = await db.get(AcquisitionSelection, attempt.selection_id)
    if not selection:
        return
    try:
        review = await queue_view(db, user, attempt, selection)
    except (HTTPException, AttributeError, KeyError, TypeError, ValueError):
        logger.exception("Skipped review details for attempt %s", attempt.id)
        target.needs_review = True
        target.review_message = "Review details need attention"
        return
    target.needs_review = True
    target.can_claim = bool(review["can_claim"])
    target.review_message = target.review_message or review["message"]
    target.review_revision = review["revision"]
    target.inspection_id = review["inspection_id"]
    target.review_retry = bool(review["retry"])
    target.review_reassignment = bool(review["reassignment"])


def _shared_book(selection) -> str | None:
    frozen = selection.frozen or {}
    title = frozen.get("work_title")
    if not isinstance(title, str) or not title:
        return None
    medium = (frozen.get("requirements") or {}).get("medium")
    return title + " · " + ("Audiobook" if medium == "audio" else "Ebook")


async def _can_repair(db, user, attempt, repair, now) -> bool:
    if (
        user.role != "admin"
        or repair
        or not attempt.external_may_exist
        or attempt.state in {"complete", "cancelled"}
        or (attempt.lease_until and attempt.lease_until > now)
    ):
        return False
    selection = await db.get(AcquisitionSelection, attempt.selection_id)
    if not selection:
        return False
    try:
        from app.domain.acquisition_selection import configuration_current
        from app.domain.download_repairs import accepted_configuration

        return not await configuration_current(
            db,
            selection,
            committed=True,
            configuration=await accepted_configuration(db, selection),
            require_enabled=False,
        )
    except (HTTPException, AttributeError, KeyError, TypeError):
        return False


def projection_page(matches: list[bool], *, cursor: int, limit: int, budget: int):
    """Indexes that fit on one filter page, and the candidate cursor for the next page.

    The cursor counts candidate rows, including ones whose chip does not match. Scanning
    stops once the page is full or the budget is spent, so a long history is not projected
    just to count it.
    """
    kept: list[int] = []
    index = cursor
    examined = 0
    while index < len(matches) and len(kept) < limit and examined < budget:
        if matches[index]:
            kept.append(index)
        index += 1
        examined += 1
    return kept, index if index < len(matches) else None


async def _projected_page(db, user, listing, counted, order, status, offset, limit):
    """Keep a filter page on the chip, and resume later instead of projecting every row."""
    cursor = offset
    kept: list[RequestView] = []
    exhausted = False
    while len(kept) < limit and cursor - offset < _FILTER_SCAN_LIMIT:
        remaining = _FILTER_SCAN_LIMIT - (cursor - offset)
        batch_limit = min(20, remaining, limit - len(kept))
        rows = (await db.scalars(listing.order_by(*order).offset(cursor).limit(batch_limit))).all()
        if not rows:
            exhausted = True
            break
        related = await _request_relations(db, rows)
        flags: list[bool] = []
        cards: list[RequestView | None] = []
        for intent in rows:
            try:
                card = await view(db, user, intent, related=related[intent.id])
            except Exception:
                logger.exception("Skipped request %s while filtering", intent.id)
                card = None
            matched = card is not None and _matches_card(card, status)
            flags.append(matched)
            cards.append(card if matched else None)
        indexes, next_in_batch = projection_page(
            flags, cursor=0, limit=limit - len(kept), budget=remaining
        )
        for index in indexes:
            card = cards[index]
            if card is not None:
                kept.append(card)
        if next_in_batch is None:
            cursor += len(rows)
            if len(rows) < batch_limit:
                exhausted = True
                break
            continue
        cursor += next_in_batch
        break
    next_offset = None if exhausted or cursor <= offset else cursor
    exact = exhausted and offset == 0
    total = len(kept) if exact else await db.scalar(counted) or 0
    return RequestPage(
        items=kept,
        total=total,
        offset=offset,
        limit=limit,
        next_offset=next_offset,
        total_bounded=not exact,
    )


async def _request_relations(db, intents):
    """Read display-only reasons/targets once for this bounded page, never cache authority."""
    related = {intent.id: ([], {}, {}) for intent in intents}
    if not related:
        return related
    for reason in await db.scalars(
        select(AcquisitionReason)
        .where(AcquisitionReason.intent_id.in_(related))
        .order_by(AcquisitionReason.created_at, AcquisitionReason.id)
    ):
        related[reason.intent_id][0].append(reason)
    for target in await db.scalars(
        select(AcquisitionTarget).where(AcquisitionTarget.intent_id.in_(related))
    ):
        related[target.intent_id][1][target.slot] = target
    # One lookup per page instead of per format. Scope the latest search to
    # the exact owner and intent, even for an administrator's mixed queue.
    key = Operation.payload["intent_id"].astext
    for op in await db.scalars(
        select(Operation)
        .where(
            Operation.kind == "acquisition.quick-add",
            tuple_(Operation.owner_id, key).in_([(i.owner_id, str(i.id)) for i in intents]),
        )
        .distinct(Operation.owner_id, key)
        .order_by(Operation.owner_id, key, Operation.created_at.desc(), Operation.id.desc())
    ):
        related[UUID(op.payload["intent_id"])][2]["quick"] = op
    return related


async def view(db, user, intent, *, related=None):
    # Refresh only the display projection here; dispatch must evaluate under the work lock.
    spec = RequestSpec.model_validate(intent.specification)
    reasons, saved_targets, operations = (
        related if related is not None else (await _request_relations(db, [intent]))[intent.id]
    )
    active = any(reason.active and reason.approval_status == "approved" for reason in reasons)
    pending = any(reason.active and reason.approval_status == "pending" for reason in reasons)
    declined = any(reason.active and reason.approval_status == "declined" for reason in reasons)
    approval = approval_of(reasons)
    owner = await db.get(User, intent.owner_id)
    can_dispatch = has(user, MANAGE_REQUESTS) and auto_approves(user, spec)
    download_followup = (
        can_dispatch
        and approval == "approved"
        and not (owner and auto_approves(owner, spec))
        and not await approval_download_started(db, intent.work_id)
    )
    can_start_download = (can_dispatch and approval == "pending") or download_followup
    descriptions = []
    work_title = "Unavailable book"
    work = None
    can_open_book = False
    try:
        if user.role == "viewer":
            raise HTTPException(403, "Read-only account")
        work = await validate_request(
            db, user, intent.work_id, spec, check_version_constraints=False
        )
        work_title = work.title
        can_open_book = True
        for medium in ("ebook", "audio"):
            version_id = getattr(spec, medium + "_version_id")
            if version_id:
                version = await db.get(Version, version_id)
                if not version:
                    descriptions.append("Selected version")
                    continue
                descriptors = [
                    version.title,
                    ", ".join(version.narrators or []),
                    str(version.publication_year) if version.publication_year else None,
                ]
                descriptions.append(
                    " · ".join(value for value in descriptors if value) or "Selected version"
                )
        # Status follows the requester's libraries. An approver can see other
        # libraries, and those copies do not satisfy someone else's request.
        targets = [
            TargetView(**item) for item in await assess(db, owner or user, intent.work_id, spec)
        ]
        for target in targets:
            if not active:
                target.review_asset_id = None
                if pending:
                    target.state, target.message = "paused", "Waiting for approval"
                elif declined:
                    target.state, target.message = "cancelled", "Request declined"
                else:
                    target.state, target.message = "cancelled", "No active request reasons"
            elif target.review_asset_id:
                target.needs_review = True
                target.review_message = target.message
                if user.role != "admin":
                    target.review_asset_id = None
            elif (
                target.state == "wanted"
                and owner
                and owner.id != user.id
                and auto_approves(owner, spec)
            ):
                # Someone else's request: their account downloads automatically, so
                # an approver viewing it should not be told to start it by hand.
                target.next_action = "none"
                target.message = "Queued. Searching for a release automatically."
            elif target.state == "wanted" and not (
                intent.owner_id == user.id and auto_approves(user, spec)
            ):
                target.next_action = "none"
                target.message = (
                    "Approved. Start the download from this review."
                    if download_followup
                    else "Approved. An account that can download will add it to the library."
                )
            elif target.state == "wanted":
                target.next_action = "search"
                target.message = "Queued for automatic search."
                selection = await db.scalar(
                    select(AcquisitionSelection)
                    .join(
                        AcquisitionTarget,
                        AcquisitionTarget.reservation_id == AcquisitionSelection.reservation_id,
                    )
                    .where(
                        AcquisitionTarget.intent_id == intent.id,
                        AcquisitionTarget.slot == target.slot,
                        AcquisitionSelection.state.in_(["prepared", "committed"]),
                    )
                )
                if selection:
                    target.next_action = "none"
                    target.message = (
                        "Acquisition pending; check download activity"
                        if selection.state == "committed"
                        else "Release selected; download has not started"
                    )
                    if selection.owner_id == user.id:
                        target.source_artifact_id = selection.artifact_id
                        target.next_action = (
                            "downloads" if selection.state == "committed" else "selected-release"
                        )
                else:
                    quick = operations.get("quick")
                    if quick and quick.status in {"queued", "running", "held", "failed"}:
                        target.message = quick.message
                        if quick.status in {"queued", "running"}:
                            target.selection_status = quick.status
                            target.next_action = "none"
                            from app.domain.request_presentation import search_retry

                            await search_retry(db, target, quick.payload.get("search_id"))
                        elif quick.payload.get("waiting_for_release"):
                            target.selection_status = "waiting"
                            target.next_action = "none"
                        elif (
                            (quick.payload.get("slots", {}).get(target.slot) or {}).get("failed")
                            and not quick.payload.get("recovery_retirement")
                            and not quick.payload.get("waiting_for_release")
                            and not quick.payload.get("command", {})
                            .get("specification", {})
                            .get("upgrade_from")
                        ):
                            from app.domain.quick_add import RETRY_DELAYS

                            retries = int(quick.payload.get("retries") or 0)
                            partial = quick.payload.get("partial_until")
                            if _quick_retry(quick.status, quick.payload, target.slot):
                                target.retry_at = (
                                    datetime.fromisoformat(partial)
                                    if partial
                                    else quick.updated_at
                                    + RETRY_DELAYS[min(retries, len(RETRY_DELAYS) - 1)]
                                )
                                target.retry_reason = "rate_limit" if partial else "no_match"
                            else:
                                target.selection_status = "held"
                    selected = await db.scalar(
                        select(Operation)
                        .where(
                            Operation.owner_id == intent.owner_id,
                            Operation.kind == "acquisition.auto-select",
                            Operation.payload["command"]["intent_id"].astext == str(intent.id),
                            Operation.payload["command"]["slot"].astext == target.slot,
                        )
                        .order_by(Operation.created_at.desc(), Operation.id.desc())
                        .limit(1)
                    )
                    if (
                        selected
                        and (not quick or selected.created_at >= quick.created_at)
                        and not (
                            quick
                            and selected.status in {"held", "failed"}
                            and (
                                quick.status in {"queued", "running"}
                                or quick.payload.get("waiting_for_release")
                            )
                        )
                    ):
                        from app.domain.release_download_status import selection_feedback

                        target.selection_status = selected.status
                        target.message = selection_feedback(selected)[0]
                        from app.domain.selection_feedback import no_match, queued_message

                        if no_match(selected) and (
                            not target.retry_at or target.retry_reason == "no_match"
                        ):
                            target.message = queued_message(target.message or "")
                            target.selection_status = "waiting"
                            target.retry_reason = "no_match"
                            if target.retry_at:
                                target.next_action = "none"
                        if selected.status in {"queued", "running"}:
                            target.next_action = "none"
                            retry = selected.payload.get("retry_at")
                            target.retry_at = datetime.fromisoformat(retry) if retry else None
                            target.retry_reason = selected.payload.get("retry_reason")
            else:
                target.next_action = "book"
        if owner and owner.id != user.id:
            for target in targets:
                if target.message == "Already available in your library":
                    target.message = "Already in the requester's library"
    except HTTPException:
        can_open_book = False
        if user.role != "viewer":
            # Keep the book's name when only the destination library is unavailable.
            from app.domain.visibility import visible_work as _visible_work

            known = await db.scalar(
                select(Work.title).where(Work.id == intent.work_id, _visible_work(user))
            )
            work_title = known or work_title
        targets = [
            TargetView(slot=slot, state="paused", message="Request access needs attention")
            for slot in spec.slots()
        ]
    for target in targets:
        saved = saved_targets.get(target.slot)
        if (
            saved
            and saved.state == "paused"
            and target.state != "satisfied"
            and not target.needs_review
        ):
            target.state, target.message, target.next_action = "paused", saved.message, "none"
            if saved.quota_waiting:
                target.retry_at = saved.quota_retry_at
                target.selection_status = "waiting"
        if target.state != "awaiting-inventory" or not target.needs_review:
            await _decorate_target(db, user, intent, target, row=saved)
    from app.domain.request_presentation import list_progress, series_cover, series_progress

    await list_progress(db, intent, reasons, targets)
    for target in targets:
        await series_progress(db, intent, reasons, target)
        if target.selection_status == "waiting" and target.retry_reason == "no_match":
            target.next_action = "none"
    work_id = intent.work_id
    cover_url = None
    authors: list[str] = []
    if work is None:
        try:
            work = await canonical_work(db, intent.work_id)
        except HTTPException:
            work = None
    if work is not None:
        work_id = work.id
        if can_open_book:
            cover_url = await series_cover(db, intent.owner_id, work)
            authors = [author for author in (work.authors or []) if isinstance(author, str)]
    return RequestView(
        id=intent.id,
        work_id=work_id,
        work_title=work_title,
        owner_name=owner.display_name if owner else "",
        can_open_book=can_open_book,
        can_decide=has(user, MANAGE_REQUESTS) and approval == "pending",
        can_start_download=can_start_download,
        can_withdraw=(intent.owner_id == user.id or user.role == "admin")
        and any(target.state != "satisfied" for target in targets),
        approval_status=approval,
        cover_url=cover_url,
        authors=authors,
        created_at=intent.created_at,
        specification=spec,
        release_policy=intent.release_policy,
        description="; ".join(
            descriptions
            + (["Language: " + spec.language] if spec.language else [])
            + (["Standalone copy"] if spec.standalone else [])
        )
        or "Any acceptable version",
        targets=targets,
        reasons=[
            ReasonView(
                id=reason.id,
                kind=reason.kind,
                active=reason.active,
                list_id=reason.list_id,
                approval_status=reason.approval_status,
                decision_note=reason.decision_note,
                release_policy=reason.release_policy,
                label=await _reason_label(db, user, intent, owner, reason),
            )
            for reason in reasons
        ],
    )


async def _reason_label(db, user, intent, owner, reason) -> str:
    if reason.kind == "series":
        return await _series_label(db, reason)
    if reason.kind == "manual" and intent.owner_id == user.id:
        return "Your request"
    if reason.kind == "manual":
        return (owner.display_name if owner else "Someone") + " requested this"
    name = await db.scalar(select(BookList.name).where(BookList.id == reason.list_id))
    return name or "Former list"


async def _series_label(db, reason) -> str:
    try:
        operation = await db.get(Operation, UUID(str(reason.reference)))
        name = operation.payload["series"]["name"] if operation and operation.payload else None
    except (AttributeError, KeyError, TypeError, ValueError):
        name = None
    if not isinstance(name, str) or not name.strip():
        return "Series"
    return "Series: " + name


class QuickAddInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    work_id: UUID
    specification: RequestOptions = Field(default_factory=RequestOptions)


@router.post("/quick-add", response_model=QuickAddView, status_code=202)
async def quick_add(
    body: QuickAddInput,
    user: Member,
    db: Database,
    idempotency_key: str = Header(min_length=8, max_length=160),
):
    from app.domain.quick_add import begin

    operation = await begin(db, user, body.work_id, body.specification, idempotency_key)
    await db.flush()
    await db.refresh(operation)
    response = await quick_add_view(db, operation)
    await db.commit()
    return response


@router.get("/quick-add/latest/{work_id}", response_model=QuickAddView | None)
async def latest_quick_add(work_id: UUID, user: Member, db: Database):
    from app.domain.quick_add import KIND, repair

    operation = await db.scalar(
        select(Operation)
        .where(
            Operation.owner_id == user.id,
            Operation.kind == KIND,
            Operation.payload["command"]["work_id"].astext == str(work_id),
        )
        .order_by(Operation.created_at.desc())
        .limit(1)
        .with_for_update()
    )
    if operation:
        intent_id = operation.payload.get("intent_id")
        if intent_id and not await db.scalar(
            select(AcquisitionReason.id)
            .join(AcquisitionIntent)
            .where(
                AcquisitionReason.intent_id == UUID(intent_id),
                AcquisitionIntent.owner_id == user.id,
                AcquisitionReason.active.is_(True),
            )
            .limit(1)
        ):
            # Keep the receipt in history, but a withdrawn request has no book-page action.
            return None
        if intent_id and operation.status not in {"queued", "running"}:
            intent = await db.get(AcquisitionIntent, UUID(intent_id))
            if intent and intent.owner_id == user.id:
                targets = await assess(
                    db, user, intent.work_id, RequestSpec.model_validate(intent.specification)
                )
                if targets and all(target["state"] == "satisfied" for target in targets):
                    # Dispatch completion is not library confirmation. Retire the
                    # banner only once every requested format has a verified copy.
                    return None
        if intent_id and operation.status in {"held", "failed"}:
            covered = exists().where(
                AcquisitionSelection.target_id == AcquisitionTarget.id,
                AcquisitionSelection.state.in_(["committed", "fulfilled"]),
            )
            outstanding = await db.scalar(
                select(AcquisitionTarget.id)
                .where(
                    AcquisitionTarget.intent_id == UUID(intent_id),
                    AcquisitionTarget.state.not_in(["satisfied", "cancelled"]),
                    ~covered,
                )
                .limit(1)
            )
            if not outstanding:
                # A later source selection supersedes this old quick-add failure.
                return None
        await repair(db, operation)
        await db.commit()
        await db.refresh(operation)
        return await quick_add_view(db, operation)
    return None


@router.post("/preview", response_model=PreviewView)
async def preview(body: RequestInput, user: CurrentUser, db: Database):
    specification, profile = await resolve(
        db, user, body.specification, body.reason, body.release_preferences
    )
    await validate_request(db, user, body.work_id, specification, body.reason)
    expansion = None
    if profile.preferences.effective_series_scope == "complete_series":
        from app.domain.list_series import plan

        expansion = await plan(db, user, (await canonical_work(db, body.work_id)).id)
    return PreviewView(
        existing_copies=await existing_copy_hints(db, user, body.work_id, specification),
        specification=specification,
        release_policy=profile,
        series_scope=expansion,
        targets=[
            TargetView(**item)
            for item in await assess(
                db,
                user,
                body.work_id,
                specification,
            )
        ],
    )


@router.post("", response_model=SubmittedView, status_code=202)
async def create(
    body: RequestInput,
    user: Member,
    db: Database,
    idempotency_key: str = Header(min_length=8, max_length=200),
):
    intent, operation = await submit(
        db,
        user,
        body.work_id,
        body.specification,
        body.reason,
        idempotency_key,
        preference_choice=body.release_preferences,
        expected_preference_revision=body.expected_preference_revision,
    )
    response = SubmittedView(
        request=await view(db, user, intent), operation=OperationView.model_validate(operation)
    )
    await db.commit()
    return response


class RequestCounts(BaseModel):
    pending: int = 0
    downloading: int = 0
    stalled: int = 0
    importing: int = 0
    searching: int = 0
    waiting: int = 0
    review: int = 0
    active: int = 0


class QueuePreview(BaseModel):
    id: UUID
    title: str
    created_at: datetime
    mode: str
    group: str


class QueueSnapshot(RequestCounts):
    preview: list[QueuePreview] | None = None


@router.get("/counts", response_model=QueueSnapshot, response_model_exclude_none=True)
async def request_counts(user: CurrentUser, db: Database, preview: bool = False):
    from app.domain.visibility import visible_work

    preview = preview and user.role != "viewer"
    groups = await _queue_members(user, db, newest=preview)
    snapshot = QueueSnapshot(
        active=len(set().union(*groups.values())), **{key: len(ids) for key, ids in groups.items()}
    )
    if preview:
        # One bounded query for all tabs. Never attach action permissions or private details.
        selected: dict[UUID, list[str]] = {}
        for key, ids in groups.items():
            for uid in ids[:10]:
                selected.setdefault(uid, []).append(key)
        snapshot.preview = []
        if selected:
            rows = await db.execute(
                select(
                    AcquisitionIntent.id,
                    Work.title,
                    AcquisitionIntent.created_at,
                    AcquisitionIntent.specification["mode"].astext,
                )
                .join(Work, Work.id == AcquisitionIntent.work_id)
                .where(
                    AcquisitionIntent.id.in_(selected),
                    visible_work(user),
                    Work.redirect_to.is_(None),
                )
                .order_by(AcquisitionIntent.created_at.desc(), AcquisitionIntent.id)
            )
            snapshot.preview = [
                QueuePreview(id=uid, title=title, created_at=added, mode=mode, group=key)
                for uid, title, added, mode in rows
                if mode
                for key in selected[uid]
            ]
    return snapshot


def _quick_retry(status, payload, slot):
    from app.domain.quick_add import MATCH_RULES, RETRY_LIMIT, search_miss

    if status in {"queued", "running"}:
        return True
    return (
        status in {"failed", "held"}
        and (payload.get("slots", {}).get(slot) or {}).get("failed")
        and not payload.get("recovery_retirement")
        and not payload.get("command", {}).get("specification", {}).get("upgrade_from")
        and (
            payload.get("partial_until")
            or search_miss(payload["slots"][slot])
            or int(payload.get("retries") or 0) < RETRY_LIMIT
            or payload.get("match_rules") != MATCH_RULES
        )
    )


async def _automatic_targets(db, user):
    """Batch controller checks by format, without projecting individual request cards."""
    from app.db.models import ListAcquisitionBook as Book
    from app.db.models import ListAcquisitionPolicy as Policy
    from app.domain.download_recovery import OPEN

    Target, Intent, Reason = AcquisitionTarget, AcquisitionIntent, AcquisitionReason
    scope = True if has(user, MANAGE_REQUESTS) else Intent.owner_id == user.id
    targets = (
        select(Target.id)
        .join(Intent, Intent.id == Target.intent_id)
        .where(scope, Target.state == "wanted")
    )
    automatic = set()
    pending_checks = {}
    for tid, slot, state, progress in await db.execute(
        targets.add_columns(Target.slot, Book.state, Book.progress)
        .join(Book, Book.intent_id == Intent.id)
        .join(Policy, Policy.id == Book.policy_id)
        .join(Reason, Reason.intent_id == Intent.id)
        .where(
            Reason.active,
            Reason.approval_status == "approved",
            Reason.kind == "list",
            Reason.reference
            == func.concat("policy:", Policy.list_id, ":", Policy.id, ":", Policy.generation),
            Book.generation == Policy.generation,
            or_(Book.next_check_at.is_not(None), Book.state == "held"),
            Book.state.in_(["wanted", "searching", "selecting", "held", "pending"]),
            Policy.active,
            Policy.owner_id == Intent.owner_id,
            Policy.configuration["mode"].astext == "automatic",
        )
    ):
        step = progress.get(slot, {})
        if step.get("selection_id"):
            pending_checks[UUID(step["selection_id"])] = tid
        elif state not in {"held", "pending"} or step.get("next_at") or step.get("search_id"):
            automatic.add(tid)
    automatic.update(
        await db.scalars(
            targets.join(AcquisitionSelection, AcquisitionSelection.target_id == Target.id)
            .join(DownloadRecovery, DownloadRecovery.selection_id == AcquisitionSelection.id)
            .where(DownloadRecovery.state.in_(OPEN))
        )
    )
    key = Operation.payload["intent_id"].astext
    quick = (
        select(
            Operation.owner_id,
            key.label("intent"),
            Operation.status,
            Operation.payload,
            Operation.created_at,
        )
        .where(Operation.kind == "acquisition.quick-add")
        .distinct(Operation.owner_id, key)
        .order_by(Operation.owner_id, key, Operation.created_at.desc(), Operation.id.desc())
        .subquery()
    )
    exhausted = set()
    for tid, slot, status, payload in await db.execute(
        targets.add_columns(Target.slot, quick.c.status, quick.c.payload).join(
            quick,
            and_(quick.c.owner_id == Intent.owner_id, quick.c.intent == cast(Intent.id, String)),
        )
    ):
        if payload.get("waiting_for_release") or _quick_retry(status, payload, slot):
            automatic.add(tid)
        elif (
            status in {"held", "failed"}
            and (payload.get("slots", {}).get(slot) or {}).get("failed")
            and not payload.get("recovery_retirement")
        ):
            exhausted.add(tid)
    series = {}
    for tid, uid, slot, owner, parent in await db.execute(
        targets.add_columns(Intent.id, Target.slot, Intent.owner_id, Reason.reference)
        .join(Reason, Reason.intent_id == Intent.id)
        .where(Reason.kind == "series", Reason.active, Reason.approval_status == "approved")
    ):
        series.setdefault((owner, parent, str(uid)), {})[slot] = tid
    if series:
        parent_id = Operation.payload["parent_id"].astext
        for owner, parent, status, books in await db.execute(
            select(
                Operation.owner_id, parent_id, Operation.status, Operation.payload["books"]
            ).where(
                Operation.kind == "series.acquire",
                Operation.status.in_(["queued", "running"]),
                Operation.payload["enabled"].astext == "true",
                tuple_(Operation.owner_id, parent_id).in_({(o, p) for o, p, _ in series}),
            )
        ):
            for book in (books or {}).values():
                slots = series.get((owner, parent, book.get("request_id")), {})
                for slot, tid in slots.items():
                    progress = book.get("progress", {}).get(slot, {})
                    if progress.get("selection_id") and book.get("next_at"):
                        pending_checks[UUID(progress["selection_id"])] = tid
                    if not progress.get("selection_id") and (
                        progress.get("search_id")
                        or progress.get("next_at")
                        or status == "queued"
                        or book.get("state") == "wanted"
                    ):
                        automatic.add(tid)
    if pending_checks:
        from app.domain.selection_feedback import no_match

        for op in await db.scalars(
            select(Operation).where(Operation.id.in_(pending_checks), Operation.status == "held")
        ):
            if no_match(op):
                automatic.add(pending_checks[op.id])
    return automatic, exhausted - automatic


async def _queue_members(user, db, *, newest=False):
    # Compilation of the nested transfer/import predicates dwarfs execution
    # for interactive queue reads. This setting expires with the read transaction.
    await db.execute(text("SET LOCAL jit = off"))
    # Count requests once, independently of pagination, without projecting every card.
    pending = exists(_active_reasons(AcquisitionReason.approval_status == "pending"))
    partial = _partial_collection_review()
    automatic, exhausted = await _automatic_targets(db, user)
    review = or_(
        _existing_copy_review(),
        _attempt_exists(_review_clause(), wanted_target=True),
        _selection_review(queue=True, automatic=automatic, exhausted=exhausted),
        partial,
        exists().where(
            AcquisitionTarget.intent_id == AcquisitionIntent.id,
            AcquisitionTarget.state == "paused",
            ~AcquisitionTarget.quota_waiting,
            AcquisitionTarget.message.is_distinct_from(LIST_AUTHORITY_HOLD),
            ~select(DownloadRecovery.id)
            .join(AcquisitionSelection, AcquisitionSelection.id == DownloadRecovery.selection_id)
            .where(
                AcquisitionSelection.target_id == AcquisitionTarget.id,
                DownloadRecovery.state == "held",
                DownloadRecovery.evidence["observed_stall"].astext.is_not(None),
            )
            .correlate(AcquisitionTarget)
            .exists(),
        ),
    )
    stopped = ("stalledDL", "pausedDL", "stoppedDL", "error", "missingFiles", "Paused")
    client_state = func.coalesce(DownloadAttempt.observation["state"].astext, "")

    def current(*filters):
        return _attempt_exists(
            AcquisitionSelection.state == "committed", *filters, wanted_target=True
        )

    no_progress = DownloadAttempt.recovery_observation["stalled"].as_boolean().is_(True)
    downloading = current(
        DownloadAttempt.state == "downloading", client_state.not_in(stopped), ~no_progress
    )
    monitored_stall = exists(
        select(DownloadRecovery.id)
        .join(AcquisitionSelection, AcquisitionSelection.id == DownloadRecovery.selection_id)
        .join(AcquisitionTarget, AcquisitionTarget.id == AcquisitionSelection.target_id)
        .where(
            AcquisitionSelection.intent_id == AcquisitionIntent.id,
            AcquisitionTarget.state.in_(["wanted", "paused"]),
            DownloadRecovery.state == "held",
            DownloadRecovery.evidence["observed_stall"].astext.is_not(None),
        )
    )
    stalled = or_(
        current(
            DownloadAttempt.state == "downloading", or_(client_state.in_(stopped), no_progress)
        ),
        monitored_stall,
    )
    importing = current(
        DownloadAttempt.state == "complete",
        ~_checking_files(),
        ~_review_clause(),
        ~_partial_collection_member(),
    )
    held = current(
        DownloadAttempt.state == "held",
        DownloadAttempt.next_check_at.is_(None),
        ~exists().where(
            DownloadRecovery.selection_id == AcquisitionSelection.id,
            DownloadRecovery.state.in_(["queued", "searching", "selecting"]),
        ),
        ~exists().where(
            DownloadRepair.attempt_id == DownloadAttempt.id, DownloadRepair.state == "pending"
        ),
    )
    unfinished = exists(
        select(AcquisitionTarget.id).where(
            AcquisitionTarget.intent_id == AcquisitionIntent.id,
            AcquisitionTarget.state.in_(["wanted", "paused", "awaiting-inventory"]),
        )
    )
    statement = (
        select(
            AcquisitionIntent.id,
            pending,
            downloading,
            stalled,
            importing,
            review,
            held,
            unfinished,
        )
        .select_from(AcquisitionIntent)
        .where(exists(_active_reasons(AcquisitionReason.approval_status != "declined")))
    )
    if not has(user, MANAGE_REQUESTS):
        statement = statement.where(AcquisitionIntent.owner_id == user.id)
    statement = statement.where(or_(unfinished, pending, partial))
    if newest:
        statement = statement.order_by(AcquisitionIntent.created_at.desc(), AcquisitionIntent.id)
    # Fetch only active search markers, not result lists, file manifests or cards.
    searches = select(
        Operation.payload["command"]["request_id"].astext,
        Operation.payload["workers"],
    ).where(Operation.kind == "sources.search", Operation.status == "running")
    if not has(user, MANAGE_REQUESTS):
        searches = searches.where(Operation.owner_id == user.id)
    searching = set()
    for request_id, workers in await db.execute(searches):
        sources = list((workers or {}).values())
        if any(s.get("token") for s in sources) or not any(s.get("retry_at") for s in sources):
            searching.add(request_id)
    groups = {key: [] for key in RequestCounts.model_fields if key != "active"}
    for (
        uid,
        approval,
        moving,
        stuck,
        publishing,
        check,
        blocked,
        unfinished_slot,
    ) in await db.execute(statement):
        if approval:
            groups["pending"].append(uid)
            continue
        # A second format can transfer or need a decision during import.
        if publishing:
            groups["importing"].append(uid)
        if moving:
            groups["downloading"].append(uid)
        elif stuck:
            groups["stalled"].append(uid)
        elif not publishing and str(uid) in searching:
            groups["searching"].append(uid)
        if check or blocked:
            groups["review"].append(uid)
        elif unfinished_slot and not (moving or stuck or publishing or str(uid) in searching):
            groups["waiting"].append(uid)
    return groups


@router.get("", response_model=RequestPage)
async def all_requests(
    user: CurrentUser,
    db: Database,
    work_id: UUID | None = None,
    active_only: bool = False,
    pending_only: bool = False,
    download_ready: bool = False,
    mine: bool = False,
    status: RequestStatus | None = None,
    queue: Literal[
        "downloading", "searching", "importing", "waiting", "stalled", "review", "pending"
    ]
    | None = None,
    sort: Literal["newest", "title"] = "newest",
    q: str = Query(default="", max_length=300),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=20, ge=1, le=100),
):
    if pending_only and download_ready:
        raise HTTPException(422, "Choose either waiting requests or downloads")
    if status and (pending_only or download_ready):
        raise HTTPException(422, "Choose one request filter")
    if (pending_only or download_ready) and not has(user, MANAGE_REQUESTS):
        raise HTTPException(403, "You cannot review requests")
    if status == "review" and user.role != "admin":
        raise HTTPException(403, "You cannot review imports")
    if download_ready:
        modes = _download_modes(user)
        if modes == []:
            return RequestPage(items=[], total=0, offset=offset, limit=limit)
        where = _ready_for_download()
        if modes is not None:
            where.append(
                func.coalesce(AcquisitionIntent.specification["mode"].astext, "").in_(modes)
            )
    elif pending_only:
        where = [exists(_active_reasons(AcquisitionReason.approval_status == "pending"))]
    else:
        where = []
        if mine or not has(user, MANAGE_REQUESTS):
            where.append(AcquisitionIntent.owner_id == user.id)
        if status:
            where.extend(_status_filters(status))
    if queue:
        if status != "open":
            raise HTTPException(422, "Queue filters apply to open requests only")
        groups = await _queue_members(user, db)
        where.append(AcquisitionIntent.id.in_(groups[queue]))
    if active_only:
        where.append(exists(_active_reasons()))
    if work_id:
        where.append(AcquisitionIntent.work_id.in_(family_ids(work_id)))
    if q.strip():
        mapping = canonical_map()
        searchable = aliased(Work)
        where.append(
            exists(
                select(searchable.id)
                .join(mapping, mapping.c.work_id == searchable.id)
                .where(mapping.c.origin_id == AcquisitionIntent.work_id)
                .where(
                    or_(
                        searchable.title.icontains(q.strip(), autoescape=True),
                        cast(searchable.authors, String).icontains(q.strip(), autoescape=True),
                    )
                )
            )
        )
    order = (
        [_title_sort().asc(), AcquisitionIntent.id]
        if sort == "title"
        else [AcquisitionIntent.created_at.desc(), AcquisitionIntent.id]
    )
    listing = select(AcquisitionIntent)
    counted = select(func.count()).select_from(AcquisitionIntent)
    if where:
        listing = listing.where(*where)
        counted = counted.where(*where)
    if status in {"library", "downloading", "review", "open", "attention"}:
        return await _projected_page(db, user, listing, counted, order, status, offset, limit)
    intents = (await db.scalars(listing.order_by(*order).offset(offset).limit(limit))).all()
    total = await db.scalar(counted)
    related = await _request_relations(db, intents)
    return RequestPage(
        items=[await view(db, user, intent, related=related[intent.id]) for intent in intents],
        total=total or 0,
        offset=offset,
        limit=limit,
    )


@router.get("/{intent_id}", response_model=RequestView)
async def request_detail(intent_id: UUID, user: CurrentUser, db: Database):
    return await view(db, user, await readable_intent(db, user, intent_id))


class DecisionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["approved", "declined"]
    note: str | None = Field(default=None, max_length=300)
    download: bool = False
    expected_status: Literal["pending", "approved", "declined"]


class DecisionView(BaseModel):
    request: RequestView
    download_started: bool
    download_message: str | None = None


@router.post("/{intent_id}/decision", response_model=DecisionView)
async def decision(
    intent_id: UUID,
    body: DecisionInput,
    user: CurrentUser,
    db: Database,
    idempotency_key: str = Header(min_length=8, max_length=200),
):
    from app.domain.request_approvals import decide

    intent, started, message = await decide(
        db,
        user,
        intent_id,
        body.status,
        body.note,
        body.download,
        body.expected_status,
        idempotency_key,
    )
    response = DecisionView(
        request=await view(db, user, intent),
        download_started=started,
        download_message=message,
    )
    await db.commit()
    return response


@router.delete("/{intent_id}/reasons/{reason_id}", response_model=RequestView)
async def cancel_reason(intent_id: UUID, reason_id: UUID, user: Member, db: Database):
    # Administrators may cancel any reader's request; others only their own.
    owner = user
    if user.role == "admin":
        intent = await db.get(AcquisitionIntent, intent_id)
        if not intent:
            raise HTTPException(404, "Request not found")
        if intent.owner_id != user.id:
            owner = await db.get(User, intent.owner_id) or user
    else:
        intent = await owned_intent(db, user, intent_id)
    await acquisition_lock(db, intent.work_id)
    reason = await db.scalar(
        select(AcquisitionReason)
        .where(
            AcquisitionReason.id == reason_id,
            AcquisitionReason.intent_id == intent_id,
        )
        .execution_options(populate_existing=True)
    )
    if not reason:
        raise HTTPException(404, "Request reason not found")
    reason.active = False
    await db.flush()
    await evaluate(db, owner, intent)
    db.add(AuditEvent(actor_id=user.id, action="acquisition.reason.cancelled", entity_id=reason.id))
    response = await view(db, user, intent)
    await db.commit()
    return response
