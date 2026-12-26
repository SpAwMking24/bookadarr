"""Podcast feeds: reading them, and refusing addresses inside the home network."""

from io import BytesIO

import httpx
import pytest
from PIL import Image

from app.domain import podcast_charts, podcasts

FEED = b"""<?xml version="1.0"?>
<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" version="2.0"><channel>
<title>Harbour Notes</title><itunes:author>A. Writer</itunes:author>
<description>&lt;p&gt;Boats &amp;amp; books&lt;/p&gt;</description>
<itunes:image href="http://img.example/show.jpg"/>
<itunes:category text="Society &amp; Culture"><itunes:category text="Places"/></itunes:category>
<item><title>Older</title><guid>one</guid><pubDate>Mon, 02 Nov 2026 08:00:00 GMT</pubDate>
<itunes:duration>1:02:03</itunes:duration>
<enclosure url="http://cdn.example/one.mp3" type="audio/mpeg"/></item>
<item><title>Newer</title><guid>two</guid><pubDate>Tue, 03 Nov 2026 08:00:00 GMT</pubDate>
<itunes:duration>95</itunes:duration>
<enclosure url="https://cdn.example/two.m4a" type="audio/x-m4a"/></item>
<item><title>Video</title><enclosure url="https://cdn.example/v.mp4" type="video/mp4"/></item>
<item><title>Broken</title><enclosure url="https://cdn.example:bad/x.mp3" type="audio/mpeg"/></item>
<item><title>Script</title><enclosure url="javascript:alert(1)" type="audio/mpeg"/></item>
</channel></rss>"""


def test_feed_keeps_playable_episodes_newest_first():
    show, episodes = podcasts.parse_feed(FEED)
    assert show == {
        "title": "Harbour Notes",
        "author": "A. Writer",
        "description": "Boats & books",
        "artwork_url": "https://img.example/show.jpg",
        "category": "Society & Culture",
    }
    assert [(row["title"], row["duration"], row["audio_format"]) for row in episodes] == [
        ("Newer", 95, "m4a"),
        ("Older", 3723, "mp3"),
    ]
    assert episodes[1]["audio_url"] == "http://cdn.example/one.mp3"


@pytest.mark.parametrize("body", [b"<html></html>", b"not xml", b"<rss><channel/></rss>"])
def test_other_pages_are_refused(body):
    with pytest.raises(podcasts.FeedError):
        podcasts.parse_feed(body)


@pytest.mark.parametrize("value", [None, "", "soon", "1:2:3:4", "-5"])
def test_unreadable_lengths_are_unknown(value):
    assert podcasts.seconds(value) is None


@pytest.mark.parametrize("host", ["127.0.0.1", "192.168.1.10", "169.254.169.254", "::1"])
async def test_home_network_addresses_are_refused(host):
    with pytest.raises(podcasts.FeedError, match="public internet"):
        await podcasts.public_addresses(host, 80)


async def test_each_redirect_is_checked_before_connecting():
    asked, sent = [], []

    async def resolver(host, port):
        asked.append(host)
        if host == "router.local":
            raise podcasts.FeedError("That feed address is not on the public internet")
        return ["203.0.113.7"]

    def reply(request):
        sent.append((request.url.host, request.headers["host"]))
        return httpx.Response(302, headers={"location": "http://router.local/admin"})

    with pytest.raises(podcasts.FeedError, match="public internet"):
        await podcasts.fetch_feed(
            "https://feeds.example/show", transport=httpx.MockTransport(reply), resolver=resolver
        )
    assert asked == ["feeds.example", "router.local"]
    assert sent == [("203.0.113.7", "feeds.example")]


async def test_audio_is_passed_on_and_a_listen_keeps_its_file():
    asked = []

    async def resolver(host, port):
        return ["203.0.113.7"]

    def reply(request):
        asked.append((request.headers["host"], request.headers.get("range")))
        if request.headers["host"] == "track.example":
            return httpx.Response(302, headers={"location": "http://cdn.example/a.mp3"})
        return httpx.Response(
            206, headers={"content-type": "audio/mpeg"}, stream=httpx.ByteStream(b"sound")
        )

    for wanted in ("bytes=0-", "bytes=90-"):
        response, chunks = await podcasts.open_audio(
            ("test", "file"),
            "https://track.example/a",
            wanted,
            transport=httpx.MockTransport(reply),
            resolver=resolver,
        )
        assert response.status_code == 206
        assert b"".join([part async for part in chunks]) == b"sound"
    assert asked == [
        ("track.example", "bytes=0-"),
        ("cdn.example", "bytes=0-"),
        ("cdn.example", "bytes=90-"),
    ]


async def test_an_expired_file_is_looked_up_again():
    async def resolver(host, port):
        return ["203.0.113.7"]

    podcasts._resolved[("test", "expired")] = (float("inf"), "https://cdn.example/gone.mp3")

    def reply(request):
        if request.url.path == "/gone.mp3":
            return httpx.Response(403)
        return httpx.Response(
            200, headers={"content-type": "audio/mpeg"}, stream=httpx.ByteStream(b"new")
        )

    _, chunks = await podcasts.open_audio(
        ("test", "expired"),
        "https://track.example/a",
        transport=httpx.MockTransport(reply),
        resolver=resolver,
    )
    assert b"".join([part async for part in chunks]) == b"new"


async def test_chart_keeps_its_order_drops_shows_without_a_feed_and_survives_an_outage(monkeypatch):
    calls = []
    down = False

    def answer(request):
        calls.append(request.url.path)
        if down:
            return httpx.Response(503)
        if "toppodcasts" in request.url.path:
            assert "/genre=1487/" in request.url.path
            entries = [{"id": {"attributes": {"im:id": key}}} for key in ("2", "3", "1")]
            return httpx.Response(200, json={"feed": {"entry": entries}})
        shows = [
            {"collectionId": 1, "collectionName": "One", "feedUrl": "https://one.example"},
            {"collectionId": 2, "collectionName": "Two", "feedUrl": "https://two.example"},
            {"collectionId": 3, "collectionName": "Members only"},
        ]
        return httpx.Response(200, json={"results": shows})

    monkeypatch.setattr(podcast_charts, "_saved", {})
    monkeypatch.setattr(podcast_charts, "_locks", {})
    transport = httpx.MockTransport(answer)
    rows = await podcast_charts.chart("History", transport=transport)
    assert [row["title"] for row in rows] == ["Two", "One"]
    assert await podcast_charts.chart("History", transport=transport) == rows
    assert len(calls) == 2
    down = True
    podcast_charts._saved["History"] = (0, rows)
    assert await podcast_charts.chart("History", transport=transport) == rows
    with pytest.raises(podcast_charts.ChartError):
        await podcast_charts.chart("", transport=transport)


async def test_artwork_is_shrunk_and_anything_else_is_refused():
    async def resolver(host, port):
        return ["203.0.113.7"]

    picture = BytesIO()
    Image.new("RGBA", (1400, 1400), "red").save(picture, "PNG")
    bodies = {"/art.png": picture.getvalue(), "/art.svg": b"<svg onload='x'/>"}
    transport = httpx.MockTransport(
        lambda request: httpx.Response(200, content=bodies[request.url.path])
    )
    small = await podcasts.fetch_artwork(
        "https://cdn.example/art.png", transport=transport, resolver=resolver
    )
    with Image.open(BytesIO(small)) as image:
        assert (image.format, image.size) == ("JPEG", (640, 640))
    with pytest.raises(podcasts.FeedError):
        await podcasts.fetch_artwork(
            "https://cdn.example/art.svg", transport=transport, resolver=resolver
        )
