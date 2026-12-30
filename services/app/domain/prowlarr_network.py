"""Credential-scoped Prowlarr budget and generation fences around read-only I/O."""

import asyncio
import math
import os
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from fastapi import HTTPException

from app.adapters.contracts import AdapterError, FailureKind
from app.adapters.prowlarr import ProwlarrClient
from app.db.models import SourceConnection
from app.db.session import session_factory
from app.domain.operations import transaction_lock
from app.domain.source_network import check_actor
from app.security import decrypt_secrets

# Minimum gap between any two Prowlarr requests (all workers share it). Override with
# BOOKADARR_PROWLARR_INTERVAL if your indexers are stricter or more generous.
REQUEST_INTERVAL = max(15.0, float(os.environ.get("BOOKADARR_PROWLARR_INTERVAL", "15")))
# A discovery failure is shared; targeted requests back off by indexer.
COOLDOWN_BASE = 300
COOLDOWN_MAX = 3600
# Background work stops opening searches once this many indexer queries went out within the
# hour. Searches a reader opens are never refused.
HOURLY_SEARCHES = max(1, int(os.environ.get("BOOKADARR_PROWLARR_HOURLY_SEARCHES", "25")))
INDEXER_CACHE_SECONDS = 300
_indexer_cache: dict[tuple[str, int, bool], tuple[float, list]] = {}


def cooldown_seconds(strikes):
    """Escalating rest period: 5, 10, 20 ... minutes, capped at one hour."""
    return min(COOLDOWN_BASE * 2 ** min(4, max(strikes - 1, 0)), COOLDOWN_MAX)


def budget_until(state, now):
    sent = recent_searches(state, now)
    if len(sent) >= HOURLY_SEARCHES:
        return datetime.fromtimestamp(sent[-HOURLY_SEARCHES] + 3600, UTC)
    return None


def check_window(row, indexer_id, now, background):
    state = row.automation_state or {}
    if background and (until := budget_until(state, now)):
        error = AdapterError(
            FailureKind.RATE_LIMIT,
            "Hourly search budget reached.",
            retry_after=math.ceil((until - now).total_seconds()),
        )
        error.resume_at = until
        raise error
    entry = state.get("indexer_rests", {}).get(str(indexer_id))
    if entry and (until := datetime.fromisoformat(entry["until"])) > now:
        error = AdapterError(
            FailureKind(entry["kind"]),
            "Search source resting.",
            retry_after=math.ceil((until - now).total_seconds()),
        )
        error.indexer_id, error.resume_at = indexer_id, until
        raise error


async def cooling_until():
    """When Prowlarr is resting after a rate limit, else None. Callers hold off new work."""
    async with session_factory()() as db:
        row = await db.get(SourceConnection, "prowlarr")
        until = row.blocked_until if row and row.enabled else None
        return until if until and until > datetime.now(UTC) else None


def recent_searches(state, now):
    """Times of the indexer queries sent within the last hour, oldest first."""
    cutoff = now.timestamp() - 3600
    return [sent for sent in (state or {}).get("searches", []) if sent > cutoff]


async def background_pause():
    """When background searching may continue, else None. Covers rests and the hourly budget."""
    until = await cooling_until()
    if until:
        return until
    async with session_factory()() as db:
        row = await db.get(SourceConnection, "prowlarr")
    if not row or not row.enabled:
        return None
    return budget_until(row.automation_state, datetime.now(UTC))


# Queue behind earlier requests for up to this long before reporting a cooldown.
# A short wait here turned ordinary bursts (one search per book) into errors.
QUEUE_WAIT = 20


def recovery_interval(row, now):
    """The shared lease paces all workers for the first five minutes after a rest."""
    if row.blocked_until and now < row.blocked_until + timedelta(minutes=5):
        return max(15, REQUEST_INTERVAL)
    return REQUEST_INTERVAL


async def prowlarr_call(user_id, operation, argument=None, **kwargs):
    """Queue behind another in-flight Prowlarr request instead of failing the search."""
    for attempt in range(10):
        try:
            return await _prowlarr_call_once(user_id, operation, argument, **kwargs)
        except AdapterError as error:
            busy = error.kind == FailureKind.RATE_LIMIT and "another request" in str(error)
            if not busy or attempt == 9:
                raise
            await asyncio.sleep(2 + attempt * 0.5)


