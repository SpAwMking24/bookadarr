"""List orchestration queues the shared search/selection pipeline; it never submits torrents."""

from copy import deepcopy
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import exists, select, text
from sqlalchemy.orm import load_only

from app.config import get_settings
from app.db.models import (
    AcquisitionIntent,
    AcquisitionReason,
    AcquisitionReservation,
    AcquisitionSelection,
    AcquisitionTarget,
    DownloadRecovery,
    ListAcquisitionBook,
    ListAcquisitionPolicy,
    Operation,
)
from app.db.session import session_factory
from app.domain import (
    acquisition,
    automatic_selection,
    book_sources,
    list_monitoring,
    list_policies,
    source_queries,
)
from app.domain.acquisition import RequestReason, RequestSpec
from app.domain.list_requests import owner_context
from app.domain.selection_feedback import OLD_MISSES, no_match, queued_message
from app.domain.work_graph import acquisition_lock, canonical_work
from app.jobs.queue import enqueue

KIND = "lists.acquire"
BLOCK_SIZE = 4  # independent source jobs; reduce under pressure
REQUEST_BATCH = 20  # local request creation does not consume source search slots
MAX_TRIES = 3  # search rounds per book before the block moves on
# Rest before each retry (minutes), then before a finished pass starts again. Both are
# multiplied while Prowlarr or slskd are pushing back (see search_pressure).
RETRY_WAITS = (15, 60)
LOOP_PAUSE = timedelta(hours=6)
MAX_WAIT = timedelta(hours=48)


def next_tick(now):
    # Cron runs on minute boundaries. Carrying this worker's subsecond offset
    # forward would skip the next tick whenever that tick happens a little earlier.
    return (now + timedelta(minutes=1)).replace(second=0, microsecond=0)


def proof(policy, book):
    return {
        "policy_id": str(policy.id),
        "list_id": str(policy.list_id),
        "generation": policy.generation,
        "book_id": str(book.id),
    }


def configuration_input(config):
    routes = config.get("route_options", config)
    return list_policies.ListPolicyInput(
        mode=config["mode"],
        specification=config.get(
            "scope_options",
            {
                **config["specification"],
                "download_constraints": config.get("request_constraints"),
            },
        ),
        profile_id=config["profile"]["id"],
        profile_generation=config["profile"]["generation"],
        profile_effective_revision=config["profile"].get("base_effective_revision")
        or config["profile"].get("effective_revision"),
        preference_overrides=config.get(
            "preference_overrides", config["profile"].get("list_overrides") or {}
        ),
        downloader_id=routes["downloader_id"],
        downloader_generation=routes["downloader_generation"],
        routes=routes["routes"],
    )


def retry_at(round_number, now, *, soulseek=False):
    if round_number == 1:
        # Soulseek peers come and go, so a connected Soulseek is rechecked sooner.
        return now + timedelta(hours=2 if soulseek else 6)
    return now + timedelta(days=1 if round_number <= 8 else 7)


async def soulseek_active(db):
    """True while an enabled Soulseek connection can find releases."""
    if db is None:
        return False
    from app.domain.slskd_connection import integration

    client = await integration(db)
    return bool(client and client.enabled)


