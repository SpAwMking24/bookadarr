"""Read a deliberately shared PDF shelf and save public publisher issues."""

import asyncio
import calendar
import hashlib
import re
import shutil
import subprocess
import time
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock, Semaphore
from typing import Literal
from urllib.parse import urljoin, urlsplit
from uuid import UUID

import httpx
from bs4 import BeautifulSoup
from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse, HTMLResponse
from sqlalchemy import func, select

from app.api.dependencies import Admin, CurrentUser, Database
from app.config import get_settings
from app.db.models import MagazineSubscription
from app.domain import media_folders
from app.domain.magazine_cache import snapshot
from app.domain.operations import transaction_lock
from app.importing.magazine_pdf import READABLE, write_pdf
from app.jobs.queue import enqueue

router = APIRouter(prefix="/magazines", tags=["magazines"], include_in_schema=False)
ROOT = media_folders.DEFAULT_MAGAZINES
ARCHIVES = {
    "HackSpace": "https://magazine.raspberrypi.com/hackspace/issues",
    "NASA Spinoff": "https://spinoff.nasa.gov/spinoff/archives",
    "PCLinuxOS Magazine": "https://www.pclosmag.com/pdf.html",
    "Paged Out!": "https://pagedout.institute/?page=issues.php",
    "Core": "https://computerhistory.org/past-core-issues/",
    "CERN Courier": "https://cerncourier.com/p/magazine/",
    "The Earth Observer": "https://science.nasa.gov/earth-science/the-earth-observer/archives/",
}
COMICS = {
    "Beano": "https://www.newsstand.co.uk/106-general-magazines/60-subscribe-to-beano-magazine-subscription.aspx",
    "2000 AD": "https://www.newsstand.co.uk/554-teenage-boys-magazines/29-subscribe-to-2000-ad-wkly-magazine-subscription.aspx",
    "Phoenix Weekly": "https://www.newsstand.co.uk/106-General-Magazines/19351-Subscribe-to-PHOENIX-WEEKLY-Magazine-Subscription.aspx",
}
COUNTRIES = {
    **dict.fromkeys(COMICS, "United Kingdom"),
    "HackSpace": "United Kingdom",
    "NASA Spinoff": "United States",
    "The Earth Observer": "United States",
    "Core": "United States",
    "CERN Courier": "Switzerland",
}
CATEGORIES = {
    "Technology": ["HackSpace", "PCLinuxOS Magazine", "Paged Out!", "Core"],
    "Science": ["NASA Spinoff", "CERN Courier", "The Earth Observer"],
    "Comics": list(COMICS),
}
HOSTS = {
    "magazine.raspberrypi.com",
    "storage.raspberrypi.com",
    "magazines-assets.raspberrypi.com",
    "spinoff.nasa.gov",
    "ntts-prod.s3.amazonaws.com",
    "www.pclosmag.com",
    "pagedout.institute",
    "computerhistory.org",
    "d1yx3ys82bpsa0.cloudfront.net",
    "cerncourier.com",
    "assets.science.nasa.gov",
}
LIMIT = 250 * 1024 * 1024
_cache = {}
_locks = {name: Lock() for name in ARCHIVES | COMICS}
_transfer = Lock()


def allowed(url):
    parts = urlsplit(url)
    # The Internet Archive serves files from numbered subdomains.
    return parts.scheme == "https" and (
        parts.netloc in HOSTS
        or parts.netloc == "archive.org"
        or parts.netloc.endswith(".archive.org")
    )


def publication_rows(name, page):
    if name == "CERN Courier":
        for article in page.select("article"):
            heading = article.select_one("h2,h3")
            link = article.select_one('a[href$=".pdf"]')
            if heading and link:
                yield link, heading.get_text(" ", strip=True), article.find("img")
    else:
        for link in page.select('a[href$=".pdf"]'):
            yield link, link.get_text(" ", strip=True), link.find("img")


