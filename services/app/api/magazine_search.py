"""Separate magazine catalogue and release lookups. No automatic release selection."""

import asyncio
import re
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal
from urllib.parse import quote

import httpx
from bs4 import BeautifulSoup
from fastapi import APIRouter, HTTPException
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.adapters.contracts import AdapterError, FailureKind
from app.adapters.prowlarr import MagazineSearch
from app.adapters.slskd import leaf_name
from app.api.dependencies import Admin, CurrentUser, Database
from app.api.metadata import google_books_key
from app.config import get_settings
from app.db.models import MagazineSubscription, SourceConnection
from app.domain import slskd_connection
from app.domain.catalog_network import CatalogGateway
from app.domain.magazine_cache import snapshot
from app.domain.operations import transaction_lock
from app.domain.prowlarr_network import prowlarr_call
from app.importing.magazine_pdf import preference, readable
from app.jobs.queue import enqueue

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
            if not readable(name) or not file.size or identifier in seen:
                continue
            if not all(term in file.filename.casefold() for term in terms):
                continue
            seen.add(identifier)
            rows.append({"title": name[:300], "size": file.size, "source": "Shared files"})
            if len(rows) >= 60:
                return rows
    return rows


def _title_words(text: str) -> list[str]:
    # Keep the batch stopping rule in sync with hasWords in magazineResults.ts.
    return re.findall(r"[^\W_]+", re.sub(r"\.(pdf|epub|cbz|cbr)$", "", text.lower()))


def _matches_title(title: str, terms: list[str]) -> bool:
    words = _title_words(title)
    return all(
        term in words
        if term.isascii() and term.isdecimal()
        else any(term in word for word in words)
        for term in terms
    )


@router.post("/releases/{source}")
async def releases(source: Literal["prowlarr", "slskd"], body: Search, user: Admin, db: Database):
    query = body.text()
    actor = user.id
    connection = await db.get(SourceConnection, source)
    label = "indexed searches" if source == "prowlarr" else "shared files"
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
        terms = _title_words(query)
        # Finish the first matching group, keeping the shared request pacing.
        unique = {i.id: i for i in eligible}
        for position, indexer in enumerate(unique.values()):
            if position % 4 == 0 and rows:
                break
            request = MagazineSearch(q=query, indexer_id=indexer.id, limit=25, comics=comics)
            try:
                batch, _ = await prowlarr_call(
                    actor, "search", request, expected_generation=generation
                )
            except AdapterError as error:
                if not warnings:
                    warnings.append("Some sources could not be searched.")
                if error.indexer_id is not None:
                    continue
                if error.kind == FailureKind.RATE_LIMIT or error.retry_after:
                    break
                continue
            for hit in batch.hits:
                item = hit.release
                if item.categories and not categories.intersection(item.categories):
                    continue
                if private_label.search(item.title) or not _matches_title(item.title, terms):
                    continue
                display = label if private_label.search(indexer.name) else indexer.name
                rows.append({"title": item.title, "size": item.size_bytes, "source": display})
        return {"items": rows, "warning": " ".join(warnings)}
    except AdapterError as exc:
        raise HTTPException(502, "Search unavailable. Check Settings → Download sources.") from exc


MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()
_MONTH = (
    "(?:january|february|march|april|may|june|july|august|september|october|november|december|"
    "jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)"
)
_ISSUE_START = (
    rf"(?=$|\d|issue\b|vol(?:ume)?\b|no\b|number\b|#|{_MONTH}\b|"
    r"(?:spring|summer|autumn|fall|winter|christmas)\b)"
)


