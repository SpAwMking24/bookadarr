"""Finish downloads that no longer have a request behind them.

A finished download can outlive its request: the import stops, the reader withdraws
the request, then asks for the book again. The new request shares the old download's
reservation, so without this it waits for a transfer that will never move.
"""

import logging
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import exists, or_, select
from sqlalchemy.orm import aliased

from app.config import get_settings
from app.db.models import (
    AcquisitionIntent,
    AcquisitionReservation,
    AcquisitionSelection,
    AcquisitionTarget,
    AuditEvent,
    AutomaticImport,
    DownloadAttempt,
    DownloadIdentityClaim,
    DownloadMembership,
    DownloadRecovery,
    ImportEntry,
    Operation,
)
from app.db.session import session_factory
from app.domain import download_attempts, download_recovery, release_blocklist
from app.jobs.queue import enqueue

HANDED_OVER = "handed_over_at"
SETTLE = timedelta(minutes=10)
logger = logging.getLogger(__name__)


async def _waiting_target(db, selection):
    """The oldest open request by the same reader that shares this download."""
    return await db.scalar(
        select(AcquisitionTarget)
        .join(AcquisitionIntent, AcquisitionIntent.id == AcquisitionTarget.intent_id)
        .where(
            AcquisitionTarget.reservation_id == selection.reservation_id,
            AcquisitionTarget.id != selection.target_id,
            AcquisitionTarget.state == "wanted",
            AcquisitionTarget.slot == selection.frozen["slot"],
            AcquisitionIntent.owner_id == selection.owner_id,
        )
        .order_by(AcquisitionTarget.created_at, AcquisitionTarget.id)
        .limit(1)
    )


async def _entries(db, automatic):
    if not automatic.import_run_id:
        return []
    return list(
        await db.scalars(
            select(ImportEntry)
            .where(ImportEntry.run_id == automatic.import_run_id)
            .order_by(ImportEntry.id)
            .with_for_update()
        )
    )


async def _restart(db, attempt, automatic, entries):
    """Import the files that are already here. False means they cannot be used."""
    from app.importing import automatic as importer
    from app.importing.entry_retry import requeue, retryable

    try:
        async with db.begin_nested():
            await importer.check_policy(db, automatic)
            if not automatic.import_run_id:
                return bool(await importer.retry_held(db, attempt))
            started = [await requeue(db, entry) for entry in entries if retryable(entry)]
            return bool(started)
    except HTTPException as error:
        logger.info("Download %s cannot be imported as it is: %s", attempt.id, error.detail)
        return False


async def _release(db, attempt, selection, entries):
    """Let the request search again. Downloaded files stay where they are."""
    for entry in entries:
        if entry.state != "held":
            continue
        if not entry.reserved or not entry.specification:
            entry.state, entry.reserved = "cancelled", False
            continue
        # The importer checks for published files before it frees the version.
        entry.state, entry.run_token = "cancelling", None
        entry.message = "Stopping import so this book can be searched for again"
        entry.next_check_at = datetime.now(UTC) + timedelta(minutes=1)
        operation = await db.get(Operation, entry.operation_id)
        operation.status, operation.message = "queued", entry.message
        operation.job_id = await enqueue(db, "organization.publish", operation_id=str(operation.id))
    selection.state = "cancelled"
    selection.message = "Finished download could not be imported; searching again"
    (await db.get(AcquisitionReservation, selection.reservation_id)).state = "released"
    if "infohash_v1" in selection.frozen["descriptor"]:
        # The torrent client would refuse the same torrent, so choose another.
        await release_blocklist.add(db, selection, selection.message, selection.owner_id)
    else:
        for claim in await db.scalars(
            select(DownloadIdentityClaim).where(DownloadIdentityClaim.attempt_id == attempt.id)
        ):
            claim.active = False


