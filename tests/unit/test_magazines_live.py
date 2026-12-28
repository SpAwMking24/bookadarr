"""Optional public archive smoke check. Downloads only to a disposable test folder."""

import os

import pytest
from pypdf import PdfReader

from app.api import magazines


@pytest.mark.skipif(os.getenv("BOOK_MAGAZINE_LIVE") != "1", reason="requires publisher access")
@pytest.mark.parametrize("name", magazines.ARCHIVES)
def test_publisher_pdf(tmp_path, monkeypatch, name):
    monkeypatch.setattr(magazines, "ROOT", tmp_path / "shared")
    issue = magazines.archive(name)[0]
    magazines.save(name, issue["id"], None)
    path = magazines.read(issue["id"], None).path
    assert len(PdfReader(path).pages) > 1
