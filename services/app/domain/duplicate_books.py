"""Merge library books whose title and author are the same apart from labels or a typo.

Library folders often name one book twice ("Black Wind" and "Black Wind (2004)"), or credit
only one of its co-authors. Merges use the reversible journal, so an administrator can undo
one from the book's history; an undone pair is never merged automatically again.
"""

import logging
import re
from collections import defaultdict
from difflib import SequenceMatcher

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert

from app.db.models import (
    AcquisitionReservation,
    AssetContains,
    LibraryAsset,
    User,
    UserLibraryItem,
    Work,
    WorkMetadataSource,
)
from app.domain.catalog_language import catalog_language
from app.domain.catalog_titles import (
    credit_key,
    distinct_work_subtitle,
    identity_authors,
    parse_title_labels,
)
from app.domain.title_matching import primary, words
from app.domain.work_graph import canonical_map, family_ids
from app.domain.work_merges import merge_works, preview_merge

log = logging.getLogger(__name__)
LIMIT = 200

_YEAR_VALUE = r"(?:1[5-9]|20)\d{2}"
# "Title (2004)", "Title - 2004", "2004 - Title". A bare "Title 2049" can be the real title.
_YEAR = re.compile(rf"\s*(?:[\(\[]\s*(?:{_YEAR_VALUE})?\s*[\)\]]|\s[-–—]\s*{_YEAR_VALUE})\s*$")
_LEADING_YEAR = re.compile(
    rf"^\s*(?:[\(\[]\s*{_YEAR_VALUE}\s*[\)\]]|{_YEAR_VALUE}\s+[-–—])\s*(?=\S)"
)
# "Fargo 12 - Wrath of Poseidon": a series name and number ahead of the title.
_SERIES_PREFIX = re.compile(
    r"^\s*[^\d()\[\]:–—-]*[^\W\d_][^\d()\[\]:–—-]*?\s*#?\d{1,3}(?:\.\d)?\s+[-–—]\s+"
    # "Name 2 - Part 3" numbers a piece of one book, not a series.
    r"(?!(?:part|pt|book|disc|disk|cd|vol|volume|chapter|track)\b|\d+\s*$)(?=\S)",
    re.I,
)
_NOTE = re.compile(r"\s*[\(\[]([^()\[\]]+)[\)\]]\s*$")
_SERIES_NOTE = re.compile(
    r"\b(?:series|saga|trilogy|mystery|mysteries|adventures?|novels?)\b", re.I
)
_NUMBER = re.compile(r"(?:\bbook\b|\bvol(?:ume)?\b\.?|#|,)?\s*#?\d+(?:\.\d+)?", re.I)


def author_keys(authors):
    """Author names without case, accents, punctuation or "Surname, First" order."""
    keys = set()
    for name in identity_authors(authors or [])[0]:
        if name.count(",") == 1:
            last, _, first = name.partition(",")
            name = f"{first} {last}"
        if key := credit_key(name):
            keys.add(key)
    return keys


def _without_author(title, authors):
    """ "Ann Cleeves - Raven Black" and "Clive Cussler's The Sea Wolves" lose the author."""
    for author in authors or []:
        name = re.escape(author.strip())
        if not name:
            continue
        if match := re.match(rf"{name}\s*(?:[-–—:]\s+|['’]s\s+)(\S.*)$", title, re.I):
            return match[1]
        if match := re.match(rf"{name}\s+(?!and\b|&)(\S+\s+\S.*)$", title, re.I):
            return match[1]
    return title


def clean_title(title, authors):
    """The title without library labels or publication years."""
    title = _LEADING_YEAR.sub("", title or "")
    for _ in range(4):
        title = parse_title_labels(title).title
        if (match := _YEAR.search(title)) and title[: match.start()].strip():
            title = title[: match.start()].strip()
        elif (
            (match := _NOTE.search(title))
            and _SERIES_NOTE.search(match[1])
            and title[: match.start()].strip()
            # "Carl (Carl series, Book 2)" is not the first book, which has the bare name.
            and " ".join(primary(title[: match.start()]))
            not in " ".join(words(_NUMBER.sub(" ", match[1])))
        ):
            title = title[: match.start()].strip()
        else:
            break
    title = _LEADING_YEAR.sub("", _without_author(title, authors))
    return _SERIES_PREFIX.sub("", title)


