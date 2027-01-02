# ruff: noqa: F811
"""A reported owned book is replaced through real inspection/publication, preserving its copy."""

import base64
import hashlib
from datetime import UTC, datetime, timedelta
from uuid import UUID

import libtorrent as lt
import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.adapters.contracts import DownloadFile, SubmissionReceipt
from app.adapters.mam import MAMRelease
from app.adapters.qbittorrent import QbitState
from app.adapters.torrent_descriptor import inspect_torrent
from app.db.models import (
    AcquisitionSelection,
    DownloadAttempt,
    DownloadRecovery,
    ImportEntry,
    SourceArtifact,
    SourceResult,
)
from app.domain import automatic_selection, download_attempts, download_recovery
from app.domain.download_reviews import validate_inspection
from app.jobs.queue import get_queue
from app.security import encrypt_secrets
from tests.integration.test_automatic_acquisition import (
    test_search_to_automatic_download_and_confirmed_member_library as original_import,
)
from tests.integration.test_download_reviews import review_account  # noqa: F401
from tests.integration.test_import_destinations import route as destination_route  # noqa: F401
from tests.integration.test_import_execution import ready_route  # noqa: F401
from tests.media_fixtures import epub

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("medium", ["audio", "ebook"])
async def test_language_only_known_edition_preserves_download_for_preview(
    client, admin, database, ready_route, review_account, monkeypatch, medium
):
    from app.db.models import AutomaticImport, Work
    from app.domain.reconsider_imports import LANGUAGE_ONLY
    from tests.integration import test_automatic_acquisition as acquisition
    from tests.media_fixtures import audio

    work_id = UUID(ready_route["plan"]["document"]["groups"][0]["work_id"])
    async with database() as db, db.begin():
        (await db.get(Work, work_id)).language = "en"
    prepare = acquisition.prepare_audio_route

    async def other_audio(client, database, route, work_id, source):
        await prepare(client, database, route, work_id, source)
        source.unlink()
        audio(source, tags={"isbn": "9781234567897", "language": "fr"})

    def other_ebook(path, **options):
        epub(path, language="fr", **options)

    monkeypatch.setattr(acquisition, "prepare_audio_route", other_audio)
    monkeypatch.setattr(acquisition, "epub", other_ebook)
    await original_import(
        client,
        admin,
        database,
        ready_route,
        review_account,
        monkeypatch,
        medium,
        False,
        False,
        expect_rejected=True,
    )
    async with database() as db:
        receipt = await db.scalar(select(AutomaticImport))
        assert receipt.message == LANGUAGE_ONLY, receipt.message
        assert not receipt.evidence.get("release_rejection")
        assert not await db.scalar(select(DownloadRecovery.id))
        selection = await db.scalar(select(AcquisitionSelection))
        reviewer = review_account[0]
        target = (await reviewer.get(f"/api/requests/{selection.intent_id}")).json()["targets"][0]
        assert target["needs_review"] and target["inspection_id"], target
        base = f"/api/organization/inspections/{target['inspection_id']}"
        review = (await reviewer.get(base)).json()
        assert review["download"]["file_conflicts"] == [LANGUAGE_ONLY]
        preview = f"{base}/preview/0?revision={review['snapshot']['revision']}"
        response = await reviewer.get(preview, headers={"Range": "bytes=0-0"})
        assert response.status_code == 206
        assert len(response.content) == 1
        grouping = (await reviewer.get(base + "/grouping")).json()
        decision = {
            "attempt_id": review["download"]["attempt_id"],
            "inspection_revision": review["snapshot"]["revision"],
            "grouping_revision": grouping["revision"],
            "reviewed_language": "fr",
        }
        url = base + "/decline-audio"
        assert (await client.post(url, json=decision)).status_code == 403
        assert (
            await reviewer.post(url, json={**decision, "reviewed_language": "en"})
        ).status_code == 409
        stale = {**decision, "inspection_revision": "0" * 64}
        assert (await reviewer.post(url, json=stale)).status_code == 409
        if medium != "audio":
            assert (await reviewer.post(url, json=decision)).status_code == 409
            return
        from app.db.models import ReleaseBlock

        result = await reviewer.post(url, json=decision)
        assert result.status_code == 204, result.text
        assert (await reviewer.post(url, json=decision)).status_code == 204
        async with database() as check:
            recovery = (await check.scalars(select(DownloadRecovery))).one()
            assert recovery.state == "queued" and recovery.job_id
            assert recovery.evidence["declined_audio"] == decision
            assert download_recovery.keep_searching(recovery, selection)
            block = (await check.scalars(select(ReleaseBlock))).one()
            assert block.active and block.medium == "audio" and not block.automatic
            assert not await check.scalar(select(ImportEntry.id))
        card = (await reviewer.get(f"/api/requests/{selection.intent_id}")).json()
        queued = card["targets"][0]
        assert not queued["needs_review"] and queued["selection_status"] == "waiting", queued
        assert (await reviewer.get(base)).status_code == 409


