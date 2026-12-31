from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.importing import linked_download
from app.importing.match_evidence import MatchEvidence


@pytest.mark.parametrize(
    "change",
    [
        "valid",
        "wrong-number",
        "wrong-series",
        "wrong-title",
        "wrong-author",
        "wrong-folder",
        "catalog-conflict",
        "guide",
        "range",
        "language",
        "edition",
    ],
)
async def test_numbered_album_with_missing_catalog_series(monkeypatch, change):
    work = SimpleNamespace(
        id=uuid4(),
        title="Sea of Greed",
        authors=["Graham Brown", "Clive Cussler"],
        language="eee",
        metadata_fields={},
    )
    album = "sea of greed: the numa files series, book 16"
    album = {
        "wrong-number": album.replace("16", "15"),
        "wrong-series": album.replace("numa", "oregon"),
        "wrong-title": album.replace("greed", "gold"),
        "guide": album + " study guide",
        "range": album + "-17",
    }.get(change, album)
    folder = "Clive Cussler - NUMA Files 16 - Sea Of Greed (2018)"
    selection = SimpleNamespace(
        owner_id=uuid4(),
        frozen={
            "origin_work_id": str(work.id),
            "requirements": {
                "medium": "audio",
                "version_id": "specific" if change == "edition" else None,
            },
            "descriptor": {
                "name": folder.replace("16", "17") if change == "wrong-folder" else folder
            },
            "release": {
                "title": "Sea of Greed - Clive Cussler & Graham Brown [MP3] [64 Kbps]",
                "source": "mam",
                "medium": "audio",
                "authors": work.authors,
            },
        },
    )
    facts = MatchEvidence(
        titles=[album],
        authors=[["other writer" if change == "wrong-author" else "clive cussler"]],
        languages=["fr"] if change == "language" else [],
    )
    series = [{"name": "NUMA Files", "position": "15"}] if change == "catalog-conflict" else []
    monkeypatch.setattr(linked_download, "identity", AsyncMock(return_value={"series": series}))
    monkeypatch.setattr(linked_download, "canonical_work", AsyncMock(return_value=work))
    monkeypatch.setattr(linked_download, "group_evidence", lambda *args: facts)
    version = SimpleNamespace(id=uuid4())
    attach = AsyncMock(return_value=(version, True))
    monkeypatch.setattr(linked_download, "attach_file_edition", attach)
    inspection = SimpleNamespace(id=uuid4(), snapshot={"files": []})
    group = SimpleNamespace(key="audio", medium="audio", files=[])
    decision = await linked_download.file_match(AsyncMock(), work, selection, inspection, group)
    if change == "language":
        assert decision.conflicts == ["The files use a different language"]
    found = await linked_download.linked_version(
        AsyncMock(),
        None,
        selection,
        inspection,
        group,
        "revision",
        match=SimpleNamespace(candidates=[]),
    )
    assert found is (version if change == "valid" else None)
    assert attach.await_count == int(change == "valid")


@pytest.mark.parametrize(
    "title,accepted",
    [
        ("[numa files 16] • sea of greed", True),
        ("numa 16 - sea of greed", True),
        ("(The NUMA Files - Book #016) | Sea of Greed", True),
        ("The NUMA Files Bk16 · Sea of Greed", True),
        ("Sea of Greed [The NUMA Files #16]", True),
        ("Sea of Greed - The NUMA Files Book 16", True),
        ("The NUMA Files 16.5 - Sea of Greed", False),
        ("Sea of Greed [The NUMA Files #15]", False),
        ("numa 15 - sea of greed", False),
        ("[numa files 16] • sea of greed: study guide", False),
        ("[numa files 15-16] • sea of greed", False),
        ("[other files 16] • sea of greed", False),
        ("numa 16 - another book", False),
    ],
)
def test_numbered_file_prefix(title, accepted):
    work = SimpleNamespace(
        title="Sea of Greed",
        authors=["Graham Brown", "Clive Cussler"],
        language="en",
        metadata_fields={},
    )
    assert (
        linked_download.agrees_with_request(
            work,
            {"title": work.title, "authors": work.authors},
            MatchEvidence(titles=[title], authors=[["clive cussler"]]),
            series=[{"name": "The NUMA Files", "position": "16"}],
        )
        is accepted
    )