def _typo(left, right):
    """One long word differs by a letter or so; never a number or a plural."""
    if len(left) != len(right) or len(left) < 3:
        return False
    changed = [(a, b) for a, b in zip(left, right, strict=True) if a != b]
    if len(changed) != 1:
        return False
    a, b = changed[0]
    return (
        a.isalpha()
        and b.isalpha()
        and min(len(a), len(b)) >= 6
        and a[0] == b[0]
        and a.rstrip("s") != b.rstrip("s")
        and SequenceMatcher(None, a, b, autojunk=False).ratio() >= 0.88
    )


class Book:
    def __init__(self, work, *, held=False, providers=(), manual=False):
        self.work, self.held, self.manual = work, held, manual
        # A reader's own search or list record, not yet part of the shared catalogue.
        self.private = bool(getattr(work, "catalog_owner_id", None)) and not work.catalog_public
        self.providers = set(providers)
        self.authors = author_keys(work.authors)
        self.title = clean_title(work.title, work.authors)
        self.key = primary(self.title)
        self.base = primary(self.title.partition(":")[0])
        self.distinct = distinct_work_subtitle(self.title)
        self.language = catalog_language(work.language)

    @property
    def usable(self):
        fields = self.work.metadata_fields or {}
        return bool(
            self.key
            and self.authors
            and not fields.get("identity_rejected")
            and not fields.get("display_separate")
        )

    def rank(self):
        """The best record to keep: catalogue details first, then the tidiest title."""
        fields = (self.work.metadata_fields or {}).get("fields", {})
        return (
            not self.work.catalog_public,
            not any(fields.get(name, {}).get("locked") for name in ("title", "authors")),
            not self.providers,
            self.work.provisional,
            self.title != self.work.title,
            not self.work.cover_url,
            not self.held,
            bool(_SERIES_PREFIX.match(self.work.title or "")),
            self.work.created_at,
            str(self.work.id),
        )


def same_book(left, right, subtitles=1):
    """``subtitles``: how many different full titles share this short title and author."""
    if not left.usable or not right.usable or not left.authors & right.authors:
        return False
    if left.language and right.language and left.language != right.language:
        return False
    if left.providers and right.providers and not left.providers & right.providers:
        # Different catalogue entries: trust only identical titles of two owned copies.
        if left.manual or right.manual or not (left.held and right.held):
            return False
        return left.key == right.key
    if left.key == right.key:
        return True
    if left.distinct or right.distinct:
        return False
    short_and_full = left.base == right.base and (left.key == left.base or right.key == right.base)
    return (short_and_full and subtitles == 1) or _typo(left.key, right.key)


def pairs(books):
    """(source, target) for every library book that repeats another record.

    A private record is only ever folded into a shared book the library owns.
    """
    by_author = defaultdict(list)
    for book in books:
        if book.usable:
            for author in book.authors:
                by_author[author].append(book)
    merged, result = set(), []
    for group in by_author.values():
        full = defaultdict(set)
        for book in group:
            if book.key != book.base:
                full[tuple(book.base)].add(tuple(book.key))
        # "Dungeon Crawler Carl: Carl's Doomsday Scenario" is the second book, not a
        # subtitle of the first, when that title is also one of this author's books.
        titles = {tuple(book.key) for book in group}
        series_titles = {
            book.work.id for book in group if tuple(primary(book.title.partition(":")[2])) in titles
        }
        # Shared records settle among themselves before any private twin joins them.
        group = sorted(group, key=lambda book: (book.private, book.rank()))
        for index, target in enumerate(group):
            if target.private or target.work.id in merged:
                continue
            kept = [target]
            for source in group[index + 1 :]:
                if source.work.id in merged:
                    continue
                owned = target.held or any(other.held for other in kept)
                if source.private:
                    if source.held or not owned:
                        continue
                elif not (source.held or target.held):
                    continue
                subtitles = len(full[tuple(source.base)])
                if source.work.id in series_titles or target.work.id in series_titles:
                    subtitles = 0
                # Every record in one merge must agree with the others, so an unknown
                # language cannot join two that conflict.
                if all(same_book(source, other, subtitles) for other in kept):
                    kept.append(source)
                    merged.add(source.work.id)
                    result.append((source, target))
    # A co-author can put one record in two groups. Never merge into a merged record.
    return [(source, target) for source, target in result if target.work.id not in merged]