def extra_issues(name, page):
    seen = set()
    for link, label, image in publication_rows(name, page):
        pdf = urljoin(ARCHIVES[name], link["href"])
        if not allowed(pdf):
            continue
        cover = urljoin(ARCHIVES[name], image["src"]) if image and image.get("src") else ""
        if name == "Paged Out!":
            number = re.fullmatch(r"/download/PagedOut_(\d{1,5})\.pdf", urlsplit(pdf).path)
            if not number:
                continue
            title = f"Issue {int(number[1])}"
            label = "Computing"
        elif name == "Core":
            date = re.search(r"Core Magazine, ((?:[A-Za-z]+ )?\d{4}(?:/\d{4})?)", label)
            if not date:
                continue
            label = date[1]
            year = label[-4:]
            month = next(
                (n for n in range(1, 13) if label.startswith(calendar.month_name[n])), None
            )
            title = f"{year}-{month:02}" if month else year
            style = link.select_one("[style*='background']")
            picture = re.search(r"url\(['\"]?([^)'\" ]+)", style["style"]) if style else None
            cover = picture[1] if picture else ""
        else:
            date = re.fullmatch(r"([A-Za-z]{3,9})(?:\s*[-/]\s*[A-Za-z]{3,9})?,?\s+(\d{4})", label)
            if not date or (name == "The Earth Observer" and not link.find_parent("td")):
                continue
            month = next((n for n in range(1, 13) if date[1][:3] == calendar.month_abbr[n]), None)
            if not month:
                continue
            title = f"{date[2]}-{month:02}"
        if title in seen:
            continue
        seen.add(title)
        yield {
            "id": key(Path(name, title + ".pdf")),
            "publication": name,
            "title": title,
            "pdf": pdf,
            "label": label,
            "cover": cover if allowed(cover) else "",
        }


def parse(name, html):
    page = BeautifulSoup(html, "html.parser")
    if name in {"Paged Out!", "Core", "CERN Courier", "The Earth Observer"}:
        yield from extra_issues(name, page)
        return
    seen = set()
    if name == "PCLinuxOS Magazine":
        for link in page.select('a[href^="download.php?f="]'):
            match = re.fullmatch(
                r"download\.php\?f=((?:19|20)\d{2}-(?:0[1-9]|1[0-2]))\.pdf", link["href"]
            )
            if not match or match[1] in seen:
                continue
            title = match[1]
            seen.add(title)
            yield {
                "id": key(Path(name, title + ".pdf")),
                "publication": name,
                "title": title,
                "label": datetime.strptime(title, "%Y-%m").strftime("%B %Y"),
                "cover": urljoin(ARCHIVES[name], f"Images/Thumbs/{title}-256-75.webp"),
                "pdf": urljoin(ARCHIVES[name], link["href"]),
            }
        return
    for link in page.select('a[href$=".pdf"]'):
        pdf = urljoin(ARCHIVES[name], link["href"])
        if not allowed(pdf):
            continue
        if name == "HackSpace":
            heading = link.find_previous("h2")
            date = link.find_previous("time")
            image = link.find_previous("img")
            number = re.fullmatch(r"Issue (\d+)", heading.get_text(strip=True)) if heading else None
            if not number or not date:
                continue
            title = f"Issue {number[1]}"
            label = date.get_text(strip=True)
        else:
            image = link.find("img")
            year = re.search(r"\b(?:19|20)\d{2}\b", image.get("alt", "")) if image else None
            if not year:
                continue
            title = year[0]
            label = "Annual edition"
        if title in seen:
            continue
        seen.add(title)
        cover = urljoin(ARCHIVES[name], image.get("src", "")) if image else ""
        yield {
            "id": key(Path(name, title + ".pdf")),
            "publication": name,
            "title": title,
            "label": label,
            "cover": cover if allowed(cover) else "",
            "pdf": pdf,
        }


