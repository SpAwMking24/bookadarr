# ruff: noqa: F401,F811
import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import func, select

from app.db.models import (
    AcquisitionReason,
    AcquisitionSelection,
    AutomaticImport,
    DownloadAttempt,
    DownloadRecovery,
    Integration,
    ReleaseBlock,
)
from app.domain import download_attempts, resumed_transfers
from app.importing import automatic
from tests.integration.test_acquisition import catalog
from tests.integration.test_acquisition_selections import selection_route
from tests.integration.test_automatic_imports import policy
from tests.integration.test_download_attempts import downloader, selected, start

pytestmark = pytest.mark.integration


async def test_committed_hold_is_observed_only(client, database, selected, downloader):
    identifier = UUID((await start(client, selected)).json()["id"])
    await download_attempts.run(identifier)
    async with database() as db, db.begin():
        attempt = await db.get(DownloadAttempt, identifier)
        assert attempt.external_may_exist
        await download_attempts.record(db, attempt, "held", "Temporary interruption")
    await resumed_transfers.scan()
    async with database() as db:
        assert (await db.get(DownloadAttempt, identifier)).state == "downloading"
    assert downloader.calls.count("submit") == 1


@pytest.fixture
async def interrupted(client, database, selected, selection_route, downloader):
    assert (await policy(client, selection_route)).status_code == 200
    attempt_id = UUID((await start(client, selected)).json()["id"])
    await download_attempts.run(attempt_id)
    state = downloader.states[0]
    state.state, state.progress = "error", 0
    async with database() as db, db.begin():
        attempt = await db.get(DownloadAttempt, attempt_id)
        attempt.recovery_observation = {
            "error_since": (datetime.now(UTC) - timedelta(hours=1)).isoformat()
        }
    await download_attempts.run(attempt_id)
    async with database() as db, db.begin():
        row = await db.scalar(select(DownloadRecovery))
        assert row.reason == "Downloader reported error"
        row.state = "held"
        route = await db.get(Integration, UUID(selection_route["downloader_id"]))
        route.credential_generation += 1
        route.config = {
            **route.config,
            "save_path": "/data/downloads",
            "mappings": [{**route.config["mappings"][0], "download_root": "/data/downloads"}],
        }
    state.state, state.progress, state.save_path = "stalledDL", 0.19, "/data/downloads"
    return attempt_id


@pytest.mark.parametrize("already_complete", [False, True])
async def test_reconnect_original_then_import_once(
    database, interrupted, downloader, already_complete
):
    state = downloader.states[0]

    def complete():
        state.state, state.completed, state.progress = "uploading", True, 1
        for file in state.files:
            file.complete = True

    if already_complete:
        complete()
    await asyncio.gather(resumed_transfers.scan(), resumed_transfers.scan())
    async with database() as db:
        attempt = await db.get(DownloadAttempt, interrupted)
        assert attempt.state == "downloading", attempt.message
        assert attempt.external_may_exist and attempt.observation["progress"] == state.progress
        assert not (await db.scalar(select(ReleaseBlock))).active
        assert not await db.scalar(select(AutomaticImport))
    complete()
    await download_attempts.run(interrupted)
    await download_attempts.run(interrupted)
    async with database() as db:
        assert (await db.get(DownloadAttempt, interrupted)).state == "complete"
        job = (await db.scalars(select(AutomaticImport))).one()
        assert job.attempt_id == interrupted
        assert await db.scalar(select(func.count()).select_from(DownloadAttempt)) == 1
    await automatic.run(job.id)
    async with database() as db:
        job = await db.get(AutomaticImport, job.id)
        assert job.inspection_id and job.state == "inspecting", job.message
    assert downloader.calls.count("submit") == 1


@pytest.mark.parametrize(
    "change", ["manual", "withdrawn", "tag", "path", "failed", "zero", "hash", "duplicate"]
)
async def test_never_adopt_unverified_transfer(database, interrupted, downloader, change):
    state = downloader.states[0]
    async with database() as db, db.begin():
        if change == "manual":
            (await db.scalar(select(ReleaseBlock))).automatic = False
        if change == "withdrawn":
            for reason in await db.scalars(select(AcquisitionReason)):
                reason.active = False
        if change == "tag":
            state.tags = set()
        if change == "path":
            state.save_path = "/elsewhere"
        if change == "failed":
            state.state = "error"
        if change == "zero":
            state.progress = 0
        if change == "hash":
            state.infohash_v1 = "b" * 40
        if change == "duplicate":
            downloader.states.append(state.model_copy(update={"external_id": "a" * 40}))
    await resumed_transfers.scan()
    async with database() as db:
        assert (await db.get(DownloadAttempt, interrupted)).state == "held"
        assert (await db.scalar(select(ReleaseBlock))).active
        assert (await db.scalar(select(AcquisitionSelection))).state == "cancelled"
    assert downloader.calls.count("submit") == 1
