"""Separate magazine catalogue and release lookups. No automatic release selection."""

import asyncio
import re
import time
from datetime import UTC, datetime
from typing import Literal

import httpx
from bs4 import BeautifulSoup
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.adapters.contracts import AdapterError
from app.adapters.prowlarr import MagazineSearch
from app.adapters.slskd import leaf_name
from app.api.dependencies import Admin, CurrentUser, Database
from app.api.metadata import google_books_key
from app.db.models import SourceConnection
from app.domain import slskd_connection
from app.domain.catalog_network import CatalogGateway
from app.domain.magazine_cache import snapshot
from app.domain.prowlarr_network import prowlarr_call

router = APIRouter(prefix="/magazines/search", include_in_schema=False)


class Search(BaseModel):
    q: str = Field(min_length=2, max_length=120)

    def text(self):
        value = " ".join(self.q.split())
        if len(value) < 2 or not any(c.isalnum() for c in value):
            raise HTTPException(422, "Enter a magazine title or issue.")
        return value


def plain(value):
    if isinstance(value, list):
        value = next(iter(value), "")
    if not isinstance(value, str):
        return ""
    return " ".join(BeautifulSoup(value[:4000], "html.parser").get_text(" ").split())[:650]


def catalogue_rows(items, google, limit=20):
    rows = []
    for item in items[:limit]:
        if not isinstance(item, dict):
            continue
        info = item.get("volumeInfo") if google else item
        uid = item.get("id" if google else "identifier")
        if (
            not isinstance(info, dict)
            or not isinstance(uid, str)
            or not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,155}", uid)
        ):
            continue
        if google and info.get("printType") != "MAGAZINE":
            continue
        title = plain(info.get("title"))
        if not title:
            continue
        access = item.get("accessInfo") or {}
        preview = (
            google
            and isinstance(access, dict)
            and access.get("embeddable")
            and access.get("viewability") in {"PARTIAL", "ALL_PAGES"}
        )
        rows.append(
            {
                "title": title,
                "date": plain(info.get("publishedDate" if google else "date"))[:10],
                "publisher": plain(info.get("publisher")),
                "description": plain(info.get("description")),
                "cover": f"https://books.google.com/books/content?id={uid}&printsec=frontcover&img=1&zoom=1"
                if google and info.get("imageLinks")
                else ""
                if google
                else f"https://archive.org/services/img/{uid}",
                "url": f"https://books.google.com/books?id={uid}"
                if google
                else f"https://archive.org/details/{uid}",
                "sample": uid if preview else None,
            }
        )
    return rows


async def lookup(source, query, key, *, browse=False):
    limit = (40 if source == "google" else 80) if browse else 20
    if source == "google":
        params = {"q": query, "printType": "magazines", "maxResults": limit}
        if key:
            params["key"] = key
        async with CatalogGateway("googlebooks", "public") as gateway:
            data = await gateway.request("GET", "volumes", params=params)
        return catalogue_rows(data.get("items", []), True, limit)
    words = re.findall(r"[^\W_]+", query)
    if not words:
        return []
    terms = query if browse else " AND ".join(f'"{word}"' for word in words)
    suffix = (
        f" AND year:[1900 TO {datetime.now(UTC).year}] AND -collection:magazine_packs"
        if browse
        else ""
    )
    async with httpx.AsyncClient(timeout=12) as client:
        result = await client.get(
            "https://archive.org/advancedsearch.php",
            params={
                "q": f"collection:magazine_rack AND mediatype:texts AND title:({terms}){suffix}",
                **({"sort[]": "downloads desc"} if browse else {}),
                "fl[]": ["identifier", "title", "date", "description", "publisher"],
                "rows": limit,
                "output": "json",
            },
        )
        result.raise_for_status()
        return catalogue_rows(result.json()["response"]["docs"], False, limit)


@router.post("/catalogue/{source}")
async def catalogue(
    source: Literal["google", "archive"], body: Search, user: CurrentUser, db: Database
):
    query = body.text()
    try:
        key = await google_books_key(db) if source == "google" else None
        await db.rollback()
        return await lookup(source, query, key)
    except (AdapterError, httpx.HTTPError, TypeError, ValueError, KeyError, AttributeError) as exc:
        message = (
            "Google Books unavailable. Check the key or quota in Settings → Metadata."
            if source == "google"
            else "Internet Archive is unavailable. Try again later."
        )
        raise HTTPException(502, message) from exc


TOPICS = {
    "Technology": "technology computer computing linux",
    "Science": "science astronomy scientific",
    "Comics": "comics comic manga beano",
    "Gaming": "gaming xbox playstation nintendo",
    "Photography": "photography photographer camera",
    "Motoring": "automobiles cars motor motorcycle",
    "History": "history historical military",
    "Food & Drink": "cooking food wine",
    "Home & Garden": "gardening garden homes interiors",
    "Sport": "sports sport football cricket",
    "Business": "business finance money",
    "Entertainment": "film cinema movies television",
    "Travel": "travel traveller tourist",
    "Music": "music guitar piano",
    "Crafts & Hobbies": "crafts knitting woodworking hobby",
    "Health & Fitness": "health fitness running",
    "Nature & Animals": "nature wildlife animals",
    "Fashion": "fashion vogue glamour",
    "News & Politics": "politics news affairs",
    "Puzzles": "puzzles crossword sudoku",
    "Children": "children kids junior",
    "Outdoors": "outdoors camping hiking fishing",
    "Art & Design": "art design illustration",
}
_slots = {"google": asyncio.Semaphore(2), "archive": asyncio.Semaphore(3)}
_cooldown = {}


