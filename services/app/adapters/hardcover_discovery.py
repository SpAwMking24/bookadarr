"""Bounded discovery queries against Hardcover's published GraphQL schema."""

from datetime import date, timedelta
from typing import Literal

from pydantic import BaseModel, ValidationError

from app.adapters.catalog_providers import author_profiles, contributors, identifier, parse_failure
from app.adapters.catalog_types import BookData, cover_url, year
from app.adapters.contracts import AdapterError, FailureKind
from app.domain.release_dates import genre_slug

FIELDS = (
    "id canonical_id rating title release_year release_date cached_image cached_contributors "
    "contributions(limit: 5) { contribution author { id name cached_image } }"
)
HC_TRENDING = """query DiscoveryTrending($offset: Int!) {
 books_trending(duration: month, limit: 21, offset: $offset) { ids error }
}"""
HC_DISCOVERY_BOOKS = """query DiscoveryBooks($ids: [Int!]!) {
 books(where: {id: {_in: $ids}}, limit: 20) { $FIELDS }
}""".replace("$FIELDS", FIELDS)
HC_RECENT = """query DiscoveryRecent($from: date!, $to: date!, $offset: Int!) {
 books(where: {canonical_id: {_is_null: true}, release_date: {_gte: $from, _lte: $to}},
 order_by: [{release_date: desc}, {id: asc}], limit: 21, offset: $offset) { $FIELDS }
}""".replace("$FIELDS", FIELDS)
HC_RELATED = """query DiscoveryRelated($id: Int!) {
 books(where: {id: {_eq: $id}}, limit: 1) { id cached_similar_book_ids }
}"""
# Audio editions only. reading_format_id 2 is Hardcover's audiobook format.
# The edition release_date is the day on the calendar; the parent work date is not.
HC_UPCOMING = """query UpcomingAudio($from: date!, $to: date!, $offset: Int!) {
 editions(where: {reading_format_id: {_eq: 2}, release_date: {_gte: $from, _lte: $to},
 book: {canonical_id: {_is_null: true}}},
 order_by: [{release_date: asc}, {id: asc}], limit: 21, offset: $offset) {
  id release_date
  book {
   id canonical_id rating title release_year release_date
   cached_image cached_contributors cached_tags
  }
 }
}"""


class AuthorSummary(BaseModel):
    name: str
    external_id: str | None = None
    image_url: str | None = None


class DiscoveryBook(BookData):
    ebook_edition: bool = False
    release_date: date | None = None
    genres: list[str] = []
    date_basis: Literal["audiobook", "work", "unknown"] = "unknown"
    author_profiles: list[AuthorSummary] = []


class DiscoveryBatch(BaseModel):
    items: list[DiscoveryBook]
    has_more: bool = False
    warning: str | None = None


def ids(values, maximum):
    if not isinstance(values, list) or len(values) > maximum:
        raise parse_failure()
    if any(type(value) is not int for value in values) or len(set(values)) != len(values):
        raise parse_failure()
    return [int(identifier("hardcover", str(value))) for value in values]


def _tag_name(item):
    if isinstance(item, str):
        return item
    if not isinstance(item, dict) or ("tag" not in item and "name" not in item):
        raise parse_failure()
    name = item.get("tag") if isinstance(item.get("tag"), str) else item.get("name")
    if not isinstance(name, str):
        raise parse_failure()
    return name


def _slugs(items):
    if items is None:
        return []
    if not isinstance(items, list):
        raise parse_failure()
    found = []
    for item in items:
        for part in _tag_name(item).split("&"):
            slug = genre_slug(part)
            if slug and slug not in found:
                found.append(slug)
    return found


def genres_from_tags(raw):
    """Hardcover sends either a flat tag list or tags grouped by category."""
    if raw is None:
        return []
    if isinstance(raw, list):
        return _slugs(raw)
    if isinstance(raw, dict):
        grouped = raw.items()
        if any(not isinstance(key, str) or not isinstance(value, list) for key, value in grouped):
            raise parse_failure()
        return _slugs(raw.get("Genre"))
    raise parse_failure()


