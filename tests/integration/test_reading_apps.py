"""The reading-app catalogue, converted copies and Kindle delivery."""

import asyncio
import base64
import shutil
from uuid import UUID
from xml.etree import ElementTree as ET

import pytest

from app.config import get_settings
from app.db.models import MailSettings, ReaderSettings
from app.domain import ebook_files
from tests.integration.test_reader import _seed_local_ebook

pytestmark = pytest.mark.integration
ATOM = {"a": "http://www.w3.org/2005/Atom"}


def basic(username, password):
    return {
        "Authorization": "Basic " + base64.b64encode(f"{username}:{password}".encode()).decode()
    }


async def seeded(client, database, tmp_path, monkeypatch):
    from sqlalchemy import select

    from app.db.models import User, UserLibraryItem

    work_id, asset_id, content = await _seed_local_ebook(database, tmp_path)
    monkeypatch.setattr(get_settings(), "import_destinations", {"ebooks-test": tmp_path / "ebooks"})
    async with database() as db, db.begin():
        user = await db.scalar(select(User))
        if not await db.scalar(select(UserLibraryItem)):
            db.add(UserLibraryItem(user_id=user.id, work_id=work_id, medium="ebook"))
        return work_id, asset_id, content, user.username


async def finished(client, job):
    for _ in range(600):
        reply = (await client.get(f"/api/reading-apps/jobs/{job['id']}")).json()
        if reply["state"] != "working":
            return reply
        await asyncio.sleep(0.1)
    raise AssertionError("The job did not finish")


async def test_catalogue_needs_its_own_password_and_serves_owned_books(
    client, admin, database, tmp_path, monkeypatch
):
    work_id, asset_id, content, username = await seeded(client, database, tmp_path, monkeypatch)
    denied = await client.get("/opds")
    assert denied.status_code == 401
    assert denied.headers["www-authenticate"].startswith("Basic")

    password = (await client.post("/api/reading-apps/feed-password")).json()["password"]
    auth = basic(username.upper(), password)
    assert (await client.get("/opds", headers=basic(username, "wrong"))).status_code == 401
    root = await client.get("/opds", headers=auth)
    assert root.status_code == 200 and "opds-catalog" in root.headers["content-type"]
    ET.fromstring(root.content)

    for path in (
        "/opds/new",
        "/opds/titles",
        "/opds/search?q=clarke",
        "/opds/author?name=susanna%20clarke",
    ):
        feed = ET.fromstring((await client.get(path, headers=auth)).content)
        assert [node.text for node in feed.findall("a:entry/a:title", ATOM)] == ["Piranesi"], path
    empty = ET.fromstring((await client.get("/opds/search?q=nothing", headers=auth)).content)
    assert not empty.findall("a:entry", ATOM)
    authors = await client.get("/opds/authors", headers=auth)
    assert "Susanna Clarke" in authors.text

    link = feed.find("a:entry/a:link[@rel='http://opds-spec.org/acquisition']", ATOM)
    assert str(asset_id) in link.get("href")
    book = await client.get(link.get("href"), headers=auth)
    assert book.content == content
    assert book.headers["content-disposition"].startswith("attachment")
    assert (await client.get(link.get("href"))).status_code == 401
    assert (await client.get("/opds/search.xml", headers=auth)).status_code == 200

    assert (await client.delete("/api/reading-apps/feed-password")).status_code == 204
    assert (await client.get("/opds", headers=auth)).status_code == 401


async def test_wrong_feed_passwords_are_limited(client, admin):
    codes = [
        (await client.get("/opds", headers=basic("nobody", "wrong"))).status_code for _ in range(17)
    ]
    assert codes[0] == 401 and codes[-1] == 429


