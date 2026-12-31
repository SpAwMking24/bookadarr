from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.importing.linked_download import agrees_with_request
from app.importing.match_evidence import MatchEvidence


@pytest.mark.parametrize("medium,extension", [("ebook", "epub"), ("audio", "m4b")])
@pytest.mark.parametrize(
    "case",
    [
        "tag",
        "filename",
        "wrong-format",
        "other-author",
        "other-language",
        "other-book",
        "edition",
        "partial-title",
        "ambiguous",
        "failed-inspection",
        "conflicting-tag",
        "no-file-title",
    ],
)
async def test_exact_download_without_credit(monkeypatch, medium, extension, case):
    from app.importing import linked_download

    work = SimpleNamespace(
        id=uuid4(), title="The Spy", authors=["Test Writer"], language="en", metadata_fields={}
    )
    selection = SimpleNamespace(
        owner_id=uuid4(),
        frozen={
            "origin_work_id": str(work.id),
            "requirements": {
                "medium": "other" if case == "wrong-format" else medium,
                "version_id": "specific" if case == "edition" else None,
            },
            "release": {"medium": medium, "title": "The Spy", "authors": []},
        },
    )
    stem = "The Spy" if case in {"filename", "conflicting-tag"} else "unspecified"
    group = SimpleNamespace(
        medium=medium, key="group", files=[SimpleNamespace(path=f"{stem}.{extension}")]
    )
    facts = MatchEvidence(
        titles=[]
        if case in {"filename", "no-file-title"}
        else [
            "the spy study guide"
            if case == "partial-title"
            else "another book"
            if case in {"other-book", "conflicting-tag"}
            else "the spy"
        ],
        authors=[["another writer"]] if case == "other-author" else [],
        languages=["fr"] if case == "other-language" else [],
        issues=["Some files have not passed content inspection"]
        if case == "failed-inspection"
        else [],
    )
    candidates = (
        [SimpleNamespace(work_id=uuid4(), identifier_match=False)] if case == "ambiguous" else []
    )
    monkeypatch.setattr(linked_download, "identity", AsyncMock(return_value={"series": []}))
    monkeypatch.setattr(linked_download, "canonical_work", AsyncMock(return_value=work))
    monkeypatch.setattr(linked_download, "group_evidence", lambda *args: facts)
    version = SimpleNamespace(id=uuid4())
    attach = AsyncMock(return_value=(version, True))
    monkeypatch.setattr(linked_download, "attach_file_edition", attach)
    found = await linked_download.linked_version(
        None,
        None,
        selection,
        SimpleNamespace(id=uuid4(), snapshot={}),
        group,
        "revision",
        match=SimpleNamespace(candidates=candidates),
    )
    assert found is (version if case in {"tag", "filename"} else None)


@pytest.mark.parametrize("case", ["valid", "wrong", "guide", "language", "author", "exact"])
async def test_missing_ebook_edition_from_credited_release_and_file(monkeypatch, case):
    from app.importing import linked_download

    work = SimpleNamespace(
        id=uuid4(),
        title="The Mediterranean Caper",
        authors=["Clive Cussler"],
        language="en",
        metadata_fields={},
    )
    selection = SimpleNamespace(
        owner_id=uuid4(),
        frozen={
            "origin_work_id": str(work.id),
            "requirements": {"medium": "ebook", "version_id": "fixed" if case == "exact" else None},
            "release": {
                "medium": "ebook",
                "title": "Clive Cussler - The Mediterranean Caper [EPUB]",
                "authors": [],
                "source": "mam",
            },
        },
    )
    path = {"wrong": "Another Book.epub", "guide": "The Mediterranean Caper Study Guide.epub"}.get(
        case, "The Mediterranean Caper.epub"
    )
    facts = MatchEvidence(
        languages=["fr" if case == "language" else "en"],
        authors=[["other author"]] if case == "author" else [],
    )
    monkeypatch.setattr(linked_download, "identity", AsyncMock(return_value={"series": []}))
    monkeypatch.setattr(linked_download, "canonical_work", AsyncMock(return_value=work))
    monkeypatch.setattr(linked_download, "group_evidence", lambda *args: facts)
    version = SimpleNamespace(id=uuid4())
    attach = AsyncMock(return_value=(version, True))
    monkeypatch.setattr(linked_download, "attach_file_edition", attach)
    found = await linked_download.linked_version(
        AsyncMock(),
        None,
        selection,
        SimpleNamespace(id=uuid4(), snapshot={}),
        SimpleNamespace(medium="ebook", key="ebook", files=[SimpleNamespace(path=path)]),
        "revision",
        match=SimpleNamespace(candidates=[]),
    )
    assert found is (version if case == "valid" else None)
    assert attach.await_count == int(case == "valid")


