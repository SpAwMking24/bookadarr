"""One-click acquisition using frozen reader preferences and the existing selector."""

from copy import deepcopy
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import Integer, String, and_, cast, exists, func, or_, select, text
from sqlalchemy.orm import aliased

from app.adapters.source_releases import SOURCE_NAMES
from app.config import get_settings
from app.db.models import (
    AcquisitionIntent,
    AcquisitionReason,
    AcquisitionReservation,
    AcquisitionSelection,
    AcquisitionTarget,
    ListAcquisitionBook,
    ListAcquisitionPolicy,
    MonitoredRelease,
    Operation,
    SourceConnection,
    SourceResult,
    User,
)
from app.db.session import session_factory
from app.domain import (
    acquisition,
    automatic_routes,
    automatic_selection,
    book_sources,
    source_strategy,
)
from app.domain.downloader_defaults import protocol_default
from app.domain.downloaders import transfer_connection
from app.domain.operations import transaction_lock
from app.domain.release_dates import release_facts, search_allowed
from app.domain.release_monitor import sync_monitor
from app.domain.release_profiles import ProfileSnapshot
from app.domain.request_scope import SCOPE_FIELDS
from app.domain.selection_feedback import OLD_MISSES, no_match, queued_message
from app.domain.work_graph import canonical_work
from app.jobs.queue import enqueue

KIND = "acquisition.quick-add"
# Raise when release matching improves, so stalled requests are tried again once.
MATCH_RULES = 8
WINDOW = timedelta(hours=1)
RETRY_DELAYS = (
    timedelta(minutes=15),
    timedelta(hours=2),
    timedelta(hours=24),
)
RETRY_LIMIT = 30
RETRIES_PER_RUN = 3


def search_miss(progress):
    return progress.get("no_match") or any(
        prefix in (progress.get("message") or "") for prefix in OLD_MISSES
    )


def _idle_outcome(targets, pending, held):
    """A wanted request is not already available. Only a satisfied request is."""
    if pending:
        return "queued", "Searching for your preferred releases"
    if held or any(target.state == "wanted" for target in targets):
        message = "; ".join(target.message for target in held if target.message)
        return "held", message or "This request is still open, so no download was started"
    return "completed", "Already available; no duplicate download started"


async def _search_targets(db, targets):
    pending = []
    held = [target for target in targets if target.state not in {"wanted", "satisfied"}]
    for target in targets:
        reservation = (
            await db.get(AcquisitionReservation, target.reservation_id)
            if target.reservation_id
            else None
        )
        if target.state == "wanted" and reservation and reservation.state == "planned":
            pending.append(target)
    return pending, held


async def begin(db, user, work_id, options, key, *, dispatch=False):
    if get_settings().recovery_mode:
        raise HTTPException(409, "Quick add is paused for recovery")
    from app.domain.permissions import (
        MANAGE_REQUESTS,
        approval_dispatch,
        auto_approves,
        download_authorization,
        has,
    )

    if dispatch:
        if not (has(user, MANAGE_REQUESTS) and auto_approves(user, options)):
            raise HTTPException(403, "You cannot download this request")
    elif not auto_approves(user, options):
        raise HTTPException(403, "This account can request books, but a download needs approval")
    token = approval_dispatch.set(dispatch)
    grant = download_authorization.set(options)
    try:
        return await _begin(db, user, work_id, options, key, dispatch=dispatch)
    finally:
        download_authorization.reset(grant)
        approval_dispatch.reset(token)


async def _begin(db, user, work_id, options, key, *, dispatch):
    automatic_routes.permitted(user)
    command = {"work_id": str(work_id), "specification": options.model_dump(mode="json")}
    await transaction_lock(db, f"operation:{user.id}:{key}")
    previous = await db.scalar(
        select(Operation).where(Operation.owner_id == user.id, Operation.idempotency_key == key)
    )
    if previous:
        if previous.kind != KIND or previous.payload["command"] != command:
            raise HTTPException(409, "This quick-add key was already used for another command")
        return previous
    intent, _ = await acquisition.submit(
        db, user, work_id, options, acquisition.RequestReason(), f"quick-request:{key}"
    )
    # submit holds the work lock, serializing repeated clicks even with different keys.
    active = await db.scalar(
        select(Operation)
        .where(
            Operation.owner_id == user.id,
            Operation.kind == KIND,
            Operation.payload["intent_id"].astext == str(intent.id),
            Operation.status.in_(["queued", "running"]),
        )
        .limit(1)
    )
    if active:
        return active
    await acquisition.evaluate(db, user, intent)
    await db.flush()
    targets = list(
        await db.scalars(
            select(AcquisitionTarget)
            .where(AcquisitionTarget.intent_id == intent.id)
            .order_by(AcquisitionTarget.slot)
        )
    )
    pending, held = await _search_targets(db, targets)
    payload = {
        "command": command,
        "intent_id": str(intent.id),
        "slots": {},
        "expires_at": (datetime.now(UTC) + WINDOW).isoformat(),
        "match_rules": MATCH_RULES,
        **({"approval_dispatch": True} if dispatch else {}),
    }
    status, message = _idle_outcome(targets, pending, held)
    operation = Operation(
        owner_id=user.id,
        kind=KIND,
        idempotency_key=key,
        status=status,
        payload=deepcopy(payload),
        message=message,
    )
    db.add(operation)
    await db.flush()
    if pending:
        work = await canonical_work(db, intent.work_id)
        day, _, coming = release_facts(work.metadata_fields)
        if not search_allowed(day, datetime.now(UTC).date(), coming_soon=coming):
            operation.status = "held"
            operation.message = (
                f"Waiting until {day.isoformat()}; source search starts on release day"
                if day
                else "Waiting for a release date; source search starts once the day is known"
            )
            payload["waiting_for_release"] = day.isoformat() if day else None
            operation.payload = deepcopy(payload)
            if not options.upgrade_from:
                await sync_monitor(db, user, work, operation, command["specification"])
            return operation
        await start_search(db, user, operation, intent, pending, held, payload)
        if not options.upgrade_from:
            await sync_monitor(db, user, work, operation, command["specification"])
        return operation
    work = await canonical_work(db, intent.work_id)
    if not options.upgrade_from and await db.scalar(
        select(MonitoredRelease).where(
            MonitoredRelease.owner_id == user.id, MonitoredRelease.work_id == work.id
        )
    ):
        await sync_monitor(db, user, work, operation, command["specification"])
    return operation


