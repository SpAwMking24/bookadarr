import pytest
from sqlalchemy import select

from app.db.models import ImportDestination, Library
from app.domain import download_folders

pytestmark = pytest.mark.integration


@pytest.fixture
def shared(tmp_path, monkeypatch):
    monkeypatch.setenv("CONFIG_DIR", str(tmp_path))
    root = tmp_path.resolve() / "data"
    root.mkdir()
    monkeypatch.setattr(download_folders, "browse_roots", lambda *_args, **_kwargs: [root])
    return root


async def save(client, **folders):
    return await client.post("/api/integrations/library-folders", json=folders)


async def test_new_install_creates_and_keeps_both_folders(client, admin, database, shared):
    books, audio = str(shared / "ebooks"), str(shared / "audiobooks")
    first = await save(client, ebook=books, audio=audio)
    assert first.status_code == 200, first.text
    assert (shared / "ebooks").is_dir() and (shared / "audiobooks").is_dir()
    # Saving the same folders again changes nothing.
    again = await save(client, ebook=books, audio=audio)
    assert again.status_code == 200, again.text
    async with database() as db:
        libraries = (await db.scalars(select(Library).where(Library.accessible))).all()
        routes = (
            await db.scalars(
                select(ImportDestination).where(ImportDestination.deleted_at.is_(None))
            )
        ).all()
    assert sorted(row.name for row in libraries) == ["Audiobooks", "Ebooks"]
    assert sorted((row.medium, row.backend_path) for row in routes) == [
        ("audio", audio),
        ("ebook", books),
    ]


async def test_folder_outside_the_shared_volume_is_refused(client, admin, shared):
    response = await save(client, ebook="/somewhere/else")
    assert response.status_code == 422
    assert "not inside a folder shared with Bookadarr" in response.json()["detail"]


async def test_a_folder_is_required(client, admin, shared):
    assert (await save(client)).status_code == 422


async def test_media_only_and_book_folders(client, admin, shared, database):
    from app.api.magazines import save_issue, shelf

    paths = dict(magazine=str(shared / "issues"), podcast=str(shared / "shows"))
    result = await save(client, **paths)
    assert result.status_code == 200, result.text
    assert result.json()["integration_id"] is None
    assert (shared / "shows").is_dir()
    magazine = shared / "issues" / "Journal"
    magazine.mkdir()
    issue = magazine / "January.pdf"
    issue.write_bytes(b"%PDF-1.4")
    assert issue in shelf().values()
    save_issue("Journal", {"id": "next", "title": "February"}, copy_pdf=lambda f: f.write(b"%PDF"))
    assert (magazine / "February.pdf").read_bytes() == b"%PDF"
    assert (await save(client, podcast="/data/downloads/shows")).status_code == 422
    assert (await save(client, ebook=str(shared / "books"))).status_code == 200
    assert (await client.get("/api/integrations/library-folders")).json() == paths
    assert (await save(client, podcast=str(shared / "issues" / "nested"))).status_code == 422
    assert (await save(client, podcast=str(shared / "books"))).status_code == 422
    (shared / "shortcut").symlink_to(shared.parent)
    assert (await save(client, magazine=str(shared / "shortcut" / "bad"))).status_code == 422
    assert not (shared.parent / "bad").exists()
    assert (await save(client, podcast="")).status_code == 200
    assert (await client.get("/api/integrations/library-folders")).json() == {
        "magazine": paths["magazine"]
    }
    async with database() as db:
        assert len((await db.scalars(select(ImportDestination))).all()) == 1