@pytest.mark.parametrize(
    "case",
    [
        "merged",
        "unmerged",
        "partial",
        "other",
        "edition",
        "requested",
        "listed",
        "unknown",
        "issues",
    ],
)
async def test_merged_ebook_language(monkeypatch, case):
    from app.importing import linked_download

    work = SimpleNamespace(
        id=uuid4(),
        title="Sea of Greed",
        authors=["Graham Brown", "Clive Cussler"],
        language="eee",
        metadata_fields={},
    )
    facts = MatchEvidence(
        titles=["nighthawk" if case == "other" else "sea of greed"],
        authors=[["clive cussler"] if case == "partial" else ["clive cussler", "graham brown"]],
        languages=["und" if case == "unknown" else "en"],
        issues=["identifier conflict"] if case == "issues" else [],
    )
    selection = SimpleNamespace(
        owner_id=uuid4(),
        frozen={
            "origin_work_id": str(work.id if case == "unmerged" else uuid4()),
            "requirements": {
                "medium": "ebook",
                "language": "fr" if case == "requested" else None,
                "version_id": str(uuid4()) if case == "edition" else None,
            },
            "release": {
                "title": work.title,
                "authors": work.authors,
                "language": "fr" if case == "listed" else None,
            },
        },
    )
    monkeypatch.setattr(linked_download, "group_evidence", lambda *args: facts)
    monkeypatch.setattr(linked_download, "identity", AsyncMock(return_value={"series": []}))
    result = await linked_download.file_match(
        None, work, selection, SimpleNamespace(snapshot={}), SimpleNamespace(medium="ebook")
    )
    assert result.agrees is (case == "merged")
    assert work.language == "eee"


@pytest.mark.parametrize(
    "change",
    [None, "missing-title", "missing-author", "wrong-author", "wrong-title", "invalid", "rejected"],
)
def test_multiple_isbns_need_independent_book_identity(change):
    from app.importing.linked_download import MULTIPLE_IDENTIFIERS

    work = SimpleNamespace(
        title="First Harbor",
        authors=["Alex Morgan"],
        language="en",
        metadata_fields={"identity_rejected": change == "rejected"},
    )
    facts = MatchEvidence(
        titles=[]
        if change == "missing-title"
        else ["other book" if change == "wrong-title" else "first harbor"],
        authors=[]
        if change == "missing-author"
        else [["other author" if change == "wrong-author" else "alex morgan"]],
        identifiers=[
            {"namespace": "isbn", "value": "9781234567897"},
            {"namespace": "isbn", "value": "9780306406157"},
        ],
        issues=[MULTIPLE_IDENTIFIERS]
        + (["An embedded edition identifier is invalid"] if change == "invalid" else []),
    )
    assert agrees_with_request(work, {"title": work.title, "authors": work.authors}, facts) is (
        change is None
    )