async def start_search(db, user, operation, intent, pending, held, payload, *, search=None):
    spec = acquisition.RequestSpec.model_validate(intent.specification)
    profile = ProfileSnapshot.model_validate(intent.release_policy)
    # A copy already in the library needs no download route.
    route_spec = spec
    if spec.mode == "both" and len(pending) == 1:
        route_spec = spec.model_copy(update={"mode": pending[0].slot})
    routes, _ = await automatic_routes.inherit(
        db, user, route_spec, profile, automatic_routes.AutomaticRoutes()
    )
    await automatic_routes.resolve(
        db, user, route_spec, routes.downloader_id, routes.downloader_generation, routes.routes
    )
    connected = {
        row.key
        for row in await db.scalars(
            select(SourceConnection).where(SourceConnection.enabled.is_(True))
        )
        if row.key in SOURCE_NAMES
    }
    medium = route_spec.mode if route_spec.mode in {"audio", "ebook"} else "all"
    order = source_strategy.search_order(profile.preferences.source_order, connected, medium)
    if payload.get("partial_until"):
        allowed = set(payload["available_sources"])
        order = [key for key in order if key in allowed]
        if not order:
            raise HTTPException(409, "No search source is ready yet")
    plan = {
        "strategy": profile.preferences.source_strategy,
        "fallback": profile.preferences.source_fallback,
        "order": order,
        "index": 0,
        "tried": [],
    }
    if search:
        # Results the reader is already looking at cover every connected source.
        plan.update(strategy="rank_all", order=[])
    only = [order[0]] if plan["strategy"] == "priority" and order else None
    if payload.get("partial_until") and only is None:
        only = order
    payload["routes"] = routes.model_dump(mode="json")
    payload["source_plan"] = plan
    operation.message = "Searching"
    search = search or await book_sources.start(
        db,
        user,
        intent.work_id,
        book_sources.SearchInput(request_id=intent.id, medium=medium),
        f"quick-search:{operation.id}:{order[0] if only else 'all'}",
        only_sources=only,
    )
    payload["search_id"] = str(search.id)
    payload["slots"] = {
        **{target.slot: {} for target in pending},
        **{
            target.slot: {"done": True, "failed": True, "message": target.message}
            for target in held
        },
    }
    operation.payload = deepcopy(payload)
    operation.job_id = await enqueue(db, KIND, operation_id=str(operation.id))
    return operation


async def resume_search(db, user, operation):
    """Start the search that was parked until the release day, on the same request."""
    from app.domain.permissions import approval_dispatch, download_authorization

    payload = deepcopy(operation.payload)
    if "waiting_for_release" not in payload or operation.status not in {"held", "queued"}:
        return operation
    try:
        intent_id = UUID(payload["intent_id"])
    except (KeyError, TypeError, ValueError) as error:
        raise HTTPException(409, "The parked request is no longer available") from error
    intent = await db.get(AcquisitionIntent, intent_id)
    if intent is None:
        raise HTTPException(409, "The parked request is no longer available")
    targets = list(
        await db.scalars(
            select(AcquisitionTarget)
            .where(AcquisitionTarget.intent_id == intent.id)
            .order_by(AcquisitionTarget.slot)
        )
    )
    pending, held = await _search_targets(db, targets)
    payload.pop("waiting_for_release", None)
    # The parked request was created before release day. The quick-add window starts now.
    payload["expires_at"] = (datetime.now(UTC) + WINDOW).isoformat()
    grant_spec = acquisition.RequestOptions.model_validate(payload["command"]["specification"])
    token = approval_dispatch.set(bool(payload.get("approval_dispatch")))
    grant = download_authorization.set(grant_spec)
    try:
        if pending:
            await start_search(db, user, operation, intent, pending, held, payload)
            operation.status = "queued"
        else:
            operation.status, operation.message = _idle_outcome(targets, pending, held)
            operation.payload = payload
        work = await canonical_work(db, intent.work_id)
        await sync_monitor(db, user, work, operation, payload["command"]["specification"])
    finally:
        download_authorization.reset(grant)
        approval_dispatch.reset(token)
    return operation


