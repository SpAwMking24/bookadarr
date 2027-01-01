# ruff: noqa: F811
import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.adapters.mam import ReleasePage
from app.db.models import (
    AcquisitionIntent,
    AcquisitionReason,
    AcquisitionSelection,
    DownloadAttempt,
    ListAcquisitionBook,
    ListAcquisitionPolicy,
    Operation,
    User,
    Work,
)
from app.domain import book_sources, list_automation
from app.jobs.queue import get_queue
from tests.integration.test_acquisition import catalog  # noqa: F401
from tests.integration.test_acquisition_selections import selection_route  # noqa: F401
from tests.integration.test_automatic_dispatch import authorized  # noqa: F401
from tests.integration.test_automatic_selection import source  # noqa: F401

pytestmark = pytest.mark.integration


@pytest.fixture
async def policy_fixture(client, admin, catalog, authorized, monkeypatch):
    shelf = (await client.post("/api/lists", json={"name": "Automatic shelf"})).json()["id"]
    route = authorized["body"]
    config = {
        "mode": "automatic",
        "specification": {"mode": "audio"},
        "downloader_id": route["downloader_id"],
        "downloader_generation": route["downloader_generation"],
        "routes": {
            "audio": {
                "destination_id": route["destination_id"],
                "destination_revision": route["destination_revision"],
            }
        },
    }
    calls = []

    async def search(owner, action, value, **kwargs):
        calls.append(action)
        return ReleasePage(
            items=[authorized["release"]], offset=0, limit=50, total=1, has_more=False
        ), 1

    monkeypatch.setattr(book_sources, "source_call", search)
    return {
        "list": shelf,
        "config": config,
        "work": str(catalog["work"]),
        "source": authorized,
        "calls": calls,
    }


