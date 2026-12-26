"""Read podcast feeds, keep followed ones up to date and pass on their audio."""

import asyncio
import hashlib
import html
import logging
import re
import socket
import time
from contextlib import AsyncExitStack
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from io import BytesIO
from uuid import UUID, uuid4

import httpx
from defusedxml import ElementTree
from PIL import Image
from sqlalchemy import delete, exists, or_, select
from sqlalchemy.dialects.postgresql import insert

from app.db.models import Podcast, PodcastEpisode, PodcastFollow, PodcastProgress
from app.db.session import session_factory
from app.network_addresses import public_address

logger = logging.getLogger(__name__)
AGENT = "Bookadarr podcast reader"
MAX_FEED = 40 * 1024 * 1024
MAX_EPISODES = 1500
MAX_ARTWORK = 15 * 1024 * 1024
FORMATS = {
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/m4a": "m4a",
    "audio/aac": "aac",
    "audio/ogg": "ogg",
    "audio/opus": "opus",
}


class FeedError(ValueError):
    """A plain message that can be shown to the listener."""


async def public_addresses(host: str, port: int) -> list[str]:
    try:
        records = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        raise FeedError("That feed address could not be found") from None
    addresses = list(dict.fromkeys(record[4][0] for record in records))
    if not addresses or not all(public_address(address) for address in addresses):
        raise FeedError("That feed address is not on the public internet")
    return addresses


async def _open(streams: AsyncExitStack, client, url: str, headers: dict, resolver=None):
    """Follow redirects, checking every address, and return ``(final_url, response)``."""
    for _ in range(8):
        target = httpx.URL(url)
        if target.scheme not in {"http", "https"} or not target.host:
            raise FeedError("Enter a feed address that starts with https://")
        addresses = await (resolver or public_addresses)(
            target.host, target.port or (443 if target.scheme == "https" else 80)
        )
        response = None
        # Connect to a checked address so a second lookup cannot point elsewhere.
        for address in addresses[:4]:
            request = client.build_request(
                "GET",
                target.copy_with(host=address),
                headers={**headers, "Host": target.netloc.decode("ascii")},
                extensions={"sni_hostname": target.host},
            )
            try:
                response = await client.send(request, stream=True)
                break
            except (httpx.ConnectError, httpx.ConnectTimeout):
                continue
        if response is None:
            raise FeedError("The podcast's server did not answer")
        if response.is_redirect and response.headers.get("location"):
            await response.aclose()
            url = str(target.join(response.headers["location"]))
            continue
        streams.push_async_callback(response.aclose)
        return url, response
    raise FeedError("That address redirects too many times")


async def fetch_feed(url: str, etag=None, modified=None, *, transport=None, resolver=None):
    """Return ``(final_url, body, etag, last_modified)``; the body is None when unchanged."""
    headers = {
        "User-Agent": AGENT,
        "Accept": "application/rss+xml, application/xml;q=0.9, */*;q=0.5",
    }
    if etag:
        headers["If-None-Match"] = etag
    if modified:
        headers["If-Modified-Since"] = modified
    try:
        async with asyncio.timeout(60), AsyncExitStack() as streams:
            client = await streams.enter_async_context(
                httpx.AsyncClient(
                    transport=transport, trust_env=False, timeout=httpx.Timeout(25, connect=8)
                )
            )
            url, response = await _open(streams, client, url, headers, resolver)
            if response.status_code == 304:
                return url, None, etag, modified
            if response.status_code != 200:
                raise FeedError(f"The podcast's server refused the feed ({response.status_code})")
            body = bytearray()
            async for part in response.aiter_bytes():
                body += part
                if len(body) > MAX_FEED:
                    raise FeedError("That feed is too large to read")
            return (
                url,
                bytes(body),
                (response.headers.get("etag") or "")[:500] or None,
                (response.headers.get("last-modified") or "")[:200] or None,
            )
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError, UnicodeError):
        raise FeedError("The podcast's server did not answer") from None


# Publishers often pick a file per request, so one listen keeps to the file it started with.
_resolved: dict[tuple, tuple[float, str]] = {}


async def open_audio(key: tuple, url: str, byte_range=None, *, transport=None, resolver=None):
    """Open an episode and return ``(response, chunks)``; the chunks close the connection.

    Publishers redirect to plain HTTP addresses that browsers block, so the audio is passed on.
    """
    headers = {"User-Agent": AGENT, "Accept": "audio/*, */*;q=0.5", "Accept-Encoding": "identity"}
    if byte_range:
        headers["Range"] = byte_range
    now = time.monotonic()
    for old in [name for name, (until, _) in _resolved.items() if until < now]:
        del _resolved[old]
    known = _resolved.pop(key, None)
    streams = AsyncExitStack()
    try:
        client = await streams.enter_async_context(
            httpx.AsyncClient(
                transport=transport, trust_env=False, timeout=httpx.Timeout(30, connect=8)
            )
        )
        for address in dict.fromkeys([known[1], url] if known else [url]):
            try:
                async with asyncio.timeout(45):
                    final, response = await _open(streams, client, address, headers, resolver)
            except (FeedError, httpx.HTTPError, TimeoutError):
                if address == url:
                    raise
                continue
            if response.status_code in {200, 206, 416}:
                break
        kind = response.headers.get("content-type", "").lower()
        if response.status_code not in {200, 206, 416} or kind.startswith("text/"):
            raise FeedError("The podcast's server refused this episode")
        _resolved[key] = (now + 3600, final)
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError, UnicodeError):
        await streams.aclose()
        raise FeedError("The podcast's server did not answer") from None
    except BaseException:
        await streams.aclose()
        raise

    async def chunks():
        try:
            async for part in response.aiter_raw(65536):
                yield part
        finally:
            await streams.aclose()

    return response, chunks()


