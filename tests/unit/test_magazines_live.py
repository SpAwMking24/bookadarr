"""Optional public archive smoke check. Downloads only to a disposable test folder."""

import os
from unittest.mock import AsyncMock

import pytest
from pypdf import PdfReader

from app.api import magazine_search, magazines


@pytest.mark.skipif(os.getenv("BOOK_MAGAZINE_LIVE") != "1", reason="requires public catalogue")
async def test_internet_archive_catalogue():
    rows = await magazine_search.catalogue(
        "archive", magazine_search.Search(q="Popular Science"), None, AsyncMock()
    )
    assert rows and rows[0]["cover"].startswith("https://archive.org/services/img/")
    assert rows[0]["url"].startswith("https://archive.org/details/")


@pytest.mark.skipif(os.getenv("BOOK_MAGAZINE_LIVE") != "1", reason="requires publisher access")
@pytest.mark.parametrize("name", magazines.ARCHIVES)
def test_publisher_pdf(tmp_path, monkeypatch, name):
    monkeypatch.setattr(magazines, "ROOT", tmp_path / "shared")
    issue = magazines.archive(name)[0]
    magazines.save(name, issue["id"], None)
    path = magazines.read(issue["id"], None).path
    assert len(PdfReader(path).pages) > 1