@pytest.mark.parametrize("case", ["review", "changed", "wrong"])
async def test_expired_edition_rejection_rechecks_file_before_replacement(
    client, admin, database, ready_route, review_account, monkeypatch, case
):
    from app.db.models import ReleaseBlock, Work
    from app.domain import reconsider_imports
    from app.importing import automatic
    from tests.integration import test_automatic_acquisition as acquisition

    async def old_matcher(*args):
        raise HTTPException(
            422,
            "No catalog edition of this format matches. "
            "Search for the book and add an edition from the file",
        )

    def english(path, **kwargs):
        epub(path, language="en", **kwargs)

    with monkeypatch.context() as old:
        old.setattr(download_recovery, "AUTOMATIC_REPLACEMENTS", 0)
        old.setattr(automatic, "plan_ready", old_matcher)
        old.setattr(acquisition, "epub", english)
        await original_import(
            client,
            admin,
            database,
            ready_route,
            review_account,
            monkeypatch,
            "ebook",
            False,
            False,
            missing_ebook=True,
            expect_rejected=True,
            counterfeit=case == "wrong",
        )
    async with database() as db, db.begin():
        recovery = await db.scalar(select(DownloadRecovery))
        assert recovery.reason.startswith(reconsider_imports.EDITION_REJECTION)
        selection = await db.get(AcquisitionSelection, recovery.selection_id)
        intent_id = selection.intent_id
        (await db.get(Work, UUID(selection.frozen["origin_work_id"]))).language = "und"
        await download_recovery.hold(db, recovery, automatic_selection.EXPIRED_RESULTS)
    source = ready_route["source"] / "selected.epub"
    if case == "changed":
        epub(source, title="Changed file")
    await download_recovery.schedule()
    await reconsider_imports.reconsider()
    await reconsider_imports.reconsider()
    await download_recovery.schedule()
    reviewer = review_account[0]
    target = (await reviewer.get(f"/api/requests/{intent_id}")).json()["targets"][0]
    async with database() as db:
        recovery = await db.scalar(select(DownloadRecovery))
        assert (await db.scalar(select(ReleaseBlock))).active
        assert not await db.scalar(select(ImportEntry.id))
        assert len(list(await db.scalars(select(DownloadAttempt)))) == 1
        if case != "review":
            assert recovery.state == "queued" and recovery.evidence.get("retry_at")
            assert not target["needs_review"] and not target["inspection_id"]
            assert target["selection_status"] == "waiting", target
            return
        assert recovery.state == "reconsidered", recovery.evidence
        assert target["inspection_id"] and target["needs_review"], target
        base = f"/api/organization/inspections/{target['inspection_id']}"
        review = (await reviewer.get(base)).json()
        assert review["snapshot"]["files"][0]["path"] == "selected.epub"
        preview = f"{base}/preview/0?revision={review['snapshot']['revision']}"
        assert (await reviewer.get(preview)).content == source.read_bytes()
        assert (await client.get(preview)).status_code == 403