def key(relative):
    return hashlib.sha256(str(relative).encode()).hexdigest()[:32]


def issue_number(issue):
    if issue.get("publication") == "Core" and len(issue["title"]) == 4:
        return int(issue["title"]) * 100
    return int(issue["title"].removeprefix("Issue ").replace("-", ""))


def comic_rows(name, html):
    seen = set()
    for img in BeautifulSoup(html, "html.parser").select("img[alt]"):
        label = img["alt"].strip()
        cover = img.get("data-src") or img.get("src", "")
        if not re.fullmatch(r"https://www\.newsstand\.co\.uk/issueimages/\d+x\d+/\d+\.jpg", cover):
            continue
        prefix = {"2000 AD": "2000 Ad Wkly"}.get(name, name) + " Magazine Issue "
        if not label.casefold().startswith(prefix.casefold()):
            continue
        edition = label[len(prefix) :].strip()
        match = re.fullmatch(r"NO (\d{1,6})(?:/\d{1,6})?", edition)
        if match:
            title = "Issue " + match[1]
        else:
            try:
                title = datetime.strptime(edition, "%d/%m/%Y").date().isoformat()
            except ValueError:
                continue
        if title not in seen:
            seen.add(title)
            yield {
                "publication": name,
                "title": title,
                "label": edition,
                "cover": cover,
                "id": key(Path(name, title + ".pdf")),
                "indexed": True,
            }


def archive(name, *, fresh_only=False):
    if name not in ARCHIVES and name not in COMICS:
        raise HTTPException(404, "Unknown archive")
    with _locks[name]:
        expiry, issues = _cache.get(name, (0, []))
        if not fresh_only and expiry > time.monotonic():
            return issues
        try:
            with httpx.stream("GET", COMICS.get(name) or ARCHIVES[name], timeout=10) as response:
                response.raise_for_status()
                body = bytearray()
                for chunk in response.iter_bytes(65536):
                    body.extend(chunk)
                    if len(body) > 4_000_000:
                        raise ValueError
            parser = comic_rows if name in COMICS else parse
            fresh = sorted(parser(name, bytes(body)), key=issue_number, reverse=True)
            if not fresh:
                raise ValueError
        except (httpx.HTTPError, ValueError) as exc:
            if issues and not fresh_only:
                return issues
            raise HTTPException(502, f"{name} is unavailable. Try again later.") from exc
        _cache[name] = (time.monotonic() + 21600, fresh)
        return fresh


def shelf(root=None):
    root = root or media_folders.root("magazine", ROOT)
    if not root.is_dir():
        return {}
    files = {}
    for folder in root.iterdir():
        if folder.is_symlink() or folder.name.startswith(".") or not folder.is_dir():
            continue
        for path in folder.iterdir():
            if (
                path.suffix.lower() != ".pdf"
                or path.name.startswith(".")
                or path.is_symlink()
                or not path.is_file()
            ):
                continue
            files[key(path.relative_to(root))] = path
    return files


@router.get("")
def library(user: CurrentUser):
    try:
        return [
            {
                "id": uid,
                "publication": path.parent.name,
                "title": path.stem,
                "cover": f"/api/magazines/{uid}/cover?v={path.stat().st_mtime_ns}",
            }
            for uid, path in shelf().items()
        ]
    except OSError as exc:
        raise HTTPException(503, "Cannot read the shared magazine folder.") from exc


@router.get("/categories")
def categories(user: CurrentUser):
    return CATEGORIES


@router.get("/classification")
async def classification(user: CurrentUser, db: Database):
    result = {name: {"country": country} for name, country in COUNTRIES.items()}
    for row in await db.scalars(select(MagazineSubscription)):
        options = row.torrent or {}
        result[row.publication] = {
            "country": COUNTRIES.get(row.publication) or options.get("country"),
            "genre": options.get("genre"),
        }
    return result