@pytest.mark.parametrize(
    "case", ["same-book", "other-book", "pending", "specific-edition", "ambiguous"]
)
async def test_multiple_isbns_do_not_override_catalog_conflicts(monkeypatch, case):
    from app.importing import linked_download

    work = SimpleNamespace(
        id=uuid4(), title="First Harbor", authors=["Alex Morgan"], language="en", metadata_fields={}
    )
    facts = MatchEvidence(
        titles=["first harbor"],
        authors=[["alex morgan"]],
        issues=[linked_download.MULTIPLE_IDENTIFIERS],
    )
    candidate = SimpleNamespace(
        identifier_match=True,
        work_id=uuid4() if case == "other-book" else work.id,
        conflicts=["Resolve this catalog version's pending metadata conflict"]
        if case == "pending"
        else [linked_download.UNSUPPORTED_IDENTIFIERS],
    )
    selection = SimpleNamespace(
        owner_id=uuid4(),
        frozen={
            "origin_work_id": str(work.id),
            "requirements": {
                "medium": "ebook",
                "version_id": str(uuid4()) if case == "specific-edition" else None,
            },
            "release": {"title": work.title, "authors": work.authors},
        },
    )
    version = SimpleNamespace(id=uuid4())
    attach = AsyncMock(return_value=(version, True))
    monkeypatch.setattr(linked_download, "canonical_work", AsyncMock(return_value=work))
    monkeypatch.setattr(linked_download, "identity", AsyncMock(return_value={"series": []}))
    monkeypatch.setattr(linked_download, "group_evidence", lambda *args: facts)
    monkeypatch.setattr(linked_download, "attach_file_edition", attach)
    result = await linked_download.linked_version(
        AsyncMock(),
        None,
        selection,
        SimpleNamespace(id=uuid4(), snapshot={}),
        SimpleNamespace(key="book", medium="ebook"),
        "revision",
        match=SimpleNamespace(
            candidates=[candidate, candidate] if case == "ambiguous" else [candidate]
        ),
    )
    accepted = case in {"same-book", "ambiguous"}
    assert result is (version if accepted else None)
    assert attach.await_count == int(accepted)


def test_proxied_author_title_names_identify_untagged_completed_audio():
    work = SimpleNamespace(
        title="The Anxious Generation: A Descriptive Subtitle",
        authors=["Jonathan Haidt"],
        language="en",
        metadata_fields={},
    )
    release = {
        "source": "prowlarr",
        "title": "Jonathan.Haidt-The.Anxious.Generation",
        "authors": [],
    }
    assert agrees_with_request(work, release, MatchEvidence())
    assert not agrees_with_request(work, release, MatchEvidence(titles=["Other Book"]))
    assert not agrees_with_request(work, release, MatchEvidence(authors=[["other writer"]]))
    assert not agrees_with_request(
        work, {**release, "title": "Someone.Else-The.Anxious.Generation"}, MatchEvidence()
    )
    assert not agrees_with_request(
        work,
        {**release, "title": "Modern Childhood 2 - Jonathan Haidt"},
        MatchEvidence(),
        series=[{"name": "Modern Childhood", "position": "2"}],
    )


@pytest.mark.parametrize(
    "facts",
    [
        MatchEvidence(),
        MatchEvidence(titles=["project hail mary"], authors=[["andy weir"]]),
        MatchEvidence(identifiers=[{"namespace": "asin", "value": "B012345678"}]),
    ],
)
def test_linked_book_does_not_need_embedded_edition_identifier(facts):
    work = SimpleNamespace(
        title="Project Hail Mary", authors=["Andy Weir"], language="en", metadata_fields={}
    )
    assert agrees_with_request(work, {"title": work.title, "authors": work.authors}, facts)


@pytest.mark.parametrize(
    "facts",
    [
        MatchEvidence(titles=["another book"]),
        MatchEvidence(authors=[["another author"]]),
        MatchEvidence(languages=["fr"]),
        MatchEvidence(issues=["Files disagree about narrator"]),
    ],
)
def test_linked_book_preserves_conflicting_file_metadata(facts):
    work = SimpleNamespace(
        title="Project Hail Mary", authors=["Andy Weir"], language="en", metadata_fields={}
    )
    assert not agrees_with_request(work, {"title": work.title, "authors": work.authors}, facts)


