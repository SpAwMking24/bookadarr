"""Restart one frozen import that stopped, without changing where it publishes."""

from fastapi import HTTPException
from sqlalchemy import text

from app.db.models import ImportDestination, Operation
from app.importing.destinations import destination_configuration
from app.jobs.queue import enqueue


def retryable(entry):
    return (
        entry.state in {"held", "awaiting-library"} and entry.reserved and bool(entry.specification)
    )


def _without_generation(value):
    return {
        **value,
        "backend": {key: item for key, item in value["backend"].items() if key != "generation"},
    }


async def requeue(db, entry):
    """Caller holds the entry row. Returns False when a live job already owns it."""
    from app.domain.recovery_approvals import require_current

    operation = await db.get(Operation, entry.operation_id)
    await require_current(db, "operation", operation.id)
    # Never restart a live job solely because its observation is delayed.
    status = await db.scalar(
        text("SELECT status::text FROM book_queue.procrastinate_jobs WHERE id=:id"),
        {"id": operation.job_id},
    )
    if status in {"todo", "doing"}:
        return False
    destination = await db.get(ImportDestination, entry.destination_id)
    current = await destination_configuration(db, destination)
    # A retry may use a rotated token for the same server/library/paths.
    if _without_generation(entry.configuration["destination"]) != _without_generation(current):
        raise HTTPException(
            409, "The frozen server, library or paths changed; resolve the mapping before retrying"
        )
    entry.configuration = {**entry.configuration, "destination": current}
    entry.state = "awaiting-library" if entry.published_at else "queued"
    entry.message = "Import retry requested"
    operation.status = "queued"
    operation.job_id = await enqueue(db, "organization.publish", operation_id=str(operation.id))
    return True
