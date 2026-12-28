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
