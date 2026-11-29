"""Reading shelves that replace the retired Goodreads feeds and StoryGraph pages.

Hardcover status shelves (want to read, reading, read) come from the signed-in
Hardcover account. Open Library reading logs come from a public username.
Observations only ever add books; a missing book never implies a removal.
"""

import re

from app.adapters.catalog_providers import contributors, identifier
from app.adapters.catalog_types import cover_url
from app.adapters.contracts import AdapterError, FailureKind

HARDCOVER_SHELVES = {
    "1": "Want to Read",
    "2": "Currently Reading",
    "3": "Read",
    "4": "Paused",
    "5": "Did Not Finish",
}
OPENLIBRARY_SHELVES = {
    "want-to-read": "Want to read",
    "currently-reading": "Currently reading",
    "already-read": "Already read",
}
PAGE_SIZE = 100
MAX_BOOKS = 5000
USERNAME = re.compile(r"[A-Za-z0-9_.-]{1,60}")

SHELF_COUNTS = (
    "query ShelfCounts { me { id "
    + " ".join(
        f"s{key}: user_books_aggregate(where: {{status_id: {{_eq: {key}}}}}) "
        "{ aggregate { count } }"
        for key in HARDCOVER_SHELVES
    )
    + " } }"
)
SHELF_PAGE = """query ShelfPage($status: Int!, $after: Int!) { me { id
 user_books(where: {status_id: {_eq: $status}, id: {_gt: $after}},
  order_by: {id: asc}, limit: 100) {
  id book_id book { id title cached_contributors cached_image }
 }
} }"""


def invalid():
    return AdapterError(
        FailureKind.PARSER,
        "The shelf came back in an unexpected shape; books already listed are kept",
    )


def hardcover_status(value):
    if value not in HARDCOVER_SHELVES:
        raise AdapterError(FailureKind.PARSER, "Unknown Hardcover shelf")
    return value


async def hardcover_choices(query):
    data = await query(SHELF_COUNTS, {})
    try:
        me = data["me"]
        if not isinstance(me, list) or len(me) != 1:
            raise invalid()
        choices = []
        for key, name in HARDCOVER_SHELVES.items():
            count = me[0][f"s{key}"]["aggregate"]["count"]
            if type(count) is not int or count < 0:
                raise invalid()
            choices.append({"external_id": key, "name": name, "count": count})
        return choices
    except (KeyError, TypeError, AttributeError):
        raise invalid() from None


async def hardcover_page(query, status, cursor):
    """Return (records, next_cursor); an empty page ends the shelf."""
    hardcover_status(status)
    data = await query(SHELF_PAGE, {"status": int(status), "after": cursor})
    try:
        me = data["me"]
        if not isinstance(me, list) or len(me) != 1:
            raise invalid()
        rows = me[0]["user_books"]
        if not isinstance(rows, list) or len(rows) > PAGE_SIZE:
            raise invalid()
        records = []
        for row in rows:
            key = row["id"]
            if type(key) is not int or key <= cursor:
                raise invalid()
            cursor = key
            book = row["book"]
            title = book["title"]
            if not isinstance(title, str) or not title.strip():
                continue
            records.append(
                {
                    "external_id": identifier("hardcover", str(book["id"])),
                    "title": title.strip()[:600],
                    "authors": contributors(book["cached_contributors"], "Author")[:100],
                    "isbn": None,
                    "isbn13": None,
                    "cover_url": cover_url((book.get("cached_image") or {}).get("url")),
                }
            )
        return records, cursor
    except (KeyError, TypeError, AttributeError):
        raise invalid() from None


def openlibrary_username(text):
    """Accept a bare username or any openlibrary.org/people/<name> link."""
    value = (text or "").strip()
    match = re.search(r"openlibrary\.org/people/([^/?#\s]+)", value, re.I)
    name = match.group(1) if match else value.lstrip("@")
    if not USERNAME.fullmatch(name):
        raise AdapterError(FailureKind.PARSER, "Enter your Open Library username")
    return name


def openlibrary_shelf(value):
    if value not in OPENLIBRARY_SHELVES:
        raise AdapterError(FailureKind.PARSER, "Unknown Open Library shelf")
    return value


async def openlibrary_page(request, username, shelf, page):
    """Return (records, total) for one page of a public Open Library reading log."""
    openlibrary_shelf(shelf)
    try:
        data = await request(
            "GET",
            f"people/{username}/books/{shelf}.json",
            params={"page": page, "limit": PAGE_SIZE},
        )
    except AdapterError as error:
        if error.kind in {FailureKind.NOT_FOUND, FailureKind.PERMISSION, FailureKind.ROUTE}:
            raise AdapterError(
                FailureKind.NOT_FOUND,
                "Open Library could not find a public reading log for this username. "
                "Check the spelling and that your reading log is public.",
            ) from None
        raise
    try:
        rows = data["reading_log_entries"]
        total = data.get("numFound", data.get("total", 0))
        if not isinstance(rows, list) or type(total) is not int:
            raise invalid()
        records = []
        for row in rows:
            work = row["work"]
            key = str(work.get("key") or "").rsplit("/", 1)[-1]
            title = work.get("title")
            if not re.fullmatch(r"OL\d{1,15}W", key) or not isinstance(title, str):
                continue
            authors = work.get("author_names") or []
            cover = work.get("cover_id")
            records.append(
                {
                    "external_id": key,
                    "title": title.strip()[:600],
                    "authors": [a for a in authors if isinstance(a, str)][:100],
                    "isbn": None,
                    "isbn13": None,
                    "cover_url": cover_url(f"https://covers.openlibrary.org/b/id/{cover}-L.jpg")
                    if type(cover) is int
                    else None,
                }
            )
        return records, total
    except (KeyError, TypeError, AttributeError):
        raise invalid() from None


async def openlibrary_choices(request, username):
    choices = []
    for shelf, name in OPENLIBRARY_SHELVES.items():
        _, total = await openlibrary_page(request, username, shelf, 1)
        choices.append({"external_id": f"{username}/{shelf}", "name": name, "count": total})
    return choices