def book(row, *, release_date=None, genres=None, date_basis="unknown"):
    return DiscoveryBook(
        provider="hardcover",
        external_id=identifier("hardcover", str(row["id"])),
        canonical_id=identifier("hardcover", str(row["canonical_id"]))
        if row.get("canonical_id")
        else None,
        title=row["title"],
        rating=row.get("rating"),
        authors=contributors(row.get("cached_contributors"), "Author"),
        author_profiles=[
            AuthorSummary.model_validate(profile)
            for profile in author_profiles(row.get("cached_contributors"), row.get("contributions"))
        ],
        publication_year=year(row.get("release_year")),
        release_date=row.get("release_date") if release_date is None else release_date,
        genres=genres or [],
        date_basis=date_basis,
        cover_url=cover_url((row.get("cached_image") or {}).get("url")),
    )


async def load_ids(query, selected, *, has_more=False):
    if not selected:
        return DiscoveryBatch(items=[], has_more=has_more)
    # Ranking belongs to the shelf; reordering the same books should reuse details.
    rows = (await query(HC_DISCOVERY_BOOKS, {"ids": sorted(selected)}))["books"]
    if not isinstance(rows, list) or len(rows) > len(selected):
        raise parse_failure()
    books = {value.external_id: value for value in map(book, rows)}
    if len(books) != len(rows) or set(books) - {str(value) for value in selected}:
        raise parse_failure()
    return DiscoveryBatch(
        items=[books[str(value)] for value in selected if str(value) in books],
        has_more=has_more,
        warning="Some Hardcover titles are no longer available in this shelf."
        if len(books) != len(selected)
        else None,
    )


async def browse(query, shelf, page, today):
    try:
        if shelf == "trending":
            result = (await query(HC_TRENDING, {"offset": (page - 1) * 20}))["books_trending"]
            if result.get("error"):
                raise parse_failure()
            selected = ids(result["ids"], 21)
            return await load_ids(query, selected[:20], has_more=len(selected) > 20)
        start = today - timedelta(days=90)
        rows = (
            await query(
                HC_RECENT,
                {"from": start.isoformat(), "to": today.isoformat(), "offset": (page - 1) * 20},
            )
        )["books"]
        if not isinstance(rows, list) or len(rows) > 21:
            raise parse_failure()
        books = [book(row) for row in rows]
        if len({b.external_id for b in books}) != len(books) or any(
            not value.release_date or not start <= value.release_date <= today or value.canonical_id
            for value in books
        ):
            raise parse_failure()
        return DiscoveryBatch(items=books[:20], has_more=len(books) > 20)
    except (TypeError, ValueError, KeyError, AttributeError, ValidationError) as error:
        raise parse_failure() from error


def _month_query(limit):
    return (
        HC_UPCOMING.replace("limit: 21", f"limit: {limit}")
        .replace("UpcomingAudio", "CalendarEditions")
        .replace("reading_format_id: {_eq: 2}", "reading_format_id: {_in: [2, 4]}")
        .replace("id release_date\n  book", "id release_date reading_format_id\n  book")
    )


async def _edition_page(query, statement, start, end, offset, limit):
    rows = (
        await query(
            statement,
            {"from": start.isoformat(), "to": end.isoformat(), "offset": offset},
        )
    )["editions"]
    if not isinstance(rows, list) or len(rows) > limit + 1:
        raise parse_failure()
    books = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            raise parse_failure()
        parent = row.get("book")
        if not isinstance(parent, dict):
            raise parse_failure()
        edition_day = row.get("release_date")
        if not isinstance(edition_day, str) or not (
            start.isoformat() <= edition_day <= end.isoformat()
        ):
            raise parse_failure()
        parsed = date.fromisoformat(edition_day)
        if not start <= parsed <= end:
            raise parse_failure()
        # A redirect, or a second audio edition of a book already kept, is ordinary.
        # The first edition wins because the query is ordered by release day.
        if parent.get("canonical_id"):
            continue
        external = identifier("hardcover", str(parent.get("id")))
        format_id = row.get("reading_format_id", 2 if statement == HC_UPCOMING else None)
        if format_id not in (2, 4):
            raise parse_failure()
        ebook = format_id == 4
        if (external, ebook) in seen:
            continue
        seen.add((external, ebook))
        books.append(
            book(
                parent,
                release_date=edition_day,
                genres=genres_from_tags(parent.get("cached_tags")),
                date_basis="unknown" if ebook else "audiobook",
            )
        )
        books[-1].ebook_edition = ebook
    return books[:limit], len(rows) > limit