async def run(identifier):
    if get_settings().recovery_mode:
        return
    async with session_factory()() as db, db.begin():
        operation = await db.get(Operation, identifier, with_for_update=True)
        if (
            not operation
            or operation.kind != KIND
            or operation.status not in {"queued", "running"}
            or operation.payload.get("recovery_retirement")
        ):
            return
        payload = deepcopy(operation.payload)
        from app.domain.permissions import approval_dispatch, download_authorization

        grant_spec = acquisition.RequestOptions.model_validate(payload["command"]["specification"])
        token = approval_dispatch.set(bool(payload.get("approval_dispatch")))
        grant = download_authorization.set(grant_spec)
        try:
            user = await db.get(User, operation.owner_id)
            automatic_routes.permitted(user)
            if datetime.fromisoformat(payload["expires_at"]) <= datetime.now(UTC):
                raise HTTPException(409, "Quick add timed out; check Downloads before retrying")
            search_id = UUID(payload["search_id"])
            # Match the order used by result adoption and list controllers.
            intent = await db.get(AcquisitionIntent, UUID(payload["intent_id"]))
            await acquisition.acquisition_lock(db, intent.work_id)
            # Source workers update the same search while it is running.
            await transaction_lock(db, f"source-search:{search_id}")
            search, changed = await book_sources.refresh_search(db, search_id, user.id)
            if changed:
                raise HTTPException(409, "Book details changed; search sources again")
            early = search.status != "completed"
            ready = await _early_pick(db, user, payload, search) if early else set()
            if not early or ready:
                spec = acquisition.RequestSpec.model_validate(intent.specification)
                routes = automatic_routes.AutomaticRoutes.model_validate(payload["routes"])
                for slot, progress in payload["slots"].items():
                    if progress.get("done"):
                        continue
                    if early and slot not in ready:
                        continue
                    try:
                        async with db.begin_nested():
                            if progress.get("operation_id"):
                                child = await db.get(Operation, UUID(progress["operation_id"]))
                                await automatic_selection.repair(db, child)
                            else:
                                # Either requests use the preferred medium first, as configured.
                                medium = spec.preferred_medium if slot == "either" else slot
                                plan = payload.get("source_plan") or {}
                                source_key = "all"
                                if plan.get("strategy") == "priority" and plan.get("order"):
                                    source_key = plan["order"][plan.get("index", 0)]
                                child = await automatic_selection.begin(
                                    db,
                                    user,
                                    automatic_selection.AutomaticSelectionInput(
                                        intent_id=intent.id,
                                        slot=slot,
                                        search_id=search.id,
                                        **automatic_routes.selection_clients(routes, medium),
                                        download_when_ready=True,
                                    ),
                                    f"quick-select:{operation.id}:{slot}:{source_key}"
                                    + (":early" if early else ""),
                                    replace_active=False,
                                )
                                if early:
                                    progress["early"] = True
                            progress["operation_id"] = str(child.id)
                            progress["message"] = child.message
                            if (
                                progress.get("early")
                                and child.status in automatic_selection.TERMINAL
                                and child.status != "completed"
                            ):
                                # The early match fell through; let the other sources answer.
                                progress.pop("operation_id")
                                progress.pop("early")
                                progress["message"] = "Searching"
                                progress["wait_for_completion"] = True
                            elif child.status in automatic_selection.TERMINAL:
                                plan = payload.setdefault(
                                    "source_plan",
                                    {
                                        "strategy": "rank_all",
                                        "fallback": False,
                                        "order": [],
                                        "index": 0,
                                        "tried": [],
                                    },
                                )
                                found = child.status == "completed"
                                decision = source_strategy.outcome(
                                    plan.get("strategy", "rank_all"),
                                    bool(plan.get("fallback")),
                                    int(plan.get("index") or 0),
                                    len(plan.get("order") or []),
                                    found=found,
                                )
                                if decision == "next":
                                    progress["wants_next"] = True
                                    progress["message"] = child.message
                                else:
                                    progress.pop("wants_next", None)
                                    progress["done"] = True
                                    progress["failed"] = not found
                                    if not found:
                                        tried = list(plan.get("tried") or [])
                                        order = plan.get("order") or []
                                        index = int(plan.get("index") or 0)
                                        if order and index < len(order):
                                            current = order[index]
                                            tried.append(
                                                {
                                                    "name": SOURCE_NAMES.get(current, current),
                                                    "message": child.message,
                                                }
                                            )
                                        progress["message"] = source_strategy.review_message(
                                            tried, None if tried else child.message
                                        )
                                        if no_match(child):
                                            progress["no_match"] = True
                                            progress["message"] = queued_message(child.message)
                    except automatic_selection.AlreadyAvailable:
                        progress.update(done=True, message="Already in your library")
                    except HTTPException as error:
                        progress.update(done=True, failed=True, message=str(error.detail))
                if source_strategy.ready_for_next_source(payload["slots"]):
                    plan = payload.setdefault(
                        "source_plan",
                        {
                            "strategy": "rank_all",
                            "fallback": False,
                            "order": [],
                            "index": 0,
                            "tried": [],
                        },
                    )
                    order = plan.get("order") or []
                    index = int(plan.get("index") or 0)
                    current = order[index]
                    missed = next(
                        (
                            progress.get("message")
                            for progress in payload["slots"].values()
                            if not progress.get("done") and progress.get("wants_next")
                        ),
                        None,
                    )
                    plan["tried"].append(
                        {
                            "name": SOURCE_NAMES.get(current, current),
                            "message": missed,
                        }
                    )
                    plan["index"] = index + 1
                    nxt = order[plan["index"]]
                    remaining = [k for k, v in payload["slots"].items() if not v.get("done")]
                    medium = remaining[0] if len(remaining) == 1 else "all"
                    search = await book_sources.start(
                        db,
                        user,
                        intent.work_id,
                        book_sources.SearchInput(
                            request_id=intent.id,
                            medium=medium if medium in {"audio", "ebook"} else "all",
                        ),
                        f"quick-search:{operation.id}:{nxt}",
                        only_sources=[nxt],
                    )
                    payload["search_id"] = str(search.id)
                    for progress in payload["slots"].values():
                        if progress.get("done") or not progress.get("wants_next"):
                            continue
                        progress.pop("operation_id", None)
                        progress.pop("wants_next", None)
                        progress["message"] = "Searching"
                complete = all(p.get("done") for p in payload["slots"].values())
                operation.status = (
                    (
                        "held"
                        if any(p.get("failed") for p in payload["slots"].values())
                        else "completed"
                    )
                    if complete
                    else "running"
                )
                operation.message = " · ".join(
                    f"{'Audiobook' if slot == 'audio' else slot.capitalize()}: "
                    f"{p.get('message', 'Selecting release')}"
                    for slot, p in payload["slots"].items()
                )
            else:
                plan = payload.get("source_plan") or {}
                current = None
                if plan.get("strategy") == "priority" and plan.get("order"):
                    current = plan["order"][int(plan.get("index") or 0)]
                operation.status, operation.message = (
                    "running",
                    "Searching" if current else search.message,
                )
        except HTTPException as error:
            operation.status, operation.message = "held", str(error.detail)
        finally:
            download_authorization.reset(grant)
            approval_dispatch.reset(token)
        operation.payload = payload
        if operation.status in {"queued", "running"}:
            operation.job_id = await enqueue(
                db, KIND, schedule_in={"seconds": 15}, operation_id=str(identifier)
            )