@pytest.mark.skipif(not shutil.which("ebook-convert"), reason="needs calibre")
async def test_converted_copy_leaves_the_library_file_alone(
    client, admin, database, tmp_path, monkeypatch
):
    _, asset_id, content, _ = await seeded(client, database, tmp_path, monkeypatch)
    for name, start in (("azw3", None), ("mobi", None), ("pdf", b"%PDF")):
        job = await client.post(
            f"/api/reading-apps/assets/{asset_id}/convert", json={"format": name}
        )
        assert job.status_code == 200, job.text
        result = await finished(client, job.json())
        assert result["state"] == "done", result
        file = await client.get(f"/api/reading-apps/jobs/{result['id']}/file")
        assert file.status_code == 200 and file.content
        assert f'filename="Piranesi.{name}"' in file.headers["content-disposition"]
        if start:
            assert file.content.startswith(start)
        # A phone download asks for the same address again.
        again = await client.get(f"/api/reading-apps/jobs/{result['id']}/file")
        assert again.content == file.content
    files = [p for p in (tmp_path / "ebooks").rglob("*") if p.is_file()]
    assert len(files) == 1 and files[0].read_bytes() == content


async def test_kindle_delivery_and_private_mail_settings(
    client, admin, database, tmp_path, monkeypatch
):
    _, asset_id, content, _ = await seeded(client, database, tmp_path, monkeypatch)
    sent = []

    class Server:
        def __init__(self, host, port, **kwargs):
            self.host = host

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def starttls(self, **kwargs):
            pass

        def login(self, username, password):
            assert (username, password) == ("alex", "mail secret")

        def send_message(self, message):
            sent.append(message)

    monkeypatch.setattr(ebook_files.smtplib, "SMTP", Server)
    url = f"/api/reading-apps/assets/{asset_id}/kindle"
    assert (await client.post(url)).status_code == 409
    bad = await client.put("/api/reading-apps/kindle", json={"email": "me@kindle.com.evil.test"})
    assert bad.status_code == 422
    saved = await client.put("/api/reading-apps/kindle", json={"email": " Me_1@Kindle.com "})
    assert saved.status_code == 204, saved.text
    mail = {
        "host": "smtp.example.test",
        "port": 587,
        "security": "starttls",
        "username": "alex",
        "password": "mail secret",
        "sender": "alex@example.test",
    }
    assert (await client.put("/api/reading-apps/mail", json=mail)).status_code == 204
    overview = await client.get("/api/reading-apps")
    assert "mail secret" not in overview.text
    assert overview.json()["mail"]["password_saved"] is True
    async with database() as db:
        assert "mail secret" not in (await db.get(MailSettings, 1)).encrypted

    # The saved password is kept for the same server, never handed to another.
    del mail["password"]
    assert (await client.put("/api/reading-apps/mail", json=mail)).status_code == 204
    moved = await client.put("/api/reading-apps/mail", json={**mail, "host": "other.test"})
    assert moved.status_code == 422
    assert (await client.post("/api/reading-apps/mail/test")).status_code == 200

    result = await finished(client, (await client.post(url)).json())
    assert result["state"] == "done", result
    assert sent[-1]["To"] == "me_1@kindle.com"
    attachment = next(sent[-1].iter_attachments())
    assert attachment.get_filename() == "Piranesi.epub"
    assert attachment.get_payload(decode=True) == content


async def test_other_accounts_cannot_open_a_prepared_file(
    client, admin, database, tmp_path, monkeypatch
):
    _, asset_id, _, _ = await seeded(client, database, tmp_path, monkeypatch)
    job = (
        await client.post(f"/api/reading-apps/assets/{asset_id}/convert", json={"format": "epub"})
    ).json()
    assert (await finished(client, job))["state"] == "done"
    ebook_files._jobs[UUID(job["id"])].owner_id = UUID(int=1)
    assert (await client.get(f"/api/reading-apps/jobs/{job['id']}/file")).status_code == 404


async def test_upgrade_choices_are_saved(client, admin, database):
    saved = await client.put("/api/reading-apps/upgrades", json={"ebooks": True, "audio": False})
    assert saved.status_code == 204
    view = (await client.get("/api/reading-apps")).json()
    assert view["upgrade_ebooks"] is True and view["upgrade_audio"] is False
    async with database() as db:
        from sqlalchemy import select

        assert await db.scalar(select(ReaderSettings.upgrade_ebooks))