async def upcoming(query, start, end, page):
    """One page of audiobook edition dates. Work dates are resolved per book, not here."""
    try:
        books, has_more = await _edition_page(query, HC_UPCOMING, start, end, (page - 1) * 20, 20)
        return DiscoveryBatch(items=books, has_more=has_more)
    except (TypeError, ValueError, KeyError, AttributeError, ValidationError) as error:
        raise parse_failure() from error


async def _publication_month(query, start, end):
    """Use public book dates only, never assign them to a particular format."""
    statement = (
        HC_RECENT.replace("DiscoveryRecent", "CalendarPublications")
        .replace(
            FIELDS,
            "id canonical_id title release_date cached_contributors cached_tags cached_image",
        )
        .replace("limit: 21", "limit: 101")
    )
    items = {}
    for offset in range(0, 2000, 100):
        rows = (
            await query(
                statement, {"from": start.isoformat(), "to": end.isoformat(), "offset": offset}
            )
        )["books"]
        if not isinstance(rows, list) or len(rows) > 101:
            raise parse_failure()
        for row in rows[:100]:
            value = book(row, genres=genres_from_tags(row.get("cached_tags")), date_basis="work")
            if (
                not value.release_date
                or not start <= value.release_date <= end
                or value.canonical_id
            ):
                raise parse_failure()
            items[value.external_id] = value
        if len(rows) <= 100:
            break
    return DiscoveryBatch(
        items=list(items.values()),
        warning=(
            "Edition dates are unavailable. Showing general publication dates where available."
            + (" Some publications could not be loaded." if len(rows) > 100 else "")
        ),
    )


async def upcoming_month(query, start, end):
    """Keep the first date for each work and format independently."""
    items = []
    seen = set()
    offset = 0
    try:
        for _ in range(20):
            try:
                books, has_more = await _edition_page(
                    query, _month_query(101), start, end, offset, 100
                )
            except AdapterError as error:
                if error.kind not in (FailureKind.PERMISSION, FailureKind.PARSER):
                    raise
                if items:
                    return DiscoveryBatch(
                        items=items,
                        warning="Only part of this month's edition dates could be loaded.",
                    )
                return await _publication_month(query, start, end)
            for value in books:
                key = (value.external_id, value.ebook_edition)
                if key in seen:
                    continue
                seen.add(key)
                items.append(value)
            if not has_more:
                return DiscoveryBatch(items=items, has_more=False)
            offset += 100
    except (TypeError, ValueError, KeyError, AttributeError, ValidationError) as error:
        raise parse_failure() from error
    return DiscoveryBatch(
        items=items,
        has_more=False,
        warning="Some later releases in this month could not be loaded.",
    )


async def related(query, external_id):
    try:
        key = int(identifier("hardcover", external_id))
        rows = (await query(HC_RELATED, {"id": key}))["books"]
        if not isinstance(rows, list) or len(rows) != 1 or rows[0]["id"] != key:
            raise parse_failure()
        raw = rows[0].get("cached_similar_book_ids")
        selected = ids([] if raw is None else raw, 1000)
        return await load_ids(query, [value for value in selected if value != key][:20])
    except (TypeError, ValueError, KeyError, AttributeError, ValidationError) as error:
        raise parse_failure() from error
