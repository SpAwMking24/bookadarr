from datetime import UTC, datetime

import pytest
from fastapi import HTTPException
from sqlalchemy import update

from app.api import magazines
from app.config import get_settings
from app.db.models import MagazineSubscription
from app.domain.magazine_subscriptions import refresh
from app.jobs.queue import get_queue

pytestmark = pytest.mark.integration


async def test_latest_then_new_issues_retry_and_unsubscribe(
    client, admin, database, monkeypatch, tmp_path
):
    monkeypatch.setattr(magazines, "ROOT", tmp_path / "shelf")
    issues = [
        {
            "id": magazines.key(magazines.Path("HackSpace", f"Issue {n}.pdf")),
            "title": f"Issue {n}",
            "pdf": str(n),
        }
        for n in [79, 81, 80]
    ]
    monkeypatch.setattr(magazines, "archive", lambda name, fresh_only: issues)
    transfers = []

    def download(url, out):
        transfers.append(url)
        out.write(b"%PDF-1.7\n%%EOF")

    monkeypatch.setattr(magazines, "download", download)
    path = "/api/magazines/subscriptions"

    async def due():
        async with database() as db, db.begin():
            await db.execute(update(MagazineSubscription).values(next_check=datetime.now(UTC)))

    for _ in range(2):
        response = await client.put(path + "/HackSpace")
        assert response.status_code == 204, response.text
    assert len((await client.get(path)).json()) == 1
    await get_queue().run_worker_async(queues=["metadata"], wait=False, concurrency=1)
    assert transfers == ["81"]
    await due()
    await refresh()
    assert transfers == ["81"]
    issues.extend(
        [
            {
                "id": magazines.key(magazines.Path("HackSpace", f"Issue {n}.pdf")),
                "title": f"Issue {n}",
                "pdf": str(n),
            }
            for n in [83, 82]
        ]
    )

    def fail(*args):
        raise HTTPException(502, "Download failed")

    monkeypatch.setattr(magazines, "download", fail)
    await due()
    await refresh()
    assert (await client.get(path)).json()[0]["error"] == "Download failed"
    monkeypatch.setattr(magazines, "download", download)
    await due()
    await refresh()
    await refresh()
    assert transfers == ["81", "82", "83"]
    assert (await client.get(path)).json()[0]["error"] is None
    assert (await client.delete(path + "/HackSpace")).status_code == 204
    assert (await client.get(path)).json() == []
    assert len((await client.get("/api/magazines")).json()) == 3
    monkeypatch.setattr(get_settings(), "download_dispatch_enabled", False)
    assert (await client.put(path + "/HackSpace")).status_code == 409