def back_issue(name, row):
    """Return (merge key, row) when a catalogue title is an issue of this publication."""
    words = re.findall(r"[^\W_]+", re.sub(r"^the\s+", "", name, flags=re.I))
    title = row["title"]
    match = re.match(
        r"(?:the\s+)?"
        + r"[\W_]*".join(map(re.escape, words))
        + r"(?![^\W\d_])[\W_]*(?:(?:magazine|monthly|weekly|uk|usa?)\b[\W_]*)*"
        + _ISSUE_START,
        title,
        re.I,
    )
    if not match:
        return None
    rest = title[match.end() :]
    year = month = day = 0
    # Titles come first: the Internet Archive date is often the upload date.
    named = re.search(
        rf"(?:\b(\d{{1,2}})(?:st|nd|rd|th)?\s+)?({_MONTH})\b\.?[\s,_-]*"
        r"(?:(\d{1,2})(?:st|nd|rd|th)?[\s,]+)?((?:19|20)\d\d)\b",
        rest,
        re.I,
    )
    numeric = re.search(r"\b((?:19|20)\d\d)(?:[ ./_-](0?[1-9]|1[0-2])(?:[./_-](\d\d))?)?\b", rest)
    if named:
        day = int(named[1] or named[3] or 0)
        month = MONTHS.index(named[2][:3].lower()) + 1
        year = int(named[4])
    elif numeric:
        year, month, day = (int(part or 0) for part in numeric.groups())
    dated = re.fullmatch(r"((?:19|20)\d\d)(?:-(\d\d))?(?:-(\d\d))?", row["date"])
    if dated and int(dated[1]) < datetime.now(UTC).year and (not year or int(dated[1]) == year):
        # 1 January is how the Internet Archive records a bare year.
        if not month and (dated[2], dated[3]) != ("01", "01"):
            month, day = int(dated[2] or 0), int(dated[3] or 0)
        year = year or int(dated[1])
    if not 1 <= month <= 12:
        month = day = 0
    number = re.search(r"(?:\bissue|\bno\.?|\bnumber|#)\s*#?\s*0*(\d{1,4})\b", title, re.I)
    number = number or re.search(r"\((?!(?:19|20)\d\d\))0*(\d{1,4})\)", rest)
    issue = int(number[1]) if number else 0
    # A lone "1st" is how monthly dates are usually recorded.
    day = 0 if day == 1 else day
    parts = []
    if year:
        when = [str(day)] if day else []
        when += [MONTHS[month - 1].title()] if month else []
        parts.append(" ".join([*when, str(year)]))
    if issue:
        parts.append(f"Issue {issue}")
    key = (year, month, day) if month else ("issue", year, issue) if issue else row["url"]
    return key, dict(
        row,
        title=" · ".join(parts) or title,
        date="-".join(f"{n:02}" for n in (year, month, day) if n),
        year=year,
    )


def merge_issues(name, *sources):
    """One entry per issue; earlier sources win and later ones fill the gaps."""
    issues = {}
    for row in (row for rows in sources for row in rows):
        found = back_issue(name, row)
        if not found:
            continue
        key, entry = found
        page = re.fullmatch(r"https://archive\.org/details/([^/?#]+)", entry["url"])
        entry["archive"] = page[1] if page else None
        kept = issues.setdefault(key, entry)
        kept["archive"] = kept["archive"] or entry["archive"]
        for field in ("cover", "publisher", "description", "sample"):
            kept[field] = kept[field] or entry[field]
    return sorted(issues.values(), key=lambda row: (row["date"], row["title"]), reverse=True)


async def google_issues(phrase, key):
    rows = []
    async with CatalogGateway("googlebooks", "public") as gateway:
        for start in (0, 40):
            params = {
                "q": f'intitle:"{phrase}"',
                "printType": "magazines",
                "orderBy": "newest",
                "maxResults": 40,
                "startIndex": start,
            }
            if key:
                params["key"] = key
            items = (await gateway.request("GET", "volumes", params=params)).get("items", [])
            rows += catalogue_rows(items, True, 40)
            if len(items) < 40:
                break
    return rows


async def archive_issues(phrase):
    async with httpx.AsyncClient(timeout=20) as client:
        result = await client.get(
            "https://archive.org/advancedsearch.php",
            params={
                "q": f'mediatype:texts AND title:("{phrase}")',
                "sort[]": "downloads desc",
                "fl[]": ["identifier", "title", "date", "publisher"],
                "rows": 1000,
                "output": "json",
            },
        )
        result.raise_for_status()
        return catalogue_rows(result.json()["response"]["docs"], False, 1000)


