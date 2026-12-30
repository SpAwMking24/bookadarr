from io import BytesIO
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

from app.api import magazines as mag
from app.api.dependencies import current_user
from app.domain.magazine_torrents import import_pdf, issue_key


@pytest.mark.asyncio
@pytest.mark.parametrize("comics,success", [(False, 1), (True, 2)])
async def test_wanted_issue_stops_at_first_verified_source(monkeypatch, comics, success):
    from unittest.mock import AsyncMock

    from app.domain import magazine_torrents as issues

    category = 7030 if comics else 7010
    name = "Beano" if comics else "Airgun World"
    sources = [
        SimpleNamespace(
            id=n,
            enabled=True,
            excluded=False,
            supports_search=True,
            protocol="torrent",
            categories=[category],
        )
        for n in range(1, 5)
    ]
    visited = []

    async def call(actor, action, query=None, **kwargs):
        if action == "indexers":
            return sources, 1
        visited.append(query.indexer_id)
        release = SimpleNamespace(
            title=f"{name} Issue 15",
            protocol="torrent",
            seeders=1,
            size_bytes=10,
            categories=[category],
            acquisition_supported=True,
        )
        return SimpleNamespace(hits=[SimpleNamespace(reference="test", release=release)]), 1

    monkeypatch.setattr(issues, "background_pause", AsyncMock(return_value=None))
    monkeypatch.setattr(issues, "prowlarr_call", call)
    verify = AsyncMock(side_effect=[False] * (success - 1) + [True])
    found = await issues.search(
        None, name, 0, 1, comics=comics, wanted="Issue 15", verify_issue=verify
    )
    assert found[0][0] == (15, "Issue 15")
    assert visited == list(range(1, success + 1))


@pytest.mark.asyncio
async def test_saved_issue_finishes_before_search(tmp_path, monkeypatch):
    from uuid import uuid4

    from app.domain.magazine_torrents import advance

    monkeypatch.setattr(mag, "ROOT", tmp_path)
    folder = tmp_path / "Airgun World"
    folder.mkdir()
    (folder / "1986-08.pdf").write_bytes(b"%PDF-1.4")
    route = {"actor": str(uuid4()), "wanted": "1986-08"}
    result = await advance(None, None, "Airgun World", 42, route)
    assert result == ("Already saved · 1986-08", 42, 30)


def test_comic_history():
    image = '<img alt="Beano Magazine Issue 12/12/2026" data-src="https://www.newsstand.co.uk/issueimages/230x320/2831408.jpg">'
    issues = list(
        mag.comic_rows(
            "Beano",
            image * 2 + image.replace("2831408.jpg", "placeholder.jpg").replace("12/12", "05/12"),
        )
    )
    assert [i["title"] for i in issues] == ["2026-12-12"]
    assert issues[0]["indexed"] and "pdf" not in issues[0]


def test_cbz_pages(tmp_path, monkeypatch):
    from zipfile import ZipFile

    from PIL import Image
    from pypdf import PdfReader

    monkeypatch.setattr(mag, "ROOT", tmp_path / "shelf")
    path = tmp_path / "Beano.cbz"
    with ZipFile(path, "w") as comic:
        for n in (10, 2, 1):
            page = BytesIO()
            Image.new("RGB", (300 + n * 10, 500), "red").save(page, "PNG")
            comic.writestr(f"{n}.png", page.getvalue())
    import_pdf(tmp_path, "Beano", dict(path=path.name, size=path.stat().st_size, title="Issue 12"))
    pages = PdfReader(mag.ROOT / "Beano" / "Issue 12.pdf").pages
    assert len(pages) == 3
    assert pages[0].mediabox.width < pages[1].mediabox.width < pages[2].mediabox.width
    import shutil

    if shutil.which("pdfinfo") and shutil.which("pdftoppm"):
        uid = next(iter(mag.shelf()))
        assert mag.reader(uid, None)["pages"] == 3
        assert mag.reader_page(uid, 2, None).body.startswith(b"\xff\xd8")
        assert b'src="../pages/2"' in mag.reader_view(uid, 2, None).body
        with pytest.raises(mag.HTTPException) as err:
            mag.reader_page(uid, 4, None)
        assert err.value.status_code == 404


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Example Monthly - Dec 2025 True PDF", (20251201, "2025-12")),
        ("Example.Monthly.2025.11.20.English.pdf", (20251120, "2025-11-20")),
        ("Example Monthly 22 February 2025", (20250222, "2025-02-22")),
        ("Example Monthly Issue 009", (9, "Issue 9")),
        ("Example Monthly UK December 2025", None),
        ("Example Monthly Issue 3-6", None),
        ("Example Monthly February 30 2025", None),
        ("Example Monthly 2025 complete collection", None),
        ("Example Monthly 2099-03", None),
    ],
)
def test_torrent_issue_identity(text, expected):
    assert issue_key("Example Monthly", text) == expected


