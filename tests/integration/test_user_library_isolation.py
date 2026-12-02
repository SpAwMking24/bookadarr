"""Per-user isolated libraries backed by shared on-disk ebook and audiobook files."""

from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import select

from app.db.models import (
    AcquisitionIntent,
    AcquisitionReason,
    AcquisitionTarget,
    AssetContains,
    Integration,
    Library,
    LibraryAsset,
    LibraryGrant,
    User,
    UserLibraryItem,
    Version,
    Work,
)
from app.domain.user_library import grant_unclaimed_to_admins, grant_user_library_item
from app.main import create_app

pytestmark = pytest.mark.integration


async def _member_client(admin_client, username: str, password: str = "a long member password"):
    created = await admin_client.post(
        "/api/auth/users",
        json={
            "username": username,
            "display_name": username.title(),
            "password": password,
        },
    )
    assert created.status_code == 201, created.text
    member_data = created.json()
    member = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=create_app()),
        base_url="http://testserver",
        headers={"Origin": "http://testserver"},
    )
    login = await member.post(
        "/api/auth/login", json={"username": username, "password": password}
    )
    assert login.status_code == 200, login.text
    member.headers["X-CSRF-Token"] = login.json()["csrf_token"]
    return member, UUID(member_data["id"])


async def _seed_shared_work(db, admin_id: UUID, member_id: UUID):
    integration = Integration(
        kind="local-folder",
        name=f"Local {uuid4().hex[:6]}",
        base_url="file:///tmp/books",
        encrypted_secrets="",
        enabled=True,
        config={"root_path": "/tmp/books"},
    )
    db.add(integration)
    await db.flush()

    library = Library(
        integration_id=integration.id,
        external_id=f"lib-{uuid4().hex[:6]}",
        name="Shared Storage",
        accessible=True,
    )
    db.add(library)
    await db.flush()
    db.add(LibraryGrant(user_id=member_id, library_id=library.id))

    work = Work(
        title="The Shared Horizon",
        catalog_public=True,
    )
    db.add(work)
    await db.flush()

    ebook_version = Version(work_id=work.id, medium="ebook", language="en")
    audio_version = Version(work_id=work.id, medium="audio", language="en")
    db.add_all([ebook_version, audio_version])
    await db.flush()

    ebook_asset = LibraryAsset(
        library_id=library.id,
        external_id=f"ebook-{uuid4().hex[:6]}",
        medium="ebook",
        version_id=ebook_version.id,
        title=work.title,
        state="present",
        full_content=True,
        files=[{"path": "The Shared Horizon.epub", "extension": "epub", "size": 1024}],
    )
    audio_asset = LibraryAsset(
        library_id=library.id,
        external_id=f"audio-{uuid4().hex[:6]}",
        medium="audio",
        version_id=audio_version.id,
        title=work.title,
        state="present",
        full_content=True,
        files=[{"path": "The Shared Horizon.m4b", "extension": "m4b", "size": 4096}],
    )
    db.add_all([ebook_asset, audio_asset])
    await db.flush()

    db.add_all(
        [
            AssetContains(asset_id=ebook_asset.id, work_id=work.id, verified=True),
            AssetContains(asset_id=audio_asset.id, work_id=work.id, verified=True),
        ]
    )
    await grant_user_library_item(db, admin_id, work.id, "ebook")
    await grant_user_library_item(db, admin_id, work.id, "audio")
    await db.commit()
    return work, ebook_asset, audio_asset