@router.get("/issues/{name}")
async def back_issues(name: str, user: CurrentUser, db: Database):
    words = re.findall(r"[^\W_]+", re.sub(r"^the\s+", "", name, flags=re.I))
    if not 2 <= len(name) <= 100 or not words:
        raise HTTPException(422, "Enter a magazine title.")
    phrase = " ".join(words)
    key = await google_books_key(db)
    await db.rollback()
    google, internet = await asyncio.gather(
        snapshot("back:google:" + phrase.casefold(), lambda: google_issues(phrase, key)),
        snapshot("back:archive:" + phrase.casefold(), lambda: archive_issues(phrase)),
    )
    return merge_issues(name, google, internet)


class IssueDownload(BaseModel):
    cover: str | None = Field(default=None, max_length=2000)
    publication: str = Field(min_length=2, max_length=100)
    title: str = Field(default="", max_length=150)
    identifier: str = Field(default="", max_length=156)
    genre: str = Field(default="Other", max_length=40)


def pdf_file(item, limit):
    """Pick the PDF of a freely readable item, never a lending-library copy."""
    if str(item.get("metadata", {}).get("access-restricted-item", "")).lower() == "true":
        raise HTTPException(409, "The Internet Archive only lends this issue.")
    files = [
        f
        for f in item.get("files", [])
        if readable(str(f.get("name", ""))) and str(f.get("private")) != "true"
    ]
    if not files:
        raise HTTPException(404, "The Internet Archive has no readable copy of this issue.")
    fits = [f for f in files if 0 < int(f.get("size") or 0) <= limit]
    if not fits:
        raise HTTPException(409, "This scan is larger than 250 MB.")
    # A PDF first; an uploaded file keeps the page quality over a derived copy.
    return min(fits, key=lambda f: (preference(f["name"]), f.get("source") != "original"))["name"]


async def direct_issue(name, title, identifier):
    """A PDF that needs no download client: the Internet Archive or the publisher."""
    from app.api.magazines import ARCHIVES, LIMIT, archive, key

    if identifier:
        try:
            async with httpx.AsyncClient(timeout=20) as client:
                result = await client.get(f"https://archive.org/metadata/{identifier}")
                result.raise_for_status()
                file = pdf_file(result.json(), LIMIT)
        except (httpx.HTTPError, TypeError, ValueError, KeyError, AttributeError) as exc:
            raise HTTPException(502, "Internet Archive is unavailable. Try again later.") from exc
        return {
            "id": key(Path(name, title + ".pdf")),
            "title": title,
            "pdf": f"https://archive.org/download/{identifier}/{quote(file)}",
        }
    if name in ARCHIVES:
        listing = await asyncio.to_thread(archive, name)
        if not title and listing:
            return max(listing, key=lambda i: i["title"])
        return next((i for i in listing if i["title"] == title), None)
    return None


async def queue_issue(db, actor, name, title, genre, cover=None):
    """Ask the download sources for one issue, using the follow worker."""
    from app.api.magazines import COMICS, COUNTRIES
    from app.domain.magazine_soulseek import settings as soulseek
    from app.domain.magazine_torrents import defaults

    if get_settings().recovery_mode or not get_settings().download_dispatch_enabled:
        raise HTTPException(409, "Automatic downloads are disabled on this server.")
    await transaction_lock(db, "magazine:" + name.lower())
    row = await db.scalar(
        select(MagazineSubscription)
        .where(func.lower(MagazineSubscription.publication) == name.lower())
        .with_for_update()
    )
    if row:
        route = dict(row.torrent or {})
        if not route:
            raise HTTPException(409, "Unfollow this publisher feed to request single issues.")
        if not title:
            if not route.get("pending"):
                row.next_check = datetime.now(UTC)
        elif route.get("wanted") or route.get("pending"):
            queued = route.get("queue", [])
            if title != route.get("wanted") and title not in queued:
                route["queue"] = [*queued, title][-50:]
            row.torrent = route
        else:
            row.torrent = {**route, "wanted": title, "status": "Queued · " + title}
            row.next_check = datetime.now(UTC)
    else:
        clients = await defaults(db, actor)
        if not clients and not await soulseek(db):
            raise HTTPException(
                409, "Enable a download source and test the default client and folder in Settings."
            )
        route = {
            "actor": str(actor),
            "clients": clients,
            "mode": "once",
            "genre": "Comics" if name in COMICS else genre.strip() or "Other",
            "country": COUNTRIES.get(name, ""),
            "archive": False,
        }
        if title:
            route["wanted"] = title
        row = MagazineSubscription(
            publication=name, last_issue=0, torrent=route, next_check=datetime.now(UTC)
        )
        db.add(row)
    if cover and cover.startswith("https://"):
        from app.importing.covers import CoverError, validated_url

        try:
            validated_url(cover)
        except CoverError:
            pass
        else:
            route = dict(row.torrent or {})
            artwork = dict(route.get("issue_covers") or {})
            artwork.pop(title, None)
            artwork[title] = cover
            row.torrent = {**route, "issue_covers": dict(list(artwork.items())[-52:])}
    await enqueue(db, "magazines.refresh", timestamp=int(time.time()), job_lock="magazines.refresh")
    await db.commit()


