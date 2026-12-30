from datetime import UTC, datetime

from app.domain.prowlarr_network import COOLDOWN_MAX, cooldown_seconds, recent_searches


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