async def load(db):
    mapping = canonical_map()
    held = set(
        await db.scalars(
            select(mapping.c.work_id)
            .join(AssetContains, AssetContains.work_id == mapping.c.origin_id)
            .join(LibraryAsset, LibraryAsset.id == AssetContains.asset_id)
            .where(LibraryAsset.state.in_(["present", "stale"]))
            .distinct()
        )
    )
    if not held:
        return []
    providers, manual = defaultdict(set), set()
    for work_id, external_id, chosen in await db.execute(
        select(mapping.c.work_id, WorkMetadataSource.external_id, WorkMetadataSource.manual_match)
        .join(WorkMetadataSource, WorkMetadataSource.work_id == mapping.c.origin_id)
        .where(WorkMetadataSource.provider == "hardcover", WorkMetadataSource.accepted.is_(True))
    ):
        providers[work_id].add(external_id)
        if chosen:
            manual.add(work_id)
    works = await db.scalars(select(Work).where(Work.redirect_to.is_(None)))
    return [
        Book(
            work,
            held=work.id in held,
            providers=providers.get(work.id, ()),
            manual=work.id in manual,
        )
        for work in works
    ]


async def merge_one(db, actor_id, source_id, target_id):
    # A chosen or running download stays on its book; try again when it has finished.
    # A running download on the kept book is unaffected.
    if await db.scalar(
        select(AcquisitionReservation.id)
        .where(
            or_(
                AcquisitionReservation.work_id.in_(family_ids(source_id))
                & AcquisitionReservation.state.in_(["selected", "committed"]),
                AcquisitionReservation.work_id.in_(family_ids(target_id))
                & (AcquisitionReservation.state == "selected"),
            )
        )
        .limit(1)
    ):
        return False
    preview = await preview_merge(db, source_id, target_id, actor_id)
    await merge_works(db, actor_id, source_id, target_id, preview["revision"])
    # Personal libraries are saved per book. Keep the merged book in each of them.
    rows = (
        await db.execute(
            select(UserLibraryItem.user_id, UserLibraryItem.medium)
            .where(UserLibraryItem.work_id.in_(family_ids(target_id)))
            .distinct()
        )
    ).all()
    if rows:
        await db.execute(
            insert(UserLibraryItem)
            .values(
                [{"user_id": user, "work_id": target_id, "medium": medium} for user, medium in rows]
            )
            .on_conflict_do_nothing(index_elements=["user_id", "work_id", "medium"])
        )
    return True


async def run():
    from app.config import get_settings
    from app.db.session import session_factory

    if get_settings().recovery_mode:
        return 0
    async with session_factory()() as db:
        actor_id = await db.scalar(
            select(User.id)
            .where(User.role == "admin", User.active.is_(True))
            .order_by(User.created_at)
            .limit(1)
        )
        if not actor_id:
            return 0
        found = [(s.work.id, t.work.id) for s, t in pairs(await load(db))][:LIMIT]
    count = 0
    for source_id, target_id in found:
        try:
            async with session_factory()() as db, db.begin():
                count += await merge_one(db, actor_id, source_id, target_id)
        except HTTPException as error:
            log.info("Duplicate book left separate for now: %s", error.detail)
        except Exception:
            # One broken record must not stop every later pair from merging.
            log.exception("Could not merge duplicate book %s into %s", source_id, target_id)
    if count:
        log.info("Merged %s duplicate library books", count)
    return count
