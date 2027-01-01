"""Read-only catalog artwork and current automatic acquisition progress for requests."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select

from app.db.models import (
    CatalogSeries,
    ListAcquisitionBook,
    ListAcquisitionPolicy,
    Operation,
    SeriesMembership,
)
from app.domain.identity import normalized
from app.domain.selection_feedback import queued_message
from app.domain.title_matching import compatible_title
from app.domain.work_graph import family_ids


async def series_cover(db, owner_id, work):
    """Reuse the requester's observed catalog art without changing work identity."""
    snapshots = await db.scalars(
        select(SeriesMembership.snapshot)
        .join(CatalogSeries, CatalogSeries.id == SeriesMembership.series_id)
        .where(
            CatalogSeries.owner_id == owner_id,
            SeriesMembership.work_id.in_(family_ids(work.id)),
            SeriesMembership.present.is_(True),
        )
        .order_by(CatalogSeries.fetched_at.desc().nulls_last(), SeriesMembership.id)
    )
    for snapshot in snapshots:
        book = snapshot.get("book") or {}
        if (
            book.get("cover_url")
            and compatible_title(book.get("title", ""), work.title)
            and sorted(normalized(a) for a in book.get("authors", []))
            == sorted(normalized(a) for a in work.authors or [])
        ):
            return book["cover_url"]
    return work.cover_url


async def search_retry(db, target, search_id):
    if not search_id:
        return
    search = await db.get(Operation, UUID(str(search_id)))
    if not search or search.status not in {"queued", "running"}:
        return
    workers = search.payload.get("workers", {}).values()
    waiting = [worker for worker in workers if worker.get("retry_at")]
    if waiting and not any(worker.get("token") for worker in workers):
        first = min(waiting, key=lambda worker: worker["retry_at"])
        target.retry_at = datetime.fromisoformat(first["retry_at"])
        target.retry_reason = first.get("retry_reason")
        target.selection_status = "waiting"


async def list_progress(db, intent, reasons, targets):
    """A list can be waiting for its search budget before a selection exists."""
    from app.domain.list_policies import reason_reference

    refs = {
        r.reference
        for r in reasons
        if r.kind == "list" and r.active and r.approval_status == "approved"
    }
    missing = [
        t for t in targets if t.state == "wanted" and not t.attempt_id and t.next_action == "search"
    ]
    if not refs or not missing:
        return
    rows = await db.execute(
        select(ListAcquisitionBook, ListAcquisitionPolicy)
        .join(ListAcquisitionPolicy, ListAcquisitionPolicy.id == ListAcquisitionBook.policy_id)
        .where(
            ListAcquisitionBook.intent_id == intent.id,
            ListAcquisitionBook.generation == ListAcquisitionPolicy.generation,
            ListAcquisitionBook.state.in_(["wanted", "searching", "selecting", "held", "pending"]),
            ListAcquisitionBook.next_check_at.is_not(None),
            ListAcquisitionPolicy.owner_id == intent.owner_id,
            ListAcquisitionPolicy.active.is_(True),
            ListAcquisitionPolicy.configuration["mode"].astext == "automatic",
        )
    )
    for book, policy in rows:
        if reason_reference(policy) not in refs:
            continue
        for target in missing:
            progress = book.progress.get(target.slot, {})
            if book.state in {"held", "pending"} and not (
                progress.get("next_at") or progress.get("search_id") or progress.get("selection_id")
            ):
                continue
            if progress.get("selection_id") and target.selection_status in {"held", "failed"}:
                from app.domain.selection_feedback import no_match

                op = await db.get(Operation, UUID(progress["selection_id"]))
                if not op or not no_match(op):
                    continue
            if progress.get("search_id") and not progress.get("selection_id"):
                target.selection_status = "searching"
                target.retry_reason = target.retry_at = None
                target.message = "Searching sources for this format"
                await search_retry(db, target, progress["search_id"])
            else:
                target.selection_status = "waiting"
                previous = target.message
                target.message = "Bookadarr will search automatically."
                if progress.get("next_at"):
                    target.retry_at = datetime.fromisoformat(progress["next_at"])
                    target.retry_reason = progress.get("retry_reason") or (
                        "rate_limit" if progress.get("partial_until") else "no_match"
                    )
                    if target.retry_reason == "no_match":
                        target.message = queued_message(previous or "")
                elif book.message == "Waiting to search":
                    if book.next_check_at > datetime.now(UTC):
                        target.retry_at = book.next_check_at
                        target.retry_reason = "rate_limit"
                    else:
                        target.message = "Queued for automatic retry"
                else:
                    target.retry_at = book.next_check_at
                    target.retry_reason = "queue"
            target.next_action = "none"
        return


async def series_progress(db, intent, reasons, target):
    """Do not leave an old source review on screen while its controller retries."""
    if target.state != "wanted" or target.attempt_id:
        return
    parents = []
    for reason in reasons:
        if reason.kind == "series" and reason.active and reason.approval_status == "approved":
            try:
                parents.append(UUID(reason.reference))
            except (ValueError, TypeError):
                continue
    if not parents:
        return
    controllers = await db.scalars(
        select(Operation)
        .where(
            Operation.owner_id == intent.owner_id,
            Operation.kind == "series.acquire",
            Operation.payload["parent_id"].astext.in_([str(p) for p in parents]),
            Operation.status.in_(["queued", "running"]),
        )
        .order_by(Operation.created_at.desc(), Operation.id.desc())
    )
    for controller in controllers:
        if not controller.payload.get("enabled"):
            continue
        book = next(
            (
                b
                for b in controller.payload.get("books", {}).values()
                if b.get("request_id") == str(intent.id)
            ),
            None,
        )
        if not book:
            continue
        progress = book.get("progress", {}).get(target.slot, {})
        if progress.get("selection_id"):
            if book.get("next_at") and target.selection_status in {"held", "waiting"}:
                from app.domain.selection_feedback import no_match

                operation = await db.get(Operation, UUID(progress["selection_id"]))
                if operation and no_match(operation):
                    target.retry_at = datetime.fromisoformat(book["next_at"])
                    target.retry_reason = "queue"
                    target.selection_status, target.next_action = "waiting", "none"
                    target.message = queued_message(operation.message)
                    return
            continue
        if progress.get("search_id"):
            target.selection_status = "searching"
            target.retry_reason = target.retry_at = None
            target.message = "Searching sources for this format"
            await search_retry(db, target, progress["search_id"])
        elif progress.get("next_at"):
            target.retry_at = datetime.fromisoformat(progress["next_at"])
            target.retry_reason = progress.get("retry_reason") or "no_match"
            target.selection_status = "waiting"
            target.message = (
                "No suitable copy found yet. Bookadarr will keep looking automatically."
            )
        elif controller.status == "queued" or book.get("state") == "wanted":
            target.selection_status = "scheduled"
            if book.get("next_at"):
                target.retry_at = datetime.fromisoformat(book["next_at"])
                target.retry_reason = "queue"
            target.message = "Request started. Source search is queued."
        else:
            continue
        target.next_action = "none"
        return