async def schedule(*, overdue_only=False):
    if get_settings().recovery_mode:
        return
    async with session_factory()() as db, db.begin():
        now = datetime.now(UTC)
        due = ListAcquisitionPolicy.next_check_at <= now
        if overdue_only:
            # Wake only policies with due work, never requeue a live job.
            due = (
                exists().where(
                    ListAcquisitionBook.policy_id == ListAcquisitionPolicy.id,
                    ListAcquisitionBook.generation == ListAcquisitionPolicy.generation,
                    ListAcquisitionBook.state.in_(["wanted", "selecting", "searching"]),
                    ListAcquisitionBook.next_check_at <= now,
                )
                & (ListAcquisitionPolicy.next_check_at.is_not(None))
                & (Operation.id.is_(None) | (Operation.created_at <= now - timedelta(seconds=14)))
            )
        policies = await db.execute(
            select(ListAcquisitionPolicy, Operation)
            .outerjoin(Operation, Operation.id == ListAcquisitionPolicy.operation_id)
            .options(
                load_only(
                    ListAcquisitionPolicy.id,
                    ListAcquisitionPolicy.owner_id,
                    ListAcquisitionPolicy.operation_id,
                    ListAcquisitionPolicy.next_check_at,
                    raiseload=True,
                ),
                load_only(Operation.id, Operation.status, raiseload=True),
            )
            .where(
                ListAcquisitionPolicy.active.is_(True),
                ListAcquisitionPolicy.list_id.is_not(None),
                ListAcquisitionPolicy.configuration["mode"].astext == "automatic",
                due,
                # Busy policies must not fill the batch ahead of eligible work.
                text(
                    "NOT EXISTS (SELECT 1 FROM book_queue.procrastinate_jobs j "
                    "WHERE j.id = operations.job_id AND j.status IN ('todo', 'doing') "
                    "AND operations.status IN ('queued', 'running'))"
                ),
            )
            .order_by(ListAcquisitionPolicy.next_check_at, ListAcquisitionPolicy.id)
            .limit(20)
            .with_for_update(skip_locked=True, of=ListAcquisitionPolicy)
        )
        pending = []
        for policy, previous in policies:
            if previous and previous.status in {"queued", "running"}:
                previous.status, previous.message = (
                    "failed",
                    "Scheduler recovered a stopped policy worker",
                )
            operation = Operation(
                owner_id=policy.owner_id,
                kind=KIND,
                idempotency_key=f"policy-tick:{policy.id}:{now.isoformat()}",
                payload={"policy_id": str(policy.id)},
                message="Checking monitored list books",
            )
            db.add(operation)
            pending.append((policy, operation))
        await db.flush()
        # enqueue() flushes its session; collect receipts before mutating rows so
        # those flushes stay empty and the final updates can be batched together.
        job_ids = [
            await enqueue(db, KIND, operation_id=str(operation.id)) for _, operation in pending
        ]
        for (policy, operation), job_id in zip(pending, job_ids, strict=True):
            operation.job_id = job_id
            policy.operation_id = operation.id
            policy.next_check_at = next_tick(now)


async def backoff_or_alternate(
    db, user, spec, book, target, progress, medium, now, *, capped=False
):
    progress.pop("refined", None)
    resume = progress.pop("partial_until", None)
    if resume:
        # A partial search isn't a miss. Give the skipped source its turn.
        next_at = max(now, datetime.fromisoformat(resume))
        progress.update(
            search_id=None, selection_id=None, next_at=next_at.isoformat(), retry_reason="partial"
        )
        return
    tried = set(progress.get("tried", [])) | {medium}
    if target.slot == "either" and len(tried) == 1:
        other = "audio" if medium == "ebook" else "ebook"
        intent = await db.get(AcquisitionIntent, book.intent_id)
        reservation = await acquisition.reserve(db, user, intent, spec, "either", only_medium=other)
        target.reservation_id = reservation.id
        await db.flush()
        await acquisition.release_unused(db, intent.work_id)
        progress.update(
            search_id=None, selection_id=None, tried=list(tried), next_at=now.isoformat()
        )
    elif capped:
        # Each book has its own rest period; other books cannot extend it.
        from app.domain import search_pressure

        pressure = await search_pressure.factor()
        tries = progress.get("tries", 0) + 1
        if tries >= MAX_TRIES:
            next_at = now + min(LOOP_PAUSE * pressure, MAX_WAIT)
            progress.update(tries=tries, exhausted=True)
        else:
            wait = timedelta(minutes=RETRY_WAITS[min(tries, len(RETRY_WAITS)) - 1])
            next_at = now + min(wait * pressure, MAX_WAIT)
            progress["tries"] = tries
        progress.update(search_id=None, selection_id=None, tried=[], next_at=next_at.isoformat())
    else:
        next_at = retry_at(progress.get("round", 1), now, soulseek=await soulseek_active(db))
        progress.update(search_id=None, selection_id=None, tried=[], next_at=next_at.isoformat())