@pytest.mark.parametrize(
    ("catalog_title", "release_title", "file_title", "expected"),
    [
        ("Atmosphere: A Love Story", "Atmosphere", "Atmosphere: A Love Story", True),
        ("Atmosphere: A Love Story", "Atmosphere", "Atmosphere", True),
        ("Atmosphere: A Love Story", "Atmosphere", "Atmosphere: Another Story", False),
        ("Atmosphere: A Love Story", "Atmosphere: Another Story", "Atmosphere", False),
        ("Atmosphere: A Love Story", "Atmosphere", "Atmosphere (1 of 2)", False),
        ("Atmosphere: Volume Two", "Atmosphere", "Atmosphere", False),
        ("Atmosphere: A Love Story", "Atmosphere", "Atmosphere: A Study Guide", False),
    ],
)
def test_linked_download_accepts_omitted_subtitle_but_not_conflicting_content(
    catalog_title, release_title, file_title, expected
):
    work = SimpleNamespace(
        title=catalog_title, authors=["Taylor Jenkins Reid"], language="en", metadata_fields={}
    )
    facts = MatchEvidence(titles=[file_title], authors=[["taylor jenkins reid"]])
    assert (
        agrees_with_request(work, {"title": release_title, "authors": work.authors}, facts)
        is expected
    )


def test_audiobookbay_credit_and_leading_file_title_can_link_the_download():
    work = SimpleNamespace(title="Lantern", authors=["Writer"], language="en", metadata_fields={})
    facts = MatchEvidence(
        titles=["Lantern: North Sea, Book 5"],
        authors=[["reader", "writer"]],
    )
    assert agrees_with_request(
        work,
        {"source": "audiobookbay", "title": "North Sea 5 - Writer, Reader", "authors": []},
        facts,
        series=[{"name": "North Sea", "position": "5"}],
    )
    assert agrees_with_request(
        work,
        {"source": "audiobookbay", "title": "Lantern - Writer, Reader", "authors": ["Writer"]},
        MatchEvidence(titles=["Lantern"], authors=[["writer"]]),
    )
    assert not agrees_with_request(
        work,
        {"title": "North Sea 5 - Writer, Reader", "authors": []},
        MatchEvidence(titles=["Other Book: North Sea, Book 5"], authors=[["reader", "writer"]]),
    )


@pytest.mark.parametrize(
    ("release_title", "file_title"),
    [
        ("Lantern - Writer, Reader", "Lantern: A Study Guide"),
        ("Lantern - Writer, Reader", "Lantern: Another Story"),
        ("Another Book - Writer, Reader", "Lantern"),
        ("North Sea 4 - Writer, Reader", "Lantern: North Sea, Book 5"),
    ],
)
def test_abb_link_keeps_conflicting_content_held(release_title, file_title):
    work = SimpleNamespace(title="Lantern", authors=["Writer"], language="en", metadata_fields={})
    assert not agrees_with_request(
        work,
        {"source": "audiobookbay", "title": release_title, "authors": []},
        MatchEvidence(titles=[file_title], authors=[["writer"]]),
        series=[{"name": "North Sea", "position": "5"}],
    )


