"""Check due publications without holding a database connection during network I/O."""

import asyncio
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import select

from app.api import magazines
from app.config import get_settings
from app.db.models import MagazineSubscription
from app.db.session import session_factory


async def refresh():
    if get_settings().recovery_mode or not get_settings().download_dispatch_enabled:
        return
    for name in magazines.ARCHIVES:
        async with session_factory()() as db, db.begin():
            now = datetime.now(UTC)
            row = await db.scalar(
                select(MagazineSubscription)
                .where(
                    MagazineSubscription.publication == name,
                    MagazineSubscription.next_check <= now,
                    MagazineSubscription.torrent.is_(None),
                )
                .with_for_update(skip_locked=True)
            )
            if not row:
                continue
            # A failed worker can be reclaimed after the bounded PDF transfer.
            lease = now + timedelta(minutes=10)
            row.next_check = lease
            uid, cursor = row.id, row.last_issue
        error = None
        delay = timedelta(hours=1)
        try:
            issues = await asyncio.to_thread(magazines.archive, name, fresh_only=True)
            new = sorted(
                (i for i in issues if magazines.issue_number(i) > cursor),
                key=magazines.issue_number,
            )
            if new:
                async with session_factory()() as db:
                    current = await db.get(MagazineSubscription, uid)
                    if not current or current.next_check != lease:
                        continue
                await asyncio.to_thread(magazines.save_issue, name, new[0])
                cursor = magazines.issue_number(new[0])
                if len(new) > 1:
                    delay = timedelta(0)
        except HTTPException as exc:
            error = str(exc.detail)
            delay = timedelta(minutes=15)
        async with session_factory()() as db, db.begin():
            row = await db.get(MagazineSubscription, uid, with_for_update=True)
            if row and row.next_check == lease:
                row.last_issue = cursor
                row.checked_at = datetime.now(UTC)
                row.last_error = error
                row.next_check = row.checked_at + delay

    from app.domain.magazine_torrents import refresh_torrents

    await refresh_torrents()
