"""A read-only OPDS 1.2 catalogue of the reader's own ebooks for other reading apps."""

import base64
import binascii
import hmac
from datetime import UTC, datetime
from typing import Annotated
from urllib.parse import quote, urlencode
from uuid import UUID
from xml.etree import ElementTree as ET

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from sqlalchemy import func, or_, select

from app.api.dependencies import Database, client_host
from app.api.reader import MEDIA_TYPES, READABLE_FORMATS, _pick_ebook_file, reader_file
from app.config import get_settings
from app.db.models import (
    AssetContains,
    Integration,
    Library,
    LibraryAsset,
    ReaderSettings,
    User,
    Version,
    Work,
)
from app.domain.library_covers import library_cover
from app.domain.user_library import asset_in_user_library_clause, user_library_clause
from app.domain.visibility import visible_library
from app.recovery import active_restore, restore_pending
from app.security import token_hash

router = APIRouter(prefix="/opds", include_in_schema=False)
PAGE = 50
ATOM = "http://www.w3.org/2005/Atom"
NAVIGATION = "application/atom+xml;profile=opds-catalog;kind=navigation"
ACQUISITION = "application/atom+xml;profile=opds-catalog;kind=acquisition"
SEARCH = "application/opensearchdescription+xml"
ET.register_namespace("", ATOM)


async def feed_user(request: Request, db: Database) -> User:
    denied = HTTPException(
        401,
        "Use your Bookadarr username and the feed password from Settings",
        headers={"WWW-Authenticate": 'Basic realm="Bookadarr", charset="UTF-8"'},
    )
    scheme, _, encoded = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "basic":
        raise denied
    try:
        username, _, password = base64.b64decode(encoded, validate=True).decode().partition(":")
    except (binascii.Error, UnicodeDecodeError):
        raise denied from None
    row = (
        await db.execute(
            select(User, ReaderSettings.feed_token_hash)
            .join(ReaderSettings, ReaderSettings.user_id == User.id)
            .where(User.username == username.strip().lower(), User.active.is_(True))
        )
    ).first()
    stored = (row[1] if row else None) or ""
    if not hmac.compare_digest(stored, token_hash(password.strip())):
        from app.api.auth import enforce_auth_budget

        await enforce_auth_budget(db, f"opds:{client_host(request)}")
        raise denied
    if get_settings().recovery_mode or await active_restore(db) or await restore_pending(db):
        raise HTTPException(423, "Recovery review is active; reading apps are paused")
    return row[0]


FeedUser = Annotated[User, Depends(feed_user)]


async def _books(db, user):
    """The reader's available ebooks, one entry per book with each format it comes in."""
    contained = (
        select(AssetContains.work_id)
        .where(AssetContains.asset_id == LibraryAsset.id)
        .order_by(AssetContains.work_id)
        .limit(1)
        .scalar_subquery()
    )
    rows = await db.execute(
        select(LibraryAsset, func.coalesce(Version.work_id, contained))
        .join(Library, LibraryAsset.library_id == Library.id)
        .join(Integration, Library.integration_id == Integration.id)
        .outerjoin(Version, LibraryAsset.version_id == Version.id)
        .where(
            LibraryAsset.medium == "ebook",
            LibraryAsset.state != "missing-confirmed",
            Library.accessible.is_(True),
            Integration.enabled.is_(True),
            visible_library(user),
            or_(
                asset_in_user_library_clause(user.id),
                user_library_clause(user.id, Version.work_id, LibraryAsset.medium),
            ),
        )
    )
    found = [(asset, work_id) for asset, work_id in rows if work_id]
    works = {}
    wanted = {work_id for _, work_id in found}
    while wanted:
        batch = list(await db.scalars(select(Work).where(Work.id.in_(wanted))))
        works.update({work.id: work for work in batch})
        wanted = {w.redirect_to for w in batch if w.redirect_to} - set(works)
    books = {}
    for asset, work_id in found:
        work = works.get(work_id)
        while work and work.redirect_to and work.redirect_to in works:
            work = works[work.redirect_to]
        info = _pick_ebook_file(asset)
        if not work or not info:
            continue
        book = books.setdefault(work.id, {"work": work, "files": {}, "added": asset.created_at})
        book["added"] = max(book["added"], asset.created_at)
        current = book["files"].get(info["format"])
        if not current or (asset.state == "present" and current[0].state != "present"):
            book["files"][info["format"]] = (asset, info)
    return list(books.values())


