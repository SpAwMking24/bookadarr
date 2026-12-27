from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from app.domain.automatic_selection import paused_last


def test_busy_source_is_tried_last_until_its_wait_ends():
    now = datetime.now(UTC)
    best, other = (("rank", SimpleNamespace(source_key=key)) for key in ("prowlarr", "slskd"))
    payload = {"paused_sources": {"prowlarr": (now + timedelta(seconds=60)).isoformat()}}
    assert paused_last([best, other], payload, now) == [other, best]
    assert paused_last([best, other], payload, now + timedelta(seconds=61)) == [best, other]
    assert paused_last([best, other], {}, now) == [best, other]
