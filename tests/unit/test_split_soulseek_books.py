from datetime import UTC, datetime
from pathlib import PurePosixPath
from types import SimpleNamespace

import pytest

from app.adapters.slskd import file_list_descriptor, group_responses
from app.domain.audio_manifest import sectioned_tracks
from app.domain.automatic_eligibility import eligibility
from app.domain.release_profiles import ReleasePreferences
from app.importing.audio_order import inferred_tracks
from app.importing.automatic import content_reason

PARENT = "Books/Clive Cussler/(Dirk Pitt 13) - Shock Wave"
PARTS = [
    ("1_ Part I - Death From Nowhere", 1, 10),
    ("2_ Part II - Where Dreams Come From", 11, 27),
    ("3_ Part III - Diamonds The Grand Illusion", 28, 45),
    ("4_ Part IV - Catastrophe in Paradise", 46, 57),
]


def shock_wave():
    names = [
        f"{PARENT}/0_ Prologue 1 - Raft of the Gladiator.mp3",
        f"{PARENT}/0_ Prologue 2 - The Legacy.mp3",
    ]
    for part, first, last in PARTS:
        names += [f"{PARENT}/{part}/{part} - Chapter {n:02}.mp3" for n in range(first, last + 1)]
    return names


def search(names, locked=(), title="Shock Wave"):
    def listed(items):
        return [{"filename": name.replace("/", "\\"), "size": 9} for name in items]

    return group_responses(
        [{"username": "peer", "files": listed(names), "lockedFiles": listed(locked)}],
        search_id="s",
        observed_at=datetime.now(UTC),
        title=title,
        authors=["Clive Cussler"],
    )


def test_shock_wave_parts_become_one_ordered_book():
    names = shock_wave()
    [release] = search(names[::-1])
    assert (release.directory, len(release.files), release.title) == (PARENT, 59, "Shock Wave")
    # Remote names stay exact, while every file lands in one folder.
    assert {f.filename for f in release.files} == {n.replace("/", "\\") for n in names}
    descriptor, _ = file_list_descriptor(release)
    assert len({PurePosixPath(f.path).parent for f in descriptor.files}) == 1

    paths = [f"book/{PurePosixPath(name).name}" for name in names]
    # Tags that restart in each part do not override the chapter names.
    files = [{"path": path, "disc": 2, "track": 1} for path in paths]
    assert [f["track"] for f in inferred_tracks(files, title="Shock Wave")] == list(range(1, 60))
    observed = {
        path: {
            "path": path,
            "state": "inspected",
            "extension": "mp3",
            "technical": {"tags": {"track": "1", "disc": "2"}},
        }
        for path in paths
    }
    group = SimpleNamespace(
        medium="audio", title="Shock Wave", files=[SimpleNamespace(path=p) for p in paths]
    )
    assert content_reason(group, observed, {"title": "Shock Wave"}) is None


def test_joined_book_passes_automatic_selection_checks():
    [release] = search(shock_wave())
    work = {"title": "Shock Wave", "authors": ["Clive Cussler"]}
    rule = {"medium": "audio", "language": None, "abridged": None, "version_id": None}
    descriptor, _ = file_list_descriptor(release)
    assert eligibility(release, work, rule, ReleasePreferences(), descriptor=descriptor) == []


def test_missing_locked_or_cut_off_parts_are_not_joined():
    names = shock_wave()
    without_part_two = [name for name in names if "Part II -" not in name]
    without_chapter = [name for name in names if "Chapter 30" not in name]
    assert len(search(without_part_two)) == 4
    assert len(search(without_chapter)) == 5
    assert len(search(names, locked=[f"{PARENT}/5_ Part V - End/5_ Chapter 58.mp3"])) == 5
    filler = [f"Other/{n}.mp3" for n in range(490)]
    assert all(r.directory != PARENT or len(r.files) == 2 for r in search(filler + names))


@pytest.mark.parametrize(
    "names",
    [
        ["Author/Book One/01.mp3", "Author/Book Two/02.mp3"],
        ["Author/Part 1/01.mp3", "Author/Part 2/01.mp3"],
        ["Author/Part 1/A Chapter 01.mp3", "Author/Part 2/B Chapter 01.mp3"],
    ],
)
def test_separate_books_and_clashing_names_stay_apart(names):
    assert len(search(names, title="Book")) == 2


def test_run_on_disc_folders_join_and_an_ebook_beside_them_stays_separate():
    releases = search(["B/Book/CD1/01.mp3", "B/Book/CD2/02.mp3", "B/Book/Book.epub"], title="Book")
    assert sorted((r.medium, len(r.files)) for r in releases) == [("audio", 2), ("ebook", 1)]
    assert len({r.source_id for r in releases}) == 2


def test_section_order_must_match_filename_order():
    assert sectioned_tracks(["Part 1 Chapter 1", "Part 2 Chapter 2", "3 Epilogue"]) == []
    assert sectioned_tracks(["1 Part 1 Chapter 1", "2 Part 2 Chapter 2", "3 Epilogue"]) == [1, 2, 3]