_scans: dict[str, tuple[float, list]] = {}
_scan_slots = asyncio.Semaphore(2)


async def scans(name):
    """The Internet Archive's scans of one publication, remembered for six hours."""
    expiry, docs = _scans.get(name, (0, []))
    if expiry > time.monotonic():
        return docs
    words = re.findall(r"[^\W_]+", name)
    async with _scan_slots, httpx.AsyncClient(timeout=12) as client:
        result = await client.get(
            "https://archive.org/advancedsearch.php",
            params={
                "q": "mediatype:texts AND title:(" + " AND ".join(f'"{w}"' for w in words) + ")",
                "fl[]": ["identifier", "title", "date"],
                "rows": 500,
                "output": "json",
            },
        )
        result.raise_for_status()
        docs = result.json()["response"]["docs"]
    if len(_scans) > 200:
        _scans.clear()
    _scans[name] = (time.monotonic() + 21600, docs)
    return docs


def scan_of(name, issue, docs):
    """The scan of exactly this issue, never a neighbour's cover."""
    from app.domain.magazine_torrents import issue_key, words

    wanted = set(words(name).split())
    for doc in docs:
        uid, title = doc.get("identifier"), plain(doc.get("title"))
        if not isinstance(uid, str) or not re.fullmatch(r"[\w.-]{1,155}", uid):
            continue
        key = issue_key(name, title)
        dated = re.fullmatch(r"\d{4}-\d\d(-\d\d)?", issue)
        if (key and key[1] == issue) or (
            dated
            and wanted <= set(words(title).split())
            and plain(doc.get("date")).startswith(issue)
        ):
            return uid
    return None


@router.get("/cover")
async def scanned_cover(publication: str, issue: str, user: CurrentUser, db: Database):
    """Page one of a matching scan, for an issue with no publisher cover."""
    name = " ".join(publication.split())[:100]
    await db.rollback()
    try:
        uid = scan_of(name, issue.strip()[:100], await scans(name)) if name else None
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(502, "Cover unavailable.") from exc
    if not uid:
        raise HTTPException(404, "Cover unavailable.")
    return RedirectResponse(
        f"https://archive.org/services/img/{uid}",
        headers={"Cache-Control": "private, max-age=86400"},
    )


@router.post("/download")
async def download_issue(body: IssueDownload, user: Admin, db: Database):
    from app.api.magazines import save_issue

    name, title = " ".join(body.publication.split()), body.title.strip()
    if (
        not re.fullmatch(r"[^\W_][\w .&'’!+()#-]{1,99}", name)
        or name.endswith(".")
        or len(name.encode()) > 255
        or title.startswith(".")
        or re.search(r"[\\/\x00-\x1f]", title)
        or (body.identifier and not re.fullmatch(r"\w[\w.-]{0,155}", body.identifier, re.A))
        or not re.fullmatch(r"[\w &'’-]{1,40}", body.genre)
    ):
        raise HTTPException(422, "This issue can't be saved under that name.")
    actor = user.id
    await db.rollback()
    reason = None
    try:
        issue = await direct_issue(name, title, body.identifier if title else "")
        if issue:
            await asyncio.to_thread(save_issue, name, issue)
            return {"state": "saved"}
    except HTTPException as error:
        if error.status_code == 503 or "already downloading" in str(error.detail):
            raise
        reason = error
    # No free copy: fetch the same issue from the download sources instead.
    try:
        await queue_issue(db, actor, name, title, body.genre, body.cover)
    except HTTPException as error:
        raise reason or error from None
    return {"state": "queued"}