def _sort(book):
    title = book["work"].title.casefold()
    return title.removeprefix("the ").removeprefix("a ").removeprefix("an "), str(book["work"].id)


def _element(parent, name, value=None, **attributes):
    node = ET.SubElement(parent, f"{{{ATOM}}}{name}", attributes)
    if value is not None:
        # Control characters are not valid XML and would make the whole feed unreadable.
        node.text = "".join(c for c in str(value) if c in "\t\n" or ord(c) >= 32)
    return node


def _feed(identifier, title, href, kind):
    root = ET.Element(f"{{{ATOM}}}feed")
    _element(root, "id", f"urn:bookadarr:{identifier}")
    _element(root, "title", title)
    _element(root, "updated", datetime.now(UTC).isoformat(timespec="seconds"))
    author = _element(root, "author")
    _element(author, "name", "Bookadarr")
    _element(root, "link", rel="self", href=href, type=kind)
    _element(root, "link", rel="start", href="/opds", type=NAVIGATION)
    _element(root, "link", rel="search", href="/opds/search.xml", type=SEARCH)
    return root


def _reply(root, kind):
    return Response(
        ET.tostring(root, encoding="utf-8", xml_declaration=True),
        media_type=kind,
        headers={"Cache-Control": "private, no-cache"},
    )


def _shelf(books, identifier, title, path, page, **query):
    def address(number):
        return f"{path}?{urlencode({**query, 'page': number})}"

    root = _feed(identifier, title, address(page), ACQUISITION)
    if page > 1:
        _element(root, "link", rel="previous", href=address(page - 1), type=ACQUISITION)
    if len(books) > page * PAGE:
        _element(root, "link", rel="next", href=address(page + 1), type=ACQUISITION)
    order = {name: index for index, name in enumerate(READABLE_FORMATS)}
    for book in books[(page - 1) * PAGE : page * PAGE]:
        work = book["work"]
        entry = _element(root, "entry")
        _element(entry, "id", f"urn:uuid:{work.id}")
        _element(entry, "title", work.title)
        _element(entry, "updated", book["added"].isoformat(timespec="seconds"))
        for name in work.authors or []:
            _element(_element(entry, "author"), "name", name)
        if work.description:
            _element(entry, "summary", work.description[:2000], type="text")
        cover = f"/opds/cover/{work.id}"
        for relation in ("image", "image/thumbnail"):
            _element(
                entry, "link", rel=f"http://opds-spec.org/{relation}", href=cover, type="image/jpeg"
            )
        for name, (asset, info) in sorted(book["files"].items(), key=lambda f: order[f[0]]):
            link = _element(
                entry,
                "link",
                rel="http://opds-spec.org/acquisition",
                href=f"/opds/download/{asset.id}/{quote(info['filename'], safe='')}",
                type=MEDIA_TYPES[name],
                title=name.upper(),
            )
            if info["size"]:
                link.set("length", str(info["size"]))
    return _reply(root, ACQUISITION)


Page = Annotated[int, Query(ge=1, le=100000)]


@router.get("")
@router.get("/")
async def root(user: FeedUser):
    feed = _feed("root", "Bookadarr", "/opds", NAVIGATION)
    for path, title, summary, kind in (
        ("new", "Recently added", "Your newest ebooks", ACQUISITION),
        ("titles", "All books", "Every ebook, by title", ACQUISITION),
        ("authors", "Authors", "Browse by author", NAVIGATION),
    ):
        entry = _element(feed, "entry")
        _element(entry, "id", f"urn:bookadarr:{path}")
        _element(entry, "title", title)
        _element(entry, "updated", datetime.now(UTC).isoformat(timespec="seconds"))
        _element(entry, "content", summary, type="text")
        _element(entry, "link", rel="subsection", href=f"/opds/{path}", type=kind)
    return _reply(feed, NAVIGATION)


