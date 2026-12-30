# ruff: noqa: F401, F811
import base64
from uuid import UUID

import pytest
from sqlalchemy import func, select

from app.adapters.contracts import DownloadFile, SubmissionReceipt
from app.adapters.prowlarr import ProwlarrRelease
from app.adapters.qbittorrent import QbitState
from app.adapters.torrent_descriptor import inspect_torrent
from app.db.models import (
    AcquisitionSelection,
    AutomaticImport,
    DownloadAttempt,
    DownloadIdentityClaim,
    Operation,
    SourceArtifact,
    SourceConnection,
    SourceResult,
)
from app.domain import automatic_selection as automatic
from app.domain import download_attempts as downloads
from app.domain import download_race as race
from app.security import encrypt_secrets
from tests.integration.test_automatic_dispatch import (
    authorized,
    catalog,
    detail,
    selection_route,
    source,
    start,
)  # noqa: F401
from tests.integration.test_automatic_selection import additional_candidate
from tests.torrent_fixture import torrent_bytes

pytestmark = pytest.mark.integration


async def test_first_verified_public_copy_wins(client, database, authorized, monkeypatch):
    data = authorized
    second, aid, release = await additional_candidate(database, data, source_id="502", seeders=7)
    duplicate = await additional_candidate(database, data, source_id="503", seeders=6)
    collision = await additional_candidate(database, data, source_id="504", seeders=5)
    private = await additional_candidate(database, data, source_id="505", seeders=4)
    candidates = {}
    async with database() as db, db.begin():
        db.add(
            SourceConnection(
                key="prowlarr",
                base_url="http://example.invalid",
                encrypted_secrets=encrypt_secrets({}),
            )
        )
        await db.flush()
        for i, (rid, artifact, old) in enumerate(
            [
                (data["result"], data["artifact"], data["release"]),
                (second, aid, release),
                duplicate,
                collision,
                private,
            ]
        ):
            raw = torrent_bytes(
                private=int(i == 4),
                name=f"Harbor {0 if i in (2, 3) else i}".encode(),
                files=[
                    {b"length": 12, b"path": [b"Harbor.m4b" if i != 3 else b"Harbor Audio.m4b"]}
                ],
            )
            desc = await inspect_torrent(raw)
            fresh = ProwlarrRelease(
                **{
                    k: v
                    for k, v in old.model_dump().items()
                    if k in ProwlarrRelease.model_fields and k != "source"
                },
                indexer_name="test",
                categories=[3030],
                acquisition_supported=True,
            )
            row = await db.get(SourceResult, rid)
            art = await db.get(SourceArtifact, artifact)
            row.source_key = art.source_key = "prowlarr"
            row.release_snapshot = art.release_snapshot = fresh.model_dump(mode="json")
            art.sha256 = desc.artifact_sha256
            art.descriptor = desc.model_dump(mode="json")
            art.encrypted_content = encrypt_secrets({"torrent": base64.b64encode(raw).decode()})
            candidates[rid] = (artifact, fresh)

    async def resolve(owner, row, **kwargs):
        return candidates[row.id]

    monkeypatch.setattr(automatic, "resolve_candidate", resolve)
    op = await start(client, data)
    for _ in range(7):
        await automatic.run(UUID(op["id"]))
        view = await detail(client, op["id"])
        if view["status"] != "queued":
            break
    assert view["status"] == "completed", view
    identifier = UUID(view["download_id"])
    async with database() as db:
        saved = (await db.get(Operation, UUID(op["id"]))).payload
        assert len(saved["verified"]) == 5
        assert sum(bool(entry["public_copy"]) for entry in saved["verified"].values()) == 4
        assert await db.scalar(select(func.count()).select_from(DownloadIdentityClaim)) == 2
        assert await db.scalar(select(func.count()).select_from(DownloadAttempt)) == 1
    states = []
    stopped = []

    async def find(*, attempt_tag, torrent_hash):
        return [s for s in states if attempt_tag in s.tags or torrent_hash in s.identities]

    async def submit(content, *, attempt_tag, save_path, category):
        d = await inspect_torrent(content)
        states.append(
            QbitState(
                external_id=d.infohash_v1,
                infohash_v1=d.infohash_v1,
                state="downloading",
                completed=False,
                save_path=save_path,
                files=[
                    DownloadFile(relative_path=f.path, size_bytes=f.size_bytes, complete=False)
                    for f in d.files
                ],
                tags={attempt_tag},
                category=category,
                auto_managed=False,
                progress=0.2,
                total_bytes=d.content_bytes,
                all_files_selected=True,
            )
        )
        return SubmissionReceipt()

    async def cleanup(digest, *, remove):
        assert not remove
        stopped.append(digest)
        return True

    fake = data["qbit"]
    fake.find, fake.submit, fake.cleanup_transfer = find, submit, cleanup
    await downloads.run(identifier)
    await downloads.run(identifier)
    assert len(states) == 2
    states[0] = states[0].model_copy(
        update={
            "state": "stalledDL",
            "progress": 0.7,
            "seeders": 0,
            "swarm_seeds": 0,
            "download_speed": 0,
        }
    )
    states[1] = states[1].model_copy(update={"download_speed": 100})
    await downloads.run(identifier)
    async with database() as db:
        assert (await db.get(DownloadAttempt, identifier)).observation["download_speed"] == 100
    assert len(states) == 2
    states[1] = states[1].model_copy(
        update={
            "state": "uploading",
            "completed": True,
            "progress": 1,
            "files": [f.model_copy(update={"complete": True}) for f in states[1].files],
        }
    )
    await downloads.run(identifier)
    async with database() as db:
        attempt = await db.get(DownloadAttempt, identifier)
        assert attempt.state == "complete", attempt.message
        assert attempt.receipt["winner"] == 1
        assert (await db.get(AcquisitionSelection, attempt.selection_id)).artifact_id == aid
        assert await db.scalar(select(func.count()).select_from(AutomaticImport)) == 1
    states[0].tags.add("unrelated")
    await race.stop_others(identifier)
    assert not stopped
    states[0].tags.remove("unrelated")
    await race.stop_others(identifier)
    assert stopped == [states[0].external_id]


@pytest.mark.parametrize("limit", [1, 5, 10])
def test_ranked_copy_limits(limit):
    from types import SimpleNamespace

    from app.domain.download_recovery import RecoveryConfiguration

    assert RecoveryConfiguration().parallel_copies == 5
    ranked = [
        (
            i,
            SimpleNamespace(id=i),
            SimpleNamespace(source="prowlarr", protocol="torrent", seeders=20 - i),
            [],
        )
        for i in range(20)
    ]
    payload = {"verified": {"0": {"public_copy": True}}}
    for i in range(1, limit):
        assert race.next_candidate(ranked, payload, limit) == ranked[i]
        payload["verified"][str(i)] = {"public_copy": True}
    assert race.next_candidate(ranked, payload, limit) is None
    payload["verified"] = {"0": {"public_copy": False}}
    assert race.next_candidate(ranked, payload, limit) is None
    ranked[0][2].seeders = 0
    assert not race.eligible(ranked[0])