@router.get("/archive/{name}")
async def discover(name: str, user: CurrentUser, db: Database):
    if name not in _locks:
        raise HTTPException(404, "Unknown archive")
    await db.rollback()

    async def fetch():
        issues = await asyncio.to_thread(archive, name)
        return [{k: v for k, v in issue.items() if k != "pdf"} for issue in issues]

    rows = await snapshot("publisher:" + name, fetch)
    if not rows:
        raise HTTPException(502, f"{name} is unavailable. Try again later.")
    return rows


@router.get("/downloads")
async def downloads(user: Admin, db: Database):
    """Magazine issues still being fetched. Saved ones belong to the library."""
    items = []
    held = {(p.parent.name.lower(), p.stem) for p in shelf().values()}
    for row in await db.scalars(select(MagazineSubscription)):
        route = row.torrent or {}
        pending = route.get("pending")
        wanted = [t for t in [route.get("wanted"), *route.get("queue", [])] if t]
        current = pending["title"] if pending else next(iter(wanted), None)
        if not current and route.get("mode") == "once":
            current = ""
        titles = list(dict.fromkeys([t for t in [current, *wanted] if t is not None]))
        status = str(route.get("status") or "")
        # A paused search is only waiting its turn, not a failure.
        paused = bool(route.get("retry_reason")) or "paused" in (row.last_error or "").lower()
        for index, title in enumerate(titles):
            if (row.publication.lower(), title) in held:
                continue
            active = index == 0
            percent = re.search(r"Downloading · (\d+)%", status) if active else None
            items.append(
                {
                    "publication": row.publication,
                    "title": title,
                    "genre": route.get("genre"),
                    "cover": (route.get("issue_covers") or {}).get(title),
                    "state": "failed"
                    if active and row.last_error and not paused and not pending
                    else "downloading"
                    if active and pending
                    else "queued",
                    "progress": int(percent[1]) / 100 if percent and pending else None,
                    "message": row.last_error if active else None,
                    "retry_at": row.next_check
                    if active and row.last_error and not pending
                    else None,
                    "retry_reason": route.get("retry_reason") if active else None,
                    "date": row.created_at,
                }
            )
    return items


@router.delete("/downloads", status_code=204)
async def cancel_download(publication: str, user: Admin, db: Database, title: str = ""):
    """Stop fetching one issue. Anything else queued for the publication carries on."""
    await transaction_lock(db, "magazine:" + publication.lower())
    row = await db.scalar(
        select(MagazineSubscription).filter_by(publication=publication).with_for_update()
    )
    if row and row.torrent:
        route = dict(row.torrent)
        queue = [t for t in route.pop("queue", []) if t != title]
        wanted = route.pop("wanted", None)
        pending = route.get("pending")
        if pending and pending["title"] == title:
            del route["pending"]
            # A followed publication must not fetch the cancelled issue again.
            row.last_issue = max(row.last_issue, pending.get("number", row.last_issue))
        if wanted == title:
            wanted = None
        if not wanted and queue:
            wanted = queue.pop(0)
        if route.get("mode") == "once" and (not title or not (wanted or route.get("pending"))):
            await db.delete(row)
        else:
            route.pop("status", None)
            route.pop("misses", None)
            row.torrent = {**route, "queue": queue, **({"wanted": wanted} if wanted else {})}
            row.last_error = None
            row.next_check = datetime.now(UTC)
    await db.commit()


@router.get("/subscriptions")
async def subscriptions(user: Admin, db: Database):
    rows = await db.scalars(select(MagazineSubscription))
    return [
        {
            "publication": row.publication,
            "checked_at": row.checked_at,
            "next_check": row.next_check,
            "error": row.last_error,
            "genre": (row.torrent or {}).get("genre"),
            "mode": (row.torrent or {}).get("mode", "latest"),
            "issues": (row.torrent or {}).get("issues", []),
            "status": (row.torrent or {}).get("status"),
            "wanted": [
                t
                for t in [(row.torrent or {}).get("wanted"), *(row.torrent or {}).get("queue", [])]
                if t
            ],
        }
        for row in rows
    ]


