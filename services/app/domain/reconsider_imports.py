"""Re-evaluate saved inspections once per matcher revision, without dispatching a transfer."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import aliased

from app.config import get_settings
from app.db.models import (
    AcquisitionReservation,
    AcquisitionSelection,
    AcquisitionTarget,
    AutomaticImport,
    DownloadAttempt,
    DownloadInspection,
    DownloadRecovery,
    FrozenImportPlan,
    Operation,
    ReleaseBlock,
)
from app.db.session import session_factory
from app.domain import (
    acquisition,
    download_attempts,
    download_memberships,
    download_recovery,
    download_reviews,
    quick_add,
    release_blocklist,
)
from app.domain.operations import transaction_lock
from app.domain.recovery_approvals import require_current
from app.domain.work_graph import family_ids
from app.importing import automatic
from app.importing.grouping import latest_grouping

logger = logging.getLogger(__name__)
TITLE_REJECTION = "Inspected release rejected: File title "
EDITION_REJECTION = "Inspected release rejected: No catalog edition of this format matches"
SERIES_RULES = 3  # Revisit legacy title holds with the saved-file review path.
LANGUAGE_ONLY = "The files use a different language"
FILE_REASONS = {
    "The files name a different author",
    LANGUAGE_ONLY,
    "The files name a different book",
    "An embedded edition identifier is invalid",
    "Files disagree about author",
    "Files disagree about title",
}


def recheck_message(reason):
    """Only show controlled descriptions, never raw exceptions or file paths."""
    if reason in FILE_REASONS:
        return reason + "."
    if reason == "Import planner found no eligible edition or file group":
        return "Bookadarr rechecked the saved files but couldn’t verify a single matching edition."
    if reason == "Original automatic block missing, changed or manually protected":
        return "The block on this download changed. Bookadarr left it in place."
    if reason == "Request no longer wanted or lacks a reservation":
        return "The request is no longer active or has no available library reservation."
    if reason == "Reservation or current request constraints differ":
        return "The saved download no longer matches the current request requirements."
    if reason == "Inspection unavailable, already planned or manually grouped":
        return "The original file inspection is unavailable or has already been used."
    if reason:
        return "Bookadarr couldn’t verify this saved download for automatic import."
    return None


class NoMatch(Exception):
    """Roll back every provisional change, including jobs queued by the planner."""


async def _held_files(factory):
    """Older imports awaiting edition evidence never entered release recovery."""
    async with factory() as db:
        ids = list(
            await db.scalars(
                select(AutomaticImport.id)
                .join(DownloadAttempt, DownloadAttempt.id == AutomaticImport.attempt_id)
                .join(AcquisitionSelection, AcquisitionSelection.id == DownloadAttempt.selection_id)
                .join(AcquisitionTarget, AcquisitionTarget.id == AcquisitionSelection.target_id)
                .where(
                    DownloadAttempt.state == "complete",
                    AcquisitionSelection.state == "committed",
                    AcquisitionTarget.state == "wanted",
                    AutomaticImport.state == "held",
                    AutomaticImport.inspection_id == DownloadAttempt.inspection_id,
                    AutomaticImport.import_run_id.is_(None),
                    AutomaticImport.evidence["release_rejection"].as_boolean().is_not(True),
                    AutomaticImport.evidence["title_format_checked"].as_boolean().is_not(True),
                    or_(
                        AutomaticImport.message.startswith("No catalog edition"),
                        AutomaticImport.message.startswith("Possible catalog matches"),
                        AutomaticImport.message.startswith(
                            "The file could not be verified against"
                        ),
                    ),
                )
                .order_by(AutomaticImport.id)
                .limit(10)
            )
        )
    for identifier in ids:
        try:
            async with factory() as db, db.begin():
                await transaction_lock(db, f"automatic-import:{identifier}")
                receipt = await db.get(AutomaticImport, identifier)
                if (
                    not receipt
                    or receipt.state != "held"
                    or receipt.import_run_id
                    or receipt.evidence.get("release_rejection")
                    or receipt.evidence.get("title_format_checked")
                ):
                    continue
                receipt.evidence = {**receipt.evidence, "title_format_checked": True}
                try:
                    async with db.begin_nested():
                        attempt, selection = await download_attempts.locked(db, receipt.attempt_id)
                        if (
                            attempt.state != "complete"
                            or selection.state != "committed"
                            or attempt.inspection_id != receipt.inspection_id
                            or len(await download_memberships.for_attempt(db, attempt.id)) != 1
                            or selection.frozen.get("collection_review")
                            or selection.frozen["requirements"].get("version_id")
                            or (selection.frozen.get("automatic_selection") or {}).get(
                                "chosen_by_user"
                            )
                        ):
                            raise NoMatch()
                        await require_current(db, "selection", selection.id)
                        inspection = await _untouched_inspection(db, receipt)
                        policy, approver, destination, current = await automatic.check_policy(
                            db, receipt
                        )
                        _, _, requested = await download_reviews.requester_authority(db, selection)
                        if requested.id != destination.id or not automatic.approved(
                            policy.configuration, current.probe, selection.frozen["mapping"]
                        ):
                            raise NoMatch()
                        await _publish_match(
                            db,
                            receipt,
                            attempt,
                            selection,
                            inspection,
                            approver,
                            destination,
                            current,
                        )
                except (NoMatch, HTTPException, ValueError):
                    # Keep the prior hold, not a new rejection or replacement job.
                    pass
        except Exception:
            logger.exception("Could not check held import %s", identifier)


def _check_review_files(root, relative, snapshot):
    from app.importing.filesystem import FileChanged, directory, open_verified_file

    try:
        with directory(root):
            # A disconnected mount is not evidence against an individual release.
            for item in snapshot["files"]:
                if item["state"] != "inspected" or item["medium"] not in {"audio", "ebook"}:
                    continue
                try:
                    with open_verified_file(
                        root, relative, snapshot.get("source_kind", "directory"), item
                    ):
                        pass
                except (FileChanged, FileNotFoundError):
                    return "missing"
    except (ValueError, OSError):
        return "offline"
    return "available"


async def _review_files(factory):
    """Recheck saved reviews independently of any reader opening the preview."""
    from app.importing.storage import import_sources
    from app.importing.workflow import source_matches

    now = datetime.now(UTC)
    checked = AutomaticImport.evidence["preview_checked"].astext
    async with factory() as db:
        roots = await import_sources(db)
        candidates = (
            await db.execute(
                select(AutomaticImport.id, AutomaticImport.attempt_id, DownloadInspection)
                .join(DownloadInspection, DownloadInspection.id == AutomaticImport.inspection_id)
                .join(DownloadAttempt, DownloadAttempt.id == AutomaticImport.attempt_id)
                .where(
                    AutomaticImport.state == "held",
                    AutomaticImport.import_run_id.is_(None),
                    AutomaticImport.message.in_(
                        [
                            LANGUAGE_ONLY,
                            "The file could not be verified against the requested edition.",
                        ]
                    ),
                    AutomaticImport.evidence["release_rejection"].as_boolean().is_not(True),
                    DownloadAttempt.state == "complete",
                    DownloadInspection.state == "ready",
                    or_(checked.is_(None), checked <= (now - timedelta(minutes=5)).isoformat()),
                )
                .order_by(checked.asc().nulls_first(), AutomaticImport.id)
                .limit(10)
            )
        ).all()
    for identifier, attempt_id, saved in candidates:
        try:
            status = "offline"
            if saved.snapshot and source_matches(saved, roots):
                status = await asyncio.to_thread(
                    _check_review_files,
                    roots[saved.source_key],
                    saved.relative_path,
                    saved.snapshot,
                )
            async with factory() as db, db.begin():
                attempt, selection = await download_attempts.locked(db, attempt_id)
                await transaction_lock(db, f"automatic-import:{identifier}")
                receipt = await db.get(AutomaticImport, identifier)
                if (
                    not receipt
                    or receipt.state != "held"
                    or receipt.import_run_id
                    or receipt.inspection_id != saved.id
                    or receipt.evidence.get("release_rejection")
                    or not attempt
                    or attempt.state != "complete"
                    or attempt.inspection_id != saved.id
                    or selection.state != "committed"
                ):
                    continue
                previous = receipt.evidence.get("preview_missing_since")
                receipt.evidence = {**receipt.evidence, "preview_checked": now.isoformat()}
                if not saved.snapshot or not source_matches(saved, roots):
                    continue
                if status == "available":
                    receipt.evidence = {
                        k: v
                        for k, v in receipt.evidence.items()
                        if k not in {"preview_unavailable", "preview_missing_since"}
                    }
                    continue
                try:
                    inspection = await _untouched_inspection(db, receipt)
                except NoMatch:
                    continue
                if (
                    inspection.snapshot["revision"] != saved.snapshot["revision"]
                    or not source_matches(inspection, await import_sources(db))
                    or selection.frozen.get("collection_review")
                    or len(await download_memberships.for_attempt(db, attempt.id)) != 1
                ):
                    continue
                receipt.evidence = {
                    **receipt.evidence,
                    "preview_unavailable": True,
                    "preview_missing_since": (previous or now.isoformat())
                    if status == "missing"
                    else None,
                }
                if (
                    not previous
                    or status != "missing"
                    or datetime.fromisoformat(previous) > now - timedelta(minutes=5)
                ):
                    continue
                if (selection.frozen.get("automatic_selection") or {}).get(
                    "chosen_by_user"
                ) or not download_recovery.policy_for(
                    await download_recovery.configuration(db), selection
                ).enabled:
                    continue
                recovery = await db.scalar(
                    select(DownloadRecovery).where(DownloadRecovery.selection_id == selection.id)
                )
                if recovery and (
                    recovery.state != "reconsidered" or recovery.evidence.get("reported")
                ):
                    continue
                try:
                    await require_current(db, "selection", selection.id)
                    if recovery:
                        await require_current(db, "selection", recovery.root_selection_id)
                    await automatic.check_policy(db, receipt)
                    await download_reviews.requester_authority(db, selection)
                except HTTPException:
                    # Keep the check timestamp so one withdrawn or paused
                    # request cannot indefinitely starve the rest of the batch.
                    continue
                target = await db.get(AcquisitionTarget, selection.target_id)
                if target.state != "wanted" or target.reservation_id != selection.reservation_id:
                    continue
                reason = "Inspected release rejected: saved file missing or changed"
                await download_recovery.failed(db, attempt, reason, resume_review=True)
                receipt.message = reason
                receipt.evidence = {**receipt.evidence, "release_rejection": True}
        except HTTPException:
            logger.info("Retaining protected review %s", identifier)
        except Exception:
            logger.exception("Could not verify saved review %s", identifier)


async def reconsider():
    if get_settings().recovery_mode:
        return
    factory = session_factory()
    await _review_files(factory)
    await _held_files(factory)
    last = aliased(DownloadRecovery)
    async with factory() as db:
        candidates = (
            await db.execute(
                select(DownloadRecovery.id, DownloadRecovery.attempt_id)
                .join(
                    AcquisitionSelection, AcquisitionSelection.id == DownloadRecovery.selection_id
                )
                .join(AcquisitionTarget, AcquisitionTarget.id == AcquisitionSelection.target_id)
                .join(AutomaticImport, AutomaticImport.attempt_id == DownloadRecovery.attempt_id)
                .where(
                    AcquisitionTarget.state.in_(["paused", "wanted"]),
                    AcquisitionSelection.state == "cancelled",
                    DownloadRecovery.state.in_(["held", "retried"]),
                    DownloadRecovery.reason.startswith("Inspected release rejected:"),
                    or_(
                        func.coalesce(DownloadRecovery.evidence["match_rules"].as_integer(), 0)
                        < quick_add.MATCH_RULES,
                        DownloadRecovery.evidence["title_format_checked"].as_boolean().is_not(True),
                        and_(
                            DownloadRecovery.state == "held",
                            DownloadRecovery.reason.startswith(EDITION_REJECTION),
                            DownloadRecovery.evidence["edition_review_checked"]
                            .as_boolean()
                            .is_not(True),
                        ),
                        and_(
                            DownloadRecovery.state == "held",
                            DownloadRecovery.reason.startswith(TITLE_REJECTION),
                            DownloadRecovery.evidence["recheck_reason"].astext == LANGUAGE_ONLY,
                            DownloadRecovery.evidence["language_review_checked"]
                            .as_boolean()
                            .is_not(True),
                        ),
                        and_(
                            DownloadRecovery.reason.startswith(TITLE_REJECTION),
                            func.coalesce(DownloadRecovery.evidence["series_rules"].as_integer(), 0)
                            < SERIES_RULES,
                        ),
                    ),
                    AutomaticImport.state == "held",
                    AutomaticImport.import_run_id.is_(None),
                    AutomaticImport.evidence["release_rejection"].as_boolean().is_(True),
                    select(last.id)
                    .where(
                        last.root_selection_id == DownloadRecovery.root_selection_id,
                        last.state == "held",
                    )
                    .exists(),
                )
                .order_by(DownloadRecovery.created_at.desc(), DownloadRecovery.id)
                .limit(10)
            )
        ).all()
    for identifier, attempt_id in candidates:
        try:
            async with factory() as db, db.begin():
                attempt, selection = await download_attempts.locked(db, attempt_id)
                row = await db.get(DownloadRecovery, identifier, with_for_update=True)
                if (
                    not row
                    or (
                        row.evidence.get("match_rules", 0) >= quick_add.MATCH_RULES
                        and row.evidence.get("title_format_checked")
                        and (
                            row.state != "held"
                            or not row.reason.startswith(EDITION_REJECTION)
                            or row.evidence.get("edition_review_checked")
                        )
                        and (
                            row.state != "held"
                            or row.evidence.get("recheck_reason") != LANGUAGE_ONLY
                            or row.evidence.get("language_review_checked")
                        )
                        and (
                            not row.reason.startswith(TITLE_REJECTION)
                            or row.evidence.get("series_rules", 0) >= SERIES_RULES
                        )
                    )
                    or row.state not in {"held", "retried"}
                ):
                    continue
                row.evidence = {
                    **row.evidence,
                    "match_rules": quick_add.MATCH_RULES,
                    "title_format_checked": True,
                    "series_rules": SERIES_RULES,
                    "language_review_checked": True,
                    "edition_review_checked": True,
                }
                try:
                    async with db.begin_nested():
                        await _plan(db, row, attempt, selection)
                except (NoMatch, HTTPException, ValueError) as exc:
                    # Rolling back the planner can expire the recovery's ORM attributes.
                    await db.refresh(row, attribute_names=["evidence"])
                    reason = (
                        str(exc)
                        if isinstance(exc, NoMatch)
                        else (
                            f"Import validation HTTP {exc.status_code}"
                            if isinstance(exc, HTTPException)
                            else "Invalid saved evidence"
                        )
                    )
                    row.evidence = {**row.evidence, "recheck_reason": reason}
                    logger.info("Retained rejected inspection %s (%s)", identifier, reason)
                else:
                    logger.info("Reconsidered inspection %s: %s", identifier, row.message)
        except Exception:
            logger.exception("Could not reconsider inspection %s", identifier)


async def _untouched_inspection(db, receipt):
    await transaction_lock(db, f"inspection-plan:{receipt.inspection_id}")
    inspection = await db.get(DownloadInspection, receipt.inspection_id)
    if (
        not inspection
        or inspection.state != "ready"
        or await download_reviews.has_imports(db, inspection.id)
        or await latest_grouping(db, inspection.id)
        or await db.scalar(
            select(FrozenImportPlan.id)
            .where(FrozenImportPlan.inspection_id == inspection.id)
            .limit(1)
        )
    ):
        raise NoMatch("Inspection unavailable, already planned or manually grouped")
    return inspection


async def _plan(db, row, attempt, selection):
    if (
        not attempt
        or attempt.state != "held"
        or selection.id != row.selection_id
        or selection.state != "cancelled"
        or row.evidence.get("reported")
        or (selection.frozen.get("automatic_selection") or {}).get("chosen_by_user")
        or len(await download_memberships.for_attempt(db, attempt.id)) != 1
        or not download_recovery.policy_for(
            await download_recovery.configuration(db), selection
        ).enabled
    ):
        raise NoMatch("Transfer, selection, membership or recovery policy ineligible")
    latest = await db.scalar(
        select(DownloadRecovery)
        .join(AcquisitionSelection, AcquisitionSelection.id == DownloadRecovery.selection_id)
        .where(AcquisitionSelection.target_id == selection.target_id)
        .order_by(DownloadRecovery.created_at.desc(), DownloadRecovery.id)
        .limit(1)
    )
    if (
        not latest
        or latest.state != "held"
        or latest.root_selection_id != row.root_selection_id
        or latest.evidence.get("reported")
        or not latest.reason.startswith("Inspected release rejected:")
        or await db.scalar(
            select(AcquisitionSelection.id)
            .where(
                AcquisitionSelection.target_id == selection.target_id,
                AcquisitionSelection.state.in_(["prepared", "committed", "fulfilled"]),
            )
            .limit(1)
        )
    ):
        raise NoMatch("Recovery superseded, protected or another selection is active")
    await require_current(db, "selection", selection.id)
    await require_current(db, "selection", row.root_selection_id)
    receipt = await db.scalar(
        select(AutomaticImport).where(AutomaticImport.attempt_id == attempt.id)
    )
    await transaction_lock(db, f"automatic-import:{receipt.id}")
    await db.refresh(receipt)
    if (
        receipt.state != "held"
        or receipt.import_run_id
        or not receipt.evidence.get("release_rejection")
        or not receipt.inspection_id
        or receipt.inspection_id != attempt.inspection_id
    ):
        raise NoMatch("No unchanged held import receipt for this transfer")
    inspection = await _untouched_inspection(db, receipt)
    _, approver, destination, current = await automatic.check_policy(db, receipt)
    owner, intent, requested = await download_reviews.requester_authority(db, selection)
    if destination.id != requested.id:
        raise NoMatch("Destination changed")
    frozen = selection.frozen
    _, keys = release_blocklist.release_keys(frozen["release"], frozen["descriptor"])
    blocks = [
        block
        for block in await db.scalars(
            select(ReleaseBlock)
            .where(
                ReleaseBlock.work_id.in_(family_ids(intent.work_id)),
                ReleaseBlock.medium == frozen["requirements"]["medium"],
                ReleaseBlock.active.is_(True),
            )
            .with_for_update()
        )
        if set(keys).intersection(block.identities)
    ]
    if not blocks or any(
        not b.automatic or b.actor_id != owner.id or b.reason != row.reason for b in blocks
    ):
        raise NoMatch("Original automatic block missing, changed or manually protected")
    latest.state, latest.message = "complete", "Existing download matched after rechecking"
    row.state, row.message = "reconsidered", "Rechecked saved files with updated matching rules"
    await db.flush()
    await acquisition.evaluate(db, owner, intent)
    target = await db.get(AcquisitionTarget, selection.target_id)
    if target.state != "wanted" or not target.reservation_id:
        raise NoMatch("Request no longer wanted or lacks a reservation")
    reservation = await db.get(AcquisitionReservation, target.reservation_id)
    rule = frozen["requirements"]
    if (
        reservation.state != "planned"
        or reservation.destination_id not in {None, destination.library_id}
        or acquisition.intersect_rules(rule, reservation.requirements) != rule
    ):
        raise NoMatch("Reservation or current request constraints differ")
    reservation.state = "committed"
    selection.reservation_id, selection.state, selection.message = (
        reservation.id,
        "committed",
        row.message,
    )
    attempt.state = "complete"
    receipt.evidence = {k: v for k, v in receipt.evidence.items() if k != "release_rejection"}
    await _publish_match(
        db,
        receipt,
        attempt,
        selection,
        inspection,
        approver,
        destination,
        current,
        allow_file_review=row.id == latest.id
        and row.reason.startswith((TITLE_REJECTION, EDITION_REJECTION)),
    )
    row.evidence = {k: v for k, v in row.evidence.items() if k != "recheck_reason"}
    if receipt.state == "held":
        # Only restore review access. Keep the release blocked from new downloads.
        row.message = selection.message = (
            "Waiting for file language confirmation"
            if receipt.message == LANGUAGE_ONLY
            else "Check the saved file before importing"
        )
        return
    for block in blocks:
        block.active = False


async def _publish_match(
    db,
    receipt,
    attempt,
    selection,
    inspection,
    approver,
    destination,
    current,
    *,
    allow_file_review=False,
):
    # Require a new byte-for-byte manifest check before accepting any saved file.
    receipt.evidence = {**receipt.evidence, "reused_at": datetime.now(UTC).isoformat()}
    receipt.state = "inspecting"
    await db.flush()
    await automatic.plan_ready(
        db,
        receipt,
        selection,
        inspection,
        approver,
        destination,
        current,
        review_saved=allow_file_review,
    )
    if (
        allow_file_review
        and receipt.state == "held"
        and receipt.message
        in {
            LANGUAGE_ONLY,
            "The file could not be verified against the requested edition.",
        }
        and not receipt.import_run_id
        and not receipt.evidence.get("release_rejection")
        and len(receipt.evidence.get("held_groups", [])) == 1
        and not selection.frozen.get("collection_review")
        and not selection.frozen["requirements"].get("version_id")
    ):
        from app.importing.planning import recheck_download

        await asyncio.to_thread(recheck_download, inspection)
        attempt.message = receipt.message
        for identifier in (attempt.operation_id, receipt.operation_id):
            operation = await db.get(Operation, identifier)
            operation.status, operation.message = "held", receipt.message
        return
    if receipt.state != "importing" or not receipt.import_run_id:
        if receipt.message in FILE_REASONS:
            raise NoMatch(receipt.message)
        raise NoMatch("Import planner found no eligible edition or file group")
    attempt.message = receipt.message
    for identifier in (attempt.operation_id, receipt.operation_id):
        operation = await db.get(Operation, identifier)
        operation.status, operation.message = "completed", receipt.message
