"""How hard the connected sources are pushing back; list downloads slow down to match.

Prowlarr records a rate-limit strike each time it answers 429 (or sends a Retry-After)
and clears them on its next clean reply. slskd's busy replies (429, or 409 on a repeated
search) are recorded here and fade after half an hour. Everything that spaces out retries
reads the same factor, so the app slows down when either service complains and speeds up
again once replies are clean.
"""

import time
from datetime import UTC, datetime

from app.db.models import SourceConnection
from app.db.session import session_factory

MAX_FACTOR = 6
SLSKD_MEMORY = 1800  # seconds a slskd busy reply keeps counting
_slskd_hits: list[float] = []


def note_slskd_busy():
    """Called by the slskd adapter whenever it answers that it is busy."""
    now = time.monotonic()
    _slskd_hits[:] = [hit for hit in _slskd_hits if now - hit < SLSKD_MEMORY]
    _slskd_hits.append(now)


def slskd_strikes():
    now = time.monotonic()
    return len([hit for hit in _slskd_hits if now - hit < SLSKD_MEMORY])


def combine(prowlarr_strikes, slskd_hits, prowlarr_blocked):
    """1 when everything is calm; grows with each recent complaint, capped."""
    factor = 1 + int(prowlarr_strikes) + min(int(slskd_hits), 3) + (1 if prowlarr_blocked else 0)
    return min(factor, MAX_FACTOR)


async def factor():
    async with session_factory()() as db:
        row = await db.get(SourceConnection, "prowlarr")
    strikes = int((row.automation_state or {}).get("rate_strikes", 0)) if row else 0
    blocked = bool(row and row.blocked_until and row.blocked_until > datetime.now(UTC))
    return combine(strikes, slskd_strikes(), blocked)


def block_size(base, pressure):
    """Fewer books at once while sources are complaining."""
    if pressure <= 1:
        return base
    if pressure <= 3:
        return max(1, base // 2)
    return 1