@router.put("/subscriptions/{name}", status_code=204)
async def subscribe(
    name: str,
    user: Admin,
    db: Database,
    downloader: UUID | None = None,
    mode: Literal["latest", "future", "all", "once"] | None = None,
    genre: str = "Other",
    country: str = "",
    issue: str = "",
):
    if get_settings().recovery_mode or not get_settings().download_dispatch_enabled:
        raise HTTPException(409, "Automatic downloads are disabled on this server.")
    route = None
    if downloader or mode:
        from app.domain.magazine_torrents import configuration, defaults

        name = " ".join(name.split())
        if (
            not re.fullmatch(r"[^\W_][\w .&'’!+()#-]{1,99}", name)
            or name.endswith(".")
            or len(name.encode()) > 255
        ):
            raise HTTPException(422, "Use a publication name of 2–100 characters without paths.")
        if downloader:
            await configuration(db, user.id, downloader)
            route = {"actor": str(user.id), "client": str(downloader)}
        else:
            if not re.fullmatch(r"[\w &'’-]{1,40}", genre) or not genre.strip():
                raise HTTPException(422, "Choose a genre.")
            if not re.fullmatch(r"[\w .&'’()-]{0,70}", country):
                raise HTTPException(422, "Choose a country.")
            name = next((n for n in ARCHIVES | COMICS if n.casefold() == name.casefold()), name)
            if name.casefold() == "the beano":
                name = "Beano"
            if name in COMICS:
                genre = "Comics"
            from app.domain.magazine_soulseek import settings as soulseek

            clients = await defaults(db, user.id)
            if not clients and name not in ARCHIVES and not await soulseek(db):
                raise HTTPException(
                    409,
                    "Enable a download source and test the default client and folder in Settings.",
                )
            route = {
                "actor": str(user.id),
                "clients": clients,
                "mode": mode,
                "genre": genre.strip(),
                "country": COUNTRIES.get(name) or country.strip(),
                "archive": name in ARCHIVES,
            }
            if issue:
                if name not in COMICS or mode != "once":
                    raise HTTPException(422, "Select one comic issue.")
                actor = user.id
                await db.rollback()
                listing = await asyncio.to_thread(archive, name)
                match = next((i for i in listing if i["id"] == issue), None)
                if not match:
                    raise HTTPException(404, "Issue not found.")
                route["wanted"] = match["title"]
                route["actor"] = str(actor)
        cursor = 0
    else:
        if name not in ARCHIVES:
            raise HTTPException(404, "Unknown archive")
        await db.rollback()
        issues = await asyncio.to_thread(archive, name, fresh_only=True)
        cursor = max(map(issue_number, issues)) - 1
    await transaction_lock(db, "magazine:" + name.lower())
    existing = await db.scalar(
        select(MagazineSubscription).where(
            func.lower(MagazineSubscription.publication) == func.lower(name)
        )
    )
    if existing and (
        bool(existing.torrent) != bool(route)
        or (
            route
            and (
                existing.torrent.get("client") != route.get("client")
                or existing.torrent.get("mode") != route.get("mode")
            )
        )
    ):
        raise HTTPException(409, "Unsubscribe from the existing source before switching.")
    if existing is None:
        db.add(
            MagazineSubscription(
                publication=name,
                last_issue=cursor,
                torrent=route,
                next_check=datetime.now(UTC),
            )
        )
        await enqueue(
            db, "magazines.refresh", timestamp=int(time.time()), job_lock="magazines.refresh"
        )
    await db.commit()


