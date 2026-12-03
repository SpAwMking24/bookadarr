import httpx


async def test_google_preview_route_finds_sample(client, admin, monkeypatch):
    calls = []
    real = httpx.AsyncClient.get

    async def fake_get(self, url, **kwargs):
        calls.append(url)
        if "jscmd" in str(kwargs.get("params")):
            body = (
                'cb({"ISBN:9780441172719":{"embeddable":true,"preview":"partial",'
                '"preview_url":"https://books.google.com/books?id=abc123\\u0026x=1"}});'
            )
            return httpx.Response(200, text=body, request=httpx.Request("GET", url))
        return await real(self, url, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    response = await client.get(
        "/api/metadata/google-preview", params={"isbns": "9780441172719", "title": "Dune"}
    )
    assert response.status_code == 200, response.text
    assert response.json() == {"volume_id": "abc123"}