@pytest.mark.parametrize(
    "case", ["match", "language", "changed", "previously_checked", "missing", "restored"]
)
async def test_reconsider_numbered_series_prefix_without_new_transfer(
    client, admin, database, ready_route, review_account, monkeypatch, case
):
    from app.db.models import Version, Work
    from app.domain import reconsider_imports
    from app.importing import linked_download
    from tests.integration import test_automatic_acquisition as acquisition

    def numbered(path, **kwargs):
        kwargs.setdefault("title", "Coastal Detectives 04 - First Harbor")
        kwargs.setdefault("author", "Morgan, Alex")
        if case != "match":
            kwargs["language"] = "en"
        epub(path, **kwargs)

    with monkeypatch.context() as old:
        old.setattr(download_recovery, "AUTOMATIC_REPLACEMENTS", 0)
        old.setattr(acquisition, "epub", numbered)
        old.setattr(linked_download, "numbered_book_prefix", lambda *args: False)
        await original_import(
            client,
            admin,
            database,
            ready_route,
            review_account,
            monkeypatch,
            "ebook",
            False,
            False,
            missing_ebook=True,
            expect_rejected=True,
        )
    async with database() as db, db.begin():
        recovery = await db.scalar(select(DownloadRecovery))
        assert recovery.reason.startswith(reconsider_imports.TITLE_REJECTION), recovery.reason
        recovery.evidence = {
            **recovery.evidence,
            "series_prefix_checked": True,
            "series_rules": 1 if case == "match" else 2,
            "recheck_reason": "The files name a different author"
            if case == "match"
            else reconsider_imports.LANGUAGE_ONLY,
        }
        if case == "previously_checked":
            recovery.evidence = {
                **recovery.evidence,
                "language_review_checked": True,
                "recheck_reason": "Import planner found no eligible edition or file group",
            }
            await download_recovery.hold(
                db,
                recovery,
                "No release qualified for automatic download. This release is blocklisted",
            )
        intent_id = (await db.get(AcquisitionSelection, recovery.selection_id)).intent_id
        if case != "match":
            work_id = UUID(ready_route["plan"]["document"]["groups"][0]["work_id"])
            (await db.get(Work, work_id)).language = "und"
    if case == "previously_checked":
        await download_recovery.schedule()
        async with database() as db:
            assert (await db.scalar(select(DownloadRecovery))).state == "held"
    card = (await client.get(f"/api/requests/{intent_id}")).json()
    target = next(t for t in card["targets"] if t["slot"] == "ebook")
    assert target["review_message"] == (
        "The files name a different author."
        if case == "match"
        else "Bookadarr rechecked the saved files but couldn’t verify a single matching edition."
        if case == "previously_checked"
        else "The files use a different language."
    )
    source = ready_route["source"] / "selected.epub"
    if case == "changed":
        epub(source, title="Changed file")
    await reconsider_imports.reconsider()
    await reconsider_imports.reconsider()
    if case == "previously_checked":
        await download_recovery.schedule()
    await get_queue().run_worker_async(
        wait=False, concurrency=1, listen_notify=False, install_signal_handlers=False
    )
    async with database() as db:
        recovery = await db.scalar(select(DownloadRecovery))
        if case != "match":
            from app.db.models import ReleaseBlock

            assert not await db.scalar(select(ImportEntry.id))
            assert (await db.scalar(select(ReleaseBlock))).active
            assert len(list(await db.scalars(select(DownloadAttempt)))) == 1
            assert recovery.evidence.get("language_review_checked")
            if case == "changed":
                assert recovery.state == "held"
                return
            assert recovery.state == "reconsidered", recovery.evidence.get("recheck_reason")
            reviewer = review_account[0]
            card = (await reviewer.get(f"/api/requests/{intent_id}")).json()
            target = next(t for t in card["targets"] if t["slot"] == "ebook")
            assert target["inspection_id"] and target["needs_review"], target
            base = f"/api/organization/inspections/{target['inspection_id']}"
            review = (await reviewer.get(base)).json()
            assert review["download"]["file_conflicts"] == [reconsider_imports.LANGUAGE_ONLY]
            if case in {"missing", "restored"}:
                from app.db.models import AutomaticImport

                contents = source.read_bytes()
                source.unlink()
                async with database() as check, check.begin():
                    receipt = await check.scalar(select(AutomaticImport))
                    receipt.evidence = {**receipt.evidence, "preview_checked": None}
                await reconsider_imports.reconsider()
                card = (await reviewer.get(f"/api/requests/{intent_id}")).json()
                queued = next(t for t in card["targets"] if t["slot"] == "ebook")
                assert not queued["needs_review"] and not queued["inspection_id"], queued
                assert queued["selection_status"] == "waiting"
                counts = (await reviewer.get("/api/requests/counts")).json()
                assert counts["review"] == counts["importing"] == 0, counts
                async with database() as check, check.begin():
                    receipt = await check.scalar(select(AutomaticImport))
                    assert receipt.evidence["preview_missing_since"]
                    past = (datetime.now(UTC) - timedelta(minutes=6)).isoformat()
                    receipt.evidence = {
                        **receipt.evidence,
                        "preview_checked": past,
                        "preview_missing_since": past,
                    }
                if case == "restored":
                    source.write_bytes(contents)
                await reconsider_imports.reconsider()
                async with database() as check:
                    recovered = await check.scalar(select(DownloadRecovery))
                    assert (await check.scalar(select(ReleaseBlock))).active
                    assert not await check.scalar(select(ImportEntry.id))
                    if case == "missing":
                        assert recovered.state == "queued" and recovered.evidence["retry_at"]
                    else:
                        assert recovered.state == "reconsidered"
                        assert not (await check.scalar(select(AutomaticImport))).evidence.get(
                            "preview_unavailable"
                        )
                return
            if case == "previously_checked":
                # The review can be reopened after storage was restored or remounted.
                restored = source.with_suffix(".restored")
                restored.write_bytes(source.read_bytes())
                restored.replace(source)
            preview = f"{base}/preview/0?revision={review['snapshot']['revision']}"
            assert (await reviewer.get(preview)).content == source.read_bytes()
            assert (await client.get(preview)).status_code == 403
            grouping = (await reviewer.get(base + "/grouping")).json()
            selection = {
                "work_id": str(work_id),
                "group_key": grouping["content"]["groups"][0]["key"],
                "reviewed_language": "en",
            }
            edition = {**selection, "grouping_revision": grouping["revision"]}
            reply = await reviewer.post(base + "/editions", json=edition)
            assert reply.status_code == 200, reply.text
            version_id = reply.json()["version_id"]
            repeat = await reviewer.post(base + "/editions", json=edition)
            assert repeat.json()["version_id"] == version_id
            settings = (await reviewer.get("/api/organization/settings")).json()
            dest = review["download"]["destination_id"]
            body = {
                "inspection_revision": review["snapshot"]["revision"],
                "grouping_revision": grouping["revision"],
                "profile_revision": settings["revision"],
                "include_covers": True,
                "destinations": {"ebook": dest},
                "selections": [
                    {
                        **selection,
                        "version_id": version_id,
                        "full_content": True,
                        "contents_confirmed": False,
                    }
                ],
            }
            reply = await reviewer.post(base + "/plans", json=body)
            assert reply.status_code == 201, reply.text
            plan = reply.json()
            repeat = await reviewer.post(base + "/plans", json=body)
            assert repeat.json()["id"] == plan["id"], repeat.text
            destinations = (await reviewer.get("/api/organization/destinations")).json()
            destination = next(d for d in destinations if d["id"] == dest)
            from tests.integration.test_import_execution import start

            route = {"plan": plan, "plan_id": plan["id"], "destination": destination}
            reply = await start(reviewer, route)
            assert reply.status_code == 202, reply.text
            assert (await start(reviewer, route)).json()["id"] == reply.json()["id"]
            await get_queue().run_worker_async(
                wait=False, concurrency=1, listen_notify=False, install_signal_handlers=False
            )
            async with database() as check:
                entries = list(await check.scalars(select(ImportEntry)))
                assert len(entries) == 1 and entries[0].state == "confirmed"
            return
        assert recovery.state == "reconsidered", recovery.evidence.get("recheck_reason")
        assert len(list(await db.scalars(select(DownloadAttempt)))) == 1
        entries = list(await db.scalars(select(ImportEntry)))
        assert len(entries) == 1 and entries[0].state == "confirmed"
        assert (await db.get(Version, entries[0].version_id)).title == "First Harbor"


