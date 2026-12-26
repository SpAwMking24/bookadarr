# ruff: noqa: F811
"""A preferred format of an owned book is found, imported and kept beside the old copy."""

import base64
import hashlib
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from uuid import UUID

import libtorrent as lt
import pytest
from sqlalchemy import select

from app.adapters.contracts import DownloadFile, SubmissionReceipt
from app.adapters.mam import MAMRelease
from app.adapters.qbittorrent import QbitState
from app.adapters.torrent_descriptor import inspect_torrent
from app.db.models import (
    AcquisitionReason,
    AcquisitionSelection,
    AssetContains,
    DownloadAttempt,
    ImportEntry,
    Library,
    LibraryAsset,
    LibraryUpgrade,
    Operation,
    ReaderSettings,
    SourceArtifact,
    SourceResult,
    User,
    UserLibraryItem,
)
from app.domain import automatic_selection, download_attempts, library_upgrades, quick_add
from app.jobs.queue import get_queue
from app.security import encrypt_secrets
from tests.integration.test_acquisition import catalog  # noqa: F401
from tests.integration.test_acquisition_selections import selection_route  # noqa: F401
from tests.integration.test_automatic_acquisition import (
    test_search_to_automatic_download_and_confirmed_member_library as original_import,
)
from tests.integration.test_automatic_dispatch import authorized  # noqa: F401
from tests.integration.test_automatic_selection import source  # noqa: F401
from tests.integration.test_download_reviews import review_account  # noqa: F401
from tests.integration.test_import_destinations import route as destination_route  # noqa: F401
from tests.integration.test_import_execution import ready_route  # noqa: F401
from tests.integration.test_quick_add import defaults
from tests.media_fixtures import epub

pytestmark = pytest.mark.integration


async def test_preferred_format_is_imported_beside_the_owned_copy(
    client, admin, database, ready_route, review_account, monkeypatch
):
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
    old_files = {
        p: (p.read_bytes(), p.stat().st_ino) for p in ready_route["target"].rglob("*.epub")
    }
    async with database() as db:
        original = await db.scalar(select(AcquisitionSelection))
        old_entry = await db.scalar(select(ImportEntry))
        old_attempt = await db.scalar(select(DownloadAttempt))
        old_artifact = await db.get(SourceArtifact, original.artifact_id)
        search_id = UUID(original.frozen["automatic_selection"]["search_id"])
        search_result = await db.scalar(select(SourceResult))
    async with database() as db, db.begin():
        # The owned copy is a MOBI, and this reader prefers EPUB.
        asset = await db.get(LibraryAsset, old_entry.asset_id)
        asset.files = [{**item, "path": "/old/book.mobi", "format": "mobi"} for item in asset.files]
        owner = await db.get(User, original.owner_id)
        db.add(ReaderSettings(user_id=owner.id, upgrade_ebooks=False))
    await library_upgrades.run()
    async with database() as db:
        assert not await db.scalar(select(LibraryUpgrade.id))
    async with database() as db, db.begin():
        (await db.get(ReaderSettings, original.owner_id)).upgrade_ebooks = True
    await library_upgrades.run()
    async with database() as db:
        upgrade = await db.scalar(select(LibraryUpgrade))
        assert upgrade and upgrade.state == "active"
        operation = await db.get(Operation, upgrade.operation_id)
        assert operation.status == "queued", operation.message
        specification = operation.payload["command"]["specification"]
        assert specification["upgrade_from"] == [str(old_entry.asset_id)]
        assert "epub" not in specification["download_constraints"]["blocked_formats"]
        search_id = UUID(operation.payload["search_id"])
    await library_upgrades.run()
    async with database() as db:
        assert len(list(await db.scalars(select(LibraryUpgrade)))) == 1
    replacement_file = ready_route["source"] / "replacement.epub"
    epub(replacement_file, isbn="9781234567897")
    content = replacement_file.read_bytes()
    raw = lt.bencode(
        {
            b"info": {
                b"name": replacement_file.name.encode(),
                b"length": len(content),
                b"piece length": 16384,
                b"pieces": b"".join(
                    hashlib.sha1(content[pos : pos + 16384]).digest()
                    for pos in range(0, len(content), 16384)
                ),
            }
        }
    )
    descriptor = await inspect_torrent(raw)
    release = MAMRelease.model_validate(
        {
            **old_artifact.release_snapshot,
            "source_id": "503",
            "size_bytes": len(content),
            "observed_at": datetime.now(UTC).isoformat(),
        }
    )
    async with database() as db, db.begin():
        artifact = SourceArtifact(
            owner_id=original.owner_id,
            source_key="mam",
            source_id="503",
            source_generation=search_result.source_generation,
            sha256=descriptor.artifact_sha256,
            descriptor=descriptor.model_dump(mode="json"),
            release_snapshot=release.model_dump(mode="json"),
            encrypted_content=encrypt_secrets({"torrent": base64.b64encode(raw).decode()}),
        )
        db.add(artifact)
        db.add(
            SourceResult(
                owner_id=original.owner_id,
                operation_id=search_id,
                source_key="mam",
                source_generation=search_result.source_generation,
                expires_at=datetime.now(UTC) + timedelta(minutes=25),
                encrypted_reference=encrypt_secrets({"link": None}),
                release_snapshot=release.model_dump(mode="json"),
            )
        )
        await db.flush()
        artifact_id = artifact.id

    async def resolve(*args, **kwargs):
        return artifact_id, release

    monkeypatch.setattr(automatic_selection, "resolve_candidate", resolve)

    class ReplacementClient:
        def __init__(self):
            self.states, self.submits = [], 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def capabilities(self):
            pass

        async def find(self, **kwargs):
            return self.states

        async def submit(self, content, *, attempt_tag, save_path, category):
            self.submits += 1
            self.states = [
                QbitState(
                    external_id=descriptor.infohash_v1,
                    infohash_v1=descriptor.infohash_v1,
                    state="uploading",
                    completed=True,
                    save_path=save_path,
                    tags={attempt_tag},
                    category=category,
                    auto_managed=False,
                    progress=1,
                    total_bytes=descriptor.torrent_bytes,
                    all_files_selected=True,
                    files=[
                        DownloadFile(relative_path=f.path, size_bytes=f.size_bytes, complete=True)
                        for f in descriptor.files
                    ],
                )
            ]
            return SubmissionReceipt()

    replacement = ReplacementClient()
    monkeypatch.setattr(download_attempts, "QbitClient", lambda *args: replacement)
    async with database() as db, db.begin():
        search = await db.get(Operation, search_id)
        payload = deepcopy(search.payload)
        payload["workers"] = {}
        payload.pop("catalog_preparation", None)
        for unit in payload["sources"].values():
            unit.update(state="completed", count=1, message="Fixture results")
        search.payload, search.status = payload, "completed"
    await quick_add.run(operation.id)
    async with database() as db:
        current = await db.get(Operation, operation.id)
        assert current.status == "running", current.message
        child = UUID(current.payload["slots"]["ebook"]["operation_id"])
    await automatic_selection.run(child)
    await quick_add.run(operation.id)
    await get_queue().run_worker_async(
        wait=False, concurrency=1, listen_notify=False, install_signal_handlers=False
    )
    async with database() as db:
        current = await db.get(Operation, operation.id)
        assert current.status == "completed", current.message
        entries = list(await db.scalars(select(ImportEntry).order_by(ImportEntry.created_at)))
        assert len(entries) == 2, [(e.state, e.message) for e in entries]
        assert all(e.state == "confirmed" for e in entries), [(e.state, e.message) for e in entries]
        assert entries[1].asset_id != old_entry.asset_id
        assert (await db.get(DownloadAttempt, old_attempt.id)).state != "held"
    await library_upgrades.run()
    async with database() as db:
        assert (await db.scalar(select(LibraryUpgrade))).state == "done"
    assert replacement.submits == 1
    assert len(list(ready_route["target"].rglob("*.epub"))) == 2
    for path, (data, inode) in old_files.items():
        assert path.read_bytes() == data and path.stat().st_ino == inode


