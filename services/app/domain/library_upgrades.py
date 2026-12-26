"""Look for a reader's preferred format of books they already own. Off unless chosen.

An upgrade is an ordinary automatic request that ignores the owned copies. Those copies are
never changed or removed; the reader and player simply pick the better one afterwards.
"""

from collections import defaultdict
from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import func, or_, select

from app.config import get_settings
from app.db.models import (
    AcquisitionIntent,
    AcquisitionReason,
    AcquisitionSelection,
    AssetContains,
    Integration,
    Library,
    LibraryAsset,
    LibraryUpgrade,
    Operation,
    ReaderSettings,
    ReadingProgress,
    User,
    Version,
    Work,
)
from app.db.session import session_factory
from app.domain import acquisition
from app.domain.release_profiles import profile_snapshot
from app.domain.request_constraints import PRIMARY_FORMATS
from app.domain.user_library import asset_in_user_library_clause
from app.domain.visibility import visible_library

START_PER_RUN = 2
ACTIVE_LIMIT = 2
CHECK_AGAIN = timedelta(days=30)
COMICS = {"cbz", "cbr"}


def formats(asset) -> set[str]:
    return {
        str(item.get("format") or PurePosixPath(str(item.get("path", ""))).suffix)
        .lower()
        .lstrip(".")
        for item in asset.files or []
        if isinstance(item, dict)
    }


def preferred(preferences, medium) -> str | None:
    order = preferences.ebook_formats if medium == "ebook" else preferences.audio_formats
    blocked = set(preferences.blocked_formats)
    return next((name for name in order if name not in blocked | COMICS), None)


async def owned_copies(db, user, medium):
    """Available single-book copies grouped by book."""
    works = (
        select(AssetContains.asset_id, func.count().label("size"))
        .group_by(AssetContains.asset_id)
        .subquery()
    )
    rows = await db.execute(
        select(LibraryAsset, Version, func.coalesce(Version.work_id, AssetContains.work_id))
        .join(Library, LibraryAsset.library_id == Library.id)
        .join(Integration, Library.integration_id == Integration.id)
        .outerjoin(Version, LibraryAsset.version_id == Version.id)
        .join(AssetContains, AssetContains.asset_id == LibraryAsset.id)
        .join(works, works.c.asset_id == LibraryAsset.id)
        .where(
            works.c.size == 1,
            LibraryAsset.medium == medium,
            LibraryAsset.state == "present",
            LibraryAsset.full_content.is_(True),
            Library.accessible.is_(True),
            Integration.enabled.is_(True),
            visible_library(user),
            asset_in_user_library_clause(user.id),
        )
    )
    books = defaultdict(list)
    for asset, version, work_id in rows:
        books[work_id].append((asset, version))
    redirects = dict(
        (
            await db.execute(
                select(Work.id, Work.redirect_to).where(
                    Work.id.in_(list(books)), Work.redirect_to.is_not(None)
                )
            )
        ).all()
    )
    for source, target in redirects.items():
        books[target].extend(books.pop(source))
    return books


def needs_upgrade(copies, wanted) -> bool:
    held = [formats(asset) for asset, _ in copies]
    return bool(held) and not any(wanted in item or item & COMICS for item in held)


async def _withdraw(db, user, operation):
    """Stop looking, unless a release has already been handed to the downloader."""
    intent = await db.get(AcquisitionIntent, UUID(operation.payload["intent_id"]))
    if not intent:
        return True
    if await db.scalar(
        select(AcquisitionSelection.id)
        .where(
            AcquisitionSelection.intent_id == intent.id,
            AcquisitionSelection.state.in_(["prepared", "committed"]),
        )
        .limit(1)
    ):
        return False
    await acquisition.acquisition_lock(db, intent.work_id)
    for reason in await db.scalars(
        select(AcquisitionReason).where(
            AcquisitionReason.intent_id == intent.id, AcquisitionReason.active.is_(True)
        )
    ):
        reason.active = False
    await db.flush()
    await acquisition.evaluate(db, user, intent)
    return True


