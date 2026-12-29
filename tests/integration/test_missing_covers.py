from types import SimpleNamespace

import pytest

from app.adapters.contracts import AdapterError, FailureKind
from app.db.models import Work
from app.domain import cover_cache, missing_covers
from app.importing.covers import CoverError
from tests.integration.test_library_discovery import add

pytestmark = pytest.mark.integration
GOOD = "https://covers.openlibrary.org/b/id/42-L.jpg"
DEAD = "https://covers.openlibrary.org/b/id/13-L.jpg"


def item(title, authors, url):
    return SimpleNamespace(
        title=title, authors=authors, language=None, cover_url=url, external_id="OL1W"
    )


async def test_card_art_checks_identity_and_skips_dead_images(client, admin, monkeypatch):
    from fastapi import HTTPException, Response

    checked = []

    async def search(name, title, author, api_key=None):
        assert (name, title, author) == ("googlebooks", "Blue Gold", "Clive Cussler")
        return [
            item(title, ["Other Author"], "wrong"),
            item("Study Guide: Blue Gold", [author], "guide"),
            item(title, [author], DEAD),
            item(title, [author], GOOD),
        ]

    async def cached(db, url, size, etag):
        checked.append(url)
        if url == DEAD:
            raise HTTPException(404)
        return Response(b"art", media_type="image/jpeg")

    monkeypatch.setattr(missing_covers, "search", search)
    monkeypatch.setattr(cover_cache, "cached_cover", cached)
    params = {"title": "Blue Gold", "author": "Clive Cussler"}
    response = await client.get("/api/catalog/book-art", params=params)
    assert response.status_code == 200 and response.content == b"art"
    assert checked == [DEAD, GOOD]
    params["author"] = " "
    assert (await client.get("/api/catalog/book-art", params=params)).status_code == 404


async def test_missing_and_dead_covers_are_filled(client, admin, database, monkeypatch):
    async with database() as db, db.begin():
        missing, _, _ = await add(db, "Atlantis Found (1999)", medium="audio")
        dead, _, _ = await add(db, "Blue Gold")
        nothing, _, _ = await add(db, "Obscure Book")
        missing.cover_url, dead.cover_url, nothing.cover_url = None, DEAD, None
        for work in (missing, dead, nothing):
            work.authors = ["Clive Cussler"]
        ids = missing.id, dead.id, nothing.id
    searched = []

    async def search(name, title, author, api_key=None):
        searched.append((name, title))
        if name == "googlebooks":
            raise AdapterError(FailureKind.RATE_LIMIT, "Busy")
        return [
            item("Study Guide: " + title, ["Clive Cussler"], DEAD),
            item(title, ["Someone Else"], DEAD),
            *([item(title, ["Clive Cussler"], GOOD)] if title != "Obscure Book" else []),
        ]

    async def fetch(url):
        if url == DEAD:
            raise CoverError("Gone")
        return b"jpeg"

    monkeypatch.setattr(missing_covers, "search", search)
    monkeypatch.setattr(missing_covers, "fetch_cover", fetch)
    monkeypatch.setattr(cover_cache, "fetch_cover", fetch)
    # Showing a dead cover marks it for replacement.
    shown = await client.get("/api/catalog/cover-image", params={"url": DEAD})
    assert shown.status_code == 404
    assert await missing_covers.run() == 2
    assert ("openlibrary", "Atlantis Found") in searched
    async with database() as db:
        works = [await db.get(Work, work_id) for work_id in ids]
        assert [work.cover_url for work in works] == [GOOD, GOOD, None]
        assert works[0].metadata_fields["fields"]["cover_url"]["provider"] == "openlibrary"
        assert "cover_broken" not in works[1].metadata_fields
        assert works[2].metadata_fields["cover_lookup"]["retry_at"]
    searched.clear()
    assert await missing_covers.run() == 0
    assert not searched
