from pydantic import SecretStr

from app.adapters.catalog_providers import GoogleBooks
from app.config import Settings


class RequestRecorder:
    def __init__(self, response):
        self.response = response
        self.calls = []

    async def __call__(self, method, path, **kwargs):
        self.calls.append((method, path, kwargs))
        return self.response


def volume(volume_id="volume-123"):
    return {
        "id": volume_id,
        "volumeInfo": {
            "title": "We Are Legion (We Are Bob)",
            "authors": ["Dennis E. Taylor"],
            "publishedDate": "2017-04-14",
        },
    }


async def test_google_books_search_sends_configured_api_key():
    request = RequestRecorder({"totalItems": 1, "items": [volume()]})
    adapter = GoogleBooks(request, "private-google-books-key")

    result = await adapter.search("We Are Legion", 1, "en")

    assert result.items[0].title == "We Are Legion (We Are Bob)"
    assert request.calls[0][2]["params"] == {
        "q": "We Are Legion",
        "startIndex": 0,
        "maxResults": 20,
        "langRestrict": "en",
        "key": "private-google-books-key",
    }
    assert "private-google-books-key" not in repr(result.model_dump())


async def test_google_books_fetch_sends_configured_api_key():
    request = RequestRecorder(volume())
    adapter = GoogleBooks(request, "private-google-books-key")

    result = await adapter.fetch("volume-123")

    assert result.external_id == "volume-123"
    assert request.calls[0] == (
        "GET",
        "volumes/volume-123",
        {"params": {"key": "private-google-books-key"}},
    )


async def test_google_books_requests_remain_unauthenticated_without_key():
    request = RequestRecorder({"totalItems": 1, "items": [volume()]})
    adapter = GoogleBooks(request)

    await adapter.search("We Are Legion", 1)

    assert request.calls[0][2]["params"] == {
        "q": "We Are Legion",
        "startIndex": 0,
        "maxResults": 20,
    }


def test_google_books_api_key_is_a_secret_setting(monkeypatch):
    monkeypatch.setenv("BOOK_GOOGLE_BOOKS_API_KEY", "private-google-books-key")

    settings = Settings(_env_file=None)

    assert isinstance(settings.google_books_api_key, SecretStr)
    assert settings.google_books_api_key.get_secret_value() == "private-google-books-key"
    assert "private-google-books-key" not in repr(settings)


async def test_google_cover_is_requested_sharp_and_flat():
    request = RequestRecorder(
        {
            "totalItems": 1,
            "items": [
                {
                    **volume(),
                    "volumeInfo": {
                        **volume()["volumeInfo"],
                        "imageLinks": {
                            "thumbnail": "http://books.google.com/books/content?id=v&zoom=1&edge=curl&img=1"
                        },
                    },
                }
            ],
        }
    )
    result = await GoogleBooks(request).search("We Are Legion", 1)
    assert result.items[0].cover_url == (
        "https://books.google.com/books/content?id=v&zoom=1&img=1&fife=w600"
    )