async def _review(db, user, row, books, wanted, enabled, now):
    copies = books.get(row.work_id, [])
    if any(wanted in formats(asset) for asset, _ in copies):
        row.state, row.next_check_at = "done", None
        return
    operation = await db.get(Operation, row.operation_id) if row.operation_id else None
    if operation and enabled and operation.status in {"queued", "running"}:
        return
    if operation and not await _withdraw(db, user, operation):
        return
    row.state, row.next_check_at = "waiting", now + CHECK_AGAIN


async def _start(db, user, work_id, medium, copies, wanted, preferences, row, now):
    from app.domain import quick_add

    version = next((version for _, version in copies if version and version.language), None)
    version = version or next((version for _, version in copies if version), None)
    language = version.language if version else None
    options = {
        "mode": medium,
        "download_constraints": {
            "blocked_formats": sorted(
                (PRIMARY_FORMATS[medium] | set(preferences.blocked_formats)) - {wanted}
            )
        },
        "upgrade_from": sorted((asset.id for asset, _ in copies), key=str),
        **({"language": language} if language else {}),
    }
    if medium == "audio" and version:
        # The same recording, not merely the same book.
        if version.narrators:
            options["required_narrators"] = version.narrators
        if version.abridged is not None:
            options["abridged"] = version.abridged
    operation = await quick_add.begin(
        db,
        user,
        work_id,
        acquisition.RequestOptions.model_validate(options),
        f"library-upgrade:{uuid4()}",
    )
    row = row or LibraryUpgrade(owner_id=user.id, work_id=work_id, medium=medium, round=0)
    row.state, row.operation_id = "active", operation.id
    row.round = (row.round or 0) + 1
    row.started_at, row.next_check_at = now, None
    db.add(row)


async def run_user(db, user, choices, now):
    preferences = (await profile_snapshot(db, user.id)).preferences
    rows = list(await db.scalars(select(LibraryUpgrade).where(LibraryUpgrade.owner_id == user.id)))
    active = sum(row.state == "active" for row in rows)
    started = 0
    for medium, enabled in (
        ("ebook", choices.upgrade_ebooks),
        ("audio", choices.upgrade_audio),
    ):
        mine = {row.work_id: row for row in rows if row.medium == medium}
        if not enabled and not any(row.state == "active" for row in mine.values()):
            continue
        wanted = preferred(preferences, medium)
        books = await owned_copies(db, user, medium)
        for row in mine.values():
            if row.state == "active":
                await _review(db, user, row, books, wanted, enabled and bool(wanted), now)
                active -= row.state != "active"
        if not enabled or not wanted:
            continue
        # A new copy starts from the beginning, so leave books that are being read alone.
        reading = set(
            await db.scalars(
                select(ReadingProgress.asset_id).where(
                    ReadingProgress.user_id == user.id,
                    ReadingProgress.fraction.between(0.005, 0.98),
                )
            )
        )
        for work_id, copies in sorted(
            books.items(), key=lambda item: max(a.created_at for a, _ in item[1]), reverse=True
        ):
            if started >= START_PER_RUN or active >= ACTIVE_LIMIT:
                break
            row = mine.get(work_id)
            if row and (row.state == "active" or row.next_check_at and row.next_check_at > now):
                continue
            if len(copies) > 50 or not needs_upgrade(copies, wanted):
                continue
            if any(asset.id in reading for asset, _ in copies):
                continue
            try:
                async with db.begin_nested():
                    await _start(db, user, work_id, medium, copies, wanted, preferences, row, now)
            except HTTPException:
                # Quota, permission or folder settings; look again on the next run.
                break
            started += 1
            active += 1


async def run():
    from app.domain.prowlarr_network import background_pause

    if get_settings().recovery_mode or await background_pause():
        return
    async with session_factory()() as db:
        owners = list(
            await db.scalars(
                select(ReaderSettings.user_id).where(
                    or_(
                        ReaderSettings.upgrade_ebooks.is_(True),
                        ReaderSettings.upgrade_audio.is_(True),
                        ReaderSettings.user_id.in_(
                            select(LibraryUpgrade.owner_id).where(LibraryUpgrade.state == "active")
                        ),
                    )
                )
            )
        )
    for owner_id in owners:
        async with session_factory()() as db, db.begin():
            user = await db.get(User, owner_id)
            choices = await db.get(ReaderSettings, owner_id)
            if user and choices and user.active and user.role != "viewer":
                await run_user(db, user, choices, datetime.now(UTC))
