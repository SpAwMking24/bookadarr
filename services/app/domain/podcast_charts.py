"""Popular podcasts by category, from Apple's public charts. No key is needed."""

import asyncio
import time

import httpx

COUNTRY = "gb"
KEEP = 3 * 3600
# Apple's numbers, with the names podcast feeds use for the same categories.
CATEGORIES = {
    "Books": 1482,
    "Arts": 1301,
    "Business": 1321,
    "Comedy": 1303,
    "Education": 1304,
    "Fiction": 1483,
    "Health & Fitness": 1512,
    "History": 1487,
    "Kids & Family": 1305,
    "Leisure": 1502,
    "Music": 1310,
    "News": 1489,
    "Religion & Spirituality": 1314,
    "Science": 1533,
    "Society & Culture": 1324,
    "Sports": 1545,
    "Technology": 1318,
    "True Crime": 1488,
    "TV & Film": 1309,
}

_saved: dict[str, tuple[float, list[dict]]] = {}
_locks: dict[str, asyncio.Lock] = {}


class ChartError(Exception):
    """Apple's charts are not answering."""


def shown(row: dict) -> dict:
    return {
        "feed_url": row["feedUrl"],
        "title": row.get("collectionName") or "Untitled podcast",
        "author": row.get("artistName"),
        "artwork_url": row.get("artworkUrl600") or row.get("artworkUrl100"),
    }


def _ids(body: dict) -> list[str]:
    entries = body["feed"].get("entry") or []
    # A chart with a single show arrives as one entry instead of a list.
    entries = entries if isinstance(entries, list) else [entries]
    return [str(entry["id"]["attributes"]["im:id"]) for entry in entries]


async def _fetch(category: str, transport=None) -> list[dict]:
    genre = f"/genre={CATEGORIES[category]}" if category else ""
    try:
        async with httpx.AsyncClient(
            timeout=10, follow_redirects=True, transport=transport
        ) as client:
            response = await client.get(
                f"https://itunes.apple.com/{COUNTRY}/rss/toppodcasts/limit=60{genre}/json"
            )
            response.raise_for_status()
            ids = _ids(response.json())
            if not ids:
                return []
            # The chart has no feed addresses, so look all the shows up in one go.
            response = await client.get(
                "https://itunes.apple.com/lookup",
                params={"id": ",".join(ids), "entity": "podcast", "country": COUNTRY},
            )
            response.raise_for_status()
            rows = response.json()["results"]
        found = {str(row.get("collectionId")): row for row in rows if row.get("feedUrl")}
        return [shown(found[key]) for key in ids if key in found]
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
        raise ChartError from None


async def chart(category: str = "", *, transport=None) -> list[dict]:
    """The chart for one of ``CATEGORIES``, or every category when it is empty."""
    async with _locks.setdefault(category, asyncio.Lock()):
        saved = _saved.get(category)
        if saved and saved[0] > time.monotonic():
            return saved[1]
        try:
            rows = await _fetch(category, transport)
        except ChartError:
            if not saved:
                raise
            # An older chart is better than none; try again in a few minutes.
            _saved[category] = (time.monotonic() + 300, saved[1])
            return saved[1]
        _saved[category] = (time.monotonic() + KEEP, rows)
        return rows
