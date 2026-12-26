"""Following podcasts, resuming episodes and picking up new ones."""

from datetime import UTC, datetime, timedelta
from email.utils import format_datetime

import pytest
from sqlalchemy import update

from app.db.models import Podcast
from app.domain import podcasts

pytestmark = pytest.mark.integration


def feed(*episodes):
    items = "".join(
        f"<item><title>{name}</title><guid>{name}</guid>"
        f"<pubDate>{format_datetime(datetime.now(UTC) - timedelta(days=days))}</pubDate>"
        f'<enclosure url="https://cdn.example/{name}.mp3" type="audio/mpeg"/></item>'
        for name, days in episodes
    )
    return f"<rss><channel><title>Harbour Notes</title>{items}</channel></rss>".encode()


async def test_follow_resume_and_refresh(client, admin, database, monkeypatch):
    body = {"value": feed(("old", 90), ("recent", 2))}

    async def fetch(url, etag=None, modified=None):
        if body["value"] is None:
            raise podcasts.FeedError("The podcast's server did not answer")
        return url, body["value"], None, None

    monkeypatch.setattr(podcasts, "fetch_feed", fetch)
    monkeypatch.setattr(podcasts, "session_factory", lambda: database)

    added = await client.post("/api/podcasts", json={"feed_url": "feeds.example/show"})
    assert added.status_code == 200, added.text
    show = f"/api/podcasts/{added.json()['id']}"
    detail = (await client.get(show)).json()
    assert detail["following"] is False
    assert [row["title"] for row in detail["episodes"]] == ["recent", "old"]
    assert (await client.get("/api/podcasts")).json()["following"] == []

    assert (await client.put(f"{show}/follow")).status_code == 204
    assert (await client.put(f"{show}/follow")).status_code == 204
    home = (await client.get("/api/podcasts")).json()
    assert [row["title"] for row in home["following"]] == ["Harbour Notes"]
    assert [row["title"] for row in home["fresh"]] == ["recent"]

    episode = f"/api/podcasts/episodes/{home['fresh'][0]['id']}"
    saved = await client.put(f"{episode}/progress", json={"seconds": 75, "fraction": 0.2})
    assert saved.status_code == 204
    book = (await client.get(episode)).json()
    assert book["tracks"][0]["src"] == f"{episode}/audio"
    assert book["progress"]["cfi"] == "track:0@75.0"
    home = (await client.get("/api/podcasts")).json()
    assert [row["title"] for row in home["started"]] == ["recent"]
    assert home["fresh"] == []

    async def refresh():
        async with database() as db, db.begin():
            await db.execute(
                update(Podcast).values(checked_at=datetime.now(UTC) - timedelta(hours=2))
            )
        await podcasts.refresh()

    body["value"] = feed(("old", 90), ("recent", 2), ("today", 0))
    await refresh()
    home = (await client.get("/api/podcasts")).json()
    assert [row["title"] for row in home["fresh"]] == ["today"]
    assert home["started"][0]["seconds"] == 75

    body["value"] = None
    await refresh()
    detail = (await client.get(show)).json()
    assert detail["error"] and len(detail["episodes"]) == 3

    assert (await client.delete(f"{show}/follow")).status_code == 204
    assert (await client.get("/api/podcasts")).json()["following"] == []


async def test_podcasts_need_a_login(client):
    assert (await client.get("/api/podcasts")).status_code == 401
