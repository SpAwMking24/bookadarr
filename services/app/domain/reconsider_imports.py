"""Re-evaluate saved inspections once per matcher revision, without dispatching a transfer."""

import logging
from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import aliased

from app.config import get_settings
from app.db.models import (
    AcquisitionReservation,
    AcquisitionSelection,
    AcquisitionTarget,
    AutomaticImport,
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


class NoMatch(Exception):
    """Roll back every provisional change, including jobs queued by the planner."""


async def reconsider():
    if get_settings().recovery_mode:
        return
    factory = session_factory()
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
                    func.coalesce(DownloadRecovery.evidence["match_rules"].as_integer(), 0)
                    < quick_add.MATCH_RULES,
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
                    or row.evidence.get("match_rules", 0) >= quick_add.MATCH_RULES
                    or row.state not in {"held", "retried"}
                ):
                    continue
                row.evidence = {**row.evidence, "match_rules": quick_add.MATCH_RULES}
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
                    logger.info("Reconsidered inspection %s: sent to importer", identifier)
        except Exception:
            logger.exception("Could not reconsider inspection %s", identifier)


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
    await transaction_lock(db, f"inspection-plan:{receipt.inspection_id}")
    inspection = await db.get(DownloadInspection, receipt.inspection_id)
    if (
        inspection.state != "ready"
        or await download_reviews.has_imports(db, inspection.id)
        or await latest_grouping(db, inspection.id)
        or await db.scalar(
            select(FrozenImportPlan.id)
            .where(FrozenImportPlan.inspection_id == inspection.id)
            .limit(1)
        )
    ):
        raise NoMatch("Inspection unavailable, already planned or manually grouped")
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
    # Require a new byte-for-byte manifest check before accepting any saved file.
    receipt.evidence["reused_at"] = datetime.now(UTC).isoformat()
    receipt.state = "inspecting"
    await db.flush()
    await automatic.plan_ready(db, receipt, selection, inspection, approver, destination, current)
    if receipt.state != "importing" or not receipt.import_run_id:
        raise NoMatch("Import planner found no eligible edition or file group")
    row.evidence = {k: v for k, v in row.evidence.items() if k != "recheck_reason"}
    for block in blocks:
        block.active = False
    attempt.message = receipt.message
    for identifier in (attempt.operation_id, receipt.operation_id):
        operation = await db.get(Operation, identifier)
        operation.status, operation.message = "completed", receipt.message
