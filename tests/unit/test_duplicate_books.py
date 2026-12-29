from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.domain.duplicate_books import Book, clean_title, pairs

CC = ["Clive Cussler"]


def book(title, authors, *, held=True, providers=(), manual=False, **values):
    fields = {
        "language": None,
        "metadata_fields": {},
        "catalog_public": False,
        "provisional": True,
        "cover_url": None,
        "created_at": datetime.now(UTC),
        **values,
    }
    work = SimpleNamespace(id=uuid4(), title=title, authors=authors, **fields)
    return Book(work, held=held, providers=providers, manual=manual)


@pytest.mark.parametrize(
    ("left", "right", "merged"),
    [
        # From the owner's library.
        (("Black Wind", [*CC, "Dirk Cussler"]), ("Black Wind (2004)", CC), True),
        (("Iceberg", CC), ("Iceberg (1975)", CC), True),
        (("Mirage", [*CC, "Jack Du Brul"]), ("Mirage (2013)", CC), True),
        (("Devil's Gate", CC), ("Devil’s Gate", [*CC, "Graham Brown"]), True),
        (
            ("Raven Black (2006)", ["Ann Cleeves"]),
            ("Ann Cleeves - Raven Black (Shetland Island Mysteries)", ["Ann Cleeves"]),
            True,
        ),
        (("The Sea Wolves", CC), ("Clive Cussler's The Sea Wolves (2022)", CC), True),
        (("Girl, Forgotten", ["Slaughter, Karin"]), ("Girl Forgotten", ["Karin Slaughter"]), True),
        (("Dungeon Crawler Carl", ["M D"]), ("Dungeon Crawler Carl: A LitRPG", ["M D"]), True),
        (("The Thursday Murder Club", ["R O"]), ("The Thursday Murdrer Club", ["R O"]), True),
        # Years never keep two copies apart.
        (("Dark Watch (2005)", CC), ("Dark Watch (2012)", CC), True),
        (("Dark Watch [2005] (Unabridged)", CC), ("Dark Watch (Unabridged) (2006)", CC), True),
        (("2005 - Dark Watch", CC), ("Clive Cussler - Dark Watch - 2006", CC), True),
        # Different books.
        (("Horowitz Horror - Stories", ["A H"]), ("Horowitz Horror v. 2 - Nasty", ["A H"]), False),
        (("Celtic Empire (2019)", CC), ("Clive Cussler and Dirk Pitt Revealed (1998)", CC), False),
        (("Magpie Murders", ["A H"]), ("Moonflower Murders", ["A H"]), False),
        (("Mirage", CC), ("Mirage", ["Somebody Else"]), False),
        (("Mirage", CC), ("Mirage", []), False),
        (("Blade 2049", ["Ed"]), ("Blade 2019", ["Ed"]), False),
        (("Carl", ["M D"]), ("Carl (Carl series, Book 2)", ["M D"]), False),
        (("The Housemaid", ["F M"]), ("The Housemaid's Secret", ["F M"]), False),
        (("The Final Stories 1", ["A H"]), ("The Final Stories 2", ["A H"]), False),
        (("Mirage", CC), ("Mirage: Study Guide", CC), False),
    ],
)
def test_close_title_and_author_matches(left, right, merged):
    assert bool(pairs([book(*left), book(*right)])) is merged
    assert bool(pairs([book(*right), book(*left)])) is merged


def test_guards_and_choice_of_record():
    plain, dated = book("Iceberg", CC), book("Iceberg (1975)", CC)
    assert pairs([dated, plain]) == [(dated, plain)]
    public = book("Iceberg", CC, held=False, catalog_public=True)
    assert pairs([dated, public]) == [(dated, public)]
    # Neither is in the library.
    assert not pairs([book("Iceberg", CC, held=False), public])
    # An undone merge stays undone, and translations stay apart.
    assert not pairs([plain, book("Iceberg", CC, metadata_fields={"display_separate": True})])
    assert not pairs([book("Iceberg", CC, language="en"), book("Iceberg", CC, language="fr")])
    # Different catalogue entries need two owned copies and no manual choice.
    first = book("Iceberg", CC, providers=["1"])
    assert pairs([first, book("Iceberg (1975)", CC, providers=["2"])])
    assert not pairs([first, book("Iceberg", CC, providers=["2"], manual=True)])
    assert not pairs([first, book("Iceberg", CC, providers=["2"], held=False)])


def test_unknown_language_or_ambiguous_short_title_does_not_bridge_books():
    works = [book("Ice", CC, language=code) for code in ("en", None, "fr")]
    assert len(pairs(works)) == 1
    titles = ["Ice", "Ice: One Story", "Ice: Another Tale"]
    assert not pairs([book(title, CC) for title in titles])


def test_series_name_in_front_of_another_book_is_not_a_subtitle():
    first, second = book("Dungeon Carl", CC), book("Doomsday Scenario", CC)
    prefixed = book("Dungeon Carl: Doomsday Scenario", CC)
    assert not pairs([first, second, prefixed])


def test_never_merges_into_a_merged_record():
    works = [
        book("Mirage", ["A A", "B B"]),
        book("Mirage (2013)", ["A A"]),
        book("Mirage", ["B B"]),
        book("Mirage", ["A A", "C C"]),
    ]
    found = pairs(works)
    sources = {source.work.id for source, _ in found}
    assert len(sources) == len(found) >= 2
    assert not any(target.work.id in sources for _, target in found)


def private(title, authors, **values):
    return book(title, authors, held=False, catalog_owner_id=uuid4(), **values)


def test_unowned_private_twin_joins_the_owned_book():
    owned = book("Spartan Gold", CC)
    twin = private("Spartan Gold", [*CC, "Grant Blackwood"], cover_url="cover")
    assert [(s.work.id, t.work.id) for s, t in pairs([twin, owned])] == [
        (twin.work.id, owned.work.id)
    ]


def test_private_records_never_merge_without_an_owned_shared_book():
    first, second = private("Spartan Gold", CC), private("Spartan Gold", CC)
    assert pairs([first, second]) == []
    assert pairs([first, book("Spartan Gold", CC, held=False)]) == []
    owned_private = book("Spartan Gold", CC, catalog_owner_id=uuid4())
    assert pairs([owned_private, book("Spartan Gold", CC)]) == []


def test_separated_private_twin_stays_apart():
    twin = private("Spartan Gold", CC, metadata_fields={"display_separate": True})
    assert pairs([book("Spartan Gold", CC), twin]) == []


def test_series_prefix_is_ignored_and_the_plain_title_is_kept():
    numbered = book("Fargo 12 - Wrath of Poseidon", CC)
    plain = book("Wrath of Poseidon (2020)", CC)
    assert [(s.work.id, t.work.id) for s, t in pairs([numbered, plain])] == [
        (numbered.work.id, plain.work.id)
    ]


@pytest.mark.parametrize("title", ["Dune 1 - Part 2", "Catch-22", "Fahrenheit 451", "Area 51"])
def test_numbers_that_are_not_series_prefixes_stay(title):
    assert clean_title(title, CC) == title
