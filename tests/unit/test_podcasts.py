"""Podcast feeds: reading them, and refusing addresses inside the home network."""

import httpx
import pytest

from app.domain import podcasts

FEED = b"""<?xml version="1.0"?>
<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" version="2.0"><channel>
<title>Harbour Notes</title><itunes:author>A. Writer</itunes:author>
<description>&lt;p&gt;Boats &amp;amp; books&lt;/p&gt;</description>
<itunes:image href="http://img.example/show.jpg"/>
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
