from contextlib import asynccontextmanager
from types import SimpleNamespace

from app.domain import duplicate_books


class Session:
    async def scalar(self, *_):
        return "admin"

    @asynccontextmanager
    async def begin(self):
        yield


@asynccontextmanager
async def session():
    yield Session()


async def test_one_failing_pair_does_not_stop_the_rest(monkeypatch):
    def book(name):
        return SimpleNamespace(work=SimpleNamespace(id=name))

    async def load(_):
        return []

    async def merge_one(_db, _actor, source_id, _target):
        if source_id == "broken":
            raise RuntimeError("database refused")
        return True

    monkeypatch.setattr("app.config.get_settings", lambda: SimpleNamespace(recovery_mode=False))
    monkeypatch.setattr("app.db.session.session_factory", lambda: session)
    monkeypatch.setattr(duplicate_books, "load", load)
    monkeypatch.setattr(
        duplicate_books,
        "pairs",
        lambda _: [(book("broken"), book("a")), (book("plague"), book("b"))],
    )
    monkeypatch.setattr(duplicate_books, "merge_one", merge_one)

    assert await duplicate_books.run() == 1