@pytest.mark.parametrize(
    ("file_title", "file_authors", "expected"),
    [
        ("Lantern: A Light: North Sea, Book 5", ["co writer", "writer"], True),
        ("Lantern: A Light (The North Sea Trilogy)", ["writer"], True),
        ("Lantern: A Light: North Sea, Book 5.5", ["writer"], False),
        ("Lantern: A Light: Other Coast, Book 5", ["writer"], False),
        ("Lantern: A Different Light", ["writer"], False),
        ("Lantern: A Light: A Study Guide", ["writer"], False),
        ("Lantern: A Light", ["other writer"], False),
    ],
)
def test_abb_link_requires_known_annotation_after_the_full_title(
    file_title, file_authors, expected
):
    work = SimpleNamespace(
        title="Lantern: A Light", authors=["Writer"], language="en", metadata_fields={}
    )
    assert (
        agrees_with_request(
            work,
            {"source": "audiobookbay", "title": "North Sea 5 - Writer, Reader", "authors": []},
            MatchEvidence(titles=[file_title], authors=[file_authors]),
            series=[{"name": "North Sea", "position": "5"}],
        )
        is expected
    )


@pytest.mark.parametrize(
    "facts",
    [MatchEvidence(), MatchEvidence(titles=["Lantern"]), MatchEvidence(authors=[["writer"]])],
)
def test_new_credit_forms_need_independent_title_and_author_tags(facts):
    work = SimpleNamespace(title="Lantern", authors=["Writer"], language="en", metadata_fields={})
    assert not agrees_with_request(
        work,
        {"source": "audiobookbay", "title": "Lantern - Writer, Reader", "authors": ["Writer"]},
        facts,
    )


@pytest.mark.parametrize(
    "case",
    [
        "corroborated",
        "missing-title",
        "missing-author",
        "wrong-author",
        "wrong-title",
        "wrong-language",
        "extra-file",
        "overlap",
        "rejected-identity",
        "conflicting-isbn",
    ],
)
async def test_reviewed_collection_mapping_requires_independent_file_identity(monkeypatch, case):
    from app.importing import linked_download

    work = SimpleNamespace(
        id=uuid4(),
        title="Angels & Demons",
        authors=["Dan Brown"],
        language="en",
        metadata_fields={"identity_rejected": case == "rejected-identity"},
    )
    facts = MatchEvidence(
        titles=[]
        if case == "missing-title"
        else ["Inferno" if case == "wrong-title" else "Angels and Demons"],
        authors=[]
        if case == "missing-author"
        else [["other writer" if case == "wrong-author" else "dan brown"]],
        languages=["fr" if case == "wrong-language" else "en"],
    )
    member = SimpleNamespace(
        frozen={
            "collection_review": {"paths": ["pack/book.epub"]},
            "descriptor": {"name": "pack"},
            "origin_work_id": str(work.id),
            "requirements": {"medium": "ebook"},
            "release": {"title": "Dan Brown collection", "authors": ["Dan Brown"]},
        }
    )
    group = SimpleNamespace(
        key="one",
        medium="ebook",
        files=[
            SimpleNamespace(path=p)
            for p in (["book.epub", "extra.epub"] if case == "extra-file" else ["book.epub"])
        ],
    )
    match = SimpleNamespace(
        candidates=[
            SimpleNamespace(
                identifier_match=True,
                work_id=uuid4(),
                conflicts=[],
            )
        ]
        if case == "conflicting-isbn"
        else []
    )
    version = SimpleNamespace(id=uuid4(), work_id=work.id)
    attach = AsyncMock(return_value=(version, None))
    monkeypatch.setattr(linked_download, "canonical_work", AsyncMock(return_value=work))
    monkeypatch.setattr(linked_download, "group_evidence", lambda *args: facts)
    monkeypatch.setattr(linked_download, "attach_file_edition", attach)
    result = await linked_download.linked_collection_version(
        AsyncMock(),
        None,
        [member, member] if case == "overlap" else [member],
        SimpleNamespace(id=uuid4(), snapshot={}),
        group,
        "revision",
        match,
    )
    assert result is (version if case == "corroborated" else None)
    assert attach.await_count == (1 if case == "corroborated" else 0)