async def test_upgrade_that_finds_nothing_waits_and_stays_withdrawn(
    client, database, authorized, catalog
):
    async with database() as db, db.begin():
        library = Library(
            integration_id=(await db.get(Library, catalog["library"])).integration_id,
            external_id="old-audio",
            name="Audio",
        )
        db.add(library)
        await db.flush()
        asset = LibraryAsset(
            library_id=library.id,
            external_id="old-mp3",
            version_id=catalog["versions"][1],
            medium="audio",
            state="present",
            full_content=True,
            files=[{"path": "/audio/old.mp3", "format": "mp3"}],
        )
        db.add(asset)
        await db.flush()
        db.add(AssetContains(asset_id=asset.id, work_id=catalog["work"], verified=True))
        intent_owner = await db.scalar(select(SourceResult.owner_id))
        db.add(UserLibraryItem(user_id=intent_owner, work_id=catalog["work"], medium="audio"))
        db.add(ReaderSettings(user_id=intent_owner, upgrade_audio=True))
    await defaults(client, authorized)
    await library_upgrades.run()
    async with database() as db, db.begin():
        upgrade = await db.scalar(select(LibraryUpgrade))
        operation = await db.get(Operation, upgrade.operation_id)
        operation.status = "held"
        operation.updated_at = datetime.now(UTC) - timedelta(days=2)
    # The ordinary half-hourly retry never picks an upgrade up.
    await quick_add.schedule_retries()
    await library_upgrades.run()
    async with database() as db:
        upgrade = await db.scalar(select(LibraryUpgrade))
        assert upgrade.state == "waiting" and upgrade.round == 1
        assert upgrade.next_check_at > datetime.now(UTC) + timedelta(days=29)
        intent_id = UUID((await db.get(Operation, upgrade.operation_id)).payload["intent_id"])
        assert not await db.scalar(
            select(AcquisitionReason.id).where(
                AcquisitionReason.intent_id == intent_id, AcquisitionReason.active.is_(True)
            )
        )
        operations = select(Operation.id).where(Operation.kind == quick_add.KIND)
        assert len(list(await db.scalars(operations))) == 1
