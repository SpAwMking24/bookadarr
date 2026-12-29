from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI

from app.adapters.prowlarr import MagazineSearch, ProwlarrClient
from app.api import magazine_search as search
from app.api.dependencies import current_user, database
from tests.prowlarr_fixture import release


async def test_browse_snapshots_and_independent_catalogues(monkeypatch):
    from app.api.magazine_discovery import SHELVES
    from app.domain import magazine_cache

    assert search.TOPICS.keys() == SHELVES.keys()
    store = {}

    async def cached(key, load, *, fresh_for):
        assert fresh_for.total_seconds() == 21600
        if key not in store:
            store[key] = await load()
        return store[key], False

    monkeypatch.setattr(magazine_cache, "read_through", cached)
    monkeypatch.setattr(search, "google_books_key", AsyncMock(return_value=None))
    monkeypatch.setattr(search, "_cooldown", {})
    lookup = AsyncMock(
        side_effect=[
            httpx.ReadTimeout("offline"),
            [{"title": "Astronomy Issue 123"}, {"title": "Astronomy (December 2001)"}],
        ]
    )
    monkeypatch.setattr(search, "lookup", lookup)
    assert await search.additions("google", "Science", None, AsyncMock()) == []
    for _ in range(2):
        rows = await search.additions("archive", "Science", None, AsyncMock())
        assert [r["name"] for r in rows] == ["Astronomy", "Astronomy"]
    assert lookup.await_count == 2
    assert search.publication("2000 AD") == "2000 AD"


def test_magazine_thumbnail_routes():
    from app.adapters.catalog_types import cover_url

    for url in [
        "https://www.newsstand.co.uk/issueimages/220x306/12.jpg",
        "https://archive.org/services/img/abc-123",
    ]:
        assert cover_url(url) == url
        assert not cover_url(url + "/other")
        assert not cover_url(url.replace(".org/", ".org.invalid/").replace(".uk/", ".uk.invalid/"))


def test_magazine_samples_follow_google_access_and_format():
    info = {
        "title": "Popular Science",
        "printType": "MAGAZINE",
        "description": "<p>In this issue</p>",
        "imageLinks": {"thumbnail": "not-used"},
    }
    rows = search.catalogue_rows(
        [
            {
                "id": "sample",
                "volumeInfo": info,
                "accessInfo": {"embeddable": True, "viewability": "PARTIAL"},
            },
            {
                "id": "closed",
                "volumeInfo": info,
                "accessInfo": {"embeddable": False, "viewability": "PARTIAL"},
            },
            {"id": "book", "volumeInfo": {**info, "printType": "BOOK"}},
        ],
        True,
    )
    assert [r["sample"] for r in rows] == ["sample", None]
    assert rows[0]["description"] == "In this issue"
    assert rows[0]["cover"].startswith("https://books.google.com/")


@pytest.mark.parametrize(("comics", "expected"), [(False, ["7010"]), (True, ["7030", "7010"])])
async def test_magazines_use_dedicated_category(comics, expected):
    def reply(request):
        assert request.url.params.get_list("categories") == expected
        return httpx.Response(200, json=[release(title="Science Weekly May 2026 PDF")])

    async with ProwlarrClient(
        "https://prowlarr.test", "test", transport=httpx.MockTransport(reply)
    ) as client:
        batch = await client.search(MagazineSearch(q="Science Weekly", indexer_id=7, comics=comics))
    assert batch.hits[0].release.title == "Science Weekly May 2026 PDF"


async def test_release_access_and_private_file_paths(monkeypatch):
    db = AsyncMock()
    db.get.return_value = SimpleNamespace(enabled=True, deleted_at=None, generation=4)
    user = SimpleNamespace(role="viewer", id="reader")
    app = FastAPI()
    app.include_router(search.router)
    app.dependency_overrides[current_user] = lambda: user
    app.dependency_overrides[database] = lambda: db
    files = [
        SimpleNamespace(filename="Private/Science/" + n, size=13244)
        for n in ("May.pdf", "May.pdf", "June.pdf", "May.mp3")
    ]
    lookup = AsyncMock(return_value=([SimpleNamespace(files=files)], 4))
    monkeypatch.setattr(search.slskd_connection, "search", lookup)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        path = "/magazines/search/releases/slskd"
        query = {"q": "Science May"}
        assert (await client.post(path, json=query)).status_code == 403
        lookup.assert_not_called()
        user.role = "admin"
        response = await client.post(path, json=query)
        assert response.json()["items"] == [
            {"title": "May.pdf", "size": 13244, "source": "Shared files"}
        ]
        assert lookup.await_args.kwargs["expected_generation"] == 4


async def test_prowlarr_respects_exclusions_and_returns_only_public_fields(monkeypatch):
    db = AsyncMock()
    db.get.return_value = SimpleNamespace(enabled=True, deleted_at=None, generation=3)

    def index(i, excluded):
        return SimpleNamespace(
            id=i,
            enabled=True,
            supports_search=True,
            excluded=excluded,
            categories=[7010],
            name="News",
        )

    hit = SimpleNamespace(
        release=SimpleNamespace(title="News Today", categories=[7010], size_bytes=50),
        reference="hidden",
    )
    call = AsyncMock(
        side_effect=[([index(1, True), index(2, False)], 3), (SimpleNamespace(hits=[hit]), 3)]
    )
    monkeypatch.setattr(search, "prowlarr_call", call)
    result = await search.releases(
        "prowlarr", search.Search(q="News Today"), SimpleNamespace(id=1), db
    )
    assert call.await_count == 2
    assert call.await_args.args[2].indexer_id == 2
    assert result["items"] == [{"title": "News Today", "size": 50, "source": "News"}]