async def preview(client, fixture, **changes):
    response = await client.post(
        f"/api/lists/{fixture['list']}/acquisition/preview",
        json={**fixture["config"], **changes},
        headers={"Idempotency-Key": str(uuid4())},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def activate(client, fixture, plan):
    response = await client.post(
        f"/api/lists/{fixture['list']}/acquisition/previews/{plan['id']}/activate"
    )
    assert response.status_code == 200, response.text
    return response.json()


async def add(client, fixture, work=None):
    response = await client.post(
        f"/api/lists/{fixture['list']}/entries", json={"work_id": work or fixture["work"]}
    )
    assert response.status_code == 204


async def test_renew_only_same_verified_list_routes(client, database, policy_fixture):
    from app.db.models import AutomaticImportPolicy

    f = policy_fixture
    await add(client, f)
    original = await activate(client, f, await preview(client, f, include_work_ids=[f["work"]]))
    async with database() as db, db.begin():
        (await db.scalar(select(AutomaticImportPolicy))).generation += 1
    url = "/api/organization/destinations/renew-list-approvals"
    assert (await client.post(url)).json() == {"renewed": 1, "unchanged": 0, "review": 0}
    assert (await client.post(url)).json()["unchanged"] == 1
    async with database() as db, db.begin():
        policy = await db.get(ListAcquisitionPolicy, UUID(original["id"]))
        assert policy.generation == original["generation"]
        assert policy.revision == original["revision"] + 1
        policy.configuration = {**policy.configuration, "downloader_generation": 99}
    assert (await client.post(url)).json()["review"] == 1


async def tick(database, policy, *, worker=True, force_books=False):
    async with database() as db, db.begin():
        row = await db.get(ListAcquisitionPolicy, UUID(policy["id"]))
        row.next_check_at = datetime.now(UTC) - timedelta(seconds=1)
        if force_books:
            for book in await db.scalars(
                select(ListAcquisitionBook).where(
                    ListAcquisitionBook.policy_id == row.id,
                    ListAcquisitionBook.next_check_at.is_not(None),
                )
            ):
                book.next_check_at = datetime.now(UTC) - timedelta(seconds=1)
    await list_automation.schedule()
    if worker:
        await get_queue().run_worker_async(wait=False, concurrency=1)
    else:
        async with database() as db:
            row = await db.get(ListAcquisitionPolicy, UUID(policy["id"]))
        await list_automation.run(row.operation_id)


@pytest.mark.parametrize("legacy", [False, True])
@pytest.mark.parametrize("empty", [False, True])
async def test_track_order_miss_stays_queued(client, database, policy_fixture, legacy, empty):
    from app.domain.selection_feedback import OLD_MISSES, TRACK_MESSAGE, TRACK_ORDER

    f = policy_fixture
    saved = await activate(client, f, await preview(client, f))
    await add(client, f)
    await tick(database, saved, worker=False)
    async with database() as db, db.begin():
        book = await db.scalar(select(ListAcquisitionBook))
        policy = await db.get(ListAcquisitionPolicy, book.policy_id)
        op = Operation(
            owner_id=policy.owner_id,
            kind="acquisition.auto-select",
            status="held",
            payload={
                "command": {"intent_id": str(book.intent_id), "slot": "audio"},
                "decisions": [] if empty else [{"reasons": [TRACK_ORDER]}],
            },
            message=f"{OLD_MISSES[1]} Try another search or source."
            if empty
            else f"{OLD_MISSES[0]} {TRACK_ORDER}",
            idempotency_key="track-order",
        )
        db.add(op)
        await db.flush()
        book.progress = {
            **book.progress,
            "audio": {**book.progress["audio"], "selection_id": str(op.id), "refined": True},
        }
        book.state = "selecting"
        if legacy:
            book.state, book.next_check_at = "held", None
            book.message = op.message
        intent_id = book.intent_id
    before = (await client.get(f"/api/requests/{intent_id}")).json()["targets"][0]
    assert not before["needs_review"] and before["next_action"] == "none", before
    assert (await client.get("/api/requests/counts")).json()["review"] == 0
    await tick(database, saved, worker=False, force_books=True)
    target = (await client.get(f"/api/requests/{intent_id}")).json()["targets"][0]
    assert target["selection_status"] == "waiting" and target["next_action"] == "none"
    assert target["retry_at"] and target["retry_reason"] == "no_match"
    if empty:
        assert "keep looking automatically" in target["message"]
        assert "Try another search" not in target["message"]
    else:
        assert TRACK_MESSAGE in target["message"] and TRACK_ORDER not in target["message"]


@pytest.mark.parametrize("legacy", [False, True])
async def test_expired_list_results_refresh_without_intervention(
    client, database, policy_fixture, legacy
):
    from app.domain.automatic_selection import EXPIRED_RESULTS

    f = policy_fixture
    saved = await activate(client, f, await preview(client, f))
    await add(client, f)
    await tick(database, saved, worker=False)
    async with database() as db, db.begin():
        book = await db.scalar(select(ListAcquisitionBook))
        old = book.progress["audio"]["search_id"]
        search = await db.get(Operation, UUID(old))
        search.payload = {
            **search.payload,
            "expires_at": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        }
        if legacy:
            book.state, book.message, book.next_check_at = "held", EXPIRED_RESULTS, None
    await tick(database, saved, worker=False, force_books=True)
    async with database() as db, db.begin():
        book = await db.scalar(select(ListAcquisitionBook))
        assert book.state == "wanted" and book.next_check_at
        assert book.progress["audio"]["retry_reason"] == "expired"
        assert not book.progress["audio"].get("search_id")
        book.progress = {**book.progress, "audio": {**book.progress["audio"], "next_at": None}}
    await tick(database, saved, worker=False, force_books=True)
    async with database() as db:
        book = await db.scalar(select(ListAcquisitionBook))
        assert book.progress["audio"]["search_id"] != old


@pytest.mark.parametrize("paused", [False, True])
async def test_wanted_list_result_before_slow_source_with_no_quick_add(
    client, database, policy_fixture, paused
):
    from app.domain import automatic_selection, quick_add

    f = policy_fixture
    saved = await activate(client, f, await preview(client, f))
    await add(client, f)
    await tick(database, saved, worker=False)
    async with database() as db:
        book = await db.scalar(select(ListAcquisitionBook))
        search_id = UUID(book.progress["audio"]["search_id"])
    await book_sources.run(search_id, "mam")
    async with database() as db, db.begin():
        search = await db.get(Operation, search_id)
        search.status = "running"
        search.payload = {**search.payload, "viewed": True}
        # The shared fixture also creates an independent manual request.
        for reason in await db.scalars(
            select(AcquisitionReason).where(AcquisitionReason.kind == "manual")
        ):
            reason.active = False
        book = await db.scalar(select(ListAcquisitionBook))
        book.progress = {
            "audio": {"round": 2, "next_at": (datetime.now(UTC) + timedelta(hours=6)).isoformat()}
        }
        if paused:
            (await db.get(ListAcquisitionPolicy, UUID(saved["id"]))).active = False
    await quick_add.reconsider_wanted()
    await quick_add.adopt_results(search_id)
    async with database() as db:
        children = list(
            await db.scalars(select(Operation).where(Operation.kind == automatic_selection.KIND))
        )
        if paused:
            assert not children
            return
        assert len(children) == 1
        child = children[0]
        assert child.payload["list_authority"]["policy_id"] == saved["id"]
        assert (await db.scalar(select(ListAcquisitionBook))).progress["audio"][
            "selection_id"
        ] == str(child.id)
    await automatic_selection.run(child.id)
    async with database() as db:
        assert await db.scalar(select(func.count()).select_from(DownloadAttempt)) == 1


async def test_connected_alternative_serves_list_during_pause(client, database, policy_fixture):
    from app.db.models import SourceConnection

    f = policy_fixture
    saved = await activate(client, f, await preview(client, f))
    await add(client, f)
    async with database() as db, db.begin():
        (await db.get(SourceConnection, "mam")).status = "connected"
        db.add(
            SourceConnection(
                key="prowlarr",
                base_url="https://example.invalid",
                encrypted_secrets="unused",
                blocked_until=datetime.now(UTC) + timedelta(minutes=20),
            )
        )
    await tick(database, saved, worker=False)
    async with database() as db:
        book = await db.scalar(select(ListAcquisitionBook))
        assert book.state == "searching"
        progress = book.progress["audio"]
        assert progress["partial_until"]
        search = await db.get(Operation, UUID(progress["search_id"]))
        assert set(search.payload["workers"]) == {"mam"}


async def test_bulk_requests_queue_during_cooldown_and_skip_future_retries(
    client, database, policy_fixture, monkeypatch
):
    from app.domain import prowlarr_network

    f = policy_fixture
    async with database() as db, db.begin():
        works = [Work(title=f"Bulk book {i}", authors=["Writer"]) for i in range(5)]
        db.add_all(works)
        await db.flush()
        ids = [str(work.id) for work in works]
    for work_id in ids:
        await add(client, f, work_id)
    saved = await activate(client, f, await preview(client, f, include_work_ids=ids))

    async def cooling():
        return datetime.now(UTC) + timedelta(minutes=30)

    with monkeypatch.context() as patch:
        patch.setattr(prowlarr_network, "cooling_until", cooling)
        await tick(database, saved)
    assert not f["calls"]
    async with database() as db, db.begin():
        books = list(
            await db.scalars(
                select(ListAcquisitionBook).order_by(
                    ListAcquisitionBook.created_at, ListAcquisitionBook.id
                )
            )
        )
        assert len(books) == 5
        assert all(book.intent_id and book.state == "wanted" for book in books)
        assert any(book.message == "Waiting to search" for book in books)
        for book in books[2:]:
            # Simulate the source window reopening for the due books.
            book.next_check_at = datetime.now(UTC) - timedelta(seconds=1)
        for book in books[:2]:
            book.next_check_at = datetime.now(UTC) + timedelta(minutes=30)
    await tick(database, saved, worker=False)
    async with database() as db:
        rows = list(await db.scalars(select(ListAcquisitionBook)))
        assert sum(row.state == "searching" for row in rows) == 3
        assert len({row.intent_id for row in rows}) == 5


async def test_watchdog_reopens_only_due_parked_books(client, database, policy_fixture):
    f = policy_fixture
    async with database() as db, db.begin():
        works = [Work(title=f"Parked {i}", authors=["Writer"]) for i in range(3)]
        db.add_all(works)
        await db.flush()
        ids = [str(w.id) for w in works]
    for work_id in ids:
        await add(client, f, work_id)
    saved = await activate(client, f, await preview(client, f, include_work_ids=ids))
    await tick(database, saved, worker=False)
    now = datetime.now(UTC)
    async with database() as db, db.begin():
        policy = await db.get(ListAcquisitionPolicy, UUID(saved["id"]))
        old = policy.operation_id
        (await db.get(Operation, old)).created_at = now - timedelta(minutes=2)
        policy.next_check_at = now + timedelta(hours=1)
        due, later, active = list(await db.scalars(select(ListAcquisitionBook)))
        for book, hours in [(due, -1), (later, 1)]:
            book.state = "wanted"
            book.next_check_at = now + timedelta(hours=hours)
            book.progress = {
                "exhausted": True,
                "audio": {"exhausted": True, "round": 3, "next_at": book.next_check_at.isoformat()},
            }
        due_id, later_id = due.id, later.id
        active.next_check_at = now + timedelta(minutes=1)
    await list_automation.schedule(overdue_only=True)
    async with database() as db:
        fresh = (await db.get(ListAcquisitionPolicy, UUID(saved["id"]))).operation_id
        assert fresh != old
    await list_automation.run(fresh)
    async with database() as db:
        assert (await db.get(ListAcquisitionBook, due_id)).state == "searching"
        assert (await db.get(ListAcquisitionBook, later_id)).progress["exhausted"]


async def test_overdue_retry_runs_alongside_busy_search_under_pressure(
    client, database, policy_fixture, monkeypatch
):
    from app.domain import search_pressure

    async def pressure():
        return 5

    monkeypatch.setattr(search_pressure, "factor", pressure)
    f = policy_fixture
    async with database() as db, db.begin():
        works = [Work(title=f"Overdue {i}", authors=["Writer"]) for i in range(4)]
        db.add_all(works)
        await db.flush()
        ids = [str(work.id) for work in works]
    for work_id in ids:
        await add(client, f, work_id)
    saved = await activate(client, f, await preview(client, f, include_work_ids=ids))
    await tick(database, saved, worker=False)
    now = datetime.now(UTC)
    async with database() as db, db.begin():
        rows = list(await db.scalars(select(ListAcquisitionBook)))
        (active,) = [book for book in rows if book.state == "searching"]
        active.next_check_at = now - timedelta(minutes=1)
        previous = active.progress["audio"]["search_id"]
        waiting = [book for book in rows if book.state == "wanted"]
        for book, hours in zip(waiting, [2, 4, -1], strict=True):
            book.message = "Waiting to search"
            book.next_check_at = now - timedelta(hours=hours)
        expected = waiting[1].intent_id
    request = (await client.get(f"/api/requests/{expected}")).json()["targets"][0]
    assert request["retry_reason"] is None and request["retry_at"] is None
    assert request["selection_status"] == "waiting"
    await tick(database, saved, worker=False)
    async with database() as db:
        rows = list(await db.scalars(select(ListAcquisitionBook)))
        searches = {
            book.intent_id: book.progress["audio"]["search_id"]
            for book in rows
            if book.state == "searching"
        }
        assert len(searches) == 2
        assert previous in searches.values()
        assert searches[expected] != previous
        assert len({book.intent_id for book in rows}) == 4


async def test_list_waiting_for_source_budget_matches_without_manual_selection(
    client, database, policy_fixture, monkeypatch
):
    from app.domain import prowlarr_network

    f = policy_fixture
    saved = await activate(client, f, await preview(client, f))
    await add(client, f)

    async def pause():
        return datetime.now(UTC) + timedelta(minutes=5)

    with monkeypatch.context() as patch:
        patch.setattr(prowlarr_network, "background_pause", pause)
        await tick(database, saved)

    async def audio():
        response = await client.get("/api/requests?status=open")
        assert response.status_code == 200, response.text
        return response.json()["items"][0]["targets"][0]

    target = await audio()
    assert target["next_action"] == "none"
    assert target["selection_status"] == "waiting"
    await tick(database, saved, force_books=True)
    # A successful result now dispatches on this tick instead of sitting in Searching.
    assert (await audio())["attempt_id"]
    assert f["source"]["qbit"].calls.count("submit") == 1
    for _ in range(2):
        await tick(database, saved, force_books=True)
    assert f["source"]["qbit"].calls.count("submit") == 1


async def test_future_only_activation_skips_backlog_and_new_addition_downloads_once(
    client, database, policy_fixture
):
    f = policy_fixture
    # A different existing book demonstrates that activation does not consume the backlog.
    async with database() as db, db.begin():
        old = Work(title="Earlier member", authors=["Writer"])
        db.add(old)
        await db.flush()
        old_id = str(old.id)
    await add(client, f, old_id)
    plan = await preview(client, f)
    assert plan["total"] == 1 and plan["selected"] == 0
    saved = await activate(client, f, plan)
    await tick(database, saved)
    assert f["calls"] == []
    await add(client, f)
    await tick(database, saved)
    await tick(database, saved, force_books=True)
    await tick(database, saved, force_books=True)
    assert f["source"]["qbit"].calls.count("submit") == 1
    async with database() as db:
        attempts = list(await db.scalars(select(DownloadAttempt)))
        assert len(attempts) == 1
        selection = await db.get(AcquisitionSelection, attempts[0].selection_id)
        proof = selection.frozen["automatic_selection"]["list_authority"]
        assert proof["policy_id"] == saved["id"]
        book = await db.get(ListAcquisitionBook, UUID(proof["book_id"]))
        assert book.intent_id == selection.intent_id
        assert (
            await db.scalar(
                select(func.count())
                .select_from(AcquisitionIntent)
                .where(AcquisitionIntent.work_id == UUID(old_id))
            )
            == 0
        )
    assert (await activate(client, f, plan))["revision"] == saved["revision"]


async def test_select_all_missing_backlog_is_frozen_and_activated(client, database, policy_fixture):
    f = policy_fixture
    await add(client, f)

    # Read the current membership revision using the same list endpoint as the picker.
    listing = await client.get(f"/api/lists/{f['list']}?offset=0&limit=25")
    assert listing.status_code == 200, listing.text
    revision = listing.json()["content_revision"]

    # The shared fixture creates an active request. Withdraw its reason so
    # this test exercises a genuinely missing book, not a pending reservation.
    request_id = f["source"]["body"]["intent_id"]
    current = await client.get(f"/api/requests/{request_id}")
    assert current.status_code == 200, current.text
    reason = current.json()["reasons"][0]
    withdrawn = await client.delete(f"/api/requests/{request_id}/reasons/{reason['id']}")
    assert withdrawn.status_code == 200, withdrawn.text

    plan = await preview(client, f, select_all_missing=True, expected_content_revision=revision)
    assert plan["selected"] == 1

    saved = await activate(client, f, plan)

    selected = await client.get(f"/api/lists/{f['list']}/acquisition/selected?offset=0&limit=25")
    assert selected.status_code == 200, selected.text
    assert selected.json()["total"] == 1
    assert selected.json()["records"][0]["work_id"] == f["work"]
    assert selected.json()["records"][0]["selected"] is True

    second_page = await client.get(
        f"/api/lists/{f['list']}/acquisition/selected?offset=25&limit=25"
    )
    assert second_page.status_code == 200, second_page.text
    assert second_page.json()["total"] == 1
    assert second_page.json()["records"] == []

    async with database() as db:
        monitored = await db.scalar(
            select(ListAcquisitionBook).where(
                ListAcquisitionBook.policy_id == UUID(saved["id"]),
                ListAcquisitionBook.work_id == UUID(f["work"]),
            )
        )
        assert monitored is not None


async def test_select_all_missing_requires_revision_and_cannot_mix_manual_ids(
    client, policy_fixture
):
    f = policy_fixture
    await add(client, f)

    missing_revision = await client.post(
        f"/api/lists/{f['list']}/acquisition/preview",
        json={**f["config"], "select_all_missing": True},
        headers={"Idempotency-Key": str(uuid4())},
    )
    assert missing_revision.status_code == 422

    mixed = await client.post(
        f"/api/lists/{f['list']}/acquisition/preview",
        json={
            **f["config"],
            "select_all_missing": True,
            "include_work_ids": [f["work"]],
            "expected_content_revision": "0" * 64,
        },
        headers={"Idempotency-Key": str(uuid4())},
    )
    assert mixed.status_code == 422


async def test_selected_backlog_is_explicit_and_membership_change_invalidates_preview(
    client, database, policy_fixture
):
    f = policy_fixture
    await add(client, f)
    plan = await preview(client, f, include_work_ids=[f["work"]])
    assert plan["selected"] == 1
    await client.delete(f"/api/lists/{f['list']}/entries/{f['work']}")
    response = await client.post(
        f"/api/lists/{f['list']}/acquisition/previews/{plan['id']}/activate"
    )
    assert response.status_code == 409
    async with database() as db:
        assert not await db.scalar(select(ListAcquisitionPolicy.id))


async def test_pause_resume_previews_accumulated_additions_without_implicit_backfill(
    client, database, policy_fixture
):
    f = policy_fixture
    saved = await activate(client, f, await preview(client, f))
    paused = await client.post(
        f"/api/lists/{f['list']}/acquisition/pause", json={"expected_revision": saved["revision"]}
    )
    assert paused.status_code == 200
    await add(client, f)
    await list_automation.schedule()
    assert not f["calls"]
    resumed = await activate(
        client, f, await preview(client, f, expected_revision=paused.json()["revision"])
    )
    await tick(database, resumed)
    assert not f["calls"]
    explicit = await activate(
        client,
        f,
        await preview(
            client, f, expected_revision=resumed["revision"], include_work_ids=[f["work"]]
        ),
    )
    await tick(database, explicit)
    await tick(database, explicit, force_books=True)
    assert f["source"]["qbit"].calls.count("submit") == 1


@pytest.mark.parametrize("change", ["pause", "member", "permission", "list"])
async def test_authority_loss_after_search_cannot_submit(
    client, database, admin, policy_fixture, change, monkeypatch
):
    # Tests advance ticks explicitly. A real minute boundary must not let the
    # worker schedule a second policy pass before the test revokes authority.
    monkeypatch.setattr(list_automation, "next_tick", lambda now: now + timedelta(hours=1))
    f = policy_fixture
    await add(client, f)
    saved = await activate(client, f, await preview(client, f, include_work_ids=[f["work"]]))
    # Run just the search and its new match notification, not the downloader:
    # a full queue drain now dispatches the result within the same tick.
    from app.domain import quick_add

    await tick(database, saved, worker=False)
    async with database() as db:
        book = await db.scalar(select(ListAcquisitionBook))
        search_id = UUID(book.progress["audio"]["search_id"])
    await book_sources.run(search_id, "mam")
    await quick_add.adopt_results(search_id)
    async with database() as db:
        assert (await db.get(ListAcquisitionBook, book.id)).progress["audio"]["selection_id"]
    assert not f["source"]["qbit"].calls.count("submit")
    if change == "pause":
        response = await client.post(
            f"/api/lists/{f['list']}/acquisition/pause",
            json={"expected_revision": saved["revision"]},
        )
        assert response.status_code == 200, response.text
        assert response.json()["active"] is False
    elif change == "member":
        await client.delete(f"/api/lists/{f['list']}/entries/{f['work']}")
    elif change == "list":
        await client.delete(f"/api/lists/{f['list']}")
    else:
        async with database() as db, db.begin():
            user = await db.get(User, UUID(admin["id"]))
            user.role, user.can_automate = "member", False
    await get_queue().run_worker_async(wait=False, concurrency=1)
    assert f["source"]["qbit"].calls.count("submit") == 0
    async with database() as db:
        assert not await db.scalar(select(DownloadAttempt.id))


async def test_policy_reason_withdrawal_preserves_manual_reason(client, database, policy_fixture):
    f = policy_fixture
    await add(client, f)
    saved = await activate(client, f, await preview(client, f, include_work_ids=[f["work"]]))
    await tick(database, saved, worker=False)
    await client.delete(f"/api/lists/{f['list']}/entries/{f['work']}")
    async with database() as db:
        reasons = list(await db.scalars(select(AcquisitionReason)))
        assert any(r.kind == "manual" and r.active for r in reasons)
        assert any(r.reference.startswith("policy:") and not r.active for r in reasons)


async def test_concurrent_schedulers_coalesce_one_policy_tick(client, database, policy_fixture):
    f = policy_fixture
    await activate(client, f, await preview(client, f))
    await asyncio.gather(list_automation.schedule(), list_automation.schedule())
    async with database() as db:
        assert (
            await db.scalar(
                select(func.count())
                .select_from(Operation)
                .where(Operation.kind == list_automation.KIND)
            )
            == 1
        )