@pytest.mark.parametrize(
    ("file_title", "position", "expected"),
    [
        ("The Empyrean T3: Onyx Storm", "3", True),
        ("The Empyrean T2: Onyx Storm", "3", False),
        ("The Stormlight Archive T3: Onyx Storm", "3", False),
        ("The Empyrean T3: Fourth Wing", "3", False),
    ],
)
def test_linked_download_accepts_catalogued_t_series_prefix(file_title, position, expected):
    from app.importing.linked_download import request_file_conflicts

    work = SimpleNamespace(
        title="Onyx Storm",
        authors=["Rebecca Yarros"],
        language="en",
        metadata_fields={},
    )
    release = {"title": "Onyx Storm", "authors": ["Rebecca Yarros"]}
    facts = MatchEvidence(
        titles=[file_title],
        authors=[["rebecca yarros"]],
    )
    series = [{"name": "The Empyrean", "position": position}]

    assert agrees_with_request(work, release, facts, series=series) is expected
    conflicts = request_file_conflicts(work, release, facts, series=series)
    assert ("The files name a different book" not in conflicts) is expected


@pytest.mark.parametrize(
    ("file_authors", "expected"),
    [
        (["clive cussler"], True),
        (["clive cussler", "russell blake"], True),
        (["other author"], False),
        (["clive cussler", "other author"], False),
    ],
)
def test_linked_download_accepts_incomplete_catalogue_authors_without_unrelated_authors(
    file_authors, expected
):
    from app.importing.linked_download import request_file_conflicts

    work = SimpleNamespace(
        title="The Eye of Heaven",
        authors=["Clive Cussler", "Russell Blake"],
        language="en",
        metadata_fields={},
    )
    release = {"title": work.title, "authors": work.authors}
    facts = MatchEvidence(
        titles=["the eye of heaven"],
        authors=[file_authors],
    )

    assert agrees_with_request(work, release, facts) is expected

    conflicts = request_file_conflicts(work, release, facts)
    assert ("The files name a different author" not in conflicts) is expected


def test_linked_download_accepts_coauthor_subset_and_matching_filename():
    work = SimpleNamespace(
        title="The Silent Sea",
        authors=["Clive Cussler", "Jack du Brul"],
        language="en",
        metadata_fields={},
    )
    # Release lists only the lead co-author, matching filename confirms book & author.
    assert agrees_with_request(
        work,
        {"title": "The Silent Sea - Clive Cussler", "authors": ["Clive Cussler"]},
        MatchEvidence(),
        file_paths=["The Silent Sea - Clive Cussler.epub"],
    )
    # Untagged release with no authors but matching filename.
    assert agrees_with_request(
        work,
        {"title": "The Silent Sea - Clive Cussler", "authors": []},
        MatchEvidence(),
        file_paths=["The Silent Sea - Clive Cussler.epub"],
    )
    # Wrong title in filename still rejected.
    assert not agrees_with_request(
        work,
        {"title": "Other Book - Clive Cussler", "authors": ["Clive Cussler"]},
        MatchEvidence(),
        file_paths=["Other Book - Clive Cussler.epub"],
    )


@pytest.mark.parametrize("source", ["prowlarr", "audiobookbay"])
def test_untagged_files_import_when_the_release_name_has_title_and_author(source):
    work = SimpleNamespace(
        title="The Eye of Heaven",
        authors=["Clive Cussler", "Russell Blake"],
        language="en",
        metadata_fields={},
    )
    title = "The Eye of Heaven (Fargo Adventure) - Clive Cussler, Russell Blake [MP3] [32 Kbps]"
    release = {"source": source, "title": title, "raw_title": title, "authors": []}
    series = [{"name": "Fargo Adventures", "position": "6"}]
    paths = ["Eye/01.mp3"]
    assert agrees_with_request(work, release, MatchEvidence(), series=series, file_paths=paths)
    wrong = MatchEvidence(titles=["The Mayan Secrets"], authors=[["clive cussler"]])
    assert not agrees_with_request(work, release, wrong, series=series, file_paths=paths)