def expired_search(progress, now):
    # Retain round so the next search gets a new key. Do not change the
    # reservation, other format, permissions or the list's rate limits.
    due = next_tick(now)
    for key in ("search_id", "selection_id", "refined", "partial_until"):
        progress.pop(key, None)
    progress.update(next_at=due.isoformat(), retry_reason="expired")
    return "wanted", "The results expired. Bookadarr will search again.", due


async def advance_target(db, user, policy, book, target, progress, now, *, series_authority=None):
    cycle = f"{book.id}:{policy.generation}:{book.progress.get('activation', 1)}:{target.slot}"
    authority = series_authority or proof(policy, book)
    authority_key = "series_authority" if series_authority else "list_authority"
    if series_authority:
        cycle = f"series:{policy.id}:{cycle}"
    if target.state == "satisfied":
        return "available", target.message, now + timedelta(hours=24)
    if target.quota_waiting:
        return "held", target.message, target.quota_retry_at or next_tick(now)
    if target.state != "wanted":
        return "held", target.message, None
    reservation = await db.get(AcquisitionReservation, target.reservation_id)
    config = policy.configuration
    spec = RequestSpec.model_validate(config["specification"])
    medium = reservation.requirements["medium"]
    if reservation.state in {"selected", "committed"}:
        # A pause may hold an unsubmitted attempt. Resume only that exact policy's
        # original authorized attempt, with its existing identity/capacity ledger.
        selected = await db.scalar(
            select(AcquisitionSelection).where(
                AcquisitionSelection.reservation_id == reservation.id,
                AcquisitionSelection.state == "committed",
            )
        )
        if selected:
            from app.domain.download_memberships import attempt_for

            attempt = await attempt_for(db, selected.id)
            if (
                attempt
                and attempt.state == "held"
                and not attempt.external_may_exist
                and (selected.frozen.get("automatic_selection") or {}).get(authority_key)
                == authority
                and (
                    progress.get("resume_attempt")
                    or policy.revision > progress.get("policy_revision", policy.revision)
                )
            ):
                attempt.state, attempt.message = (
                    "queued",
                    "Acquisition resumed; rechecking the existing download attempt",
                )
                attempt.next_check_at = now
                op = await db.get(Operation, attempt.operation_id)
                op.status, op.message = "queued", attempt.message
                op.job_id = await enqueue(db, "acquisition.download", attempt_id=str(attempt.id))
                progress["policy_revision"] = policy.revision
            elif attempt and attempt.state == "held":
                return "held", "This download needs attention in Activity", None
        progress.pop("resume_attempt", None)
        return (
            "pending",
            "A compatible acquisition is already in progress",
            next_tick(now),
        )
    if progress.get("retry_reason") == "rate_limit":
        # The live budget is authoritative; another source may now be ready.
        progress.pop("next_at", None)
    if progress.get("next_at") and datetime.fromisoformat(progress["next_at"]) > now:
        return (
            "wanted",
            "No suitable copy yet. Bookadarr will keep looking.",
            datetime.fromisoformat(progress["next_at"]),
        )
    if progress.get("selection_id"):
        operation = await db.get(Operation, UUID(progress["selection_id"]))
        await automatic_selection.repair(db, operation)
        if operation.status in {"queued", "running"}:
            return "selecting", operation.message, next_tick(now)
        if operation.status == "held" and operation.message == automatic_selection.EXPIRED_RESULTS:
            return expired_search(progress, now)
        if operation.status == "completed" and operation.payload.get("download_id"):
            return (
                "pending",
                "Download queued; awaiting library confirmation",
                next_tick(now),
            )
        if operation.payload.get("waiting_for_quota"):
            progress.update(search_id=None, selection_id=None, next_at=now.isoformat())
            return "wanted", "Quota available; a fresh search is scheduled", now
        if policy.revision > progress.get("policy_revision", policy.revision):
            progress.update(search_id=None, selection_id=None, next_at=now.isoformat())
            progress["policy_revision"] = policy.revision
            return "wanted", "List resumed; a fresh search is scheduled", now
        # A noisy or incomplete first search is not evidence that the book is
        # unavailable. Make one fresh, author-qualified pass before long backoff.
        # Accepted pack children remain pinned to their original torrent.
        if (
            operation.status == "held"
            and not progress.get("refined")
            and not progress.get("partial_until")
            and not (series_authority or {}).get("pack_origin")
            and operation.payload.get("decisions")
        ):
            progress.update(refined=True, search_id=None, selection_id=None)
            progress.pop("next_at", None)
        else:
            await backoff_or_alternate(
                db, user, spec, book, target, progress, medium, now, capped=not series_authority
            )
            if no_match(operation):
                progress.setdefault("retry_reason", "no_match")
                return (
                    "wanted",
                    queued_message(operation.message),
                    datetime.fromisoformat(progress["next_at"]),
                )
            return "wanted", operation.message, datetime.fromisoformat(progress["next_at"])
    if progress.get("search_id"):
        search = await db.get(Operation, UUID(progress["search_id"]))
        if datetime.fromisoformat(search.payload["expires_at"]) <= now:
            return expired_search(progress, now)
        existing = await db.scalar(
            select(Operation)
            .where(
                Operation.owner_id == user.id,
                Operation.kind == automatic_selection.KIND,
                Operation.payload["command"]["intent_id"].astext == str(book.intent_id),
                Operation.payload["command"]["slot"].astext == target.slot,
                Operation.status.in_(["queued", "running"]),
            )
            .order_by(Operation.created_at.desc())
            .limit(1)
        )
        if existing:
            await automatic_selection.repair(db, existing)
            if existing.status in {"queued", "running"}:
                return (
                    "selecting",
                    "A compatible selection is already running",
                    next_tick(now),
                )
        from app.domain.automatic_routes import AutomaticRoutes, selection_clients

        routes = AutomaticRoutes.model_validate(
            {
                key: config[key]
                for key in (
                    "downloader_id",
                    "downloader_generation",
                    "routes",
                    "alternate_downloader_id",
                    "alternate_downloader_generation",
                    "alternate_routes",
                )
                if key in config
            }
        )
        command = automatic_selection.AutomaticSelectionInput(
            intent_id=book.intent_id,
            slot=target.slot,
            search_id=search.id,
            download_when_ready=True,
            **selection_clients(routes, medium),
        )
        try:
            if search.status != "completed":
                from app.domain.operations import transaction_lock

                await transaction_lock(db, f"source-search:{search.id}")
                search, changed = await book_sources.refresh_search(db, search.id, user.id)
                if changed:
                    progress.pop("refined", None)
                    progress.update(
                        search_id=None, selection_id=None, next_at=next_tick(now).isoformat()
                    )
                    return "wanted", "Book details changed; refreshing search", next_tick(now)
                flagged = search.payload.get("early_pick")
                if search.status != "completed":
                    search.payload = {**search.payload, "early_pick": True}
                if search.status != "completed" and not await automatic_selection.has_match(
                    db, user, command
                ):
                    if not flagged:
                        search.payload = {
                            k: v for k, v in search.payload.items() if k != "early_pick"
                        }
                    return "searching", search.message, next_tick(now)
            operation = await automatic_selection.begin(
                db,
                user,
                command,
                f"list-select:{cycle}:{progress['round']}"
                + (":refined" if progress.get("refined") else ""),
                replace_active=False,
                **{authority_key: authority},
            )
        except HTTPException as error:
            if error.status_code == 409 and error.detail == automatic_selection.EXPIRED_RESULTS:
                return expired_search(progress, datetime.now(UTC))
            if error.status_code == 409 and (
                "already running" in str(error.detail)
                or "already has an acquisition" in str(error.detail)
            ):
                return (
                    "selecting",
                    "A compatible selection is already running",
                    next_tick(now),
                )
            raise
        progress["selection_id"] = str(operation.id)
        progress["policy_revision"] = policy.revision
        return (
            "selecting",
            "Selecting a release using saved acquisition preferences",
            next_tick(now),
        )
    from app.domain.prowlarr_network import background_pause

    resume = await background_pause()
    only_sources = None
    if resume and not (series_authority or {}).get("pack_origin"):
        from app.domain.release_profiles import ProfileSnapshot

        preferences = ProfileSnapshot.model_validate(config["profile"]).preferences
        if preferences.source_fallback and not progress.get("partial_until"):
            only_sources = await book_sources.available_alternatives(db, now)
        if not only_sources:
            due = max(resume, next_tick(now))
            progress.update(next_at=due.isoformat(), retry_reason="rate_limit")
            return "wanted", "Waiting to search", due
        progress["partial_until"] = resume.isoformat()
    progress.pop("retry_reason", None)
    if not progress.get("refined"):
        progress["round"] = progress.get("round", 0) + 1
    work = await canonical_work(db, book.work_id)
    search = await book_sources.start(
        db,
        user,
        book.work_id,
        book_sources.SearchInput(
            q=source_queries.targeted_query(work) if progress.get("refined") else None,
            medium=medium,
            request_id=book.intent_id,
            profile_id=config["profile"]["id"],
            profile_generation=config["profile"]["generation"],
            profile_effective_revision=config["profile"].get("base_effective_revision")
            or config["profile"].get("effective_revision"),
        ),
        f"list-search:{cycle}:{progress['round']}{':refined' if progress.get('refined') else ''}",
        pack_origin=(series_authority or {}).get("pack_origin"),
        only_sources=only_sources,
    )
    progress["search_id"] = str(search.id)
    progress.pop("next_at", None)
    return (
        "searching",
        search.message
        if (series_authority or {}).get("pack_origin")
        else "Searching connected sources for missing media",
        next_tick(now),
    )


