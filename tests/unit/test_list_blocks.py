import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from app.domain import list_automation, search_pressure


def test_capped_backoff_retries_then_parks(monkeypatch):
    async def calm():
        return 1

    monkeypatch.setattr(search_pressure, "factor", calm)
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
        wait = timedelta(minutes=list_automation.RETRY_WAITS[attempt - 1])
        assert datetime.fromisoformat(progress["next_at"]) == now + wait
    asyncio.run(
        list_automation.backoff_or_alternate(
            None, None, None, None, target, progress, "ebook", now, capped=True
        )
    )
    assert progress["exhausted"] is True
    assert datetime.fromisoformat(progress["next_at"]) == now + list_automation.LOOP_PAUSE


def test_pressure_slows_down_and_shrinks_blocks():
    assert search_pressure.combine(0, 0, False) == 1
    assert search_pressure.combine(2, 1, True) == 5
    assert search_pressure.combine(9, 9, True) == search_pressure.MAX_FACTOR
    assert search_pressure.block_size(5, 1) == 5
    assert search_pressure.block_size(5, 3) == 2
    assert search_pressure.block_size(5, 5) == 1