async def _pending_slots(db, user, payload, search):
    """Automatic picker inputs for each format that still needs a release."""
    intent = await db.get(AcquisitionIntent, UUID(payload["intent_id"]))
    spec = acquisition.RequestSpec.model_validate(intent.specification)
    routes = automatic_routes.AutomaticRoutes.model_validate(payload["routes"])
    for slot, progress in payload["slots"].items():
        if progress.get("done") or progress.get("wait_for_completion"):
            continue
        medium = spec.preferred_medium if slot == "either" else slot
        yield automatic_selection.AutomaticSelectionInput(
            intent_id=intent.id,
            slot=slot,
            search_id=search.id,
            **automatic_routes.selection_clients(routes, medium),
            download_when_ready=True,
        )


async def _early_pick(db, user, payload, search):
    """One ready format need not wait for a different format or a slow source."""
    flagged = bool(search.payload.get("early_pick"))
    search.payload = {**search.payload, "early_pick": True}
    ready = set()
    async for body in _pending_slots(db, user, payload, search):
        progress = payload["slots"][body.slot]
        if progress.get("operation_id"):
            ready.add(body.slot)
            continue
        try:
            if await automatic_selection.has_match(db, user, body):
                ready.add(body.slot)
        except HTTPException:
            continue
    if not ready and not flagged:
        search.payload = {k: v for k, v in search.payload.items() if k != "early_pick"}
    return ready


def _latest_unfinished(*conditions):
    """Each request's newest attempt, when it stopped without a download."""
    newer = aliased(Operation)
    return (
        select(Operation)
        .where(
            Operation.kind == KIND,
            Operation.status.in_(["held", "failed"]),
            ~Operation.payload.has_key("waiting_for_release"),
            ~Operation.payload.has_key("recovery_retirement"),
            # Upgrades are searched on their own, slower schedule.
            ~Operation.payload["command"]["specification"].has_key("upgrade_from"),
            ~exists().where(
                newer.owner_id == Operation.owner_id,
                newer.kind == KIND,
                newer.payload["intent_id"].astext == Operation.payload["intent_id"].astext,
                newer.created_at > Operation.created_at,
            ),
            *conditions,
        )
        .order_by(Operation.updated_at)
    )


async def _retry(db, previous, key, *, search=None, resume=None, alternatives=None):
    """Try an unfinished request again, optionally with results that are already in."""
    from app.domain.permissions import approval_dispatch, download_authorization

    user = await db.get(User, previous.owner_id)
    intent = await db.get(AcquisitionIntent, UUID(previous.payload["intent_id"]))
    if not user or not user.active or user.role == "viewer" or not intent:
        return None
    if (
        resume
        and not ProfileSnapshot.model_validate(intent.release_policy).preferences.source_fallback
    ):
        return None
    await transaction_lock(db, f"operation:{user.id}:{key}")
    if await db.scalar(
        select(Operation.id).where(Operation.owner_id == user.id, Operation.idempotency_key == key)
    ):
        return None
    if not await db.scalar(
        select(AcquisitionReason.id)
        .where(AcquisitionReason.intent_id == intent.id, AcquisitionReason.active.is_(True))
        .limit(1)
    ):
        return None  # The reader withdrew this request.
    command = previous.payload["command"]
    options = acquisition.RequestOptions.model_validate(command["specification"])
    token = approval_dispatch.set(bool(previous.payload.get("approval_dispatch")))
    grant = download_authorization.set(options)
    try:
        automatic_routes.permitted(user)
        work = await acquisition.acquisition_lock(db, intent.work_id)
        if (
            await db.scalar(
                _latest_unfinished(Operation.id == previous.id).with_only_columns(Operation.id)
            )
            is None
        ):
            return None  # Another attempt started while this one waited for the lock.
        await acquisition.evaluate(db, user, intent)
        await db.flush()
        targets = list(
            await db.scalars(
                select(AcquisitionTarget)
                .where(AcquisitionTarget.intent_id == intent.id)
                .order_by(AcquisitionTarget.slot)
            )
        )
        pending, held = await _search_targets(db, targets)
        if not pending:
            return None
        payload = {
            "command": deepcopy(command),
            "intent_id": str(intent.id),
            "slots": {},
            "expires_at": (datetime.now(UTC) + WINDOW).isoformat(),
            "match_rules": MATCH_RULES,
            "retries": int(previous.payload.get("retries") or 0) + (0 if search or resume else 1),
            **({"approval_dispatch": True} if previous.payload.get("approval_dispatch") else {}),
        }
        if resume:
            payload.update(partial_until=resume.isoformat(), available_sources=alternatives)
        operation = Operation(
            owner_id=user.id,
            kind=KIND,
            idempotency_key=key,
            status="queued",
            payload=deepcopy(payload),
            message="Searching",
        )
        db.add(operation)
        await db.flush()
        await start_search(db, user, operation, intent, pending, held, payload, search=search)
        if search:
            matched = False
            search.payload = {**search.payload, "early_pick": True}
            async for body in _pending_slots(db, user, operation.payload, search):
                matched = matched or await automatic_selection.has_match(db, user, body)
            if not matched:
                raise HTTPException(409, "These results do not contain a clear match")
            search.payload = {k: v for k, v in search.payload.items() if k != "early_pick"}
        await sync_monitor(db, user, work, operation, command["specification"])
        return operation
    finally:
        download_authorization.reset(grant)
        approval_dispatch.reset(token)