async def fetch_artwork(url: str, *, transport=None, resolver=None) -> bytes:
    """Return a small JPEG, so an episode saved on a device keeps its picture."""
    try:
        async with asyncio.timeout(30), AsyncExitStack() as streams:
            client = await streams.enter_async_context(
                httpx.AsyncClient(transport=transport, trust_env=False, timeout=15)
            )
            headers = {"User-Agent": AGENT, "Accept": "image/*"}
            _, response = await _open(streams, client, url, headers, resolver)
            if response.status_code != 200:
                raise FeedError("The podcast's server refused the picture")
            body = bytearray()
            async for part in response.aiter_bytes():
                body += part
                if len(body) > MAX_ARTWORK:
                    raise FeedError("That picture is too large")
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError, UnicodeError):
        raise FeedError("The podcast's server did not answer") from None
    return await asyncio.to_thread(_small_jpeg, bytes(body))


def _small_jpeg(body: bytes) -> bytes:
    try:
        with Image.open(BytesIO(body), formats=("JPEG", "PNG", "WEBP", "GIF")) as image:
            if image.width * image.height > 40_000_000:
                raise FeedError("That picture is too large")
            image.draft("RGB", (640, 640))
            small = image.convert("RGB")
            small.thumbnail((640, 640))
            output = BytesIO()
            small.save(output, "JPEG", quality=85)
            return output.getvalue()
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError):
        raise FeedError("That picture could not be read") from None