async def _resume_list_replacements(db, user, policy, books, now):
    """Retire obsolete replacement commands, never re-authorize their old selections."""
    from app.domain import download_recovery
    from app.domain.recovery_approvals import denial

    candidates = {
        book.intent_id: book
        for book in books
        if book.intent_id and not book.progress.get("series_request_id")
    }
    if not candidates:
        return
    targets = await db.scalars(
        select(AcquisitionTarget)
        .where(
            AcquisitionTarget.intent_id.in_(candidates),
            AcquisitionTarget.state == "paused",
            AcquisitionTarget.message == list_policies.LIST_AUTHORITY_HOLD,
            exists().where(
                AcquisitionReason.intent_id == AcquisitionTarget.intent_id,
                AcquisitionReason.reference == list_policies.reason_reference(policy),
                AcquisitionReason.kind == "list",
                AcquisitionReason.active,
                AcquisitionReason.approval_status == "approved",
            ),
        )
        .order_by(AcquisitionTarget.intent_id, AcquisitionTarget.slot)
    )
    config = None
    resumed = 0
    for target in targets:
        book = candidates[target.intent_id]
        await acquisition_lock(db, book.work_id)
        latest = (
            await db.execute(
                select(AcquisitionSelection, DownloadRecovery)
                .outerjoin(
                    DownloadRecovery, DownloadRecovery.selection_id == AcquisitionSelection.id
                )
                .where(AcquisitionSelection.target_id == target.id)
                .order_by(AcquisitionSelection.created_at.desc(), AcquisitionSelection.id.desc())
                .limit(1)
            )
        ).first()
        if not latest:
            continue
        selected, recovery = latest
        if (
            selected.state != "cancelled"
            or not recovery
            or recovery.state != "held"
            or recovery.message != list_policies.LIST_AUTHORITY_HOLD
            or not recovery.reason.startswith("Inspected release rejected:")
            or recovery.evidence.get("reported")
            or recovery.evidence.get("observed_stall")
            or recovery.evidence.get("excluded_source_ids")
        ):
            continue
        if recovery.replacement_id:
            replacement = await db.get(Operation, recovery.replacement_id)
            if not replacement or replacement.status not in {"held", "failed"}:
                continue
            command = replacement.payload.get("command") or {}
            if (
                replacement.owner_id != user.id
                or replacement.payload.get("selection_id")
                or replacement.payload.get("download_id")
                or command.get("result_id")
                or command.get("chosen_by_user")
            ):
                continue
        root = await db.get(AcquisitionSelection, recovery.root_selection_id)
        if not root or root.target_id != target.id:
            continue
        previous = (root.frozen.get("automatic_selection") or {}).get("list_authority") or {}
        if (
            previous.get("policy_id") != str(policy.id)
            or previous.get("list_id") != str(policy.list_id)
            or previous.get("book_id") != str(book.id)
            or previous.get("generation", policy.generation + 1) > policy.generation
        ):
            continue
        config = config or await download_recovery.configuration(db)
        if (
            any(
                item.owner_id != user.id
                or (item.frozen.get("automatic_selection") or {}).get("chosen_by_user")
                or not download_recovery.policy_for(config, item).enabled
                for item in (root, selected)
            )
            or await denial(db, "selection", root.id)
            or await denial(db, "selection", selected.id)
        ):
            continue
        try:
            async with db.begin_nested():
                await list_policies.require_authority(
                    db, user.id, proof(policy, book), intent_id=book.intent_id
                )
                recovery.state = "superseded"
                recovery.message = "The current list settings replace this search."
                progress = dict(book.progress)
                progress.pop("exhausted", None)
                progress[target.slot] = {"round": progress.get(target.slot, {}).get("round", 0)}
                book.progress = progress
                book.state, book.message, book.next_check_at = (
                    "wanted",
                    "Queued for a fresh search",
                    now,
                )
                await db.flush()
                await acquisition.evaluate(
                    db, user, await db.get(AcquisitionIntent, book.intent_id)
                )
        except HTTPException:
            await db.refresh(book)
            continue
        resumed += 1
        if resumed >= BLOCK_SIZE:
            break


