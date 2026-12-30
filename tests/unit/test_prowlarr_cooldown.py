from datetime import UTC, datetime

from app.domain.prowlarr_network import COOLDOWN_MAX, cooldown_seconds, recent_searches


def test_budget_and_independent_release_waits(monkeypatch):
    from datetime import timedelta
    from types import SimpleNamespace

    import pytest

    from app.adapters.contracts import AdapterError
    from app.domain import prowlarr_network as network
    from app.domain.automatic_selection import paused_last

    now = datetime.now(UTC)
    monkeypatch.setattr(network, "HOURLY_SEARCHES", 25)
    row = SimpleNamespace(automation_state={"searches": [now.timestamp()] * 25})
    network.check_window(row, 8, now, False)
    with pytest.raises(AdapterError) as exc:
        network.check_window(row, 8, now, True)
    assert exc.value.retry_after == 3600
    network.check_window(row, 8, now + timedelta(hours=1), True)
    items = [
        (0, SimpleNamespace(source_key="prowlarr", release_snapshot={"indexer_id": i}))
        for i in ("7", "8")
    ]
    payload = {"paused_sources": {"prowlarr:7": (now + timedelta(minutes=1)).isoformat()}}
    assert paused_last(items, payload, now) == items[::-1]


def test_recovery_paces_workers_and_then_restores_normal_interval(monkeypatch):
    from datetime import timedelta
    from types import SimpleNamespace

    from app.domain import prowlarr_network as network

    now = datetime.now(UTC)
    row = SimpleNamespace(blocked_until=now)
    monkeypatch.setattr(network, "REQUEST_INTERVAL", 5)
    assert network.recovery_interval(row, now) == 15
    assert network.recovery_interval(row, now + timedelta(minutes=5)) == 5
    monkeypatch.setattr(network, "REQUEST_INTERVAL", 30)
    assert network.recovery_interval(row, now) == 30


def test_cooldown_escalates_and_caps():
    assert [cooldown_seconds(n) for n in (1, 2, 3, 4)] == [300, 600, 1200, 2400]
    assert cooldown_seconds(10) == COOLDOWN_MAX


def test_only_the_last_hour_counts_towards_the_search_budget():
    now = datetime(2026, 1, 1, 12, tzinfo=UTC)
    sent = [now.timestamp() - age for age in (7200, 3601, 1800, 5)]
    assert recent_searches({"searches": sent}, now) == sent[2:]
    assert recent_searches(None, now) == []
