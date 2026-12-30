from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import pytest

from app.domain import book_sources, source_queries, source_strategy


def test_audio_priority_keeps_other_searches_in_saved_order():
    order = ["slskd", "prowlarr", "mam", "audiobookbay"]
    for medium in ("ebook", "all"):
        assert source_strategy.search_order(order, set(order), medium) == order
    assert source_strategy.search_order(order, set(order), "audio") == [
        "audiobookbay",
        "prowlarr",
        "mam",
        "slskd",
    ]


def test_audio_indexers_before_cap_and_unknown_as_fallback():
    categories = [[7020], [], [3000], [3030, 7020], [3030], [7000]]
    rows = [
        NS(enabled=True, supports_search=True, excluded=False, categories=c) for c in categories
    ]
    assert book_sources.eligible_indexers(rows, "all") == rows
    assert book_sources.eligible_indexers(rows, "audio") == rows[4:0:-1]


@pytest.mark.parametrize(
    "medium,formats,excluded",
    [
        ("ebook", [], True),
        (None, ["EPUB", ".mobi"], True),
        ("audio", ["pdf"], True),
        (None, [], False),
        ("audio", ["mp3"], False),
        (None, ["epub", "m4b"], False),
    ],
)
def test_only_definite_ebooks_excluded(medium, formats, excluded):
    assert source_queries.ebook_only(NS(medium=medium, formats=formats)) is excluded


@pytest.mark.asyncio
@pytest.mark.parametrize("medium,count", [("audio", 2), ("ebook", 1), ("all", 1)])
@pytest.mark.parametrize("source", ["mam", "prowlarr"])
async def test_ebook_page_does_not_end_audio_fallback(monkeypatch, medium, count, source):
    monkeypatch.setattr(book_sources, "update_unit", AsyncMock(return_value=True))
    monkeypatch.setattr(
        source_queries, "book_queries", lambda *_: ["Sea of Greed", "Sea of Greed Brown"]
    )
    pages = []
    for fmt in ["epub", "m4b"]:
        release = NS(formats=[fmt])
        pages.append(NS(items=[release], hits=[NS(release=release)]))
    fetch = AsyncMock(side_effect=[(page, 1) for page in pages])
    payload = dict(medium=medium, offset=0, work={}, query="Sea of Greed")
    result, _ = await book_sources.search_with_fallback(
        None, source, None, source, {}, payload, fetch, lambda page: False
    )
    assert fetch.await_count == count
    assert result is pages[count - 1]
