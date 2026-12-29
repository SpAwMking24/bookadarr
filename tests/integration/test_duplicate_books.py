from uuid import UUID

import pytest
from sqlalchemy import select

from app.db.models import User, UserLibraryItem, Work
from app.domain.duplicate_books import run
from tests.integration.test_library_discovery import add, shelf

pytestmark = pytest.mark.integration


async def test_library_duplicates_merge_once_and_stay_apart_after_undo(client, admin, database):
    async with database() as db, db.begin():
        plain, _, _ = await add(db, "Black Wind")
        dated, _, _ = await add(db, "Black Wind (2004)", medium="audio")
        other, _, _ = await add(db, "Dark Watch")
        plain.authors = ["Library writer", "Second writer"]
        ids = plain.id, dated.id, other.id
        db.add(UserLibraryItem(user_id=UUID(admin["id"]), work_id=dated.id, medium="audio"))
    assert await run() == 1
    assert await run() == 0
    items = (await shelf(client))["items"]
    assert {item["work"]["id"] for item in items} == {str(ids[0]), str(ids[2])}
    merged = next(item["work"] for item in items if item["work"]["id"] == str(ids[0]))
    assert merged["title"] == "Black Wind"
    assert merged["availability"]["ebook"] and merged["availability"]["audio"]
    async with database() as db:
        assert (await db.get(Work, ids[1])).redirect_to == ids[0]
        user = await db.get(User, UUID(admin["id"]))
        assert await db.get(UserLibraryItem, (user.id, ids[0], "audio"))
        assert (await db.scalars(select(Work.id).where(Work.redirect_to.is_(None)))).all()

    history = (await client.get("/api/identity/changes", params={"work_id": str(ids[0])})).json()
    change = next(row for row in history["items"] if row["kind"] == "work_merge")
    assert change["can_undo"]
    undone = await client.post(f"/api/identity/changes/{change['id']}/undo")
    assert undone.status_code in {200, 204}, undone.text
    assert await run() == 0
    assert len((await shelf(client))["items"]) == 3


async def test_private_unowned_twin_moves_into_the_owned_book(client, admin, database):
    async with database() as db, db.begin():
        owned, _, _ = await add(db, "Spartan Gold")
        twin = Work(
            title="Spartan Gold",
            authors=owned.authors,
            provisional=True,
            catalog_public=False,
            catalog_owner_id=UUID(admin["id"]),
        )
        db.add(twin)
        await db.flush()
        ids = owned.id, twin.id
    assert await run() == 1
    async with database() as db:
        assert (await db.get(Work, ids[1])).redirect_to == ids[0]
        assert (await db.get(Work, ids[0])).redirect_to is None
