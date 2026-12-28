from io import BytesIO
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

from app.api import magazines as mag
from app.api.dependencies import current_user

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