@router.post("/subscriptions/{name}/issues/{uid}", status_code=204)
async def request_history(name: str, uid: str, user: Admin, db: Database):
    if get_settings().recovery_mode or not get_settings().download_dispatch_enabled:
        raise HTTPException(409, "Automatic downloads are disabled.")
    listing = await asyncio.to_thread(archive, name) if name in COMICS else []
    row = await db.scalar(
        select(MagazineSubscription).filter_by(publication=name).with_for_update()
    )
    if not row or not row.torrent:
        raise HTTPException(404, "Follow this magazine first.")
    issue = next((i for i in listing + row.torrent.get("issues", []) if i["id"] == uid), None)
    if not issue:
        raise HTTPException(404, "Issue no longer listed.")
    if row.torrent.get("pending") or row.torrent.get("wanted") or (not row.checked_at):
        raise HTTPException(409, "Wait for the current issue check to finish.")
    row.torrent = {**row.torrent, "wanted": issue["title"], "status": "Queued · " + issue["title"]}
    row.next_check = datetime.now(UTC)
    await enqueue(db, "magazines.refresh", timestamp=int(time.time()), job_lock="magazines.refresh")
    await db.commit()


@router.delete("/subscriptions/{name}", status_code=204)
async def unsubscribe(name: str, user: Admin, db: Database):
    await transaction_lock(db, "magazine:" + name.lower())
    row = await db.scalar(select(MagazineSubscription).filter_by(publication=name))
    if row:
        await db.delete(row)
    await db.commit()


def download(url, output, *, pdf=True):
    deadline = time.monotonic() + 180
    with httpx.Client(timeout=20) as client:
        for _ in range(5):
            if not allowed(url):
                raise ValueError
            with client.stream("GET", url) as response:
                if response.has_redirect_location:
                    url = urljoin(url, response.headers["location"])
                    continue
                response.raise_for_status()
                if int(response.headers.get("content-length", 0)) > LIMIT:
                    raise ValueError
                for chunk in response.iter_bytes(65536):
                    if output.tell() + len(chunk) > LIMIT or time.monotonic() > deadline:
                        raise ValueError
                    if pdf and not output.tell() and not chunk.startswith(b"%PDF-"):
                        raise ValueError
                    output.write(chunk)
                output.seek(max(0, output.tell() - 4096))
                if pdf and b"%%EOF" not in output.read():
                    raise ValueError
                return
    raise ValueError


@router.post("/archive/{name}/{uid}", status_code=204)
def save(name: str, uid: str, user: Admin):
    if name not in ARCHIVES:
        raise HTTPException(404, "No publisher PDF available.")
    issue = next((item for item in archive(name) if item["id"] == uid), None)
    if not issue:
        raise HTTPException(404, "Issue not found")
    save_issue(name, issue)


def save_issue(name, issue, *, copy_pdf=None):
    uid = issue["id"]
    if not _transfer.acquire(blocking=False):
        raise HTTPException(409, "A magazine is already downloading. Try again when it finishes.")
    try:
        root = media_folders.root("magazine", ROOT)
        folder = root / name
        if uid in shelf(root):
            return
        if folder.is_symlink():
            raise HTTPException(409, "Choose a real publication folder.")
        folder.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(folder).free < LIMIT * 2:
            raise HTTPException(409, "Not enough free space to save a magazine.")
        target = folder / (issue["title"] + ".pdf")
        with NamedTemporaryFile(dir=folder) as tmp:
            suffix = "" if copy_pdf else Path(urlsplit(issue["pdf"]).path).suffix.lower()
            if copy_pdf:
                copy_pdf(tmp)
            elif suffix != ".pdf" and suffix in READABLE:
                with NamedTemporaryFile() as raw:
                    download(issue["pdf"], raw, pdf=False)
                    raw.flush()
                    write_pdf(raw.fileno(), suffix, tmp)
            else:
                download(issue["pdf"], tmp)
            tmp.flush()
            target.hardlink_to(tmp.name)
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(
            502, "Could not download a complete copy up to 250 MB. Try again."
        ) from exc
    except OSError as exc:
        raise HTTPException(
            503, "Check permissions and free space in your magazines folder."
        ) from exc
    finally:
        _transfer.release()