async def _finish(db, attempt_id, selection_id):
    attempt, _ = await download_attempts.locked(db, attempt_id)
    selection = await db.get(AcquisitionSelection, selection_id, populate_existing=True)
    automatic = await db.scalar(
        select(AutomaticImport).where(AutomaticImport.attempt_id == attempt_id).with_for_update()
    )
    if attempt.state != "complete" or selection.state != "committed" or not automatic:
        return
    target = await db.get(AcquisitionTarget, selection.target_id, populate_existing=True)
    entries = await _entries(db, automatic)
    stopped = automatic.state == "held" or any(entry.state == "held" for entry in entries)
    if not stopped or any(entry.published_at and entry.state != "held" for entry in entries):
        return
    handed_over = automatic.evidence.get(HANDED_OVER)
    if handed_over:
        # The one retry has also stopped. Files already in the library are left alone.
        if datetime.fromisoformat(handed_over) > datetime.now(UTC) - SETTLE or any(
            entry.published_at for entry in entries
        ):
            return
        restarted = False
    else:
        waiting = await _waiting_target(db, selection)
        if target.state != "cancelled" or not waiting:
            return
        selection.target_id, selection.intent_id = waiting.id, waiting.intent_id
        automatic.evidence = {
            **automatic.evidence,
            HANDED_OVER: datetime.now(UTC).isoformat(),
        }
        await db.flush()
        restarted = await _restart(db, attempt, automatic, entries)
        if not restarted and any(entry.published_at for entry in entries):
            return
    if not restarted:
        await _release(db, attempt, selection, entries)
    db.add(
        AuditEvent(
            actor_id=selection.owner_id,
            action="acquisition.download." + ("handed-over" if restarted else "released"),
            entity_id=attempt.id,
            detail={"selection_id": str(selection.id), "target_id": str(selection.target_id)},
        )
    )
    await db.flush()
    await enqueue(db, "acquisition.fulfillment", work_id=selection.frozen["origin_work_id"])


async def _replace_conflict(db, attempt_id):
    attempt, _ = await download_attempts.locked(db, attempt_id)
    if (
        attempt.state == "held"
        and not attempt.external_may_exist
        and attempt.message == download_attempts.CONFLICT
    ):
        await download_recovery.failed(db, attempt, attempt.message)


async def run():
    if get_settings().recovery_mode:
        return
    factory = session_factory()
    holder, other = aliased(AcquisitionTarget), aliased(AcquisitionTarget)
    async with factory() as db:
        finished = (
            await db.execute(
                select(DownloadAttempt.id, AcquisitionSelection.id)
                .join(DownloadMembership, DownloadMembership.attempt_id == DownloadAttempt.id)
                .join(
                    AcquisitionSelection,
                    AcquisitionSelection.id == DownloadMembership.selection_id,
                )
                .join(holder, holder.id == AcquisitionSelection.target_id)
                .join(AutomaticImport, AutomaticImport.attempt_id == DownloadAttempt.id)
                .where(
                    DownloadAttempt.state == "complete",
                    AcquisitionSelection.state == "committed",
                    or_(
                        AutomaticImport.state == "held",
                        exists().where(
                            ImportEntry.run_id == AutomaticImport.import_run_id,
                            ImportEntry.state == "held",
                        ),
                    ),
                    or_(
                        AutomaticImport.evidence.has_key(HANDED_OVER),
                        (holder.state == "cancelled")
                        & exists().where(
                            other.reservation_id == AcquisitionSelection.reservation_id,
                            other.id != holder.id,
                            other.state == "wanted",
                        ),
                    ),
                    ~exists().where(
                        DownloadRecovery.attempt_id == DownloadAttempt.id,
                    ),
                )
                .order_by(DownloadAttempt.created_at)
                .limit(20)
            )
        ).all()
        conflicts = list(
            await db.scalars(
                select(DownloadAttempt.id)
                .where(
                    DownloadAttempt.state == "held",
                    DownloadAttempt.external_may_exist.is_(False),
                    DownloadAttempt.message == download_attempts.CONFLICT,
                    ~exists().where(DownloadRecovery.attempt_id == DownloadAttempt.id),
                )
                .order_by(DownloadAttempt.created_at)
                .limit(20)
            )
        )
    jobs = [(_finish, pair) for pair in finished] + [
        (_replace_conflict, (attempt_id,)) for attempt_id in conflicts
    ]
    for action, arguments in jobs:
        try:
            async with factory() as db, db.begin():
                await action(db, *arguments)
        except HTTPException as error:
            logger.warning("Download %s still needs attention: %s", arguments[0], error.detail)
