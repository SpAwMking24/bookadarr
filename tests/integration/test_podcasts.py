"""Following podcasts, resuming episodes and picking up new ones."""

from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from uuid import UUID

import httpx
import pytest
from sqlalchemy import update

from app.db.models import Podcast, PodcastFollow
from app.domain import podcast_charts, podcasts

pytestmark = pytest.mark.integration


async def test_short_or_cancelled_episode_leaves_no_server_copy(tmp_path):
    from app.api.podcasts import keep_episode

    async def chunks():
        yield b"short"

    target = tmp_path / "episode.mp3"
    assert [chunk async for chunk in keep_episode(chunks(), target, 20)] == [b"short"]
    assert not list(tmp_path.iterdir())
    stream = keep_episode(chunks(), target, 5)
    assert await anext(stream) == b"short"
    await stream.aclose()
    assert not list(tmp_path.iterdir())


async def test_podcast_grant_and_revoke_in_open_session(client, admin):
    credentials = {"username": "listener", "password": "a long test password"}
    created = await client.post(
        "/api/auth/users",
        json={**credentials, "display_name": "Listener", "library_ids": [], "podcast_access": True},
    )
    assert created.status_code == 201, created.text
    user = created.json()
    assert user["podcast_access"] and not user["library_ids"]
    url = f"/api/auth/users/{user['id']}/permissions"
    edit = {
        "permissions": user["permissions"],
        "expected_permissions": user["permissions"],
        "expected_podcast_access": True,
        "podcast_access": False,
    }
    async with httpx.AsyncClient(
        transport=client._transport,
        base_url="http://testserver",
        headers={"Origin": "http://testserver"},
    ) as member:
        login = await member.post("/api/auth/login", json=credentials)
        assert login.json()["user"]["podcast_access"]
        assert (await member.get("/api/podcasts")).status_code == 200
        assert (await client.put(url, json=edit)).status_code == 200
        assert (await client.put(url, json=edit)).status_code == 409
        assert (await member.get("/api/podcasts")).status_code == 403
        assert (await member.get("/api/podcasts/discover")).status_code == 403
        assert (await member.get(f"/api/podcasts/episodes/{user['id']}/audio")).status_code == 403
        edit.update(expected_podcast_access=False, podcast_access=True)
        assert (await client.put(url, json=edit)).status_code == 200
        assert (await member.get("/api/podcasts")).status_code == 200


def feed(*episodes):
    items = "".join(
        f"<item><title>{name}</title><guid>{name}</guid>"
        f"<pubDate>{format_datetime(datetime.now(UTC) - timedelta(days=days))}</pubDate>"
        f'<enclosure url="https://cdn.example/{name}.mp3" type="audio/mpeg"/></item>'
        for name, days in episodes
    )
    return f"<rss><channel><title>Harbour Notes</title>{items}</channel></rss>".encode()


async def test_follow_resume_and_refresh(client, admin, database, monkeypatch, tmp_path):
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
    from app.domain import media_folders

    monkeypatch.setenv("CONFIG_DIR", str(tmp_path))
    media_folders.write({"podcast": str(tmp_path)})

    async def stream(*args):
        async def chunks():
            yield b"sample"

        return httpx.Response(200, content=b"sample"), chunks()

    monkeypatch.setattr(podcasts, "open_audio", stream)
    assert (await client.get(f"{episode}/audio")).content == b"sample"
    assert not list(tmp_path.glob("*.mp3"))
    assert (
        await client.get(f"{episode}/audio", headers={"X-Bookadarr-Save": "offline"})
    ).content == b"sample"
    assert next(tmp_path.glob("*.mp3")).read_bytes() == b"sample"
    assert (await client.get(f"{episode}/audio", headers={"Range": "bytes=1-3"})).content == b"amp"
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


async def test_discover_suggests_from_followed_categories(client, admin, database, monkeypatch):
    def show(name):
        return {"feed_url": f"https://{name}.example", "title": name}

    async def chart(category=""):
        if category == "Comedy":
            raise podcast_charts.ChartError
        return [show("Followed"), show(category or "Popular")]

    monkeypatch.setattr(podcast_charts, "chart", chart)
    async with database() as db, db.begin():
        for name, category in (("Followed", "History"), ("Other", "Comedy"), ("Odd", "Unlisted")):
            podcast = Podcast(
                feed_url=f"https://feeds.example/{name}",
                title=name,
                category=category,
                checked_at=datetime.now(UTC),
            )
            db.add(podcast)
            await db.flush()
            db.add(PodcastFollow(user_id=UUID(admin["id"]), podcast_id=podcast.id))
    page = (await client.get("/api/podcasts/discover")).json()
    assert [row["title"] for row in page["popular"]] == ["Popular"]
    assert page["suggested"] == [{"category": "History", "items": [show("History")]}]
    page = (await client.get("/api/podcasts/discover", params={"category": "News"})).json()
    assert [row["title"] for row in page["popular"]] == ["News"] and page["suggested"] == []
    assert (await client.get("/api/podcasts/discover?category=Nope")).status_code == 422
    assert (await client.get("/api/podcasts/discover?category=Comedy")).status_code == 503
