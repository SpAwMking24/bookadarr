"""Read a deliberately shared PDF shelf and save public publisher issues."""

import hashlib
import re
import shutil
import time
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from urllib.parse import urljoin, urlsplit

import httpx
from bs4 import BeautifulSoup
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.api.dependencies import Admin, CurrentUser

router = APIRouter(prefix="/magazines", tags=["magazines"], include_in_schema=False)
ROOT = Path("/data/magazines/shared")
ARCHIVES = {
    "HackSpace": "https://magazine.raspberrypi.com/hackspace/issues",
    "NASA Spinoff": "https://spinoff.nasa.gov/spinoff/archives",
}
HOSTS = {
    "magazine.raspberrypi.com",
    "storage.raspberrypi.com",
    "magazines-assets.raspberrypi.com",
    "spinoff.nasa.gov",
    "ntts-prod.s3.amazonaws.com",
}
LIMIT = 250 * 1024 * 1024
_cache = {}
_locks = {name: Lock() for name in ARCHIVES}
_transfer = Lock()


def allowed(url):
    parts = urlsplit(url)
    return parts.scheme == "https" and parts.netloc in HOSTS


def parse(name, html):
    page = BeautifulSoup(html, "html.parser")
    seen = set()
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


def archive(name):
    if name not in ARCHIVES:
        raise HTTPException(404, "Unknown archive")
    with _locks[name]:
        expiry, issues = _cache.get(name, (0, []))
        if expiry > time.monotonic():
            return issues
        try:
            with httpx.stream("GET", ARCHIVES[name], timeout=10) as response:
                response.raise_for_status()
                body = bytearray()
                for chunk in response.iter_bytes(65536):
                    body.extend(chunk)
                    if len(body) > 4_000_000:
                        raise ValueError
            fresh = list(parse(name, bytes(body)))
            if not fresh:
                raise ValueError
        except (httpx.HTTPError, ValueError) as exc:
            if issues:
                return issues
            raise HTTPException(502, f"{name} is unavailable. Try again later.") from exc
        _cache[name] = (time.monotonic() + 21600, fresh)
        return fresh


def shelf():
    if ROOT.is_symlink() or ROOT.parent.is_symlink():
        raise HTTPException(409, "Use a mounted folder rather than a symbolic link.")
    if not ROOT.is_dir():
        return {}
    files = {}
    for folder in ROOT.iterdir():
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
            files[key(path.relative_to(ROOT))] = path
    return files


@router.get("")
def library(user: CurrentUser):
    try:
        return [
            {"id": uid, "publication": path.parent.name, "title": path.stem}
            for uid, path in shelf().items()
        ]
    except OSError as exc:
        raise HTTPException(503, "Cannot read the shared magazine folder.") from exc


@router.get("/archive/{name}")
def discover(name: str, user: CurrentUser):
    return [{k: v for k, v in issue.items() if k != "pdf"} for issue in archive(name)]


def download(url, output):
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
                    if not output.tell() and not chunk.startswith(b"%PDF-"):
                        raise ValueError
                    output.write(chunk)
                output.seek(max(0, output.tell() - 4096))
                if b"%%EOF" not in output.read():
                    raise ValueError
                return
    raise ValueError


@router.post("/archive/{name}/{uid}", status_code=204)
def save(name: str, uid: str, user: Admin):
    issue = next((item for item in archive(name) if item["id"] == uid), None)
    if not issue:
        raise HTTPException(404, "Issue not found")
    if not _transfer.acquire(blocking=False):
        raise HTTPException(409, "A magazine is already downloading. Try again when it finishes.")
    try:
        folder = ROOT / name
        if uid in shelf():
            return
        if folder.is_symlink():
            raise HTTPException(409, "Choose a real publication folder.")
        folder.mkdir(parents=True, exist_ok=True)
        if shutil.disk_usage(folder).free < LIMIT * 2:
            raise HTTPException(409, "Not enough free space to save a magazine.")
        target = folder / (issue["title"] + ".pdf")
        with NamedTemporaryFile(dir=folder) as tmp:
            download(issue["pdf"], tmp)
            tmp.flush()
            target.hardlink_to(tmp.name)
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(
            502, "Could not download a complete PDF up to 250 MB. Try again."
        ) from exc
    except OSError as exc:
        raise HTTPException(
            503, "Check permissions and free space in /data/magazines/shared."
        ) from exc
    finally:
        _transfer.release()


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