@pytest.mark.parametrize("case", ["new", "held", "changed"])
async def test_title_only_ebook_imports_once_without_catalog_edition(
    client, admin, database, ready_route, review_account, monkeypatch, case
):
    from app.db.models import AutomaticImport
    from app.domain import reconsider_imports
    from app.importing import automatic
    from tests.integration import test_automatic_acquisition as acquisition

    def without_author(path, **kwargs):
        epub(path, author="", **kwargs)

    planner = automatic.plan_ready

    async def title_only(db, row, selection, *args):
        selection.frozen = {
            **selection.frozen,
            "release": {**selection.frozen["release"], "title": "First Harbor", "authors": []},
        }
        if case == "new":
            return await planner(db, row, selection, *args)
        row.state = "held"
        row.message = "The file could not be verified against the requested edition."

    with monkeypatch.context() as old:
        old.setattr(acquisition, "epub", without_author)
        old.setattr(automatic, "plan_ready", title_only)
        await original_import(
            client,
            admin,
            database,
            ready_route,
            review_account,
            monkeypatch,
            "ebook",
            False,
            False,
            missing_ebook=True,
            expect_rejected=case != "new",
        )
    if case == "changed":
        epub(ready_route["source"] / "selected.epub", title="Other book")
    await reconsider_imports.reconsider()
    await reconsider_imports.reconsider()
    await get_queue().run_worker_async(
        wait=False, concurrency=1, listen_notify=False, install_signal_handlers=False
    )
    async with database() as db:
        receipt = await db.scalar(select(AutomaticImport))
        assert receipt.evidence.get("title_format_checked"), receipt.message
        assert len(list(await db.scalars(select(DownloadAttempt)))) == 1
        entries = list(await db.scalars(select(ImportEntry)))
        if case == "changed":
            assert not entries and receipt.state == "held"
        else:
            assert len(entries) == 1 and entries[0].state == "confirmed", receipt.message


