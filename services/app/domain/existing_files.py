"""A possible library copy can stop a download without proving ownership."""

from sqlalchemy import String, and_, cast, exists, or_, select

from app.db.models import (
    AssetContains,
    Integration,
    Library,
    LibraryAsset,
    ProviderObject,
    ReportedDownloadAsset,
    Work,
)
from app.domain.catalog_titles import credit_key, display_title, display_title_sql
from app.domain.identity import item_part
from app.domain.visibility import visible_library
from app.domain.work_graph import canonical_work, family_ids

REVIEW_COPY = "A possible copy is already in your library. No new download has started."


async def possible_copy(db, user, work_id, spec, media):
    """Check current file observations, not the full_content flag cleared on a lost match.

    Keep this read-only: request previews and dispatch use the same assessment.
    A deliberate unmatch, reported problem or requested upgrade is not a duplicate.
    """
    from app.adapters.audiobookshelf import ABSItem
    from app.domain.acquisition import asset_satisfies

    work = await db.get(Work, work_id)
    if not work:
        return None
    if work.redirect_to:
        work = await canonical_work(db, work.id)
    linked = exists().where(
        AssetContains.asset_id == LibraryAsset.id,
        AssetContains.work_id.in_(family_ids(work.id)),
        AssetContains.part_total.is_(None),
    )
    candidates = await db.execute(
        select(LibraryAsset, linked.label("linked"))
        .join(Library, Library.id == LibraryAsset.library_id)
        .join(Integration, Integration.id == Library.integration_id)
        .where(
            visible_library(user),
            Library.accessible.is_(True),
            Integration.enabled.is_(True),
            LibraryAsset.state == "present",
            LibraryAsset.match_status == "needs-review",
            LibraryAsset.containment.is_(None),
            LibraryAsset.medium.in_(media),
            LibraryAsset.id.not_in(spec.upgrade_from),
            ~exists().where(
                ReportedDownloadAsset.asset_id == LibraryAsset.id,
                ReportedDownloadAsset.owner_id == user.id,
            ),
            ~exists().where(
                ProviderObject.provider.in_(
                    [
                        "abs:" + cast(Integration.id, String),
                        "grimmory:" + cast(Integration.id, String),
                    ]
                ),
                ProviderObject.kind == "item:" + LibraryAsset.medium,
                ProviderObject.external_id == LibraryAsset.external_id,
                ProviderObject.manual_lock.is_(True),
                ProviderObject.work_id.is_(None),
            ),
            or_(
                linked,
                and_(
                    ~exists().where(AssetContains.asset_id == LibraryAsset.id),
                    display_title_sql(LibraryAsset.title) == display_title(work.title),
                ),
            ),
        )
        .order_by(LibraryAsset.id)
    )
    authors = {credit_key(name) for name in work.authors if name}
    for asset, associated in candidates:
        try:
            item = ABSItem.model_validate(asset.metadata_snapshot)
        except ValueError:
            continue
        medium = asset.medium
        if (
            item.invalid
            or item.missing
            or item.unreadable
            or item_part(item)
            or not getattr(item, f"full_{medium}")
            or (medium == "ebook" and item.ebook_supplementary)
            or not getattr(item, medium)
            or not all(file.size > 0 for file in getattr(item, medium))
            or not asset.files
        ):
            continue
        if display_title(item.title) != display_title(work.title):
            continue
        credits = {credit_key(name) for name in item.authors if name}
        if not (authors & credits) and (not associated or (authors and credits)):
            continue
        rule = spec.rule(medium)
        if rule["version_id"] and str(asset.version_id) != rule["version_id"]:
            continue
        # Use currently observed recording details, not the old version's metadata.
        rule["version_id"] = None
        if asset_satisfies(asset, item, 1, rule):
            return asset
    return None
