# ruff: noqa: F401, F811
from uuid import UUID

import pytest
from sqlalchemy import select

from app.db.models import (
    AcquisitionReservation,
    AcquisitionTarget,
    AssetContains,
    DownloadAttempt,
    DownloadIdentityClaim,
    Library,
    LibraryAsset,
    ProviderObject,
    User,
)
from app.domain import download_attempts
from app.domain.acquisition import RequestSpec, assess
from tests.integration.test_acquisition import body, catalog, request
from tests.integration.test_acquisition_selections import selection_route
from tests.integration.test_download_attempts import downloader, row, selected, start

pytestmark = pytest.mark.integration


async def observe(database, catalog, *, medium="audio", linked=True, **extra):
    async with database() as db, db.begin():
        library = await db.get(Library, catalog["library"])
        fmt = "m4b" if medium == "audio" else "epub"
        files = [
            {"path": f"/library/Writer/Harbor/001 - Harbor.{fmt}", "format": fmt, "size": 312592436}
        ]
        snapshot = dict(
            id="existing",
            library_id=library.external_id,
            title="Harbor",
            authors=["Writer"],
            narrators=["Reader A"],
            read_issues=["narrators"],
            language="en",
            **{medium: files, f"full_{medium}": True},
        )
        snapshot.update(extra)
        if medium == "ebook":
            (await db.get(LibraryAsset, catalog["asset"])).state = "moved"
        asset = LibraryAsset(
            library_id=library.id,
            external_id="existing",
            medium=medium,
            state="present",
            match_status="needs-review",
            full_content=False,
            files=files,
            metadata_snapshot=snapshot,
            title=snapshot["title"],
            version_id=catalog["versions"][int(medium == "audio")] if linked else None,
        )
        db.add(asset)
        await db.flush()
        db.add(
            ProviderObject(
                provider=f"abs:{library.integration_id}",
                kind=f"item:{medium}",
                external_id="existing",
                match_status="needs-review",
                work_id=catalog["work"] if linked else None,
            )
        )
        if linked:
            db.add(AssetContains(asset_id=asset.id, work_id=catalog["work"], verified=False))
        return asset.id


@pytest.mark.parametrize("medium,linked", [("audio", True), ("ebook", False)])
async def test_review_before_reserving_then_confirm_existing_copy(
    client, admin, database, catalog, medium, linked
):
    identifier = await observe(database, catalog, medium=medium, linked=linked)
    saved = (await request(client, body(catalog, medium)))["request"]
    target = saved["targets"][0]
    assert target["state"] == "awaiting-inventory" and target["needs_review"]
    assert target["review_asset_id"] == str(identifier)
    async with database() as db:
        assert not await db.scalar(select(AcquisitionReservation.id))
        assert not await db.scalar(select(DownloadAttempt.id))
        assert not (await db.get(LibraryAsset, identifier)).full_content
    review = (await client.get("/api/requests?status=review")).json()
    assert [r["id"] for r in review["items"]] == [saved["id"]]
    assets = (
        await client.get(f"/api/library/assets?asset_id={identifier}&needs_review=true")
    ).json()
    assert [a["id"] for a in assets["items"]] == [str(identifier)]
    response = await client.post(
        f"/api/library/assets/{identifier}/match",
        json={
            "expected_revision": assets["items"][0]["match_revision"],
            "work_id": str(catalog["work"]),
            "whole_book": True,
        },
    )
    assert response.status_code == 204, response.text
    current = (await client.get("/api/requests/" + saved["id"])).json()
    assert current["targets"][0]["state"] == "satisfied"
    assert not current["targets"][0]["needs_review"]


@pytest.mark.parametrize(
    "changes",
    [
        {"full_audio": False},
        {"invalid": True},
        {"missing": True},
        {"authors": ["Other"]},
        {"title": "Harbor 2"},
        {"title": "Harbor (1 of 2)"},
    ],
)
async def test_invalid_partial_or_different_file_does_not_block(database, catalog, admin, changes):
    await observe(database, catalog, **changes)
    async with database() as db:
        user = await db.get(User, UUID(admin["id"]))
        targets = await assess(db, user, catalog["work"], RequestSpec(mode="both"))
        assert [t["state"] for t in targets] == ["satisfied", "wanted"]


async def test_explicit_differences_and_unmatch_allow_download(database, catalog, admin):
    identifier = await observe(database, catalog)
    async with database() as db, db.begin():
        user = await db.get(User, UUID(admin["id"]))
        for options in [
            {"language": "fr"},
            {"required_narrators": ["Reader B"]},
            {"upgrade_from": [identifier]},
            {"audio_version_id": catalog["versions"][2]},
        ]:
            targets = await assess(db, user, catalog["work"], RequestSpec(mode="audio", **options))
            assert targets[0]["state"] == "wanted"
        from app.domain.corrections import correct_asset

        await correct_asset(db, user.id, identifier, None)
        targets = await assess(db, user, catalog["work"], RequestSpec(mode="audio"))
        assert targets[0]["state"] == "wanted"


async def test_copy_found_after_selection_blocks_final_submission(
    client, database, catalog, selected, downloader, selection_route
):
    saved = (await start(client, selected)).json()
    downloader.before_find = lambda: observe(database, catalog)
    await download_attempts.run(UUID(saved["id"]))
    assert "submit" not in downloader.calls
    attempt = await row(database, saved["id"])
    assert not attempt.external_may_exist and attempt.state == "cancelled"
    async with database() as db:
        assert not await db.scalar(select(DownloadIdentityClaim.active))
        assert (await db.scalar(select(AcquisitionTarget))).state == "awaiting-inventory"
    current = (await client.get("/api/requests/" + selection_route["intent_id"])).json()
    assert current["targets"][0]["review_asset_id"]