@pytest.mark.parametrize(
    "case", ["valid", "merged", "wrong", "manual", "withdrawn", "changed", "missing"]
)
async def test_reconsider_saved_inspection_once_per_revision(
    client, admin, database, ready_route, review_account, monkeypatch, case
):
    from app.db.models import AcquisitionReason, ReleaseBlock
    from app.domain import quick_add, reconsider_imports
    from app.importing import automatic

    accepted = case in {"valid", "merged"}

    async def previous_matcher(*args):
        raise HTTPException(422, "Previous matcher could not identify this release")

    with monkeypatch.context() as old:
        old.setattr(download_recovery, "AUTOMATIC_REPLACEMENTS", 0)
        old.setattr(automatic, "plan_ready", previous_matcher)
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
            counterfeit=case == "wrong",
            expect_rejected=True,
        )
    await reconsider_imports.reconsider()
    async with database() as db, db.begin():
        recovery = await db.scalar(select(DownloadRecovery))
        assert recovery.state == "held"
        assert recovery.evidence["match_rules"] == quick_add.MATCH_RULES
        if case == "manual":
            (await db.scalar(select(ReleaseBlock))).automatic = False
        if case == "withdrawn":
            for reason in await db.scalars(select(AcquisitionReason)):
                reason.active = False
        if case == "valid":
            recovery.evidence = {k: v for k, v in recovery.evidence.items() if k != "match_rules"}
        if case == "merged":
            from app.db.models import Work

            selection = await db.get(AcquisitionSelection, recovery.selection_id)
            work = await db.get(Work, UUID(selection.frozen["origin_work_id"]))
            work.language = "eee"
            old_work = Work(
                title=work.title, authors=work.authors, language="en", redirect_to=work.id
            )
            db.add(old_work)
            await db.flush()
            selection.frozen = {**selection.frozen, "origin_work_id": str(old_work.id)}
    source = ready_route["source"] / "selected.epub"
    if case == "changed":
        epub(source, title="Another title")
    if case == "missing":
        source.unlink()
    monkeypatch.setattr(quick_add, "MATCH_RULES", quick_add.MATCH_RULES + 1)
    await reconsider_imports.reconsider()
    await reconsider_imports.reconsider()
    async with database() as db:
        recovery = await db.scalar(select(DownloadRecovery))
        assert recovery.evidence["match_rules"] == quick_add.MATCH_RULES
        assert len(list(await db.scalars(select(DownloadAttempt)))) == 1
        assert recovery.state == ("reconsidered" if accepted else "held")
        assert bool(recovery.evidence.get("recheck_reason")) is not accepted
        assert (await db.scalar(select(ReleaseBlock))).active == (not accepted)
        assert len(list(await db.scalars(select(ImportEntry)))) == int(accepted)
    if accepted:
        await get_queue().run_worker_async(
            wait=False, concurrency=1, listen_notify=False, install_signal_handlers=False
        )
        async with database() as db:
            entry = await db.scalar(select(ImportEntry))
            assert entry.state == "confirmed", entry.message


