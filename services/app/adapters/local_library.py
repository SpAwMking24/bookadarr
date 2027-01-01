"""Bookadarr's own folder library.

Bookadarr's library code speaks the Audiobookshelf API. This module answers that
API in-process from folders mounted into the container, so imports, sync, covers
and the reader work with no Audiobookshelf server at all.

A connection is an ``audiobookshelf`` integration whose base URL is
``LOCAL_URL`` and whose token is ``local:<base64 JSON>`` describing the
libraries: ``{"libraries": [{"id": "ebooks", "name": "Ebooks", "path": "/books"}]}``.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import subprocess
import time
import warnings
import zipfile
from functools import lru_cache
from io import BytesIO
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit

import httpx
from defusedxml import ElementTree

LOCAL_HOST = "bookadarr-folders.local"
LOCAL_URL = f"http://{LOCAL_HOST}"
TOKEN_PREFIX = "local:"
VERSION = "bookadarr-folders-1"

AUDIO = {".mp3", ".m4b", ".m4a", ".flac", ".aac", ".ogg", ".opus", ".wma", ".wav"}
EBOOK = {".epub", ".pdf", ".mobi", ".azw3", ".azw", ".fb2", ".cbz", ".cbr", ".cb7", ".kepub"}
IMAGES = {".jpg", ".jpeg", ".png", ".webp"}
COVER_NAMES = ("cover", "folder", "poster")
EMBEDDED = "#embedded"
SIDECAR = ".bookadarr.json"
IMAGE_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}
DEFAULT_PRECEDENCE = [
    "folderStructure",
    "audioMetatags",
    "nfoFile",
    "txtFiles",
    "opfFile",
    "absMetadata",
]
OPF = "{http://www.idpf.org/2007/opf}"
DC = "{http://purl.org/dc/elements/1.1/}"


def is_local(base_url: str | None) -> bool:
    try:
        return urlsplit(base_url or "").hostname == LOCAL_HOST
    except ValueError:
        return False


def encode_token(libraries: list[dict]) -> str:
    payload = json.dumps({"libraries": libraries}, separators=(",", ":")).encode()
    return TOKEN_PREFIX + base64.urlsafe_b64encode(payload).decode()


def decode_token(token: str | None) -> list[dict]:
    if not token or not token.startswith(TOKEN_PREFIX):
        return []
    try:
        data = json.loads(base64.urlsafe_b64decode(token[len(TOKEN_PREFIX) :].encode()))
        values = data.get("libraries") or []
        return [
            {"id": str(v["id"]), "name": str(v["name"]), "path": str(v["path"])}
            for v in values
            if isinstance(v, dict) and re.fullmatch(r"[A-Za-z0-9_-]{1,60}", str(v.get("id", "")))
        ]
    except (ValueError, TypeError, KeyError):
        return []


def item_id(library_id: str, relative: str) -> str:
    return "f" + hashlib.sha1(f"{library_id}\0{relative}".encode()).hexdigest()[:39]


def _media(path: Path) -> bool:
    return path.suffix.lower() in AUDIO | EBOOK


def _items(root: Path, *, target: Path | None = None):
    """Yield (relative item path, item path, is_single_file) like Audiobookshelf.

    A folder that directly holds media is one item (disc subfolders included).
    A media file directly inside a folder that also has book subfolders is its own item.
    """
    if not root.is_dir():
        return
    stack = [root]
    while stack:
        folder = stack.pop()
        try:
            entries = sorted(os.scandir(folder), key=lambda entry: entry.name)
        except OSError:
            continue
        files = [
            Path(e.path)
            for e in entries
            if e.is_file(follow_symlinks=False) and _media(Path(e.path))
        ]
        dirs = [
            Path(e.path)
            for e in entries
            if e.is_dir(follow_symlinks=False) and not e.name.startswith(".")
        ]
        if target is not None and folder != target:
            branch = next((child for child in dirs if target.is_relative_to(child)), None)
            if branch is None:
                return
            # A non-disc child with media cannot be grouped into its parent.
            # A disc child needs the sibling check used by the full scanner.
            if folder == root or not _disc_folder(branch.name):
                stack.append(branch)
                continue
        media_dirs = [child for child in dirs if _has_media(child)]
        discs_only = bool(media_dirs) and all(_disc_folder(child.name) for child in media_dirs)
        if folder != root and (files or discs_only):
            if discs_only or not media_dirs:
                yield str(folder.relative_to(root)), folder, False
                continue
            for file in files:
                yield str(file.relative_to(root)), file, True
        elif files:
            for file in files:
                yield str(file.relative_to(root)), file, True
        # During import, follow just the published path. Keep the same disc and
        # parent boundaries as inventory so a part never becomes a separate book.
        dirs = (
            [child for child in media_dirs if target.is_relative_to(child)]
            if target is not None
            else media_dirs
        )
        stack.extend(reversed(dirs))


def _disc_folder(name: str) -> bool:
    return bool(re.fullmatch(r"(?i)\s*(cd|disc|disk|part)\s*\d+.*", name))


def _has_media(folder: Path) -> bool:
    for _, _, names in os.walk(folder):
        if any(Path(name).suffix.lower() in AUDIO | EBOOK for name in names):
            return True
    return False


def _files(item: Path, single: bool) -> list[Path]:
    if single:
        return [item]
    found = []
    for base, dirs, names in os.walk(item):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for name in sorted(names):
            if not name.startswith("."):
                found.append(Path(base) / name)
    return found


def _opf(text: bytes) -> dict:
    try:
        tree = ElementTree.fromstring(text)
    except Exception:
        return {}
    meta = tree.find(f"{OPF}metadata")
    if meta is None:
        meta = tree.find("metadata")
    if meta is None:
        return {}

    def values(tag):
        return [
            (node.text or "").strip()
            for node in meta.iter(f"{DC}{tag}")
            if (node.text or "").strip()
        ]

    authors, narrators = [], []
    for node in meta.iter(f"{DC}creator"):
        name = (node.text or "").strip()
        role = node.get(f"{OPF}role") or node.get("role") or "aut"
        if name:
            (narrators if role == "nrt" else authors).append(name)
    result: dict = {}
    if title := values("title"):
        result["title"] = title[0]
    if authors:
        result["authors"] = authors
    if narrators:
        result["narrators"] = narrators
    if language := values("language"):
        result["language"] = language[0]
    if description := values("description"):
        result["description"] = re.sub(r"<[^>]+>", "", description[0])
    if date := values("date"):
        if match := re.match(r"(\d{4})", date[0]):
            result["year"] = match[1]
    for node in meta.iter(f"{DC}identifier"):
        scheme = (node.get(f"{OPF}scheme") or node.get("scheme") or "").lower()
        value = (node.text or "").strip()
        if scheme in {"isbn", "asin"} and value:
            result[scheme] = value
    series = {node.get("name"): node.get("content") for node in meta.iter() if node.get("name")}
    if series.get("calibre:series"):
        result["series"] = [
            {"name": series["calibre:series"], "sequence": series.get("calibre:series_index")}
        ]
    return result


def _epub_opf(path: Path) -> tuple[dict, str | None]:
    """Metadata from inside an EPUB, plus its cover image entry name."""
    try:
        with zipfile.ZipFile(path) as archive:
            container = ElementTree.fromstring(archive.read("META-INF/container.xml"))
            rootfile = next(n for n in container.iter() if n.tag.endswith("rootfile")).get(
                "full-path"
            )
            data = archive.read(rootfile)
            fields = _opf(data)
            tree = ElementTree.fromstring(data)
            base = PurePosixPath(rootfile).parent
            cover_id = next(
                (
                    n.get("content")
                    for n in tree.iter()
                    if n.tag.endswith("meta") and n.get("name") == "cover"
                ),
                None,
            )
            cover = None
            for node in tree.iter():
                if not node.tag.endswith("item"):
                    continue
                if "cover-image" in (node.get("properties") or "") or (
                    cover_id and node.get("id") == cover_id
                ):
                    cover = os.path.normpath(str(base / unquote(node.get("href", ""))))
                    break
            return fields, cover
    except Exception:
        return {}, None


def _folder_guess(relative: str, single: bool) -> dict:
    parts = list(PurePosixPath(relative).parts)
    title = PurePosixPath(parts[-1]).stem if single else parts[-1]
    title = re.sub(
        r"\s*[\[(](?:unabridged|abridged|epub|m4b|mp3|retail"
        r"|replacement [0-9a-f]{32}|[a-z0-9]{3,4} [0-9a-f]{8})[\])]\s*",
        " ",
        title,
        flags=re.I,
    ).strip()
    result = {"title": title}
    if len(parts) >= 2:
        result["authors"] = [parts[0]]
    if " - " in title and len(parts) < 2:
        author, _, rest = title.partition(" - ")
        result = {"title": rest.strip(), "authors": [author.strip()]}
    return result


class Index:
    """Cached view of one library folder. Rebuilt when asked to scan or after a minute."""

    def __init__(self):
        self.cache: dict[str, tuple[float, dict[str, dict]]] = {}

    def items(self, library: dict, *, fresh=False) -> dict[str, dict]:
        key = library["id"] + "\0" + library["path"]
        cached = self.cache.get(key)
        if cached and not fresh and time.monotonic() - cached[0] < 60:
            return cached[1]
        root = Path(library["path"])
        items = {}
        for relative, path, single in _items(root):
            try:
                value = build_item(library, root, relative, path, single)
            except OSError:
                continue
            items[value["id"]] = value
        self.cache[key] = (time.monotonic(), items)
        return items

    def forget(self):
        self.cache.clear()


INDEX = Index()


def published_item(library_id: str, root: Path, relative: str) -> dict | None:
    """Read one freshly published folder using the verified local library root."""
    target = root / relative
    if not target.is_relative_to(root) or ".." in target.parts or target == root:
        return None
    for name, path, single in _items(root, target=target):
        if not single and path == target and name == relative:
            item = build_item({"id": library_id}, root, name, path, single)
            # Don't replace a full inventory snapshot with a partial listing.
            INDEX.cache.pop(library_id + "\0" + str(root), None)
            return item
    return None


def _file(path: Path, root: Path, index: int | None = None) -> dict:
    stat = path.stat()
    ext = path.suffix.lower()
    return {
        "ino": str(stat.st_ino),
        "index": index,
        "metadata": {
            "filename": path.name,
            "ext": ext,
            "path": str(path),
            "relPath": str(path.relative_to(root)),
            "size": stat.st_size,
            "mtimeMs": int(stat.st_mtime * 1000),
        },
        "fileType": "audio"
        if ext in AUDIO
        else "ebook"
        if ext in EBOOK
        else "image"
        if ext in IMAGES
        else "unknown",
        "ebookFormat": ext.lstrip(".") if ext in EBOOK else None,
        "isSupplementary": False,
        # Imports are inspected before they land here, so a non-empty file is playable.
        "duration": 1 if stat.st_size > 0 else 0,
    }


def build_item(library: dict, root: Path, relative: str, path: Path, single: bool) -> dict:
    files = _files(path, single)
    records = [_file(file, root) for file in files]
    audio = [r for r in records if r["fileType"] == "audio"]
    for position, record in enumerate(audio, start=1):
        record["index"] = position
    ebooks = [r for r in records if r["fileType"] == "ebook"]
    ebook = next((r for r in ebooks if r["ebookFormat"] == "epub"), ebooks[0] if ebooks else None)
    folder = path.parent if single else path
    fields = _folder_guess(relative, single)
    cover_path = None
    if ebook and ebook["ebookFormat"] == "epub":
        inner, inner_cover = _epub_opf(Path(ebook["metadata"]["path"]))
        fields.update({k: v for k, v in inner.items() if v})
        if inner_cover:
            cover_path = f"{ebook['metadata']['path']}#{inner_cover}"
    if not single and (folder / "metadata.opf").is_file():
        fields.update({k: v for k, v in _opf((folder / "metadata.opf").read_bytes()).items() if v})
    sidecar = folder / (SIDECAR if not single else f"{path.name}{SIDECAR}")
    if sidecar.is_file():
        try:
            fields.update(json.loads(sidecar.read_text()))
        except (ValueError, OSError):
            pass
    images = [Path(r["metadata"]["path"]) for r in records if r["fileType"] == "image"]
    if not single:
        named = [image for image in images if image.stem.lower() in COVER_NAMES]
        if named or images:
            cover_path = str((named or images)[0])
    else:
        for ext in IMAGES:
            candidate = folder / f"{path.stem}{ext}"
            if candidate.is_file():
                cover_path = str(candidate)
                break
    if fields.get("cover_path"):
        cover_path = fields["cover_path"]
    newest = max((r["metadata"]["mtimeMs"] for r in records), default=0)
    if not cover_path and audio:
        # Most audiobooks carry their artwork inside the file. It is read on demand.
        cover_path = audio[0]["metadata"]["path"] + EMBEDDED
        # Items already synced without a cover must be read again once.
        newest += 1
    metadata = {
        "title": fields.get("title") or path.stem,
        "authors": [{"name": name} for name in fields.get("authors") or []],
        "narrators": list(fields.get("narrators") or []),
        "language": fields.get("language"),
        "descriptionPlain": fields.get("description"),
        "publishedYear": fields.get("year"),
        "series": [
            {"name": s.get("name"), "sequence": s.get("sequence")}
            for s in fields.get("series") or []
            if isinstance(s, dict) and s.get("name")
        ],
        "isbn": fields.get("isbn"),
        "asin": fields.get("asin"),
        "abridged": None,
    }
    return {
        "id": item_id(library["id"], relative),
        "libraryId": library["id"],
        "mediaType": "book",
        "path": str(path),
        "relPath": relative,
        "isFile": single,
        "isMissing": False,
        "isInvalid": False,
        "updatedAt": newest,
        "libraryFiles": records,
        "media": {
            "metadata": metadata,
            "coverPath": cover_path,
            "audioFiles": audio,
            "ebookFile": ebook,
        },
    }


@lru_cache(maxsize=4096)
def _lacks_artwork(path: str, modified: int) -> bool:
    """Remember audio files without artwork, so a page of covers does not re-read them."""
    return _extract_artwork(path) is None


def _extract_artwork(path: str) -> bytes | None:
    try:
        result = subprocess.run(
            ["ffmpeg", "-v", "error", "-nostdin", "-protocol_whitelist", "file"]
            + ["-i", f"file:{path}", "-map", "0:v:0", "-frames:v", "1"]
            + ["-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "-"],
            capture_output=True,
            timeout=12,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout if result.returncode == 0 and result.stdout else None


def _embedded_cover(path: str) -> bytes | None:
    if Path(path).suffix.lower() not in AUDIO:
        return None
    if _lacks_artwork(path, os.stat(path).st_mtime_ns):
        return None
    return _extract_artwork(path)


def _blank(content: bytes) -> bool:
    """A single flat colour is a placeholder, not a cover. Undecodable files are not judged."""
    from PIL import Image

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(content)) as image:
                image.draft("RGB", (64, 64))
                image.thumbnail((64, 64))
                low, high = image.convert("L").getextrema()
                return high - low < 12
    except Exception:
        return False


def read_cover(cover_path: str) -> tuple[bytes, str] | None:
    cover = _read_cover(cover_path)
    return None if cover and _blank(cover[0]) else cover


def _read_cover(cover_path: str) -> tuple[bytes, str] | None:
    try:
        if cover_path.endswith(EMBEDDED):
            content, kind = _embedded_cover(cover_path.removesuffix(EMBEDDED)), "image/jpeg"
            if not content:
                return None
        elif "#" in cover_path and cover_path.split("#", 1)[0].lower().endswith(".epub"):
            archive_path, inner = cover_path.split("#", 1)
            with zipfile.ZipFile(archive_path) as archive:
                content = archive.read(inner)
            kind = IMAGE_TYPES.get(PurePosixPath(inner).suffix.lower(), "image/jpeg")
        else:
            path = Path(cover_path)
            if path.suffix.lower() not in IMAGE_TYPES or path.stat().st_size > 8 * 1024 * 1024:
                return None
            content, kind = path.read_bytes(), IMAGE_TYPES[path.suffix.lower()]
        return (content, kind) if len(content) <= 8 * 1024 * 1024 else None
    except (OSError, KeyError, zipfile.BadZipFile):
        return None


def _write_sidecar(item: dict, update: dict):
    path = Path(item["path"])
    sidecar = (path.parent / f"{path.name}{SIDECAR}") if item["isFile"] else path / SIDECAR
    current = {}
    if sidecar.is_file():
        try:
            current = json.loads(sidecar.read_text())
        except (ValueError, OSError):
            current = {}
    current.update(update)
    sidecar.write_text(json.dumps(current, indent=2, ensure_ascii=False))


class LocalLibraryTransport(httpx.AsyncBaseTransport):
    """Answers the subset of the Audiobookshelf API Bookadarr uses, from disk."""

    def __init__(self, index: Index = INDEX):
        self.index = index

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        import asyncio

        return await asyncio.to_thread(self._handle, request)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        auth = request.headers.get("authorization", "")
        libraries = decode_token(auth.removeprefix("Bearer ").strip())
        path = request.url.path.strip("/")
        method = request.method
        if not libraries:
            return httpx.Response(401, json={"error": "No library folders configured"})
        by_id = {library["id"]: library for library in libraries}

        def find(identifier):
            for library in libraries:
                items = self.index.items(library)
                if identifier in items:
                    return library, items[identifier]
            for library in libraries:
                items = self.index.items(library, fresh=True)
                if identifier in items:
                    return library, items[identifier]
            return None, None

        if path == "status":
            return httpx.Response(200, json={"app": "audiobookshelf", "serverVersion": VERSION})
        if path == "api/authorize" and method == "POST":
            return httpx.Response(
                200,
                json={
                    "user": {"id": "bookadarr", "type": "root", "permissions": {}},
                    "serverSettings": {"version": VERSION},
                },
            )
        if path == "api/libraries":
            return httpx.Response(
                200,
                json={
                    "libraries": [
                        {"id": lib["id"], "name": lib["name"], "mediaType": "book"}
                        for lib in libraries
                    ]
                },
            )
        if path == "api/me":
            return httpx.Response(200, json={"mediaProgress": []})
        if path == "api/items/batch/get" and method == "POST":
            ids = json.loads(request.content or b"{}").get("libraryItemIds") or []
            found = [find(identifier)[1] for identifier in ids]
            return httpx.Response(200, json={"libraryItems": [item for item in found if item]})
        if match := re.fullmatch(r"api/libraries/([A-Za-z0-9_-]+)(/items|/scan)?", path):
            library = by_id.get(match[1])
            if not library:
                return httpx.Response(404, json={})
            if match[2] == "/scan":
                self.index.items(library, fresh=True)
                return httpx.Response(200)
            if match[2] == "/items":
                page = int(request.url.params.get("page", 0))
                limit = max(1, int(request.url.params.get("limit", 100)))
                items = sorted(
                    self.index.items(library, fresh=page == 0).values(), key=lambda v: v["relPath"]
                )
                chunk = items[page * limit : (page + 1) * limit]
                return httpx.Response(200, json={"results": chunk, "total": len(items)})
            return httpx.Response(
                200,
                json={
                    "id": library["id"],
                    "name": library["name"],
                    "mediaType": "book",
                    "folders": [{"id": library["id"], "fullPath": library["path"]}],
                    "settings": {
                        "audiobooksOnly": False,
                        "disableWatcher": True,
                        "metadataPrecedence": DEFAULT_PRECEDENCE,
                    },
                },
            )
        if match := re.fullmatch(r"api/items/([A-Za-z0-9_-]+)(/media|/cover)?", path):
            library, item = find(match[1])
            if not item:
                return httpx.Response(404, json={})
            if match[2] is None and method == "DELETE":
                return httpx.Response(200)
            if match[2] is None:
                return httpx.Response(200, json=item)
            if match[2] == "/media" and method == "PATCH":
                body = json.loads(request.content or b"{}").get("metadata") or {}
                update = {}
                if "title" in body:
                    update["title"] = body["title"]
                if "authors" in body:
                    update["authors"] = [
                        a["name"] if isinstance(a, dict) else a for a in body["authors"]
                    ]
                if "narrators" in body:
                    update["narrators"] = body["narrators"]
                if "series" in body:
                    update["series"] = body["series"]
                _write_sidecar(item, update)
                self.index.forget()
                return httpx.Response(200, json={})
            if match[2] == "/cover" and method == "GET":
                cover = read_cover(item["media"]["coverPath"] or "")
                if not cover:
                    return httpx.Response(404)
                return httpx.Response(200, content=cover[0], headers={"content-type": cover[1]})
            if match[2] == "/cover" and method == "POST":
                content = _multipart_file(request)
                if not content:
                    return httpx.Response(400)
                target = (Path(item["path"]).parent if item["isFile"] else Path(item["path"])) / (
                    f"{Path(item['path']).stem}.jpg" if item["isFile"] else "cover.jpg"
                )
                target.write_bytes(content)
                self.index.forget()
                return httpx.Response(200, json={})
        return httpx.Response(404, json={})


def _multipart_file(request: httpx.Request) -> bytes | None:
    content_type = request.headers.get("content-type", "")
    match = re.search(r"boundary=([^;]+)", content_type)
    if not match:
        return None
    boundary = ("--" + match[1].strip('"')).encode()
    body = request.read()
    for part in body.split(boundary):
        head, _, data = part.partition(b"\r\n\r\n")
        if b"filename=" in head:
            return data[:-2] if data.endswith(b"\r\n") else data
    return None


def transport_for(base_url: str | None):
    return LocalLibraryTransport() if is_local(base_url) else None
