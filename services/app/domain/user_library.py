"""Per-user isolated library membership over shared on-disk files."""

from uuid import UUID

from sqlalchemy import exists, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.db.models import (
    AcquisitionIntent,
    AcquisitionReason,
    AssetContains,
    LibraryAsset,
    User,
    UserLibraryItem,
    Version,
    Work,
)
from app.domain.work_graph import canonical_work, family_ids


def user_library_clause(user_id: UUID, work_col, medium_col):
    """True when the user owns this work + medium in their isolated library."""
    w = aliased(Work)
    return exists(
        select(1)
        .select_from(UserLibraryItem)
        .outerjoin(w, w.id == work_col)
        .where(
            UserLibraryItem.user_id == user_id,
            UserLibraryItem.medium == medium_col,
            or_(
                UserLibraryItem.work_id == work_col,
                UserLibraryItem.work_id == w.redirect_to,
            ),
        )
    )


def asset_in_user_library_clause(user_id: UUID):
    """True when LibraryAsset belongs to a work + medium in the user's library."""
    ac = aliased(AssetContains)
    w = aliased(Work)
    return exists(
        select(1)
        .select_from(ac)
        .outerjoin(w, w.id == ac.work_id)
        .join(
            UserLibraryItem,
            (UserLibraryItem.user_id == user_id)
            & (UserLibraryItem.medium == LibraryAsset.medium)
            & or_(
                UserLibraryItem.work_id == ac.work_id,
                UserLibraryItem.work_id == w.redirect_to,
            ),
        )
        .where(ac.asset_id == LibraryAsset.id)
    )


async def user_has_library_item(
    db: AsyncSession, user_id: UUID, work_id: UUID, medium: str
) -> bool:
    if medium not in {"ebook", "audio"}:
        return False
    canonical = await canonical_work(db, work_id)
    target_id = canonical.id if canonical else work_id
    return bool(
        await db.scalar(
            select(UserLibraryItem.work_id)
            .where(
                UserLibraryItem.user_id == user_id,
                UserLibraryItem.medium == medium,
                UserLibraryItem.work_id.in_(family_ids(target_id)),
            )
            .limit(1)
        )
    )


async def user_owns_asset(db: AsyncSession, user_id: UUID, asset: LibraryAsset) -> bool:
    if asset.medium not in {"ebook", "audio"}:
        return False
    work_ids = list(
        await db.scalars(
            select(AssetContains.work_id).where(AssetContains.asset_id == asset.id)
        )
    )
    if asset.version_id:
        version_work = await db.scalar(
            select(Version.work_id).where(Version.id == asset.version_id)
        )
        if version_work and version_work not in work_ids:
            work_ids.append(version_work)
    for work_id in work_ids:
        if await user_has_library_item(db, user_id, work_id, asset.medium):
            return True
    return False


async def grant_user_library_item(
    db: AsyncSession, user_id: UUID, work_id: UUID, medium: str
) -> None:
    """Add a work + medium to a user's isolated library (idempotent)."""
    if medium not in {"ebook", "audio"}:
        return
    canonical = await canonical_work(db, work_id)
    target_id = canonical.id if canonical else work_id
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        await db.execute(
            pg_insert(UserLibraryItem)
            .values(user_id=user_id, work_id=target_id, medium=medium)
            .on_conflict_do_nothing(
                index_elements=["user_id", "work_id", "medium"]
            )
        )
        return
    existing = await db.get(UserLibraryItem, (user_id, target_id, medium))
    if not existing:
        db.add(UserLibraryItem(user_id=user_id, work_id=target_id, medium=medium))


async def grant_unclaimed_to_admins(
    db: AsyncSession, work_id: UUID, medium: str
) -> None:
    """When a folder scan finds an unrequested book, add it only to admin libraries."""
    if medium not in {"ebook", "audio"}:
        return
    canonical = await canonical_work(db, work_id)
    target_id = canonical.id if canonical else work_id
    fam = family_ids(target_id)
    already_owned = await db.scalar(
        select(UserLibraryItem.user_id)
        .where(
            UserLibraryItem.work_id.in_(fam),
            UserLibraryItem.medium == medium,
        )
        .limit(1)
    )
    if already_owned:
        return
    active_request = await db.scalar(
        select(AcquisitionIntent.id)
        .join(AcquisitionReason, AcquisitionReason.intent_id == AcquisitionIntent.id)
        .where(
            AcquisitionIntent.work_id.in_(fam),
            AcquisitionReason.active.is_(True),
        )
        .limit(1)
    )
    if active_request:
        return
    admin_ids = list(
        await db.scalars(
            select(User.id).where(User.role == "admin", User.active.is_(True))
        )
    )
    for admin_id in admin_ids:
        await grant_user_library_item(db, admin_id, target_id, medium)