def publication(title):
    # Keep numbers in names like 2000 AD and Formula 1.
    name = re.split(
        r"[\s,:(#–—-]+(?:(?:issue|vol(?:ume)?|no|number)\.?\s*#?\s*\d|"
        r"(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|autumn|winter)[a-z]*[\s,-]+)?"
        r"(?:19|20)\d{2}\b|\d{3}\s*$|#\d+)",
        title,
        maxsplit=1,
        flags=re.I,
    )[0].strip()
    return name or title


@router.get("/browse/{source}/{genre}")
async def additions(
    source: Literal["google", "archive"], genre: str, user: CurrentUser, db: Database
):
    if genre not in TOPICS:
        raise HTTPException(404, "Unknown genre")
    key = await google_books_key(db) if source == "google" else None
    await db.rollback()

    async def fetch():
        words = TOPICS[genre].split()
        query = "subject:" + words[0] if source == "google" else " OR ".join(words)
        async with _slots[source]:
            if _cooldown.get(source, 0) > time.monotonic():
                return []
            try:
                rows = await lookup(source, query, key, browse=True)
            except (AdapterError, httpx.HTTPError, TypeError, ValueError, KeyError, AttributeError):
                _cooldown[source] = time.monotonic() + 300
                raise
        return [
            dict(row, name=publication(row["title"])) for row in rows if len(row["title"]) <= 120
        ]

    return await snapshot(f"{source}:{genre}", fetch)


def pdf_rows(releases, query):
    rows = []
    seen = set()
    terms = re.findall(r"[^\W_]+", query.casefold())
    for release in releases:
        for file in release.files:
            name = leaf_name(file.filename)
            identifier = (name.casefold(), file.size)
            if not name.lower().endswith(".pdf") or not file.size or identifier in seen:
                continue
            if not all(term in file.filename.casefold() for term in terms):
                continue
            seen.add(identifier)
            rows.append({"title": name[:300], "size": file.size, "source": "Soulseek"})
            if len(rows) >= 60:
                return rows
    return rows


@router.post("/releases/{source}")
async def releases(source: Literal["prowlarr", "slskd"], body: Search, user: Admin, db: Database):
    query = body.text()
    actor = user.id
    connection = await db.get(SourceConnection, source)
    label = "indexed searches" if source == "prowlarr" else "Soulseek"
    if not connection or not connection.enabled or connection.deleted_at:
        raise HTTPException(409, f"Enable {label} in Settings → Download sources.")
    generation = connection.generation
    await db.rollback()
    try:
        if source == "slskd":
            results, _ = await slskd_connection.search(
                actor,
                {"q": query, "title": query, "authors": [], "observed_at": datetime.now(UTC)},
                expected_generation=generation,
            )
            return {"items": pdf_rows(results, query), "warning": ""}
        from app.api.magazines import COMICS

        comics = any(re.search(r"\b" + re.escape(name) + r"\b", query, re.I) for name in COMICS)
        categories = {7000, 7010, 7030} if comics else {7000, 7010}
        private_label = re.compile(r"prowlarr|torrent|magnet:|infohash", re.I)
        indexers, _ = await prowlarr_call(actor, "indexers", expected_generation=generation)
        eligible = [
            i
            for i in indexers
            if i.enabled
            and i.supports_search
            and not i.excluded
            and (not i.categories or categories.intersection(i.categories))
        ]
        eligible.sort(key=lambda i: (7030 if comics else 7010) not in i.categories)
        if not eligible:
            raise HTTPException(409, "No enabled source supports magazine searches.")
        rows = []
        warnings = []
        for indexer in eligible[:4]:
            request = MagazineSearch(q=query, indexer_id=indexer.id, limit=25, comics=comics)
            try:
                batch, _ = await prowlarr_call(
                    actor, "search", request, expected_generation=generation
                )
            except AdapterError as error:
                if not warnings:
                    warnings.append("Some sources could not be searched.")
                if error.retry_after:
                    break
                continue
            for hit in batch.hits:
                item = hit.release
                if item.categories and not categories.intersection(item.categories):
                    continue
                if private_label.search(item.title):
                    continue
                display = label if private_label.search(indexer.name) else indexer.name
                rows.append({"title": item.title, "size": item.size_bytes, "source": display})
        if len(eligible) > 4:
            warnings.append("Limited to four indexers per search.")
        return {"items": rows, "warning": " ".join(warnings)}
    except AdapterError as exc:
        raise HTTPException(502, "Search unavailable. Check Settings → Download sources.") from exc