async def reconsider_wanted():
    """Drain pre-update and interrupted result batches without new network searches."""
    if get_settings().recovery_mode:
        return
    async with session_factory()() as db:
        ids = list(
            await db.scalars(
                select(Operation.id)
                .where(
                    Operation.kind == "sources.search",
                    Operation.status.in_(["running", "completed"]),
                    Operation.payload["command"]["request_id"].astext.is_not(None),
                    ~Operation.payload.has_key("wanted_checked"),
                    exists().where(
                        SourceResult.operation_id == Operation.id,
                        SourceResult.expires_at > datetime.now(UTC),
                    ),
                )
                .order_by(Operation.created_at.desc(), Operation.id)
                .limit(20)
            )
        )
    for identifier in ids:
        await adopt_results(identifier)


async def _list_context(db, search, intent_id):
    """Take the list lock before the work and search locks, as the list worker does."""
    from app.domain import list_automation, list_policies
    from app.domain.list_requests import owner_context

    rows = await db.execute(
        select(ListAcquisitionPolicy, ListAcquisitionBook)
        .join(ListAcquisitionBook, ListAcquisitionBook.policy_id == ListAcquisitionPolicy.id)
        .where(
            ListAcquisitionPolicy.owner_id == search.owner_id,
            ListAcquisitionPolicy.active.is_(True),
            ListAcquisitionPolicy.configuration["mode"].astext == "automatic",
            ListAcquisitionBook.generation == ListAcquisitionPolicy.generation,
            ListAcquisitionBook.intent_id == intent_id,
            ListAcquisitionBook.state.not_in(["baseline", "removed"]),
        )
        .order_by(ListAcquisitionPolicy.id)
    )
    for policy, book in rows:
        if not policy.list_id or book.progress.get("series_request_id"):
            continue
        # A held book can have lost its search pointer. Recover only searches
        # belonging to this exact list activation or the reader's bound search.
        cycle = f"list-search:{book.id}:{policy.generation}:{book.progress.get('activation', 1)}:"
        if not search.payload.get("viewed") and not search.idempotency_key.startswith(cycle):
            continue
        if not await db.scalar(
            select(AcquisitionReason.id)
            .where(
                AcquisitionReason.intent_id == intent_id,
                AcquisitionReason.active.is_(True),
                AcquisitionReason.approval_status == "approved",
                AcquisitionReason.kind == "list",
                AcquisitionReason.reference == list_policies.reason_reference(policy),
            )
            .limit(1)
        ):
            continue
        _, user = await owner_context(db, search.owner_id, policy.list_id)
        authority = list_automation.proof(policy, book)
        await list_policies.require_authority(db, user.id, authority, intent_id=intent_id)
        config = policy.configuration
        if (
            await list_policies.configuration(
                db, user, policy.list_id, list_automation.configuration_input(config)
            )
            != config
        ):
            return None
        return policy, book, authority
    return None


