import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace

from app.domain import list_automation


def test_capped_backoff_retries_then_parks():
    now = datetime(2026, 1, 1, tzinfo=UTC)
    target = SimpleNamespace(slot="ebook")
    progress = {}
    for attempt in range(1, list_automation.MAX_TRIES):
        asyncio.run(
            list_automation.backoff_or_alternate(
                None, None, None, None, target, progress, "ebook", now, capped=True
            )
        )
        assert progress["tries"] == attempt
        assert not progress.get("exhausted")
        assert datetime.fromisoformat(progress["next_at"]) <= now.replace(minute=1)
    asyncio.run(
        list_automation.backoff_or_alternate(
            None, None, None, None, target, progress, "ebook", now, capped=True
        )
    )
    assert progress["exhausted"] is True
    assert datetime.fromisoformat(progress["next_at"]) == now + list_automation.LOOP_PAUSE
