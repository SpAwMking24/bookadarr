from app.api.metadata import google_books_key


async def test_key_saved_in_settings_is_sealed_and_preserved(client, admin, database):
    first = await client.get("/api/metadata/google-books-key")
    assert first.status_code == 200, first.text
    assert first.json()["configured"] is False

    saved = await client.put("/api/metadata/google-books-key", json={"key": " secret-123 "})
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"configured": True, "enabled": True, "source": "settings"}
    assert "secret-123" not in saved.text

    prefs = await client.get("/api/metadata/preferences")
    assert "secret-123" not in prefs.text and "google_books_key" not in prefs.text
    assert (await client.put("/api/metadata/preferences", json=prefs.json())).status_code == 200
    from app.db.session import session_factory

    async with session_factory()() as db:
        assert await google_books_key(db) == "secret-123"

    cleared = await client.put("/api/metadata/google-books-key", json={"key": ""})
    assert cleared.json()["configured"] is False


async def test_disable_and_test_key(client, admin, monkeypatch):
    import httpx

    await client.put("/api/metadata/google-books-key", json={"key": "k1"})
    real = httpx.AsyncClient.get

    async def fake_get(self, url, **kwargs):
        if "googleapis.com" in str(url):
            assert kwargs["params"]["key"] == "k1"
            return httpx.Response(200, json={}, request=httpx.Request("GET", url))
        return await real(self, url, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    ok = await client.post("/api/metadata/google-books-key/test")
    assert ok.json() == {"ok": True, "message": "Google Books key verified."}

    off = await client.put("/api/metadata/google-books-key", json={"enabled": False})
    assert off.json()["enabled"] is False and off.json()["configured"] is True
    blocked = await client.post("/api/metadata/google-books-key/test")
    assert blocked.json()["ok"] is False
