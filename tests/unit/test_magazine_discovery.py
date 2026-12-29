from unittest.mock import AsyncMock

import pytest
from bs4 import BeautifulSoup
from fastapi import HTTPException

from app.api import magazine_discovery as discovery


def test_listing_covers_allow_only_publisher():
    item = """
    <div class="cover"><a href="/199-science-magazines/1463-subscribe-to-science.aspx">
    <img data-src="https://www.newsstand.co.uk/issueimages/220x306/123.jpg">
    </a></div>
    <div class="cover_info"><a class="mag_title">Example Science</a><p>Issue: July</p></div>
    """
    soup = BeautifulSoup(
        item + item.replace('href="/', 'href="https://invalid.example/'), "html.parser"
    )
    rows = list(discovery.listings(soup))
    assert len(rows) == 1
    assert (rows[0]["name"], rows[0]["id"], rows[0]["label"]) == ("Example Science", "1463", "July")


async def test_discovery_ranking_and_validated_history(monkeypatch):
    rows = [
        dict(name=str(n), id=str(n), cover="cover", label="June", unavailable=False, url="test")
        for n in range(12)
    ]
    monkeypatch.setattr(
        discovery, "catalogue", lambda genre: rows[-1:] if genre == "best" else rows
    )
    results = await discovery.browse("Science", None, AsyncMock())
    assert len(results) == 12
    assert results[-1]["rank"] == 0 and results[0]["rank"] > 0
    with pytest.raises(HTTPException) as exc:
        await discovery.issues("Science", 99, None, AsyncMock())
    assert exc.value.status_code == 404