async def test_users_have_isolated_libraries_and_share_files_on_request(client, admin, database):
    member, member_id = await _member_client(client, "lily")
    try:
        async with database() as db:
            work, ebook_asset, audio_asset = await _seed_shared_work(db, UUID(admin["id"]), member_id)

        # Admin sees both assets in their library and has ebook + audio available.
        admin_assets = await client.get("/api/library/assets")
        assert admin_assets.status_code == 200
        admin_asset_ids = {item["id"] for item in admin_assets.json()["items"]}
        assert str(ebook_asset.id) in admin_asset_ids
        assert str(audio_asset.id) in admin_asset_ids

        admin_work = await client.get(f"/api/catalog/works/{work.id}")
        assert admin_work.status_code == 200
        assert admin_work.json()["availability"]["ebook"] is True
        assert admin_work.json()["availability"]["audio"] is True

        # Lily's library is isolated: she does not see admin's assets and cannot open them.
        member_assets = await member.get("/api/library/assets")
        assert member_assets.status_code == 200
        assert member_assets.json()["items"] == []

        member_work = await member.get(f"/api/catalog/works/{work.id}")
        assert member_work.status_code == 200
        assert member_work.json()["availability"]["ebook"] is False
        assert member_work.json()["availability"]["audio"] is False

        assert (await member.get(f"/api/reader/works/{work.id}/ebook")).json() is None
        assert (await member.get(f"/api/listen/works/{work.id}/audio")).json() is None
        assert (await member.get(f"/api/reader/assets/{ebook_asset.id}")).status_code == 404
        assert (await member.get(f"/api/listen/assets/{audio_asset.id}")).status_code == 404

        # Lily requests only the ebook: it should be shared immediately from the existing asset.
        req = await member.post(
            "/api/requests",
            headers={"Idempotency-Key": str(uuid4())},
            json={"work_id": str(work.id), "specification": {"mode": "ebook"}},
        )
        assert req.status_code in (200, 201, 202), req.text
        intent_data = req.json()["request"]
        assert intent_data["targets"][0]["state"] == "satisfied"

        # Now Lily has the ebook (and only the ebook — audio remains isolated).
        member_assets = await member.get("/api/library/assets")
        member_asset_ids = {item["id"] for item in member_assets.json()["items"]}
        assert member_asset_ids == {str(ebook_asset.id)}

        member_work = await member.get(f"/api/catalog/works/{work.id}")
        assert member_work.json()["availability"]["ebook"] is True
        assert member_work.json()["availability"]["audio"] is False
        assert (await member.get(f"/api/reader/works/{work.id}/ebook")).json()["asset_id"] == str(
            ebook_asset.id
        )
        assert (await member.get(f"/api/listen/works/{work.id}/audio")).json() is None

        # Lily requests the audiobook too: shares the existing audio asset without re-downloading.
        req_audio = await member.post(
            "/api/requests",
            headers={"Idempotency-Key": str(uuid4())},
            json={"work_id": str(work.id), "specification": {"mode": "both"}},
        )
        assert req_audio.status_code in (200, 201, 202), req_audio.text
        audio_target = next(
            t for t in req_audio.json()["request"]["targets"] if t["slot"] == "audio"
        )
        assert audio_target["state"] == "satisfied"

        member_work = await member.get(f"/api/catalog/works/{work.id}")
        assert member_work.json()["availability"]["audio"] is True
        assert (await member.get(f"/api/listen/works/{work.id}/audio")).json()["asset_id"] == str(
            audio_asset.id
        )
    finally:
        await member.aclose()


async def test_unclaimed_scanned_book_goes_only_to_admins_unless_requested(client, admin, database):
    member, member_id = await _member_client(client, "reader2")
    admin_id = UUID(admin["id"])
    try:
        async with database() as db:
            unrequested = Work(title="Admin Only Scan", catalog_public=True)
            requested = Work(title="Member Requested Scan", catalog_public=True)
            db.add_all([unrequested, requested])
            await db.flush()

            intent = AcquisitionIntent(
                owner_id=member_id,
                work_id=requested.id,
                fingerprint=f"fp-{uuid4().hex[:12]}",
                specification={"mode": "ebook"},
            )
            db.add(intent)
            await db.flush()
            db.add(
                AcquisitionReason(
                    intent_id=intent.id,
                    kind="manual",
                    reference="test-request",
                    active=True,
                )
            )
            db.add(
                AcquisitionTarget(
                    intent_id=intent.id,
                    slot="ebook",
                    state="wanted",
                    message="Wanted",
                )
            )
            await db.flush()

            await grant_unclaimed_to_admins(db, unrequested.id, "ebook")
            await grant_unclaimed_to_admins(db, requested.id, "ebook")
            await db.commit()

            unrequested_owners = set(
                await db.scalars(
                    select(UserLibraryItem.user_id).where(
                        UserLibraryItem.work_id == unrequested.id,
                        UserLibraryItem.medium == "ebook",
                    )
                )
            )
            assert admin_id in unrequested_owners
            assert member_id not in unrequested_owners

            requested_owners = set(
                await db.scalars(
                    select(UserLibraryItem.user_id).where(
                        UserLibraryItem.work_id == requested.id,
                        UserLibraryItem.medium == "ebook",
                    )
                )
            )
            assert admin_id not in requested_owners
    finally:
        await member.aclose()


async def test_member_inherits_admin_hardcover_for_discovery_shelves(client, admin, database):
    from app.api.metadata import resolve_catalog_account
    from app.db.models import CatalogAccount
    from app.security import encrypt_secrets

    member, member_id = await _member_client(client, "reader3")
    admin_id = UUID(admin["id"])
    try:
        # Before admin connects Hardcover, member has enabled=False.
        before = await member.get("/api/metadata/account")
        assert before.status_code == 200
        assert before.json()["enabled"] is False

        async with database() as db:
            db.add(
                CatalogAccount(
                    user_id=admin_id,
                    encrypted_token=encrypt_secrets({"token": "admin-secret-token"}),
                    enabled=True,
                    status="connected",
                    generation=1,
                )
            )
            await db.commit()

            resolved, is_shared = await resolve_catalog_account(db, member_id)
            assert is_shared is True
            assert resolved is not None
            assert resolved.user_id == admin_id

        # Member now sees enabled=True (status=shared, configured=False) so Trending & Authors show.
        after = await member.get("/api/metadata/account")
        assert after.status_code == 200
        data = after.json()
        assert data["enabled"] is True
        assert data["configured"] is False
        assert data["status"] == "shared"
    finally:
        await member.aclose()

