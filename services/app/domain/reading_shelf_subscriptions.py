"""Observe Hardcover status shelves and Open Library reading logs. Additive only."""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from app.adapters.catalog_providers import Hardcover, OpenLibrary
from app.adapters.contracts import AdapterError, FailureKind
from app.adapters.reading_shelves import MAX_BOOKS, PAGE_SIZE
from app.config import get_settings
from app.db.models import CatalogAccount
from app.db.session import session_factory
from app.domain.catalog_network import CatalogGateway
from app.domain.list_subscriptions import apply_records, context, next_due
from app.jobs.retry import ShelfRetry
from app.security import decrypt_secrets


def fresh(page, seen):
    new = [r for r in page if r["external_id"] not in seen]
    seen.update(r["external_id"] for r in new)
    return new


async def read_all(provider, config, owner_id, generation, token):
    """Read a whole shelf in one bounded pass."""
    records, seen = [], set()
    async with asyncio.timeout(240):
        if provider == "hardcover_shelf":
            async with CatalogGateway(
                "hardcover", f"{owner_id}:{generation}", token, cache=False
            ) as gateway:
                adapter, cursor = Hardcover(gateway.request), 0
                while len(records) < MAX_BOOKS:
                    page, cursor = await adapter.shelf_page(config["status_id"], cursor)
                    if not page:
                        break
                    records += fresh(page, seen)
            return records
        async with CatalogGateway("openlibrary", "public", None, cache=False) as gateway:
            adapter, number = OpenLibrary(gateway.request), 1
            while len(records) < MAX_BOOKS:
                page, total = await adapter.reading_page(
                    config["username"], config["shelf"], number
                )
                records += fresh(page, seen)
                if len(page) < PAGE_SIZE or number * PAGE_SIZE >= total:
                    break
                number += 1
    return records


async def run(operation_id):
    if get_settings().recovery_mode:
        raise ShelfRetry(60)
    token = uuid4()
    async with session_factory()() as db, db.begin():
        ctx = await context(db, operation_id)
        if not ctx:
            return
        operation, row, owner = ctx
        if operation.status in {"completed", "failed"}:
            return
        now = datetime.now(UTC)
        if operation.created_at < now - timedelta(days=7):
            operation.status, row.state = "failed", "failed"
            row.message = operation.message = "This check expired; it will run again shortly"
            row.next_sync_at = next_due(row, now, failed=True)
            row.run_token = None
            return
        if row.run_token and row.lease_until > now:
            raise ShelfRetry((row.lease_until - now).total_seconds() + 1)
        provider, config = row.provider, decrypt_secrets(row.encrypted_config)
        owner_id, secret, generation, problem = owner.id, None, None, None
        if provider == "hardcover_shelf":
            account = await db.get(CatalogAccount, owner.id)
            if not account or not account.enabled:
                problem = "Connect your Hardcover account to keep this shelf updated"
            else:
                secret = decrypt_secrets(account.encrypted_token)["token"]
                generation = account.generation
        if problem:
            operation.status, row.state, row.run_token = "failed", "failed", None
            row.message = operation.message = problem
            row.failures += 1
            row.next_sync_at = next_due(row, now, failed=True)
            return
        row.run_token, row.lease_until = token, now + timedelta(minutes=5)
        row.state, operation.status = "running", "running"
        row.message = operation.message = "Reading your shelf"
    try:
        records = await read_all(provider, config, owner_id, generation, secret)
    except (AdapterError, TimeoutError) as error:
        if isinstance(error, TimeoutError):
            error = AdapterError(FailureKind.TIMEOUT, "The shelf took too long to read")
        async with session_factory()() as db, db.begin():
            ctx = await context(db, operation_id)
            if not ctx or ctx[1].run_token != token:
                return
            operation, row, _ = ctx
            row.run_token, row.state = None, "failed"
            row.message = operation.message = str(error)
            operation.status = "failed"
            row.failures += 1
            row.next_sync_at = next_due(
                row, datetime.now(UTC), failed=True, retry_after=error.retry_after or 0
            )
        return
    async with session_factory()() as db, db.begin():
        ctx = await context(db, operation_id)
        if not ctx or ctx[1].run_token != token:
            return
        operation, row, owner = ctx
        added = await apply_records(db, row, owner, records)
        now = datetime.now(UTC)
        row.baseline_at = row.baseline_at or now
        row.last_success_at, row.next_sync_at = now, next_due(row, now)
        row.state, row.failures, row.run_token = "idle", 0, None
        row.message = operation.message = f"{len(records)} books on this shelf; {added} new"
        operation.status = "completed"