@pytest.mark.parametrize("kind", ["sabnzbd", "nzbget"])
async def test_default_usenet_history_and_import(
    client, admin, database, monkeypatch, tmp_path, kind
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.db.models import Integration, SourceConnection
    from app.domain import magazine_torrents as mt
    from app.security import encrypt_secrets

    root = tmp_path / "downloads"
    job = root / "finished"
    job.mkdir(parents=True)
    monkeypatch.setattr(magazines, "ROOT", tmp_path / "shared")
    monkeypatch.setattr(mt, "import_sources", AsyncMock(return_value={"u": root}))
    async with database() as db, db.begin():
        db.add(
            SourceConnection(
                key="prowlarr", base_url="http://prowlarr", encrypted_secrets=encrypt_secrets({})
            )
        )
        db.add(
            Integration(
                kind=kind,
                name="test",
                status="connected",
                base_url="http://client",
                encrypted_secrets=encrypt_secrets(
                    {"api_key": "test", "username": "test", "password": "test"}
                ),
                config={
                    "save_path": "/downloads",
                    "category": "books",
                    "mappings": [
                        {"source_key": "u", "source_path": str(root), "download_root": "/downloads"}
                    ],
                },
            )
        )
    path = "/api/magazines/subscriptions"
    follow = path + "/Example%20Weekly"
    res = await client.put(follow + "?mode=latest&genre=Science")
    assert res.status_code == 204, res.text
    filename = "Example Weekly 2025-12-20.pdf"
    data = (
        f'<nzb><file subject="&quot;{filename}&quot;"><segments>'
        '<segment bytes="80">msg</segment></segments></file></nzb>'
    ).encode()

    async def call(actor, operation, arg=None, **kwargs):
        if operation == "indexers":
            return [
                SimpleNamespace(
                    enabled=True,
                    excluded=False,
                    supports_search=True,
                    protocol="nzb",
                    categories=[7010],
                    id=1,
                )
            ], 1
        if operation == "search":
            return SimpleNamespace(
                hits=[
                    SimpleNamespace(
                        reference="abc",
                        release=SimpleNamespace(
                            title=f"Example Weekly 2025-12-{day}",
                            protocol="nzb",
                            categories=[7010],
                            size_bytes=80,
                            seeders=0,
                            acquisition_supported=True,
                        ),
                    )
                    for day in (13, 20)
                ]
            ), 1
        return SimpleNamespace(content=data), 1

    monkeypatch.setattr(mt, "prowlarr_call", call)
    adapter = mt.sabnzbd.SabClient if kind == "sabnzbd" else mt.nzbget.NzbClient
    find = AsyncMock(return_value=[])
    send = AsyncMock()
    monkeypatch.setattr(adapter, "find", find)
    monkeypatch.setattr(adapter, "submit", send)
    monkeypatch.setattr(adapter, "download_location", AsyncMock(return_value="/downloads"))
    await refresh()
    row = (await client.get(path)).json()[0]
    assert row["status"] == "Queued · 2025-12-20", row
    assert row["genre"] == "Science" and len(row["issues"]) == 2
    tag = send.await_args.kwargs["attempt_tag"]
    args = dict(
        external_id="1",
        state="Completed",
        completed=True,
        save_path="/downloads/finished",
        category="books",
    )
    find.return_value = [
        mt.sabnzbd.SabState(**args, names={tag})
        if kind == "sabnzbd"
        else mt.nzbget.NzbState(**args, dupe_key=tag)
    ]
    (job / filename).write_bytes(b"%PDF-1.7\nissue\n%%EOF")
    await refresh()
    assert (magazines.ROOT / "Example Weekly" / "2025-12-20.pdf").exists()
    assert send.await_count == 1
    other = next(i for i in row["issues"] if i["title"] == "2025-12-13")
    assert (await client.post(follow + "/issues/" + other["id"])).status_code == 204


@pytest.mark.parametrize(
    "genre,replace", [(None, False), (None, True), ("Magazines", False), ("Comics", False)]
)
async def test_prowlarr_to_qbit_then_shared_shelf(
    client, admin, database, monkeypatch, tmp_path, genre, replace
):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from uuid import uuid4

    import libtorrent as lt

    from app.adapters.qbittorrent import QbitState
    from app.db.models import Integration, SourceConnection
    from app.domain import magazine_torrents as mt
    from app.security import encrypt_secrets

    source = tmp_path / "download"
    source.mkdir()
    monkeypatch.setattr(magazines, "ROOT", tmp_path / "shelf")
    monkeypatch.setattr(mt, "import_sources", AsyncMock(return_value={"q": source}))
    cid = uuid4()
    path = "/api/magazines/subscriptions/Example%20Monthly"
    url = path + "?downloader=" + str(cid)
    assert (await client.put(url)).status_code == 409
    async with database() as db, db.begin():
        db.add(
            SourceConnection(
                key="prowlarr", base_url="http://prowlarr", encrypted_secrets=encrypt_secrets({})
            )
        )
        db.add(
            Integration(
                id=cid,
                kind="qbittorrent",
                name="test",
                status="connected",
                base_url="http://qbit",
                encrypted_secrets=encrypt_secrets({"username": "user", "password": "test"}),
                config={
                    "save_path": "/downloads",
                    "category": "books",
                    "mappings": [
                        {
                            "source_key": "q",
                            "source_path": str(source),
                            "download_root": "/downloads",
                        }
                    ],
                },
            )
        )
    pdf = b"%PDF-1.7\nverified\n%%EOF"
    filename = "Example Monthly - December 2025.pdf"
    data = lt.bencode(
        {
            b"info": {
                b"name": filename.encode(),
                b"length": len(pdf),
                b"piece length": 16384,
                b"pieces": b"a" * 20,
            }
        }
    )
    index = SimpleNamespace(
        enabled=True,
        excluded=False,
        supports_search=True,
        protocol="torrent",
        categories=[7010],
        id=3,
    )

    async def call(actor, operation, arg=None, **kwargs):
        if operation == "indexers":
            return [index], 1
        if operation == "search":
            hits = [
                SimpleNamespace(
                    reference="abc",
                    release=SimpleNamespace(
                        title=t,
                        seeders=4,
                        protocol="torrent",
                        categories=[7010],
                        size_bytes=len(pdf),
                        acquisition_supported=True,
                        details={},
                    ),
                )
                for t in [
                    "Example Monthly UK January 2026",
                    "Example Monthly Nov 2025",
                    "Example Monthly Dec 2025",
                ]
            ]
            return SimpleNamespace(hits=hits), 1
        assert operation == "resolve" and arg[0].title.endswith("Dec 2025")
        return SimpleNamespace(content=data), 1

    monkeypatch.setattr(mt, "prowlarr_call", call)
    find = AsyncMock(return_value=[])
    submit = AsyncMock(side_effect=TimeoutError)
    monkeypatch.setattr(mt.QbitClient, "find", find)
    monkeypatch.setattr(mt.QbitClient, "download_location", AsyncMock(return_value="/downloads"))
    monkeypatch.setattr(mt.QbitClient, "submit", submit)

    async def tick():
        async with database() as db, db.begin():
            await db.execute(update(MagazineSubscription).values(next_check=datetime.now(UTC)))
        await refresh()
        return (await client.get("/api/magazines/subscriptions")).json()[0]

    response = await client.put(url)
    assert response.status_code == 204, response.text
    first = await tick()
    assert submit.await_count == 1, first
    assert "confirmation" in (await tick())["error"]
    assert submit.await_count == 1
    tag = submit.await_args.kwargs["attempt_tag"]
    digest = find.await_args.kwargs["torrent_hash"]
    state = QbitState(
        external_id=digest,
        state="uploading",
        save_path="/downloads",
        infohash_v1=digest,
        tags={"unrelated"},
        category="books",
        completed=True,
        auto_managed=False,
        progress=1,
        total_bytes=len(pdf),
        all_files_selected=True,
        files=[dict(relative_path=filename, size_bytes=len(pdf), complete=True)],
    )
    find.return_value = [state]
    (source / filename).write_bytes(pdf)
    if genre:
        from sqlalchemy import select

        async with database() as db, db.begin():
            sub = await db.scalar(select(MagazineSubscription))
            sub.torrent = {**sub.torrent, "genre": genre}
            route = await db.get(Integration, cid)
            route.credential_generation += 1
            route.config = {
                **route.config,
                "save_path": "/data/downloads",
                "mappings": [{**route.config["mappings"][0], "download_root": "/data/downloads"}],
            }
        state.save_path = "/data/downloads"
        state.tags = {tag}
        state.category = "elsewhere"
        assert (await tick())["error"]
        assert not magazines.shelf()
        state.category = "books"
        state.tags = {"unrelated"}
    assert (await tick())["error"]
    assert not magazines.shelf()
    state.tags = {tag}
    if not genre:
        from datetime import timedelta

        from sqlalchemy import select

        stalled = state.model_copy(
            update=dict(
                state="stalledDL",
                completed=False,
                progress=0,
                seeders=0,
                swarm_seeds=0,
                download_speed=0,
            )
        )
        find.return_value = [stalled]
        assert "Downloading" in (await tick())["status"]
        async with database() as db, db.begin():
            sub = await db.scalar(select(MagazineSubscription))
            pending = sub.torrent["pending"]
            dry = {**pending["dry"], "since": (datetime.now(UTC) - timedelta(hours=1)).isoformat()}
            sub.torrent = {**sub.torrent, "pending": {**pending, "dry": dry}}
        if replace:
            alternate = "Example Monthly Dec 2025.pdf"
            info = lt.bdecode(data)
            info[b"info"][b"name"] = alternate.encode()
            data = lt.bencode(info)
            find.side_effect = [[stalled], []]
            submit.side_effect = None
            assert "Queued" in (await tick())["status"]
            assert submit.await_count == 2
            assert submit.await_args.kwargs["attempt_tag"] != tag
            find.side_effect = None
            state.tags = {submit.await_args.kwargs["attempt_tag"]}
            state.external_id = state.infohash_v1 = find.await_args.kwargs["torrent_hash"]
            assert state.external_id != digest
            state.files[0].relative_path = alternate
            (source / alternate).write_bytes(pdf)
        else:
            # Same artifact under another listing: follow the original.
            assert "No verified" in (await tick())["error"]
            assert submit.await_count == 1
        find.return_value = [state]
    assert (await tick())["status"] == "Saved · 2025-12"
    assert (magazines.ROOT / "Example Monthly" / "2025-12.pdf").read_bytes() == pdf
    assert (source / filename).read_bytes() == pdf
    assert (await tick())["status"] == "Watching for new issues"
    assert submit.await_count == 1 + replace
    assert (await client.delete(path)).status_code == 204


@pytest.mark.parametrize("latest", [False, True])
async def test_archive_during_search_pause_reaches_reader(
    client, admin, database, monkeypatch, tmp_path, latest
):
    from unittest.mock import AsyncMock

    from pypdf import PdfWriter

    from app.api import magazine_search
    from app.domain import magazine_torrents as mt

    monkeypatch.setattr(magazines, "ROOT", tmp_path / "magazines")
    monkeypatch.setattr(mt, "defaults", AsyncMock(return_value={"torrent": "1"}))
    monkeypatch.setattr(mt, "from_indexers", AsyncMock(side_effect=HTTPException(429, "Paused")))
    name = "Example Monthly"
    wanted = datetime.now(UTC).strftime("%Y-%m") if latest else "1986-08"
    listing = [
        {"title": name + " " + label, "date": "", "url": "https://archive.org/details/" + key}
        for label, key in [("1986-07", "wrong"), (wanted, "right")]
    ]
    monkeypatch.setattr(magazine_search, "snapshot", AsyncMock(return_value=listing))

    async def direct(publication, title, identifier):
        if not identifier:
            return None
        assert identifier == "right" and title == wanted
        return {
            "id": magazines.key(magazines.Path(name, title + ".pdf")),
            "title": title,
            "pdf": "test.pdf",
        }

    monkeypatch.setattr(magazine_search, "direct_issue", direct)

    def write(url, output):
        pdf = PdfWriter()
        pdf.add_blank_page(width=400, height=600)
        pdf.write(output)

    monkeypatch.setattr(magazines, "download", write)
    response = await client.post(
        "/api/magazines/search/download",
        json={"publication": name, "title": "" if latest else wanted},
    )
    assert response.json() == {"state": "queued"}
    await mt.refresh_torrents()
    assert (await client.get("/api/magazines/downloads")).json() == []
    [issue] = (await client.get("/api/magazines")).json()
    assert issue["title"] == wanted
    assert (await client.get("/api/magazines/" + issue["id"] + "/reader")).json()["pages"] == 1


async def test_busy_magazine_source_does_not_inherit_indexer_pause(
    client, admin, database, monkeypatch
):
    from datetime import timedelta
    from unittest.mock import AsyncMock

    from app.adapters.contracts import AdapterError, FailureKind
    from app.domain import magazine_soulseek
    from app.domain import magazine_torrents as mt

    monkeypatch.setattr(mt, "defaults", AsyncMock(return_value={"torrent": "1"}))
    monkeypatch.setattr(
        mt, "background_pause", AsyncMock(return_value=datetime.now(UTC) + timedelta(hours=1))
    )
    monkeypatch.setattr(mt, "from_indexers", AsyncMock(side_effect=HTTPException(429, "Paused")))
    monkeypatch.setattr(mt, "alternative_issue", AsyncMock(return_value=False))
    monkeypatch.setattr(
        magazine_soulseek,
        "start",
        AsyncMock(side_effect=AdapterError(FailureKind.RATE_LIMIT, "Busy", retry_after=45)),
    )
    for title in ["2026-04", "2026-05"]:
        result = await client.post(
            "/api/magazines/search/download",
            json={"publication": "Example Monthly", "title": title},
        )
        assert result.json() == {"state": "queued"}
    await mt.refresh_torrents()
    [row] = (await client.get("/api/magazines/subscriptions")).json()
    assert row["wanted"] == ["2026-05", "2026-04"]
    wait = datetime.fromisoformat(row["next_check"]) - datetime.fromisoformat(row["checked_at"])
    assert wait == timedelta(seconds=45)


async def test_missing_issue_recovers_exact_alternative(client, admin, database, monkeypatch):
    from unittest.mock import AsyncMock, Mock

    from app.api import magazine_search
    from app.domain import magazine_soulseek
    from app.domain import magazine_torrents as mt

    monkeypatch.setattr(mt, "defaults", AsyncMock(return_value={"torrent": "1"}))
    response = await client.post(
        "/api/magazines/search/download", json={"publication": "Kitchen", "title": "2019-03"}
    )
    assert response.json() == {"state": "queued"}
    monkeypatch.setattr(mt, "from_indexers", AsyncMock(side_effect=HTTPException(404, "Gone")))
    listing = [
        {"title": "Kitchen " + date, "date": "", "url": "https://archive.org/details/" + key}
        for date, key in [
            ("April 2019", "wrong"),
            ("March 2019", "restricted"),
            ("March 2019", "good"),
        ]
    ]
    monkeypatch.setattr(magazine_search, "snapshot", AsyncMock(return_value=listing))
    direct = AsyncMock(side_effect=[HTTPException(409, "Restricted"), {"title": "2019-03"}])
    monkeypatch.setattr(magazine_search, "direct_issue", direct)
    save = Mock()
    monkeypatch.setattr(magazines, "save_issue", save)
    fallback = AsyncMock()
    monkeypatch.setattr(magazine_soulseek, "start", fallback)
    await mt.refresh_torrents()
    assert [call.args[2] for call in direct.await_args_list] == ["restricted", "good"]
    save.assert_called_once_with("Kitchen", {"title": "2019-03"})
    fallback.assert_not_awaited()


async def test_download_queues_issues_without_a_free_copy(client, admin, database, monkeypatch):
    from unittest.mock import AsyncMock

    from app.domain import magazine_torrents as mt

    monkeypatch.setattr(mt, "defaults", AsyncMock(return_value={"torrent": "1"}))
    path = "/api/magazines/search/download"
    for title in ["2019-03", "2019-04", "2019-04"]:
        response = await client.post(
            path,
            json={
                "publication": "Kitchen",
                "title": title,
                "cover": f"https://www.newsstand.co.uk/issueimages/320x480/{title[-2:]}.jpg",
            },
        )
        assert response.json() == {"state": "queued"}, response.text
    items = (await client.get("/api/magazines/downloads")).json()
    assert [(i["title"], i["cover"].split("/")[-1]) for i in items] == [
        ("2019-03", "03.jpg"),
        ("2019-04", "04.jpg"),
    ]
    subscription = "/api/magazines/subscriptions"
    assert (await client.get(subscription)).json()[0]["wanted"] == ["2019-03", "2019-04"]

    # An issue nobody has moves behind the others instead of blocking them.
    async def missing(*args):
        raise HTTPException(404, "This issue is no longer available.")

    monkeypatch.setattr(mt, "advance", missing)
    await mt.refresh_torrents()
    assert (await client.get(subscription)).json()[0]["wanted"] == ["2019-04", "2019-03"]

    async def found(uid, lease, name, cursor, route):
        return "Saved · " + route["wanted"], 20190401, 0

    monkeypatch.setattr(mt, "advance", found)
    async with database() as db, db.begin():
        await db.execute(update(MagazineSubscription).values(next_check=datetime.now(UTC)))
    await mt.refresh_torrents()
    assert (await client.get(subscription)).json()[0]["wanted"] == ["2019-03"]
    async with database() as db, db.begin():
        await db.execute(update(MagazineSubscription).values(next_check=datetime.now(UTC)))
    await mt.refresh_torrents()
    assert (await client.get(subscription)).json() == []
    bad = {"publication": "../etc", "title": "x"}
    assert (await client.post(path, json=bad)).status_code == 422


async def test_failed_searches_back_off_and_show_in_downloads(
    client, admin, database, monkeypatch, tmp_path
):
    from datetime import timedelta
    from unittest.mock import AsyncMock

    from sqlalchemy import select

    from app.domain import magazine_torrents as mt

    monkeypatch.setattr(magazines, "ROOT", tmp_path / "shelf")
    (tmp_path / "shelf" / "Stuff").mkdir(parents=True)
    (tmp_path / "shelf" / "Stuff" / "2026-11.pdf").write_bytes(b"%PDF-1.7\n%%EOF")
    async with database() as db, db.begin():
        db.add(
            MagazineSubscription(
                publication="Airgun World",
                torrent={"mode": "once", "wanted": "2026-12"},
                last_issue=0,
                next_check=datetime.now(UTC),
            )
        )

    async def run():
        async with database() as db, db.begin():
            await db.execute(update(MagazineSubscription).values(next_check=datetime.now(UTC)))
        await mt.refresh_torrents()
        async with database() as db:
            row = await db.scalar(select(MagazineSubscription))
            return row, (row.next_check - datetime.now(UTC)).total_seconds() / 60

    async def states():
        items = (await client.get("/api/magazines/downloads")).json()
        return [(i["publication"], i["title"], i["state"]) for i in items]

    monkeypatch.setattr(mt, "advance", AsyncMock(side_effect=HTTPException(404, "No match")))
    monkeypatch.setattr(mt, "background_pause", AsyncMock(return_value=None))
    for minutes in (30, 120, 360, 1440, 1440):
        _, wait = await run()
        assert minutes - 1 < wait <= minutes
    # The saved Stuff issue is in the library, so it is not listed.
    assert await states() == [("Airgun World", "2026-12", "failed")]

    # While searching is paused nothing was tried, so it is not a miss.
    resume = datetime.now(UTC) + timedelta(minutes=47)
    monkeypatch.setattr(mt, "background_pause", AsyncMock(return_value=resume))
    monkeypatch.setattr(
        mt, "advance", AsyncMock(side_effect=HTTPException(429, "Search paused temporarily."))
    )
    row, wait = await run()
    assert 46 < wait <= 47 and row.torrent["misses"] == 5
    resume = datetime.now(UTC) + timedelta(minutes=3)
    monkeypatch.setattr(mt, "background_pause", AsyncMock(return_value=resume))
    row, wait = await run()
    assert 2 < wait <= 3 and row.torrent["misses"] == 5
    assert (await states())[0] == ("Airgun World", "2026-12", "queued")

    # Cancelling one issue leaves the others queued.
    async with database() as db, db.begin():
        await db.execute(
            update(MagazineSubscription).values(
                torrent={"mode": "once", "wanted": "2026-12", "queue": ["2027-01"]}
            )
        )
    for title, left in (("2026-12", ["2027-01"]), ("2027-01", [])):
        response = await client.delete(
            "/api/magazines/downloads", params={"publication": "Airgun World", "title": title}
        )
        assert response.status_code == 204, response.text
        assert [state[1] for state in await states()] == left
    assert (await client.get("/api/magazines/subscriptions")).json() == []