def plain_text(value: str | None, limit: int) -> str | None:
    text = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", value or "")
    text = re.sub(r"(?i)<(br|/p|/li|/div|/h\d)\b[^>]*>", "\n", text)
    text = html.unescape(re.sub(r"<[^>]+>", " ", text)).replace("\0", "")
    text = re.sub(r"[^\S\n]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()[:limit] or None


def seconds(value: str | None) -> int | None:
    parts = (value or "").strip().split(":")
    try:
        total = 0
        for part in parts:
            total = total * 60 + int(float(part))
    except (ValueError, OverflowError):
        return None
    return total if len(parts) <= 3 and 0 < total < 1_000_000 else None


def _published(value: str | None) -> datetime | None:
    try:
        found = parsedate_to_datetime((value or "").strip())
    except (ValueError, TypeError, IndexError, OverflowError):
        return None
    return found if found.tzinfo else found.replace(tzinfo=UTC)


def _web(value: str | None) -> str | None:
    """Only usable web addresses."""
    value = (value or "").strip()
    if not re.match(r"(?i)https?://", value):
        return None
    try:
        return value if httpx.URL(value).host else None
    except httpx.InvalidURL:
        return None


def _fields(node) -> dict:
    """First value of each child, with iTunes tags kept apart from the plain ones."""
    found = {}
    for child in node:
        if not isinstance(child.tag, str):
            continue
        space, _, name = child.tag.rpartition("}")
        name = name.lower()
        if "itunes" in space.lower():
            name = f"itunes:{name}"
        elif "purl.org/rss/1.0/modules/content" in space:
            name = f"content:{name}"
        elif space:
            continue
        found.setdefault(name, child)
    return found


def parse_feed(body: bytes) -> tuple[dict, list[dict]]:
    try:
        root = ElementTree.parse(BytesIO(body)).getroot()
    except Exception:
        raise FeedError("That address is not a podcast feed") from None
    channel = root.find("channel")
    if channel is None:
        raise FeedError("That address is not a podcast feed")

    def text(fields, *names):
        for name in names:
            node = fields.get(name)
            if node is not None and (node.text or "").strip():
                return node.text
        return None

    def image(fields):
        node = fields.get("itunes:image")
        found = _web(node.get("href")) if node is not None else None
        if not found and (node := fields.get("image")) is not None:
            found = _web(node.findtext("url"))
        # Browsers block plain HTTP pictures inside a secure page.
        return re.sub(r"(?i)^http://", "https://", found) if found else None

    top = _fields(channel)
    category = top.get("itunes:category")
    show = {
        "title": plain_text(text(top, "title", "itunes:title"), 500) or "Untitled podcast",
        "author": plain_text(text(top, "itunes:author", "managingeditor"), 500),
        "description": plain_text(text(top, "description", "itunes:summary"), 6000),
        "artwork_url": image(top),
        "category": plain_text(category.get("text"), 100) if category is not None else None,
    }
    episodes = {}
    for item in channel.iter("item"):
        fields = _fields(item)
        enclosure = fields.get("enclosure")
        audio = _web(enclosure.get("url")) if enclosure is not None else None
        if not audio:
            continue
        kind = (enclosure.get("type") or "").split(";")[0].strip().lower()
        extension = httpx.URL(audio).path.rpartition(".")[2].lower()
        if kind.startswith("video/") or (
            not kind.startswith("audio/") and extension not in {"mp3", "m4a", "aac", "ogg", "opus"}
        ):
            continue
        guid = hashlib.sha256((text(fields, "guid") or audio).strip().encode()).hexdigest()
        published = _published(text(fields, "pubdate"))
        episodes.setdefault(
            guid,
            {
                "guid": guid,
                "title": plain_text(text(fields, "title", "itunes:title"), 500) or "Untitled",
                "description": plain_text(
                    text(fields, "description", "content:encoded", "itunes:summary"), 4000
                ),
                "artwork_url": image(fields),
                "audio_url": audio,
                "audio_format": FORMATS.get(kind) or extension[:20] or "mp3",
                "duration": seconds(text(fields, "itunes:duration")),
                "published_at": published,
            },
        )
    if not episodes:
        raise FeedError("That feed has no audio episodes")
    oldest = datetime(1970, 1, 1, tzinfo=UTC)
    newest = sorted(episodes.values(), key=lambda row: row["published_at"] or oldest, reverse=True)
    return show, newest[:MAX_EPISODES]


async def _store(db, podcast: Podcast, show: dict, episodes: list[dict]) -> None:
    for name, value in show.items():
        setattr(podcast, name, value)
    await db.flush()
    for start in range(0, len(episodes), 500):
        rows = [
            {"id": uuid4(), "podcast_id": podcast.id, **row}
            for row in episodes[start : start + 500]
        ]
        query = insert(PodcastEpisode).values(rows)
        await db.execute(
            query.on_conflict_do_update(
                index_elements=["podcast_id", "guid"],
                set_={
                    name: query.excluded[name]
                    for name in rows[0]
                    if name not in {"id", "podcast_id", "guid"}
                },
            )
        )


async def add_podcast(db, url: str) -> UUID:
    """Find or create the podcast for a feed address."""
    url = url.strip()
    if url.lower().startswith("feed://"):
        url = "https://" + url[7:]
    elif "://" not in url:
        url = "https://" + url
    now = datetime.now(UTC)
    known = await db.scalar(select(Podcast).where(Podcast.feed_url == url))
    if known and not known.error and known.checked_at > now - timedelta(hours=1):
        return known.id
    _, body, etag, modified = await fetch_feed(url)
    show, episodes = await asyncio.to_thread(parse_feed, body)
    if not known:
        await db.execute(
            insert(Podcast)
            .values(id=uuid4(), feed_url=url, title=show["title"], checked_at=now)
            .on_conflict_do_nothing(index_elements=["feed_url"])
        )
        known = await db.scalar(select(Podcast).where(Podcast.feed_url == url))
    known.etag, known.last_modified, known.checked_at, known.error = etag, modified, now, None
    await _store(db, known, show, episodes)
    return known.id


async def _refresh_one(podcast_id: UUID) -> None:
    async with session_factory()() as db:
        podcast = await db.get(Podcast, podcast_id)
        if not podcast:
            return
        url, etag, modified = podcast.feed_url, podcast.etag, podcast.last_modified
    error, show, episodes = None, None, []
    try:
        _, body, etag, modified = await fetch_feed(url, etag, modified)
        if body is not None:
            show, episodes = await asyncio.to_thread(parse_feed, body)
    except FeedError as failure:
        error = str(failure)
    async with session_factory()() as db, db.begin():
        podcast = await db.get(Podcast, podcast_id)
        if not podcast:
            return
        podcast.checked_at, podcast.error = datetime.now(UTC), error
        if not error:
            podcast.etag, podcast.last_modified = etag, modified
        if show:
            await _store(db, podcast, show, episodes)


async def refresh() -> None:
    """Check followed podcasts, and forget ones that were only looked at."""
    now = datetime.now(UTC)
    followed = exists().where(PodcastFollow.podcast_id == Podcast.id)
    heard = exists().where(
        PodcastProgress.episode_id == PodcastEpisode.id, PodcastEpisode.podcast_id == Podcast.id
    )
    async with session_factory()() as db, db.begin():
        await db.execute(
            delete(Podcast).where(~followed, ~heard, Podcast.checked_at < now - timedelta(days=30))
        )
        due = list(
            await db.scalars(
                select(Podcast.id)
                .where(
                    followed,
                    or_(
                        Podcast.checked_at < now - timedelta(minutes=50),
                        Podcast.checked_at > now + timedelta(minutes=5),
                    ),
                )
                .order_by(Podcast.checked_at)
                .limit(300)
            )
        )
    gate = asyncio.Semaphore(4)

    async def check(podcast_id):
        async with gate:
            try:
                await _refresh_one(podcast_id)
            except Exception as error:
                logger.warning("Podcast check failed (%s)", type(error).__name__)

    await asyncio.gather(*(check(podcast_id) for podcast_id in due))