async def _adopt_bound(db, search, intent_id, listing):
    """Only an approved, still wanted request can authorise unattended selection."""
    from app.domain.permissions import download_authorization, require_download_allowed

    intent = await db.get(AcquisitionIntent, intent_id)
    if not intent or intent.owner_id != search.owner_id:
        return
    work = await acquisition.acquisition_lock(db, intent.work_id)
    if str(work.id) != search.payload["work"]["id"]:
        return
    active = await db.scalar(
        select(Operation)
        .where(
            Operation.kind == KIND,
            Operation.owner_id == intent.owner_id,
            Operation.payload["intent_id"].astext == str(intent_id),
            Operation.status.in_(["queued", "running"]),
        )
        .limit(1)
    )
    if active and active.payload.get("search_id") == str(search.id):
        # Wake the existing controller, never create a second polling loop.
        await db.execute(
            text(
                "UPDATE book_queue.procrastinate_jobs SET scheduled_at=now() "
                "WHERE id=:job AND status='todo' AND scheduled_at > now()"
            ),
            {"job": active.job_id},
        )
        return
    if not listing and (
        not intent.release_policy
        or search.idempotency_key.startswith("list-search:")
        or not (search.payload.get("viewed") or search.idempotency_key.startswith("quick-search:"))
    ):
        return
    if not listing and not await db.scalar(
        select(AcquisitionReason.id)
        .where(
            AcquisitionReason.intent_id == intent.id,
            AcquisitionReason.active.is_(True),
            AcquisitionReason.approval_status == "approved",
            AcquisitionReason.kind == "manual",
        )
        .limit(1)
    ):
        return
    user = await db.get(User, intent.owner_id)
    if not user or not user.active or user.role == "viewer":
        return
    spec = acquisition.RequestSpec.model_validate(intent.specification)
    day, _, coming = release_facts(work.metadata_fields)
    if spec.upgrade_from or not search_allowed(day, datetime.now(UTC).date(), coming_soon=coming):
        return
    if listing:
        policy, book, authority = listing
        config = policy.configuration
        profile = ProfileSnapshot.model_validate(config["profile"])
        automatic_routes.permitted(user)
    else:
        await require_download_allowed(db, user, intent)
        profile = ProfileSnapshot.model_validate(intent.release_policy)
    # Destination and media scope come from the live reservation and approved
    # route. Never adopt a search that relaxed the other release preferences.
    observed = ProfileSnapshot.model_validate(search.payload["profile"])
    scope = set(SCOPE_FIELDS.values())
    if (observed.id, observed.generation) != (profile.id, profile.generation) or (
        observed.preferences.model_dump(exclude=scope)
        != profile.preferences.model_dump(exclude=scope)
    ):
        return
    grant = download_authorization.set(None if listing else spec)
    try:
        await acquisition.evaluate(db, user, intent)
        await db.flush()
        targets = list(
            await db.scalars(
                select(AcquisitionTarget).where(AcquisitionTarget.intent_id == intent_id)
            )
        )
        pending, _ = await _search_targets(db, targets)
        slots = [
            (
                t.slot,
                (await db.get(AcquisitionReservation, t.reservation_id)).requirements["medium"],
            )
            for t in pending
        ]
        for slot, medium in slots:
            if search.payload.get("medium", "all") not in ("all", medium):
                continue
            try:
                async with db.begin_nested():
                    route_spec = spec.model_copy(update={"mode": medium})
                    if listing:
                        routes = automatic_routes.AutomaticRoutes.model_validate(
                            {
                                k: config[k]
                                for k in automatic_routes.AutomaticRoutes.model_fields
                                if k in config
                            }
                        )
                    else:
                        routes, _ = await automatic_routes.inherit(
                            db, user, route_spec, profile, automatic_routes.AutomaticRoutes()
                        )
                        await automatic_routes.resolve(
                            db,
                            user,
                            route_spec,
                            routes.downloader_id,
                            routes.downloader_generation,
                            routes.routes,
                        )
                    body = automatic_selection.AutomaticSelectionInput(
                        intent_id=intent.id,
                        slot=slot,
                        search_id=search.id,
                        **automatic_routes.selection_clients(routes, medium),
                        download_when_ready=True,
                    )
                    search.payload = {**search.payload, "early_pick": True}
                    if not await automatic_selection.has_match(db, user, body):
                        raise HTTPException(409, "No eligible match yet")
                    child = await automatic_selection.begin(
                        db,
                        user,
                        body,
                        f"wanted:{intent_id}:{search.id}:{slot}",
                        list_authority=authority if listing else None,
                        replace_active=False,
                    )
                    if listing and child.status in {"queued", "running"}:
                        progress = deepcopy(book.progress)
                        state = progress.setdefault(slot, {})
                        state.pop("next_at", None)
                        state.setdefault("round", 1)
                        state.update(
                            search_id=str(search.id),
                            selection_id=str(child.id),
                            policy_revision=policy.revision,
                        )
                        book.progress = progress
                        book.state, book.message = "selecting", child.message
                        book.next_check_at = datetime.now(UTC)
            except HTTPException:
                await db.refresh(search)
                await db.refresh(intent)
                if listing:
                    await db.refresh(book)
                    await db.refresh(policy)
                continue
    finally:
        download_authorization.reset(grant)


async def adopt_results(search_id):
    """A search opened from the book page can finish a request that is still waiting."""
    if get_settings().recovery_mode:
        return
    async with session_factory()() as db, db.begin():
        initial = await db.get(Operation, search_id)
        if not initial or initial.kind != "sources.search" or initial.payload.get("wanted_checked"):
            return
        bound = initial.payload.get("command", {}).get("request_id")
        listing = None
        if bound:
            if not await db.scalar(
                select(SourceResult.id)
                .where(
                    SourceResult.operation_id == search_id,
                    SourceResult.owner_id == initial.owner_id,
                    SourceResult.expires_at > datetime.now(UTC),
                )
                .limit(1)
            ):
                return
            try:
                listing = await _list_context(db, initial, UUID(bound))
            except HTTPException:
                return
            intent = await db.get(AcquisitionIntent, UUID(bound))
            if intent and intent.owner_id == initial.owner_id:
                await acquisition.acquisition_lock(db, intent.work_id)
        await transaction_lock(db, f"source-search:{search_id}")
        search = await db.get(Operation, search_id, populate_existing=True)
        if not search or search.kind != "sources.search":
            return
        request_id = search.payload.get("command", {}).get("request_id")
        if request_id:
            if search.payload.get("wanted_checked") or search.status not in {
                "running",
                "completed",
            }:
                return
            try:
                async with db.begin_nested():
                    await _adopt_bound(db, search, UUID(request_id), listing)
            except HTTPException:
                await db.refresh(search)
            search.payload = {**search.payload, "wanted_checked": True}
            return
        if search.payload.get("viewed") is not True:
            return
        for previous in list(
            await db.scalars(
                _latest_unfinished(
                    Operation.owner_id == search.owner_id,
                    Operation.payload["command"]["work_id"].astext == search.payload["work"]["id"],
                )
            )
        ):
            try:
                async with db.begin_nested():
                    if await _retry(db, previous, f"quick-adopt:{search.id}", search=search):
                        return
            except HTTPException:
                await db.refresh(search)


