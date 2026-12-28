# ruff: noqa: F811
"""A finished download serves the next request, and never leaves it waiting forever."""

import asyncio
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import select

from app.adapters.contracts import AdapterError, FailureKind
from app.config import get_settings
from app.db.models import (
    AcquisitionReservation,
    AcquisitionSelection,
    AcquisitionTarget,
    AutomaticImport,
    DownloadAttempt,
    DownloadIdentityClaim,
    DownloadRecovery,
    ImportEntry,
    Operation,
)
from app.domain import automatic_selection, download_attempts, stranded_downloads
from app.importing import execution
from app.jobs.queue import get_queue
from tests.integration.test_acquisition import body, catalog, request  # noqa: F401
from tests.integration.test_acquisition_selections import selection_route  # noqa: F401
from tests.integration.test_automatic_acquisition import (
    test_search_to_automatic_download_and_confirmed_member_library as original_import,
)
from tests.integration.test_download_attempts import Client
from tests.integration.test_download_reviews import review_account  # noqa: F401
from tests.integration.test_failed_download_recovery import source, start  # noqa: F401
from tests.integration.test_import_destinations import route as destination_route  # noqa: F401
from tests.integration.test_import_execution import ready_route  # noqa: F401

pytestmark = pytest.mark.integration


async def work():
    await get_queue().run_worker_async(
        wait=False, concurrency=1, listen_notify=False, install_signal_handlers=False
    )


@pytest.fixture
async def stranded(client, admin, database, ready_route, review_account, monkeypatch):
    """Downloaded, library server down, request withdrawn, then requested again."""
    online = execution.Audiobookshelf

    def offline(*args, **kwargs):
        raise AdapterError(FailureKind.UNAVAILABLE, "The server could not be reached.")

    monkeypatch.setattr(execution, "Audiobookshelf", offline)
    with pytest.raises(AssertionError):
        await original_import(
            client,
            admin,
            database,
            ready_route,
            review_account,
            monkeypatch,
            "ebook",
            False,
            request_limits=False,
        )
    async with database() as db, db.begin():
        entry = await db.scalar(select(ImportEntry))
        # An outage is retried by itself instead of waiting for a person.
        assert (entry.state, entry.published_at) == ("queued", None), entry.message
        assert entry.next_check_at
        # Imports stopped before that rule existed, or after its limit, look like this.
        entry.state, entry.next_check_at = "held", None
        selection = await db.scalar(select(AcquisitionSelection))
        assert (await db.scalar(select(DownloadAttempt))).state == "complete"
    monkeypatch.setattr(execution, "Audiobookshelf", online)
    old = (await client.get(f"/api/requests/{selection.intent_id}")).json()
    for reason in old["reasons"]:
        reply = await client.delete(f"/api/requests/{old['id']}/reasons/{reason['id']}")
        assert reply.status_code == 200, reply.text
    wanted = await request(
        client,
        body(
            {"work": selection.frozen["origin_work_id"]},
            "ebook",
            ebook_library_id=ready_route["library_id"],
            # Any changed setting makes a separate request rather than reviving the old one.
            download_constraints={"blocked_formats": ["pdf"]},
        ),
    )
    await work()
    request_id = wanted["request"]["id"]
    async with database() as db:
        target = await db.scalar(
            select(AcquisitionTarget).where(AcquisitionTarget.intent_id == UUID(request_id))
        )
        assert target.reservation_id == selection.reservation_id
        assert target.id != selection.target_id
    return {"request_id": request_id, "selection": selection, "entry": entry, "route": ready_route}


async def test_new_request_imports_the_download_it_already_has(client, database, stranded):
    shown = (await client.get(f"/api/requests/{stranded['request_id']}")).json()["targets"][0]
    assert shown["attempt_state"] == "complete"

    await stranded_downloads.run()
    await work()

    async with database() as db:
        entry = await db.get(ImportEntry, stranded["entry"].id)
        assert entry.state == "confirmed", entry.message
        assert len(list(await db.scalars(select(DownloadAttempt.id)))) == 1
        target = await db.scalar(
            select(AcquisitionTarget).where(
                AcquisitionTarget.intent_id == UUID(stranded["request_id"])
            )
        )
        assert target.state == "satisfied", target.message
    assert len(list(stranded["route"]["target"].rglob("*.epub"))) == 1


