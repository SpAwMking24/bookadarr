"""Find covers for books that have none, or whose saved cover no longer loads.

Library books come first. A cover only needs the right title and a shared author, so this is
looser than a catalogue match and never changes anything except the cover.
"""

import logging
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, or_, select

from app.adapters.catalog_providers import GoogleBooks, OpenLibrary
from app.adapters.catalog_types import cover_url
from app.adapters.contracts import AdapterError
from app.db.models import AssetContains, LibraryAsset, Work, WorkMetadataSource
from app.domain.catalog_language import catalog_language
from app.domain.catalog_network import CatalogGateway
from app.domain.catalog_titles import identity_authors
from app.domain.duplicate_books import author_keys, clean_title
from app.domain.hardcover_matching import DERIVATIVE, RECORDING
from app.domain.title_matching import compatible_title
from app.domain.work_graph import canonical_map, family_ids
from app.importing.covers import CoverError, fetch_cover

log = logging.getLogger(__name__)
BATCH = 40
IMAGES = 5
NOT_FOUND = timedelta(days=14)
UNAVAILABLE = timedelta(hours=1)


def matches(title, authors, language, item):
    """The same book by title and at least one author; not a study guide or translation."""
    found = clean_title(item.title, item.authors)
    if DERIVATIVE.search(f"{title} {found}") or RECORDING.search(found):
        return False
    expected, actual = catalog_language(language), catalog_language(item.language)
    if expected and actual and expected != actual:
        return False
    return bool(author_keys(authors) & author_keys(item.authors)) and compatible_title(
        title, found, allow_extra_subtitle=True
    )


async def due(db):
    now = datetime.now(UTC)
    mapping = canonical_map()
    held = (
        select(mapping.c.work_id)
        .join(AssetContains, AssetContains.work_id == mapping.c.origin_id)
        .join(LibraryAsset, LibraryAsset.id == AssetContains.asset_id)
        .where(LibraryAsset.state.in_(["present", "stale"]))
    )
    fields = Work.metadata_fields
    retry = fields["cover_lookup"]["retry_at"].astext
    return list(
        await db.scalars(
            select(Work.id)
            .where(
                Work.redirect_to.is_(None),
                or_(
                    func.coalesce(Work.cover_url, "") == "",
                    Work.cover_url == fields["cover_broken"].astext,
                ),
                fields["fields"]["cover_url"]["locked"].astext.is_distinct_from("true"),
                or_(retry.is_(None), retry <= now.isoformat()),
            )
            .order_by(Work.id.in_(held).desc(), func.coalesce(retry, ""), Work.created_at, Work.id)
            .limit(BATCH)
        )
    )


async def saved_covers(db, work):
    """Covers already known for this book: merged copies, then its catalogue editions."""
    found = []
    for origin in await db.scalars(select(Work).where(Work.id.in_(family_ids(work.id)))):
        found.append((origin.cover_url, "library", str(origin.id)))
    sources = await db.scalars(
        select(WorkMetadataSource).where(
            WorkMetadataSource.work_id.in_(family_ids(work.id)),
            WorkMetadataSource.accepted.is_(True),
        )
    )
    language = catalog_language(work.language)
    for source in sources:
        snapshot = source.snapshot or {}
        found.append((snapshot.get("cover_url"), source.provider, source.external_id))
        for edition in snapshot.get("editions") or []:
            other = catalog_language(edition.get("language"))
            if not (language and other and language != other):
                found.append((edition.get("cover_url"), source.provider, source.external_id))
    return found


async def search(name, title, author, api_key=None):
    async with CatalogGateway(name, "public") as gateway:
        if name == "openlibrary":
            adapter = OpenLibrary(gateway.request)
            query = 'title:"{}" author:"{}"'
        else:
            adapter = GoogleBooks(gateway.request, api_key)
            query = 'intitle:"{}" inauthor:"{}"'
        query = query.format(title.replace('"', " "), author.replace('"', " "))
        return (await adapter.search(query, 1)).items


async def usable(url):
    try:
        await fetch_cover(url)
        return True
    except CoverError:
        return False


async def find(work_title, authors, language, saved, api_key=None):
    """((url, provider, external id) or None, every source answered)."""
    title = clean_title(work_title, authors)
    checked, answered = set(), True

    async def first(candidates):
        for url, provider, external_id in candidates:
            if len(checked) >= IMAGES * 3:
                return None
            if url and url not in checked and cover_url(url) == url:
                checked.add(url)
                if await usable(url):
                    return url, provider, external_id
        return None

    if result := await first(saved[: IMAGES * 2]):
        return result, True
    known = identity_authors(authors or [])[0]
    if not title or not known:
        return None, True
    for name in ("openlibrary", "googlebooks"):
        try:
            items = await search(name, title, known[0], api_key)
        except AdapterError:
            answered = False
            continue
        good = [
            (item.cover_url, name, item.external_id)
            for item in items
            if item.cover_url and matches(title, authors, language, item)
        ]
        if result := await first(good[:IMAGES]):
            return result, True
    return None, answered


async def save(session, work_id, before, result, answered):
    now = datetime.now(UTC)
    async with session() as db, db.begin():
        work = await db.get(Work, work_id, with_for_update=True)
        # Someone may have chosen a cover or merged the book during the lookup.
        if not work or work.redirect_to or work.cover_url != before:
            return False
        fields = dict(work.metadata_fields or {})
        fields.pop("cover_broken", None)
        if result:
            url, provider, external_id = result
            fields.pop("cover_lookup", None)
            if url != before:  # Otherwise the saved cover works again.
                work.cover_url = url
                fields["fields"] = {
                    **fields.get("fields", {}),
                    "cover_url": {
                        "value": url,
                        "provider": provider,
                        "external_id": external_id,
                        "locked": False,
                        "reason": "Filled missing cover",
                        "observed_at": now.isoformat(),
                    },
                }
        else:
            if before:
                fields["cover_broken"] = before
            wait = NOT_FOUND if answered else UNAVAILABLE
            fields["cover_lookup"] = {"retry_at": (now + wait).isoformat()}
        work.metadata_fields = fields
    return bool(result)


async def run():
    from app.api.metadata import google_books_key
    from app.config import get_settings
    from app.db.session import session_factory
    from app.domain.catalog_metadata import preferences

    if get_settings().recovery_mode:
        return 0
    session = session_factory()
    async with session() as db:
        if not (await preferences(db)).automatic_enrichment:
            return 0
        api_key = await google_books_key(db)
        work_ids = await due(db)
    counts = defaultdict(int)
    for work_id in work_ids:
        async with session() as db:
            work = await db.get(Work, work_id)
            if not work:
                continue
            before = work.cover_url
            details = work.title, list(work.authors or []), work.language
            saved = await saved_covers(db, work)
        result, answered = await find(*details, saved, api_key)
        counts[await save(session, work_id, before, result, answered)] += 1
    if work_ids:
        log.info("Cover search: found %s, still missing %s", counts[True], counts[False])
    return counts[True]