_render_slots = Semaphore(2)


@lru_cache(maxsize=96)
def render_cover(path, modified):
    with _render_slots:
        try:
            picture = subprocess.run(
                [
                    "pdftoppm",
                    "-f",
                    "1",
                    "-l",
                    "1",
                    "-singlefile",
                    "-scale-to",
                    "440",
                    "-jpeg",
                    str(path),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=True,
            ).stdout
        except (OSError, subprocess.SubprocessError) as exc:
            raise HTTPException(404, "Cover unavailable.") from exc
    if not picture.startswith(b"\xff\xd8"):
        raise HTTPException(404, "Cover unavailable.")
    return picture


@router.get("/{uid}/cover")
def cover(uid: str, user: CurrentUser):
    path = shelf().get(uid)
    if not path or path.stat().st_size > LIMIT:
        raise HTTPException(404, "Cover unavailable.")
    return Response(
        render_cover(path, path.stat().st_mtime_ns),
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=86400"},
    )


@lru_cache(maxsize=128)
def page_count(path, modified):
    with _render_slots:
        try:
            result = subprocess.run(
                ["pdfinfo", str(path)],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=True,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise HTTPException(
                422, "Could not read this magazine. Try downloading the PDF."
            ) from exc
    match = re.search(rb"^Pages:\s+(\d+)", result.stdout, re.M)
    if not match or not 1 <= int(match[1]) <= 5000:
        raise HTTPException(422, "Unsupported magazine page count.")
    return int(match[1])


def reader_issue(uid):
    path = shelf().get(uid)
    if not path:
        raise HTTPException(404, "Magazine not found.")
    stat = path.stat()
    if stat.st_size > LIMIT:
        raise HTTPException(
            413, "This issue is too large for the reader. Download the PDF instead."
        )
    return path, page_count(path, stat.st_mtime_ns)


@router.get("/{uid}/reader")
def reader(uid: str, user: CurrentUser):
    path, pages = reader_issue(uid)
    return {"publication": path.parent.name, "title": path.stem, "pages": pages}


@router.get("/{uid}/view/{number}")
def reader_view(uid: str, number: int, user: CurrentUser):
    """One page as a document, which the reader shows in a frame."""
    _, pages = reader_issue(uid)
    if not 1 <= number <= pages:
        raise HTTPException(404, "Page not found.")
    return HTMLResponse(
        '<!doctype html><body style="margin:0">'
        f'<img style="display:block" alt="Page {number}" src="../pages/{number}">'
    )


@router.get("/{uid}/pages/{number}")
def reader_page(uid: str, number: int, user: CurrentUser):
    path, pages = reader_issue(uid)
    if not 1 <= number <= pages:
        raise HTTPException(404, "Page not found.")
    with _render_slots:
        try:
            jpeg = subprocess.run(
                [
                    "pdftoppm",
                    "-f",
                    str(number),
                    "-l",
                    str(number),
                    "-singlefile",
                    "-scale-to",
                    "2200",
                    "-jpeg",
                    "-jpegopt",
                    "quality=88",
                    str(path),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=15,
                check=True,
            ).stdout
        except (OSError, subprocess.SubprocessError) as exc:
            raise HTTPException(422, "Unable to render this page.") from exc
    if not jpeg.startswith(b"\xff\xd8"):
        raise HTTPException(422, "Unable to render this page.")
    return Response(
        jpeg, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"}
    )


@router.get("/{uid}/file")
def read(uid: str, user: CurrentUser):
    path = shelf().get(uid)
    if not path:
        raise HTTPException(404, "Magazine not found")
    with path.open("rb") as stream:
        if stream.read(5) != b"%PDF-":
            raise HTTPException(422, "This issue is not a PDF.")
    return FileResponse(
        path, media_type="application/pdf", filename=path.name, content_disposition_type="inline"
    )