async def _prowlarr_call_once(
    user_id,
    operation,
    argument=None,
    *,
    expected_generation=None,
    recovery_guard=None,
    background=False,
):
    token = uuid4()
    target = (
        argument.indexer_id
        if operation == "search"
        else int(argument[0].indexer_id)
        if operation == "resolve"
        else None
    )
    async with session_factory()() as db, db.begin():
        await check_actor(db, user_id, admin=operation == "test")
        await transaction_lock(db, "source:prowlarr")
        if recovery_guard is not None:
            await recovery_guard(db)
        row = await db.get(SourceConnection, "prowlarr")
        if not row or not row.enabled:
            raise HTTPException(409, "An administrator must connect and enable Prowlarr first")
        if expected_generation is not None and expected_generation != row.generation:
            raise HTTPException(409, "Prowlarr settings changed. Search again.")
        now = datetime.now(UTC)
        if target is not None:
            check_window(row, target, now, background and operation == "search")
        if row.lease_token and row.lease_until and row.lease_until > now:
            raise AdapterError(
                FailureKind.RATE_LIMIT, "Prowlarr is handling another request.", retry_after=2
            )
        due = max(now, row.next_request_at or now, row.blocked_until or now)
        wait = (due - now).total_seconds()
        if wait > QUEUE_WAIT:
            raise AdapterError(
                FailureKind.RATE_LIMIT, "Prowlarr is cooling down.", retry_after=math.ceil(wait)
            )
        # A dead read-only API-key request can be retried after lease expiry.
        row.lease_token, row.lease_until = token, now + timedelta(seconds=150)
        row.next_request_at = due + timedelta(seconds=recovery_interval(row, due))
        generation, endpoint = row.generation, row.base_url
        secrets = decrypt_secrets(row.encrypted_secrets)
        mam = await db.get(SourceConnection, "mam")
        native_mam = bool(mam and mam.enabled)
    client, failure, value = None, None, None
    contacted = None
    try:
        if wait:
            await asyncio.sleep(wait)
        async with ProwlarrClient(endpoint, secrets["api_key"]) as client:
            if operation in {"indexers", "search", "resolve"}:
                cache_key = (endpoint, generation, native_mam)
                cached = _indexer_cache.get(cache_key)
                if (
                    operation != "indexers"
                    and cached
                    and time.monotonic() - cached[0] < INDEXER_CACHE_SECONDS
                ):
                    indexers = cached[1]
                else:
                    indexers = await client.indexers()
                    if operation != "indexers" and REQUEST_INTERVAL:
                        await asyncio.sleep(REQUEST_INTERVAL)
                    _indexer_cache.clear()
                    _indexer_cache[cache_key] = (time.monotonic(), indexers)
                excluded = set(secrets.get("excluded_indexers", []))
                for indexer in indexers:
                    indexer.excluded = indexer.id in excluded or (native_mam and indexer.native_mam)
                if operation == "indexers":
                    value = indexers
                else:
                    indexer_id = (
                        argument.indexer_id
                        if operation == "search"
                        else int(argument[0].indexer_id)
                    )
                    indexer = next((item for item in indexers if item.id == indexer_id), None)
                    if (
                        not indexer
                        or not indexer.enabled
                        or not indexer.supports_search
                        or indexer.excluded
                    ):
                        raise AdapterError(
                            FailureKind.UNSUPPORTED,
                            "This indexer is disabled, excluded, or handled by native MAM.",
                        )
                    if (
                        operation == "search"
                        and argument.offset
                        and not indexer.supports_pagination
                    ):
                        raise AdapterError(
                            FailureKind.UNSUPPORTED, "This indexer does not support paging."
                        )
                    if not client.cooldown:
                        contacted = indexer_id
                    value = await getattr(client, operation)(argument)
            else:
                value = await client.test()
    except AdapterError as error:
        failure = error
    # Cancellation leaves a bounded lease. A late response cannot clear a newer lease.
    async with session_factory()() as db, db.begin():
        await transaction_lock(db, "source:prowlarr")
        row = await db.get(SourceConnection, "prowlarr")
        if not row or row.lease_token != token:
            raise HTTPException(409, "Prowlarr request expired. Retry with current settings.")
        row.lease_token, row.lease_until = None, None
        now = datetime.now(UTC)
        row.next_request_at = now + timedelta(seconds=recovery_interval(row, now))
        state = dict(row.automation_state or {})
        if operation == "search" and contacted is not None:
            now = datetime.now(UTC)
            state["searches"] = [*recent_searches(state, now), now.timestamp()][-500:]
        limited = bool(failure and failure.kind == FailureKind.RATE_LIMIT) or bool(
            client and client.cooldown
        )
        scoped = contacted is not None and (
            limited or (failure and failure.kind in {FailureKind.UNAVAILABLE, FailureKind.TIMEOUT})
        )
        rests = dict(state.get("indexer_rests", {}))
        if scoped:
            key = str(contacted)
            strikes = int(rests.get(key, {}).get("strikes", 0)) + 1
            rest = max(
                cooldown_seconds(strikes) if limited else 60,
                client.cooldown or 0,
                (failure.retry_after or 0) if failure else 0,
            )
            until = now + timedelta(seconds=rest)
            kind = failure.kind if failure else FailureKind.RATE_LIMIT
            rests[key] = {"strikes": strikes, "until": until.isoformat(), "kind": kind.value}
            state["indexer_rests"] = rests
            if failure:
                failure.indexer_id, failure.resume_at = contacted, until
        elif limited and not (failure and "another request" in str(failure)):
            strikes = int(state.get("rate_strikes", 0)) + 1
            state["rate_strikes"] = strikes
            rest = max(
                cooldown_seconds(strikes),
                (client.cooldown or 0) if client else 0,
                (failure.retry_after or 0) if failure else 0,
            )
            due = datetime.now(UTC) + timedelta(seconds=rest)
            row.blocked_until = max(row.blocked_until or due, due)
            row.automation_state = state
        elif not failure and contacted is not None:
            if rests.pop(str(contacted), None):
                state["indexer_rests"] = rests
            # A health check never reaches the indexers, so only a clean search clears strikes.
            if operation == "search":
                state["rate_strikes"] = 0
        row.automation_state = dict(state)
        changed = row.generation != generation or not row.enabled
        if not changed:
            row.last_checked_at = datetime.now(UTC)
            row.status = failure.kind.value if failure and not scoped else "connected"
            row.last_error = str(failure) if failure and not scoped else None
            if not failure:
                row.last_success_at = datetime.now(UTC)
    if changed:
        raise HTTPException(409, "Prowlarr settings changed during this request. Search again.")
    async with session_factory()() as db:
        await check_actor(db, user_id, admin=operation == "test")
    if failure:
        raise failure
    return value, generation
