"""Read-only cover directory. Listings are not downloadable files."""

import asyncio
import re
import time
from functools import lru_cache
from threading import Lock, Semaphore
from urllib.parse import urljoin

import httpx
from bs4 import BeautifulSoup
from fastapi import APIRouter, HTTPException

from app.api.dependencies import CurrentUser, Database
from app.domain.magazine_cache import snapshot

router = APIRouter(prefix="/magazines/discovery", include_in_schema=False)
BASE = "https://www.newsstand.co.uk"
SHELVES = {
    "Technology": ["615-tech-and-gadget", "4-computers-and-gaming", "148-radio-and-electronics"],
    "Science": ["199-science", "616-astronomy"],
    "Comics": ["502-comics", "911-graphic-novels-comics-and-manga"],
    "Gaming": ["113-general-gaming", "117-pc-gaming", "152-indoor-games"],
    "Photography": ["163-photography", "907-photography"],
    "Motoring": ["11-cars-and-bikes"],
    "History": ["689-history", "157-military"],
    "Food & Drink": ["240-cooking-and-food", "867-wine"],
    "Home & Garden": ["8-home-and-garden"],
    "Sport": ["18-sports"],
    "Business": ["196-business-and-finance", "20-professional-and-trade"],
    "Entertainment": ["140-tv-and-film", "149-television"],
    "Travel": ["155-holiday-and-travel"],
    "Music": ["12-music-and-playing"],
    "Crafts & Hobbies": ["24-crafts-and-hobbies"],
    "Health & Fitness": ["23-health-and-fitness"],
    "Nature & Animals": ["25-animals-and-nature"],
    "Fashion": ["550-fashion", "251-glossy-fashion"],
    "News & Politics": ["197-uk-current-affairs", "198-intl-current-affairs", "677-political"],
    "Puzzles": ["16-puzzles"],
    "Children": ["3-childrens"],
    "Outdoors": ["9-outdoor-and-countryside"],
    "Art & Design": ["676-contemporary-art", "141-visual-arts", "675-design"],
}
_slots = Semaphore(4)
_cache = {}
_locks = {k: Lock() for k in [*SHELVES, "best"]}
_cover = re.compile(r"https://www\.newsstand\.co\.uk/issueimages/\d+x\d+/(\d+)\.jpg")
_detail = re.compile(r"https://www\.newsstand\.co\.uk/(\d+)-[\w%-]+/(\d+)-[\w%.-]+\.aspx", re.I)


def page(url):
    with _slots, httpx.stream("GET", url, timeout=8) as response:
        response.raise_for_status()
        body = bytearray()
        for part in response.iter_bytes():
            body.extend(part)
            if len(body) > 4_000_000:
                raise ValueError("Catalogue too large")
    return BeautifulSoup(bytes(body), "html.parser")


def listings(soup):
    for box in soup.select("div.cover"):
        img = box.find("img")
        link = box.find("a", href=True)
        if not img or not link:
            continue
        url = urljoin(BASE, link["href"])
        detail = _detail.fullmatch(url)
        cover = img.get("data-src") or img.get("src", "")
        image = _cover.fullmatch(cover)
        if not detail or not image:
            continue
        info = box.select_one(".mag_title_cased")
        label = box.select_one('[title="This Issue"]')
        if not info:
            sibling = box.find_next_sibling("div", class_="cover_info")
            if not sibling:
                continue
            info = sibling.select_one(".mag_title")
            label = sibling.find("p")
        if not info:
            continue
        name = " ".join(info.stripped_strings).strip()
        if name.isupper():
            name = name.title()
        if not 2 <= len(name) <= 100:
            continue
        yield dict(
            name=name,
            id=detail[2],
            category=detail[1],
            url=url,
            cover=cover,
            label=label.get_text(strip=True).removeprefix("Issue:").strip() if label else "",
            unavailable=bool(box.select_one(".requestissue")),
        )


def catalogue(genre):
    if genre not in _locks:
        raise HTTPException(404, "Unknown genre")
    with _locks[genre]:
        expiry, previous = _cache.get(genre, (0, []))
        if time.monotonic() < expiry:
            return previous
        paths = (
            ["/bestsellers/"]
            if genre == "best"
            else [f"/{slug}-magazines/subscriptions.aspx" for slug in SHELVES[genre]]
        )
        rows = {}
        for path in paths:
            try:
                for item in listings(page(BASE + path)):
                    if genre == "Home & Garden" and item["category"] in {"240", "867"}:
                        continue
                    if genre == "Technology" and item["category"] in {
                        "113",
                        "115",
                        "117",
                        "119",
                        "120",
                    }:
                        continue
                    rows.setdefault(item["id"], item)
            except (httpx.HTTPError, ValueError):
                continue
        data = list(rows.values())
        _cache[genre] = (time.monotonic() + (21600 if data else 600), data or previous)
        return data or previous


@router.get("")
def genres(user: CurrentUser):
    return list(SHELVES)


async def directory(genre):
    return await snapshot("directory:" + genre, lambda: asyncio.to_thread(catalogue, genre))


@router.get("/top/uk/chart")
async def top_uk(user: CurrentUser, db: Database):
    await db.rollback()
    rows = await directory("best")
    available = [r for r in rows if not r["unavailable"]]
    return [{k: r[k] for k in ("name", "cover", "id", "label")} for r in available[:6]]


@router.get("/{genre}")
async def browse(genre: str, user: CurrentUser, db: Database):
    if genre not in SHELVES:
        raise HTTPException(404, "Unknown genre")
    await db.rollback()
    rows, best = await asyncio.gather(directory(genre), directory("best"))
    if not rows:
        raise HTTPException(503, "Magazine listings temporarily unavailable.")
    ranks = {r["id"]: n for n, r in enumerate(best)}
    return [
        dict(
            name=r["name"],
            id=r["id"],
            label=r["label"],
            cover=r["cover"],
            rank=ranks.get(r["id"], 2000 if r["unavailable"] else 1000),
        )
        for r in rows
    ]


@lru_cache(maxsize=256)
def history(url, period):
    items = {}
    for img in page(url).select("img[alt]"):
        cover = img.get("data-src") or img.get("src", "")
        match = _cover.fullmatch(cover)
        _, sep, label = img["alt"].partition(" Magazine Issue ")
        if match and sep and label.strip():
            items[int(match[1])] = dict(cover=cover, label=label.strip()[:80])
    return [items[k] for k in sorted(items, reverse=True)[:60]]


@router.get("/{genre}/{uid}")
async def issues(genre: str, uid: int, user: CurrentUser, db: Database):
    if genre not in SHELVES:
        raise HTTPException(404, "Unknown genre")
    await db.rollback()
    rows = await directory(genre)
    item = next((r for r in rows if r["id"] == str(uid)), None)
    if not item:
        raise HTTPException(404, "Publication not listed")
    return await snapshot(
        "history:" + item["url"],
        lambda: asyncio.to_thread(history, item["url"], int(time.time() // 21600)),
    )