def test_mapped_pdf_rejects_symlinks_and_incomplete_files(tmp_path, monkeypatch):
    monkeypatch.setattr(mag, "ROOT", tmp_path / "shelf")
    source = tmp_path / "source"
    source.mkdir()
    path = source / "Example.pdf"
    real = tmp_path / "real.pdf"
    real.write_bytes(b"%PDF-1.7\n%%EOF")
    path.symlink_to(real)
    pending = {"size": real.stat().st_size, "path": path.name, "title": "Issue 4"}
    with pytest.raises(mag.HTTPException):
        import_pdf(source, "Example", pending)
    path.unlink()
    path.write_bytes(b"%PDF-1.7\nxxxxx")
    with pytest.raises(mag.HTTPException):
        import_pdf(source, "Example", pending)
    assert not mag.shelf()
    path.write_bytes(real.read_bytes())
    import_pdf(source, "Example", pending)
    import_pdf(source, "Example", pending)
    assert len(mag.shelf()) == 1


MARKUP = """
<img src="https://magazines-assets.raspberrypi.com/81.jpg">
<h2>Issue 81</h2><time>August 2024</time>
<a href="/downloads/81.pdf">Download PDF</a>
<a href="/downloads/81.pdf">Download PDF</a>
<h2>Issue 80</h2><time>July 2024</time>
<a href="https://other.example/80.pdf">Download PDF</a>
"""
PDF = b"%PDF-1.7\nexample\n%%EOF"


async def test_shared_shelf_access_and_duplicate_saves(tmp_path, monkeypatch):
    monkeypatch.setattr(mag, "snapshot", lambda key, fetch: fetch())
    monkeypatch.setattr(mag, "ROOT", tmp_path / "shared")
    issues = list(mag.parse("HackSpace", MARKUP))
    assert len(issues) == 1
    monkeypatch.setattr(mag, "archive", lambda name: issues)
    requests = []

    def transfer(url, out):
        requests.append(url)
        out.write(PDF)

    monkeypatch.setattr(mag, "download", transfer)
    user = SimpleNamespace(role="viewer")
    app = FastAPI()
    app.include_router(mag.router)
    app.dependency_overrides[current_user] = lambda: user
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test/magazines/"
    ) as client:
        listing = (await client.get("archive/HackSpace")).json()
        assert "pdf" not in listing[0]
        uid = listing[0]["id"]
        path = f"archive/HackSpace/{uid}"
        assert (await client.post(path)).status_code == 403
        user.role = "admin"
        assert (await client.post(path)).status_code == 204
        assert (await client.post(path)).status_code == 204
        assert requests == ["https://magazine.raspberrypi.com/downloads/81.pdf"]
        user.role = "viewer"
        assert (await client.get("http://test/magazines")).json()[0]["id"] == uid
        assert (await client.get(f"{uid}/file")).content == PDF
        assert (await client.get("unknown/file")).status_code == 404


def test_local_import_skips_links_and_hidden_files(tmp_path, monkeypatch):
    monkeypatch.setattr(mag, "ROOT", tmp_path / "shared")
    folder = mag.ROOT / "Local"
    folder.mkdir(parents=True)
    (folder / "January.PDF").write_bytes(PDF)
    (folder / ".pending.pdf").write_bytes(PDF)
    (folder / "linked.pdf").symlink_to(folder / "January.PDF")
    (mag.ROOT / "other").symlink_to(folder, target_is_directory=True)
    assert list(mag.shelf().values()) == [folder / "January.PDF"]


@pytest.mark.parametrize("content", [b"login", b"%PDF-1.7 truncated", PDF])
def test_only_complete_pdfs(monkeypatch, content):
    client = httpx.Client(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, content=content))
    )
    monkeypatch.setattr(mag.httpx, "Client", lambda **kwargs: client)
    url = "https://spinoff.nasa.gov/2025.pdf"
    if content == PDF:
        output = BytesIO()
        mag.download(url, output)
        assert output.getvalue() == PDF
    else:
        with pytest.raises(ValueError):
            mag.download(url, BytesIO())


def test_nasa_identifies_year_from_cover_not_filename():
    rows = list(
        mag.parse(
            "NASA Spinoff",
            '<a href="/2004/access.pdf"><img alt="Spinoff 2004 cover" src="/cover.jpg"></a>',
        )
    )
    assert rows[0]["title"] == "2004"