async def test_reported_owned_copy_gets_a_new_confirmed_import_without_deleting_library_files(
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
    reply = await client.post(
        "/api/acquisition/recovery/reports",
        json={
            "selection_id": str(original.id),
            "asset_id": str(old_entry.asset_id),
            "reason": "wrong-book",
        },
    )
    assert reply.status_code == 202, reply.text
    recovery_id = UUID(reply.json()[0]["id"])
    async with database() as db:
        with pytest.raises(HTTPException, match="release was rejected"):
            await validate_inspection(db, old_attempt.inspection_id)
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
            source_generation=1,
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
                source_generation=1,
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
    await download_recovery.run(recovery_id)
    async with database() as db:
        row = await db.get(DownloadRecovery, recovery_id)
        assert row.state == "selecting", row.message
        replacement_id = row.replacement_id
    await automatic_selection.run(replacement_id)
    await download_recovery.run(recovery_id)
    await get_queue().run_worker_async(
        wait=False, concurrency=1, listen_notify=False, install_signal_handlers=False
    )
    async with database() as db:
        row = await db.get(DownloadRecovery, recovery_id)
        assert row.state == "retried", row.message
        entries = list(await db.scalars(select(ImportEntry).order_by(ImportEntry.created_at)))
        assert len(entries) == 2, [(e.state, e.message) for e in entries]
        assert all(e.state == "confirmed" for e in entries), [(e.state, e.message) for e in entries]
        assert entries[1].asset_id != old_entry.asset_id
        assert (await db.get(DownloadAttempt, old_attempt.id)).state == "held"
    assert replacement.submits == 1
    assert len(list(ready_route["target"].rglob("*.epub"))) == 2
    for path, (data, inode) in old_files.items():
        assert path.read_bytes() == data and path.stat().st_ino == inode


async def test_reported_imported_pack_reopens_every_members_request(
    client, admin, database, ready_route, review_account, monkeypatch
):
    from app.db.models import ReportedDownloadAsset, Version

    await original_import(
        client,
        admin,
        database,
        ready_route,
        review_account,
        monkeypatch,
        "ebook",
        False,
        request_limits=True,
        series_pack=True,
        automatic_group=True,
    )
    async with database() as db:
        members = list(await db.scalars(select(AcquisitionSelection)))
        assert len(members) == 2
        asset_id = await db.scalar(
            select(ImportEntry.asset_id)
            .join(Version)
            .where(Version.work_id == UUID(members[0].frozen["origin_work_id"]))
        )
    reply = await client.post(
        "/api/acquisition/recovery/reports",
        json={
            "selection_id": str(members[0].id),
            "asset_id": str(asset_id),
            "reason": "wrong-book",
        },
    )
    assert reply.status_code == 202, reply.text
    async with database() as db:
        exclusions = list(await db.scalars(select(ReportedDownloadAsset)))
        assert len(exclusions) == 2
        recoveries = list(await db.scalars(select(DownloadRecovery)))
        assert len(recoveries) == 2
        attempt = await db.scalar(select(DownloadAttempt))
    for member in members:
        detail = await client.get(
            f"/api/acquisition/downloads/{attempt.id}",
            params={"work_id": member.frozen["origin_work_id"]},
        )
        assert detail.status_code == 200, detail.text
        assert detail.json()["selection_id"] == str(member.id)
        assert detail.json()["attempt_chain"][0]["selection_id"] == str(member.id)
    for recovery in recoveries:
        await download_recovery.run(recovery.id)
    async with database() as db:
        for recovery in await db.scalars(select(DownloadRecovery)):
            assert recovery.state in {"searching", "selecting"}, recovery.message
        assert set(await db.scalars(select(ImportEntry.state))) == {"confirmed"}
    assert len(list(ready_route["target"].rglob("*.epub"))) == 2


async def test_wrong_book_inspection_creates_blocklist_and_replacement_command(
    client, admin, database, ready_route, review_account, monkeypatch
):
    from app.db.models import ReleaseBlock

    await original_import(
        client,
        admin,
        database,
        ready_route,
        review_account,
        monkeypatch,
        "ebook",
        False,
        request_limits=True,
        series_pack=True,
        counterfeit=True,
    )
    async with database() as db:
        block = await db.scalar(select(ReleaseBlock))
        recovery = await db.scalar(select(DownloadRecovery))
        assert block and block.active
        assert recovery and recovery.search_id
        assert recovery.reason.startswith("Inspected release rejected")
        assert not await db.scalar(select(ImportEntry.id))
