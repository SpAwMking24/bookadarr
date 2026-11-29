import asyncio

import pytest

from app.adapters import reading_shelves as rs
from app.adapters.contracts import AdapterError


def test_openlibrary_username_accepts_links_and_names():
    assert rs.openlibrary_username("mekBot") == "mekBot"
    assert rs.openlibrary_username("@mekBot") == "mekBot"
    assert rs.openlibrary_username("https://openlibrary.org/people/mekBot/books") == "mekBot"
    with pytest.raises(AdapterError):
        rs.openlibrary_username("not a name!")


def test_openlibrary_page_parses_work_rows():
    async def request(method, path, params=None):
        assert path == "people/mekBot/books/want-to-read.json"
        return {
            "numFound": 2,
            "reading_log_entries": [
                {
                    "work": {
                        "key": "/works/OL45883W",
                        "title": "Dune",
                        "author_names": ["Frank Herbert"],
                        "cover_id": 123,
                    }
                },
                {"work": {"key": "/books/OL1M", "title": "Edition shaped"}},
            ],
        }

    records, total = asyncio.run(rs.openlibrary_page(request, "mekBot", "want-to-read", 1))
    assert total == 2
    assert [r["external_id"] for r in records] == ["OL45883W"]
    assert records[0]["authors"] == ["Frank Herbert"]


def test_hardcover_page_parses_status_shelf():
    async def query(document, variables):
        assert variables == {"status": 3, "after": 0}
        return {
            "me": [
                {
                    "user_books": [
                        {
                            "id": 7,
                            "book_id": 11,
                            "book": {
                                "id": 11,
                                "title": "Project Hail Mary",
                                "cached_contributors": [
                                    {"author": {"name": "Andy Weir"}, "contribution": None}
                                ],
                                "cached_image": None,
                            },
                        }
                    ]
                }
            ]
        }

    records, cursor = asyncio.run(rs.hardcover_page(query, "3", 0))
    assert cursor == 7
    assert records[0]["external_id"] == "11"
    assert records[0]["authors"] == ["Andy Weir"]


def test_unknown_shelves_are_rejected():
    with pytest.raises(AdapterError):
        rs.hardcover_status("9")
    with pytest.raises(AdapterError):
        rs.openlibrary_shelf("favourites")