def _unstarted_wanted(now):
    """Only an approved standalone request without a controller or selection."""
    intent = AcquisitionIntent.id
    token = cast(intent, String)
    other = aliased(AcquisitionTarget)
    # A reader may have saved the same format more than once with different
    # options. Don't compete with an existing search or bypass its backoff.
    same_queue = (
        select(Operation.id)
        .join(other, cast(other.intent_id, String) == Operation.payload["intent_id"].astext)
        .join(AcquisitionTarget, AcquisitionTarget.slot == other.slot)
        .where(
            AcquisitionTarget.intent_id == intent,
            AcquisitionTarget.state == "wanted",
            Operation.kind == KIND,
            Operation.owner_id == AcquisitionIntent.owner_id,
            Operation.payload["command"]["work_id"].astext
            == cast(AcquisitionIntent.work_id, String),
            other.state == "wanted",
            or_(
                Operation.status.in_(("queued", "running")),
                Operation.updated_at > now - RETRY_DELAYS[-1],
            ),
        )
        .correlate(AcquisitionIntent)
        .exists()
    )
    return select(intent).where(
        ~same_queue,
        AcquisitionIntent.release_policy["preferences"].astext.is_not(None),
        ~AcquisitionIntent.specification.has_key("upgrade_from"),
        exists().where(
            AcquisitionReason.intent_id == intent,
            AcquisitionReason.active.is_(True),
            AcquisitionReason.kind == "manual",
            AcquisitionReason.approval_status == "approved",
        ),
        ~exists().where(
            AcquisitionReason.intent_id == intent,
            AcquisitionReason.active.is_(True),
            AcquisitionReason.kind != "manual",
        ),
        exists().where(
            AcquisitionTarget.intent_id == intent,
            AcquisitionTarget.state == "wanted",
            ~AcquisitionTarget.quota_waiting,
            AcquisitionTarget.reservation_id == AcquisitionReservation.id,
            AcquisitionReservation.state == "planned",
        ),
        ~exists().where(
            AcquisitionTarget.intent_id == intent,
            AcquisitionTarget.state.not_in(("wanted", "satisfied")),
        ),
        ~exists().where(AcquisitionSelection.intent_id == intent),
        ~exists().where(
            Operation.owner_id == AcquisitionIntent.owner_id,
            or_(
                and_(Operation.kind == KIND, Operation.payload["intent_id"].astext == token),
                and_(
                    Operation.kind == automatic_selection.KIND,
                    Operation.payload["command"]["intent_id"].astext == token,
                ),
                and_(
                    Operation.kind == "sources.search",
                    Operation.payload["command"]["request_id"].astext == token,
                    or_(
                        Operation.status.in_(("queued", "running")),
                        Operation.payload["expires_at"].astext > now.isoformat(),
                    ),
                ),
            ),
        ),
    )


async def _start_wanted(db, identifier, now):
    from app.domain.permissions import download_authorization, require_download_allowed

    intent = await db.get(AcquisitionIntent, identifier)
    work = await acquisition.acquisition_lock(db, intent.work_id)
    if not await db.scalar(_unstarted_wanted(now).where(AcquisitionIntent.id == identifier)):
        return False
    user = await db.get(User, intent.owner_id)
    day, _, coming = release_facts(work.metadata_fields)
    if (
        not user
        or not user.active
        or user.role == "viewer"
        or not search_allowed(day, now.date(), coming_soon=coming)
    ):
        return False
    await require_download_allowed(db, user, intent)
    spec = acquisition.RequestSpec.model_validate(intent.specification)
    grant = download_authorization.set(spec)
    try:
        await acquisition.evaluate(db, user, intent)
        await db.flush()
        if not await db.scalar(_unstarted_wanted(now).where(AcquisitionIntent.id == identifier)):
            return False
        targets = await db.scalars(
            select(AcquisitionTarget).where(AcquisitionTarget.intent_id == identifier)
        )
        pending, held = await _search_targets(db, list(targets))
        if not pending or held:
            return False
        payload = {
            "command": {"work_id": str(work.id), "specification": intent.specification},
            "intent_id": str(identifier),
            "slots": {},
            "match_rules": MATCH_RULES,
            "expires_at": (now + WINDOW).isoformat(),
        }
        op = Operation(
            owner_id=user.id,
            kind=KIND,
            status="queued",
            payload=deepcopy(payload),
            idempotency_key=f"wanted-search:{identifier}",
        )
        db.add(op)
        await db.flush()
        await start_search(db, user, op, intent, pending, held, payload)
        return True
    finally:
        download_authorization.reset(grant)


async def schedule_retries():
    """Search again for requests that found nothing, backing off to once a day."""
    from app.domain.prowlarr_network import background_pause

    if get_settings().recovery_mode:
        return
    from app.domain import search_pressure

    limit = search_pressure.block_size(RETRIES_PER_RUN, await search_pressure.factor())
    resume = await background_pause()
    async with session_factory()() as db, db.begin():
        now = datetime.now(UTC)
        alternatives = await book_sources.available_alternatives(db, now) if resume else None
        if resume and not alternatives:
            return
        started = 0
        # Filter before LIMIT so old exhausted or withdrawn requests cannot
        # permanently hide the rest of the queue.
        count = func.coalesce(Operation.payload["retries"].astext.cast(Integer), 0)
        eligible = or_(
            and_(count == 0, Operation.updated_at <= now - RETRY_DELAYS[0]),
            and_(count == 1, Operation.updated_at <= now - RETRY_DELAYS[1]),
            Operation.updated_at <= now - RETRY_DELAYS[2],
        )
        partial_due = Operation.payload["partial_until"].astext <= now.isoformat()
        slots = Operation.payload["slots"]
        missed = or_(
            *(slots[slot]["no_match"].astext == "true" for slot in ("audio", "ebook", "either")),
            *(slots.astext.contains(prefix) for prefix in OLD_MISSES),
        )
        for previous in list(
            await db.scalars(
                _latest_unfinished(
                    exists().where(
                        AcquisitionReason.intent_id
                        == Operation.payload["intent_id"].astext.cast(
                            AcquisitionReason.intent_id.type
                        ),
                        AcquisitionReason.active.is_(True),
                    ),
                    or_(
                        partial_due if not resume else False,
                        and_(
                            ~Operation.payload.has_key("partial_until"),
                            or_(
                                and_(or_(count < RETRY_LIMIT, missed), eligible),
                                Operation.payload["match_rules"].astext.is_distinct_from(
                                    str(MATCH_RULES)
                                ),
                            ),
                        ),
                    ),
                ).limit(200)
            )
        ):
            retries = int(previous.payload.get("retries") or 0)
            partial = previous.payload.get("partial_until")
            if partial and (resume or datetime.fromisoformat(partial) > now):
                continue
            improved = previous.payload.get("match_rules") != MATCH_RULES
            if (
                retries >= RETRY_LIMIT
                and not improved
                and not partial
                and not any(search_miss(p) for p in previous.payload.get("slots", {}).values())
            ):
                continue
            if (
                not improved
                and not partial
                and previous.updated_at > now - RETRY_DELAYS[min(retries, len(RETRY_DELAYS) - 1)]
            ):
                continue
            try:
                async with db.begin_nested():
                    started += bool(
                        await _retry(
                            db,
                            previous,
                            f"quick-retry:{previous.id}",
                            resume=resume,
                            alternatives=alternatives,
                        )
                    )
            except HTTPException:
                # Settings need attention first. Look again after the usual delay.
                previous.payload = {**previous.payload, "match_rules": MATCH_RULES}
                previous.payload.pop("partial_until", None)
                previous.updated_at = now
            if started >= limit:
                return
        if resume or not get_settings().download_dispatch_enabled or started >= limit:
            return
        # Share the retry budget. Rotate candidates so an unavailable route
        # or an unreleased book cannot monopolise the front of the queue.
        candidates = _unstarted_wanted(now).order_by(func.random()).limit(10).subquery()
        newest = (
            select(AcquisitionIntent.id)
            .join(candidates, candidates.c.id == AcquisitionIntent.id)
            .order_by(AcquisitionIntent.created_at.desc())
        )
        for identifier in list(await db.scalars(newest)):
            try:
                async with db.begin_nested():
                    started += bool(await _start_wanted(db, identifier, now))
            except (HTTPException, ValueError):
                continue
            if started >= limit:
                break