@router.get("/new")
async def newest(user: FeedUser, db: Database, page: Page = 1):
    books = sorted(await _books(db, user), key=lambda b: b["added"], reverse=True)
    return _shelf(books, "new", "Recently added", "/opds/new", page)


@router.get("/titles")
async def titles(user: FeedUser, db: Database, page: Page = 1):
    return _shelf(
        sorted(await _books(db, user), key=_sort), "titles", "All books", "/opds/titles", page
    )


@router.get("/authors")
async def authors(user: FeedUser, db: Database):
    names = {}
    for book in await _books(db, user):
        for name in book["work"].authors or []:
            names.setdefault(name.casefold(), [name, 0])[1] += 1
    feed = _feed("authors", "Authors", "/opds/authors", NAVIGATION)
    for _, (name, count) in sorted(names.items()):
        entry = _element(feed, "entry")
        _element(entry, "id", f"urn:bookadarr:author:{quote(name)}")
        _element(entry, "title", name)
        _element(entry, "updated", datetime.now(UTC).isoformat(timespec="seconds"))
        _element(entry, "content", f"{count} book{'' if count == 1 else 's'}", type="text")
        href = f"/opds/author?{urlencode({'name': name})}"
        _element(entry, "link", rel="subsection", href=href, type=ACQUISITION)
    return _reply(feed, NAVIGATION)


@router.get("/author")
async def author_books(
    user: FeedUser,
    db: Database,
    name: Annotated[str, Query(max_length=300)],
    page: Page = 1,
):
    wanted = name.casefold()
    books = [
        book
        for book in await _books(db, user)
        if wanted in {author.casefold() for author in book["work"].authors or []}
    ]
    return _shelf(
        sorted(books, key=_sort),
        f"author:{quote(name)}",
        name,
        "/opds/author",
        page,
        name=name,
    )


@router.get("/search.xml")
async def search_description(user: FeedUser):
    space = "http://a9.com/-/spec/opensearch/1.1/"
    body = (
        f'<?xml version="1.0" encoding="UTF-8"?><OpenSearchDescription xmlns="{space}">'
        "<ShortName>Bookadarr</ShortName><Description>Search your ebooks</Description>"
        "<InputEncoding>UTF-8</InputEncoding>"
        f'<Url type="{ACQUISITION}" template="/opds/search?q={{searchTerms}}"/>'
        f'<Url type="application/atom+xml" template="/opds/search?q={{searchTerms}}"/>'
        "</OpenSearchDescription>"
    )
    return Response(body, media_type=SEARCH)


@router.get("/search")
async def search(
    user: FeedUser,
    db: Database,
    q: Annotated[str, Query(max_length=200)] = "",
    page: Page = 1,
):
    words = q.casefold().split()
    books = [
        book
        for book in await _books(db, user)
        if words
        and all(
            word in f"{book['work'].title} {' '.join(book['work'].authors or [])}".casefold()
            for word in words
        )
    ]
    return _shelf(sorted(books, key=_sort), "search", "Search", "/opds/search", page, q=q)


@router.get("/cover/{work_id}")
async def cover(work_id: UUID, request: Request, user: FeedUser, db: Database):
    return await library_cover(db, user, work_id, "ebook", request.headers.get("if-none-match"))


@router.get("/download/{asset_id}/{filename}")
async def download(asset_id: UUID, filename: str, user: FeedUser, db: Database):
    response = await reader_file(asset_id, user, db)
    disposition = response.headers.get("content-disposition", "")
    response.headers["content-disposition"] = disposition.replace("inline", "attachment", 1)
    return response