async def advance_book(db, user, policy, book, now, *, queue_only=False):
    from app.domain.follows import source, wait_for_release

    if await wait_for_release(db, user, policy, book, now):
        return
    from app.domain import list_series
    from app.domain.release_profiles import ProfileSnapshot

    if book.progress.get("series_request_id"):
        await list_series.advance(db, user, policy, book, None, now)
        return
    scope = ProfileSnapshot.model_validate(
        policy.configuration["profile"]
    ).preferences.effective_series_scope
    planned = None
    if scope == "complete_series" and not book.progress.get("single_book_scope"):
        planned = book.progress.get("accepted_series_plan") or await list_series.plan(
            db, user, book.work_id
        )
        if planned["state"] not in {"ready", "single"}:
            book.state = "wanted" if planned["state"] == "busy" else "held"
            book.message, book.next_check_at = planned["message"], next_tick(now)
            book.progress = {**book.progress, "series_scope_issue": planned}
            return
        book.progress = {
            key: value for key, value in book.progress.items() if key != "series_scope_issue"
        }
        if planned["state"] == "single":
            book.progress = {**book.progress, "single_book_scope": planned}
    await acquisition_lock(db, book.work_id)
    spec = RequestSpec.model_validate(policy.configuration["specification"])
    if not book.intent_id:
        intent, _ = await acquisition.submit(
            db,
            user,
            book.work_id,
            spec,
            RequestReason(list_id=policy.list_id),
            f"list-request:{book.id}:{policy.generation}:{book.progress.get('activation', 1)}",
            policy_reference=list_policies.reason_reference(policy),
            frozen_preferences=policy.configuration["profile"],
            hold_for_approval=bool(await source(db, policy.list_id)),
        )
        book.intent_id = intent.id
        await db.flush()
    else:
        await list_policies.require_authority(
            db, user.id, proof(policy, book), intent_id=book.intent_id
        )
        intent = await db.get(AcquisitionIntent, book.intent_id)
        await acquisition.evaluate(db, user, intent)
        await db.flush()
    if planned and planned["state"] == "ready":
        await list_series.advance(db, user, policy, book, planned, now)
        return
    if queue_only:
        book.state, book.message, book.next_check_at = "wanted", "Queued for automatic search", now
        return
    outcomes = []
    progress = deepcopy(book.progress)
    targets = list(
        await db.scalars(
            select(AcquisitionTarget)
            .where(AcquisitionTarget.intent_id == book.intent_id)
            .order_by(AcquisitionTarget.slot)
        )
    )
    for target in targets:
        state = progress.setdefault(target.slot, {})
        if progress.get("resume_attempts"):
            state["resume_attempt"] = True
        outcomes.append(await advance_target(db, user, policy, book, target, state, now))
    progress.pop("resume_attempts", None)
    book.progress = progress
    priority = {
        "searching": 0,
        "selecting": 1,
        # Neither a hold nor a transfer should park a search for the other format.
        "wanted": 2,
        "held": 3,
        "pending": 4,
        "available": 5,
    }
    state, message, _ = min(outcomes, key=lambda item: priority[item[0]])
    stuck = [t for t, o in zip(targets, outcomes, strict=True) if o[0] == "wanted"]
    if (
        stuck
        and all(o[0] in {"wanted", "available", "held"} for o in outcomes)
        and all(progress.get(t.slot, {}).get("exhausted") for t in stuck)
    ):
        progress["exhausted"] = True
        message = "No suitable copy yet. Bookadarr will search again after checking other books."
    else:
        progress.pop("exhausted", None)
    book.progress = progress
    book.state, book.message = state, message
    due = [item[2] for item in outcomes if item[2]]
    book.next_check_at = min(due) if due else None