@pytest.mark.parametrize(
    "title,accepted",
    [
        ("Angels and Demons (Robert Langdon, Book 1)", True),
        ("Angels and Demons: Robert Langdon, Book 1", True),
        ("Angels and Demons (Robert Langdon, Book 1.5)", False),
        ("Angels and Demons: A Study Guide (Robert Langdon, Book 1)", False),
        ("Angels and Demons Sequel (Robert Langdon, Book 1)", False),
        ("Angels and Demons (Robert Langdon, Book 1", False),
    ],
)
def test_series_annotation_preserves_complete_connector_equivalent_title(title, accepted):
    work = SimpleNamespace(
        title="Angels & Demons", authors=["Dan Brown"], language="en", metadata_fields={}
    )
    assert (
        linked_download.agrees_with_request(
            work,
            {"source": "mam", "title": "Angels & Demons", "authors": ["Dan Brown"]},
            MatchEvidence(titles=[title], authors=[["dan brown"]]),
            series=[{"name": "Robert Langdon", "position": "1"}],
        )
        is accepted
    )


@pytest.mark.parametrize(
    "title,position,author,accepted",
    [
        ("Midnight Sun (Twilight #5) (Unabridged)", "5", "Stephenie Meyer", True),
        ("Midnight Sun: The Twilight Saga, Book 5 (Unabridged)", "5", "Stephenie Meyer", True),
        ("Midnight Sun (The Twilight Saga, Book 5)", "5", "Stephenie Meyer", True),
        ("Midnight Sun (Twilight #4)", "5", "Stephenie Meyer", False),
        ("Midnight Sun (Twilight #5.5)", "5", "Stephenie Meyer", False),
        ("Midnight Sun (Twilight #1-5)", "5", "Stephenie Meyer", False),
        ("Midnight Sun (Other Series #5)", "5", "Stephenie Meyer", False),
        ("Midnight Sun (Twilight #5)", "", "Stephenie Meyer", False),
        ("Midnight Sun (Twilight #5)", "5", "Other Writer", False),
        ("Midnight Sun: Study Guide (Twilight #5)", "5", "Stephenie Meyer", False),
    ],
)
async def test_mam_file_series_labels_use_catalog_position(
    monkeypatch, title, position, author, accepted
):
    work = SimpleNamespace(
        id=uuid4(),
        title="Midnight Sun",
        authors=["Stephenie Meyer"],
        language="en",
        metadata_fields={},
    )
    facts = MatchEvidence(titles=[title.lower()], authors=[[author.lower()]])
    selection = SimpleNamespace(
        owner_id=uuid4(),
        frozen={
            "origin_work_id": str(work.id),
            "requirements": {"medium": "audio"},
            "release": {"source": "mam", "title": "Midnight Sun", "authors": work.authors},
        },
    )
    version = SimpleNamespace(id=uuid4())
    attach = AsyncMock(return_value=(version, True))
    monkeypatch.setattr(linked_download, "canonical_work", AsyncMock(return_value=work))
    monkeypatch.setattr(
        linked_download,
        "identity",
        AsyncMock(return_value={"series": [{"name": "The Twilight Saga", "position": position}]}),
    )
    monkeypatch.setattr(linked_download, "group_evidence", lambda *args: facts)
    monkeypatch.setattr(linked_download, "attach_file_edition", attach)
    found = await linked_download.linked_version(
        AsyncMock(),
        None,
        selection,
        SimpleNamespace(id=uuid4(), snapshot={}),
        SimpleNamespace(key="audio", medium="audio"),
        "revision",
        match=SimpleNamespace(candidates=[]),
    )
    assert found is (version if accepted else None)
    assert attach.await_count == int(accepted)