async def repair(db, operation):
    if operation.status not in {"queued", "running"}:
        return
    state = await db.scalar(
        text("SELECT status::text FROM book_queue.procrastinate_jobs WHERE id=:id"),
        {"id": operation.job_id},
    )
    if state not in {"todo", "doing"}:
        operation.status = "held"
        operation.message = "Quick add stopped. Check Downloads before retrying."


async def selected_release(db, user, search_id, result_id, key, *, use_wedge=False):
    """Download only the clicked result using the reader's configured route."""
    from app.adapters.source_releases import release_value
    from app.db.models import SourceResult
    from app.domain.permissions import auto_approves, download_authorization

    await transaction_lock(db, f"selected-release:{user.id}:{key}")
    previous = await db.scalar(
        select(Operation).where(Operation.owner_id == user.id, Operation.idempotency_key == key)
    )
    if previous:
        command = previous.payload.get("command", {})
        if (
            previous.kind != automatic_selection.KIND
            or command.get("search_id") != str(search_id)
            or command.get("result_id") != str(result_id)
            or bool(command.get("use_wedge")) != bool(use_wedge)
        ):
            raise HTTPException(409, "This download key was already used for another release")
        return previous
    search, changed = await book_sources.checked(db, search_id, user.id)
    row = await db.get(SourceResult, result_id)
    if not row or row.owner_id != user.id or row.operation_id != search_id:
        raise HTTPException(404, "Source release not found")
    if changed:
        raise HTTPException(409, "Book details changed; refresh sources")
    release = release_value(row.source_key, row.release_snapshot)
    if release.medium not in {"ebook", "audio"}:
        raise HTTPException(409, "The release medium is unknown; inspect this release first")
    granted = acquisition.RequestOptions(mode=release.medium)
    if not auto_approves(user, granted):
        raise HTTPException(403, "This account can request books, but a download needs approval")
    grant = download_authorization.set(granted)
    try:
        return await _selected_release(
            db, user, search, search_id, result_id, key, release, use_wedge=use_wedge
        )
    finally:
        download_authorization.reset(grant)


async def _selected_release(
    db, user, search, search_id, result_id, key, release, *, use_wedge=False
):
    automatic_routes.permitted(user)
    bound = search.payload.get("command", {}).get("request_id")
    if bound:
        intent = await db.get(AcquisitionIntent, UUID(bound))
        if not intent or intent.owner_id != user.id:
            raise HTTPException(404, "Request not found")
    else:
        intent, _ = await acquisition.submit(
            db,
            user,
            UUID(search.payload["work"]["id"]),
            acquisition.RequestOptions(mode=release.medium),
            acquisition.RequestReason(),
            f"release-request:{key}",
        )
    spec = acquisition.RequestSpec.model_validate(intent.specification)
    slot = "either" if spec.mode == "either" else release.medium
    if spec.mode not in {"both", "either", release.medium}:
        raise HTTPException(409, "This release does not match the request's medium")
    route_spec = spec.model_copy(update={"mode": release.medium})
    profile = ProfileSnapshot.model_validate(intent.release_policy)
    protocol = automatic_selection.wanted_protocol(release.protocol)
    client_id = await protocol_default(db, profile.preferences, protocol)
    if not client_id:
        label = {"torrent": "torrent", "nzb": "Usenet", "soulseek": "file sharing"}[protocol]
        raise HTTPException(
            422, f"Configure a default {label} client in Settings → Download clients."
        )
    downloader = await transfer_connection(db, client_id)
    routes, _ = await automatic_routes.inherit(
        db,
        user,
        route_spec,
        profile,
        automatic_routes.AutomaticRoutes(
            downloader_id=downloader.id, downloader_generation=downloader.credential_generation
        ),
        include_fallback=False,
    )
    await automatic_routes.resolve(
        db, user, route_spec, routes.downloader_id, routes.downloader_generation, routes.routes
    )
    return await automatic_selection.begin(
        db,
        user,
        automatic_selection.AutomaticSelectionInput(
            intent_id=intent.id,
            slot=slot,
            search_id=search_id,
            result_id=result_id,
            download_when_ready=True,
            use_wedge=use_wedge,
            chosen_by_user=True,
            **automatic_routes.selection_clients(routes, release.medium),
        ),
        key,
    )