async def run(identifier):
    if get_settings().recovery_mode:
        return
    async with session_factory()() as db, db.begin():
        operation = await db.get(Operation, identifier)
        if (
            not operation
            or operation.kind != KIND
            or operation.status == "completed"
            or operation.payload.get("recovery_retirement")
        ):
            return
        policy = await db.get(ListAcquisitionPolicy, UUID(operation.payload["policy_id"]))
        if not policy or not policy.list_id:
            await db.refresh(operation, with_for_update=True)
            if operation.payload.get("recovery_retirement"):
                return
            operation.status, operation.message = "completed", "The list was removed"
            return
        try:
            _, user = await owner_context(db, policy.owner_id, policy.list_id)
            await db.refresh(policy, with_for_update=True)
            # The command can be retired while this worker waits for list/policy locks.
            await db.refresh(operation, with_for_update=True)
            if operation.payload.get("recovery_retirement") or operation.status == "completed":
                return
            if not policy.active or policy.configuration["mode"] != "automatic":
                operation.status, operation.message = "completed", "List acquisition is paused"
                return
            actual = await list_policies.configuration(
                db, user, policy.list_id, configuration_input(policy.configuration)
            )
            if actual != policy.configuration:
                raise HTTPException(
                    409, "Policy settings or route approval changed; preview activation again"
                )
        except HTTPException as error:
            await db.refresh(operation, with_for_update=True)
            if operation.payload.get("recovery_retirement"):
                return
            operation.status, operation.message = "completed", str(error.detail)
            policy.message = str(error.detail)
            return
        now = datetime.now(UTC)
        records = await list_policies.members(db, user, policy.list_id)
        leaders = await list_monitoring.reconcile(db, policy, records, now)
        base = select(ListAcquisitionBook).where(
            ListAcquisitionBook.policy_id == policy.id,
            ListAcquisitionBook.generation == policy.generation,
            ListAcquisitionBook.id.in_(leaders),
            ListAcquisitionBook.state.not_in(["baseline", "removed"]),
        )

        # Only due books can occupy a search slot. A delayed retry must not
        # keep the rest of a bulk selection out of Downloads.
        all_books = list(
            await db.scalars(base.order_by(ListAcquisitionBook.created_at, ListAcquisitionBook.id))
        )
        await _resume_list_replacements(db, user, policy, all_books, now)
        horizon = now + timedelta(hours=2)
        # One format could park the entire book. Only revive a current,
        # approved list request with a genuinely retryable search.
        for item in all_books:
            if (
                item.state == "held"
                and item.next_check_at is None
                and item.intent_id
                and not item.progress.get("series_request_id")
            ):
                retry = item.message == automatic_selection.EXPIRED_RESULTS
                # Older empty searches may have no per-format progress left.
                if (item.message or "").startswith(OLD_MISSES) and not any(
                    item.progress.get(slot, {}).get("selection_id")
                    for slot in ("ebook", "audio", "either")
                ):
                    retry = True
                for slot in ("ebook", "audio", "either"):
                    progress = item.progress.get(slot, {})
                    if selection_id := progress.get("selection_id"):
                        op = await db.get(Operation, UUID(selection_id))
                        if op and op.owner_id == policy.owner_id and no_match(op):
                            retry = True
                    elif progress.get("next_at") or (
                        progress
                        and (item.message or "").startswith(OLD_MISSES)
                        and not progress.get("search_id")
                    ):
                        retry = True
                if not retry or not await db.scalar(
                    select(AcquisitionReason.id).where(
                        AcquisitionReason.intent_id == item.intent_id,
                        AcquisitionReason.kind == "list",
                        AcquisitionReason.reference == list_policies.reason_reference(policy),
                        AcquisitionReason.active,
                        AcquisitionReason.approval_status == "approved",
                    )
                ):
                    continue
                item.state, item.next_check_at = "wanted", now
                item.message = "Queued for a fresh search"
                item.progress = {k: v for k, v in item.progress.items() if k != "exhausted"}

        def unfinished(item):
            if item.state in {"available", "pending"} or item.progress.get("exhausted"):
                return False
            if item.state == "held" and item.next_check_at is None:
                return False
            return item.next_check_at is None or item.next_check_at <= horizon

        queue = [item for item in all_books if unfinished(item)]
        parked = [
            item
            for item in all_books
            if item.state == "wanted"
            and item.progress.get("exhausted")
            and item.next_check_at
            and item.next_check_at <= now
        ]
        if parked:
            for item in parked:
                progress = deepcopy(item.progress)
                progress.pop("exhausted", None)
                for value in progress.values():
                    if isinstance(value, dict):
                        if value.get("next_at") and datetime.fromisoformat(value["next_at"]) > now:
                            continue
                        for key in ("tries", "exhausted", "next_at", "tried"):
                            value.pop(key, None)
                item.progress = progress
                item.state, item.message, item.next_check_at = (
                    "wanted",
                    "Starting another pass over this list",
                    item.next_check_at,
                )
            queue.extend(parked)
        from app.domain import search_pressure

        due = [item for item in queue if item.next_check_at is None or item.next_check_at <= now]
        # Polling a slow selection must not consume the only retry slot under
        # pressure. Both lanes are bounded; advance_target still checks the live
        # source budget, per-format backoff and reservation before a new search.
        size = search_pressure.block_size(BLOCK_SIZE, await search_pressure.factor())
        due.sort(key=lambda item: item.next_check_at or now)
        polling = {"searching", "selecting"}
        polls = [item for item in due if item.state in polling][:size]
        retries = [item for item in due if item.state not in polling][:size]
        books = polls + retries
        # Revisit a due dual-format request from earlier versions without taking
        # a new book's search slot. Existing reservations prevent resubmission.
        if policy.configuration["specification"]["mode"] == "both":
            pending = [
                item
                for item in all_books
                if item.state == "pending" and item.next_check_at and item.next_check_at <= now
            ]
            if pending:
                books.append(min(pending, key=lambda item: item.next_check_at))
        # advance_target checks the live budget after polling and records the
        # actual deadline even if every search provider is currently resting.

        # Prepare plain requests through the same approval, release-date and
        # reservation checks. Series plans still run only in the normal worker.
        from app.domain.release_profiles import ProfileSnapshot

        batch = []
        scope = ProfileSnapshot.model_validate(policy.configuration["profile"]).preferences
        if scope.effective_series_scope != "complete_series":
            batch = [
                item
                for item in due
                if item not in books
                and item.state == "wanted"
                and not item.intent_id
                and not item.progress.get("series_request_id")
            ][:REQUEST_BATCH]
        checked = 0
        for book in books + batch:
            try:
                async with db.begin_nested():
                    await advance_book(db, user, policy, book, now, queue_only=book in batch)
            except HTTPException as error:
                await db.refresh(book)
                book.state, book.message, book.next_check_at = "held", str(error.detail), None
            checked += 1

        operation.status, operation.message = "completed", f"Checked {checked} monitored books"
        policy.message = "Monitoring list additions and requested media"
