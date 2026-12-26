"""A release that names the whole title and an author downloads without a manual pick."""

from datetime import UTC, datetime

import pytest

from app.adapters.prowlarr import ProwlarrRelease
from app.domain.automatic_eligibility import eligibility
from app.domain.release_profiles import ReleasePreferences

BOOKS = {
    "eye": {
        "title": "The Eye of Heaven",
        "authors": ["Clive Cussler", "Russell Blake"],
        "series": [{"name": "Fargo Adventures", "position": "6"}],
    },
    "shock": {
        "title": "Shock Wave",
        "authors": ["Clive Cussler"],
        "series": [{"name": "Dirk Pitt", "position": "13"}],
    },
    "hp": {
        "title": "Harry Potter and the Philosopher's Stone",
        "authors": ["J.K. Rowling"],
        "series": [{"name": "Harry Potter", "position": "1"}],
    },
    "sap": {
        "title": "Sapiens: A Brief History of Humankind",
        "authors": ["Yuval Noah Harari"],
        "series": [],
    },
    "got": {"title": "A Game of Thrones", "authors": ["George R. R. Martin"], "series": []},
    "dune": {
        "title": "Dune",
        "authors": ["Frank Herbert"],
        "series": [{"name": "Dune", "position": "1"}],
    },
    "mist": {"title": "Mistborn", "authors": ["Brandon Sanderson"], "series": []},
    "it": {"title": "It", "authors": ["Stephen King"], "series": []},
}
NAMES = [
    ("eye", True, "Clive Cussler & Russell Blake - Fargo 06 - The Eye of Heaven"),
    ("eye", True, "Clive Cussler - Sam and Remi Fargo 6 - The Eye of Heaven (epub)"),
    ("eye", True, "The Eye of Heaven - Clive Cussler - Scott Brick - 2014 [64kbps M4B]"),
    ("eye", True, "The Eye of Heaven by Clive Cussler read by Scott Brick"),
    ("eye", True, "The Eye of Heaven by Clive Cussler and Russell Blake EPUB"),
    ("eye", True, "Eye of Heaven - Clive Cussler"),
    ("eye", True, "Clive.Cussler-The.Eye.of.Heaven.2014.RETAIL.EPUB-GROUP"),
    ("eye", True, "Clive_Cussler_-_The_Eye_of_Heaven_(2014)"),
    ("eye", True, "Cussler, Clive - The Eye of Heaven (v5.0)"),
    ("eye", True, "The Eye of Heaven: A Fargo Adventure - Clive Cussler"),
    ("eye", True, "The Eye of Heaven, Clive Cussler, Russell Blake [ENG / M4B MP3]"),
    ("eye", True, "The Eye of Heaven - Clive Cussler | Unabridged Audiobook | MP3 | 9 hrs"),
    ("eye", True, "Clive Cussler - [Fargo Adventure 06] - The Eye of Heaven (retail) (epub)"),
    ("shock", True, "Clive Cussler - Dirk Pitt 13 - Shock Wave"),
    ("shock", True, "Shock Wave (Dirk Pitt #13) - Clive Cussler - Michael Prichard"),
    ("shock", True, "Clive Cussler - [Dirk Pitt 13] - Shock Wave (v4.0) (epub)"),
    ("shock", True, "Dirk Pitt 13-Shock Wave by Clive Cussler"),
    ("shock", True, "Shock Wave Clive Cussler Audiobook"),
    ("shock", True, "Clive Cussler Shock Wave narrated by Michael Prichard 64kbps"),
    ("shock", True, "Shockwave - Clive Cussler"),
    ("hp", True, "JK Rowling - Harry Potter and the Philosophers Stone"),
    ("hp", True, "Harry Potter and the Philosopher’s Stone - J. K. Rowling - Stephen Fry"),
    ("hp", True, "J K Rowling - Harry Potter 01 - Harry Potter and the Philosopher's Stone (epub)"),
    ("sap", True, "Sapiens - Yuval Noah Harari"),
    ("sap", True, "Yuval Noah Harari - Sapiens- A Brief History of Humankind (Unabridged) M4B"),
    ("got", True, "George RR Martin - A Song of Ice and Fire 01 - A Game of Thrones"),
    ("got", True, "A Game of Thrones - George R.R. Martin - Roy Dotrice"),
    ("dune", True, "Frank Herbert - Dune"),
    ("dune", True, "Dune - Frank Herbert - Full narration - Scott Brick"),
    ("it", True, "It - Stephen King - Steven Weber"),
    ("eye", False, "The Eye of Heaven and The Mayan Secrets - Clive Cussler [MP3]"),
    ("eye", False, "The Eye of Heaven - The Mayan Secrets - Clive Cussler"),
    ("eye", False, "The Eye of Heaven - Somebody Else"),
    ("eye", False, "Fargo Adventures 5 - The Eye of Heaven sample - Clive Cussler"),
    ("eye", False, "Summary of The Eye of Heaven by Clive Cussler"),
    ("eye", False, "Clive Cussler Collection - The Eye of Heaven, The Mayan Secrets, Spartan Gold"),
    ("shock", False, "Clive Cussler - Shock Wave Rising"),
    ("shock", False, "Clive Cussler - Dirk Pitt 12-13 - Inca Gold, Shock Wave"),
    ("dune", False, "Dune Messiah - Frank Herbert"),
    ("dune", False, "Dune - Children of Dune - Frank Herbert"),
    ("dune", False, "Frank Herbert - Dune 2 - Dune Messiah"),
    ("dune", False, "Frank Herbert - Dune 02"),
    ("dune", False, "Dune Messiah (Dune) - Frank Herbert"),
    ("dune", False, "Dune Messiah [Dune] by Frank Herbert"),
    ("mist", False, "Mistborn - The Well of Ascension - Brandon Sanderson"),
    ("mist", False, "The Well of Ascension - Mistborn - Brandon Sanderson"),
    ("it", False, "Stephen King - It Grows on You"),
    ("it", False, "If It Bleeds - Stephen King"),
]


@pytest.mark.parametrize(("book", "accepted", "name"), NAMES)
def test_release_name(book, accepted, name):
    release = ProwlarrRelease(
        source_id="x",
        title=name,
        raw_title=name,
        medium="audio",
        formats=["mp3"],
        seeders=3,
        protocol="torrent",
        indexer_name="Fixture",
        categories=[3030],
        observed_at=datetime.now(UTC),
        acquisition_supported=True,
    )
    rule = {"medium": "audio", "language": None, "abridged": None, "required_narrators": []}
    reasons = eligibility(release, BOOKS[book], rule, ReleasePreferences())
    assert (not reasons) is accepted, reasons
