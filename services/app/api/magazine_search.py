"""Separate magazine catalogue and release lookups. No automatic release selection."""

import re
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


def catalogue_rows(items, google):
    rows = []
    for item in items[:20]:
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


@router.post("/catalogue/{source}")
async def catalogue(
    source: Literal["google", "archive"], body: Search, user: CurrentUser, db: Database
):
    query = body.text()
    try:
        if source == "google":
            key = await google_books_key(db)
            await db.rollback()
            params = {"q": query, "printType": "magazines", "maxResults": 20}
            if key:
                params["key"] = key
            async with CatalogGateway("googlebooks", "public") as gateway:
                data = await gateway.request("GET", "volumes", params=params)
            return catalogue_rows(data.get("items", []), True)
        await db.rollback()
        words = re.findall(r"[^\W_]+", query)
        if not words:
            return []
        terms = " AND ".join(f'"{word}"' for word in words)
        async with httpx.AsyncClient(timeout=12) as client:
            result = await client.get(
                "https://archive.org/advancedsearch.php",
                params={
                    "q": f"collection:magazine_rack AND mediatype:texts AND title:({terms})",
                    "fl[]": ["identifier", "title", "date", "description", "publisher"],
                    "rows": 20,
                    "output": "json",
                },
            )
            result.raise_for_status()
            return catalogue_rows(result.json()["response"]["docs"], False)
    except (AdapterError, httpx.HTTPError, TypeError, ValueError, KeyError, AttributeError) as exc:
        message = (
            "Google Books unavailable. Check the key or quota in Settings → Metadata."
            if source == "google"
            else "Internet Archive is unavailable. Try again later."
        )
        raise HTTPException(502, message) from exc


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