async def test_download_that_stops_again_frees_the_request_to_search(client, database, stranded):
    await stranded_downloads.run()
    async with database() as db, db.begin():
        entry = await db.get(ImportEntry, stranded["entry"].id)
        entry.state, entry.next_check_at = "held", None
        automatic = await db.scalar(select(AutomaticImport))
        automatic.evidence = {
            **automatic.evidence,
            stranded_downloads.HANDED_OVER: (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        }
    before = sorted(stranded["route"]["source"].rglob("*.epub"))

    await stranded_downloads.run()
    await work()

    async with database() as db:
        selection = await db.get(AcquisitionSelection, stranded["selection"].id)
        assert selection.state == "cancelled"
        reservation = await db.get(AcquisitionReservation, selection.reservation_id)
        assert reservation.state == "released"
        entry = await db.get(ImportEntry, stranded["entry"].id)
        assert (entry.state, entry.reserved) == ("cancelled", False), entry.message
        target = await db.scalar(
            select(AcquisitionTarget).where(
                AcquisitionTarget.intent_id == UUID(stranded["request_id"])
            )
        )
        assert target.state == "wanted"
        assert target.reservation_id != reservation.id
    assert sorted(stranded["route"]["source"].rglob("*.epub")) == before


def replace_folder(folder):
    previous = folder.with_name("old-download")
    folder.rename(previous)
    shutil.copytree(previous, folder)
    assert folder.stat().st_ino != previous.stat().st_ino


async def test_changed_library_plans_the_finished_files_again(client, database, stranded):
    """The library moved to another server after the download, so its old plan is void."""
    async with database() as db, db.begin():
        entry = await db.get(ImportEntry, stranded["entry"].id)
        await asyncio.to_thread(replace_folder, Path(entry.specification["source_root"]))
        automatic = await db.scalar(select(AutomaticImport))
        automatic.evidence = {**automatic.evidence, "reused_at": datetime.now(UTC).isoformat()}
        destination = entry.configuration["destination"]
        entry.configuration = {
            **entry.configuration,
            "destination": {
                **destination,
                "backend": {**destination["backend"], "base_url": "http://retired.invalid"},
            },
        }

    for _ in range(3):
        await stranded_downloads.run()
        await work()

    async with database() as db:
        assert (await db.get(ImportEntry, stranded["entry"].id)).state == "cancelled"
        entries = list(await db.scalars(select(ImportEntry).order_by(ImportEntry.created_at)))
        assert [entry.state for entry in entries] == ["cancelled", "confirmed"]
        assert len(list(await db.scalars(select(DownloadAttempt.id)))) == 1
        target = await db.scalar(
            select(AcquisitionTarget).where(
                AcquisitionTarget.intent_id == UUID(stranded["request_id"])
            )
        )
        assert target.state == "satisfied", target.message
    assert len(list(stranded["route"]["target"].rglob("*.epub"))) == 1


async def test_torrent_already_in_the_client_leads_to_another_release(
    client, database, source, monkeypatch
):
    monkeypatch.setattr(get_settings(), "download_dispatch_enabled", True)
    operation = await start(client, source)
    await automatic_selection.run(UUID(operation["id"]))
    async with database() as db:
        selection_id = (await db.get(Operation, UUID(operation["id"]))).payload["selection_id"]
    response = await client.post(
        "/api/acquisition/downloads",
        json={"selection_id": selection_id},
        headers={"Idempotency-Key": "existing-torrent"},
    )
    mock = Client(database, source["descriptor"].model_dump(mode="json"))
    mock.states = [SimpleNamespace(external_id="already-here")]
    monkeypatch.setattr(download_attempts, "QbitClient", lambda *args: mock)
    attempt_id = UUID(response.json()["id"])
    await download_attempts.run(attempt_id)
    async with database() as db:
        attempt = await db.get(DownloadAttempt, attempt_id)
        assert (attempt.state, attempt.message) == ("held", download_attempts.CONFLICT)

    await stranded_downloads.run()
    await stranded_downloads.run()

    async with database() as db:
        recovery = list(await db.scalars(select(DownloadRecovery)))
        assert [row.attempt_id for row in recovery] == [attempt_id]
        assert (await db.get(AcquisitionSelection, UUID(selection_id))).state == "cancelled"
        # The torrent in the client is somebody else's; it is never touched.
        assert await db.scalar(select(DownloadIdentityClaim.active))
    assert "submit" not in mock.calls
