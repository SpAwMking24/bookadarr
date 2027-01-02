import asyncio
from datetime import datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import exists, select

from app.api.dependencies import Admin, Database
from app.config import get_settings
from app.db.models import (
    AcquisitionSelection,
    AutomaticImport,
    DownloadAttempt,
    DownloadInspection,
    FrozenImportPlan,
    ImportDestination,
    ImportEntry,
    ImportRun,
    Operation,
)
from app.domain.operations import transaction_lock
from app.importing.file_editions import attach_file_edition
from app.importing.filesystem import open_verified_file, relative_parts
from app.importing.folder_status import entry_message
from app.importing.inspection import InspectionSnapshot
from app.importing.naming import (
    StrictModel,
)
from app.importing.planning import FreezeInput, FrozenPlanView, assert_admin, owned_inspection
from app.importing.planning import freeze_plan as plan_import_command
from app.importing.storage import import_sources
from app.jobs.queue import enqueue

router = APIRouter(prefix="/organization", tags=["organization"])


class InspectInput(StrictModel):
    source_key: str = Field(pattern=r"^[a-z0-9_-]{1,60}$")
    relative_path: str = Field(min_length=1, max_length=1024)
    completed_download: Literal[True]

    @model_validator(mode="after")
    def valid_path(self):
        relative_parts(self.relative_path)
        return self


class FileEditionInput(StrictModel):
    reviewed_language: str | None = Field(default=None, max_length=20)
    work_id: UUID
    group_key: str = Field(pattern=r"^[a-f0-9]{64}$")
    grouping_revision: str = Field(pattern=r"^[a-f0-9]{64}$")


class DeclineAudioInput(StrictModel):
    attempt_id: UUID
    inspection_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    grouping_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    reviewed_language: str = Field(min_length=1, max_length=20)


class FileEditionView(BaseModel):
    work_id: UUID
    version_id: UUID
    medium: str
    title: str | None
    created: bool


class DownloadContext(BaseModel):
    catalog_language: str | None = None
    attempt_id: UUID
    work_id: UUID
    title: str
    authors: list[str]
    cover_url: str | None
    medium: str
    destination: str | None
    destination_id: UUID | None = None
    mode: str | None
    state: str
    message: str
    can_retry: bool = False
    file_conflicts: list[str] = Field(default_factory=list)
    ignored_paths: list[str] = Field(default_factory=list)


class InspectionView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    created_at: datetime
    operation_id: UUID
    source_key: str
    relative_path: str
    state: str
    message: str
    snapshot: InspectionSnapshot | None = None
    plan_id: UUID | None = None
    download: DownloadContext | None = None


@router.get("/download-roots", response_model=list[str])
async def download_roots(admin: Admin, db: Database):
    return sorted(await import_sources(db))


class DownloadBrowseEntry(BaseModel):
    name: str
    path: str
    kind: Literal["file", "directory"]
    size: int | None = None


class DownloadBrowseView(BaseModel):
    path: str
    parent: str | None
    entries: list[DownloadBrowseEntry]
    truncated: bool


@router.get("/download-files", response_model=DownloadBrowseView)
async def download_files(
    admin: Admin,
    db: Database,
    source_key: str = Query(pattern=r"^[a-z0-9_-]{1,60}$"),
    path: str = Query(default="", max_length=1024),
):
    from app.importing.browsing import browse_downloads

    roots = await import_sources(db)
    if source_key not in roots:
        raise HTTPException(404, "Download root is no longer configured")
    try:
        return await asyncio.to_thread(browse_downloads, roots[source_key], path)
    except (OSError, ValueError) as error:
        raise HTTPException(
            422,
            "Cannot browse this folder. Use an accessible folder inside "
            "the selected download root; symbolic links are not followed.",
        ) from error


@router.post("/inspections", status_code=202, response_model=InspectionView)
async def create_inspection(
    body: InspectInput,
    admin: Admin,
    db: Database,
    idempotency_key: str = Header(min_length=8, max_length=200),
):
    if get_settings().recovery_mode:
        raise HTTPException(409, "Inspection is paused for recovery")
    root = (await import_sources(db)).get(body.source_key)
    if not root:
        raise HTTPException(422, "Select a download root configured on the worker")
    await transaction_lock(db, f"operation:{admin.id}:{idempotency_key}")
    await assert_admin(db, admin.id)
    payload = {**body.model_dump(), "source_path": str(root)}
    operation = await db.scalar(
        select(Operation).where(
            Operation.owner_id == admin.id, Operation.idempotency_key == idempotency_key
        )
    )
    if operation:
        if operation.kind != "organization.inspect" or operation.payload != payload:
            raise HTTPException(409, "This operation key was already used for another command")
        return await db.scalar(
            select(DownloadInspection).where(DownloadInspection.operation_id == operation.id)
        )
    operation = Operation(
        owner_id=admin.id,
        kind="organization.inspect",
        idempotency_key=idempotency_key,
        payload=payload,
    )
    db.add(operation)
    await db.flush()
    row = DownloadInspection(
        owner_id=admin.id,
        operation_id=operation.id,
        source_key=body.source_key,
        source_path=str(root),
        relative_path=body.relative_path,
    )
    db.add(row)
    operation.job_id = await enqueue(db, "organization.inspect", operation_id=str(operation.id))
    await db.commit()
    await db.refresh(row)
    return row


@router.get("/inspections", response_model=list[InspectionView])
async def inspections(admin: Admin, db: Database, offset: int = Query(0, ge=0)):
    # Summary list does not load potentially large file snapshots.
    rows = (
        (
            await db.execute(
                select(
                    DownloadInspection.id,
                    DownloadInspection.created_at,
                    DownloadInspection.operation_id,
                    DownloadInspection.source_key,
                    DownloadInspection.relative_path,
                    DownloadInspection.state,
                    DownloadInspection.message,
                )
                .where(DownloadInspection.owner_id == admin.id)
                .order_by(DownloadInspection.created_at.desc(), DownloadInspection.id)
                .offset(offset)
                .limit(25)
            )
        )
        .mappings()
        .all()
    )
    return [InspectionView.model_validate(row) for row in rows]


@router.get("/inspections/{inspection_id}", response_model=InspectionView)
async def inspection(inspection_id: UUID, admin: Admin, db: Database):
    row = await owned_inspection(db, admin.id, inspection_id)
    value = InspectionView.model_validate(row)
    plan = await db.scalar(
        select(FrozenImportPlan)
        .where(FrozenImportPlan.inspection_id == row.id, FrozenImportPlan.owner_id == admin.id)
        .order_by(
            exists(
                select(ImportRun.id)
                .join(ImportEntry)
                .where(
                    ImportRun.plan_id == FrozenImportPlan.id,
                    ImportEntry.state != "cancelled",
                )
            ).desc(),
            FrozenImportPlan.created_at.desc(),
            FrozenImportPlan.id.desc(),
        )
        .limit(1)
    )
    value.plan_id = plan.id if plan else None
    attempt = await db.scalar(
        select(DownloadAttempt).where(DownloadAttempt.inspection_id == row.id)
    )
    if not attempt:
        return value
    from app.domain.work_graph import canonical_work

    selection = await db.get(AcquisitionSelection, attempt.selection_id)
    work = await canonical_work(db, UUID(selection.frozen["origin_work_id"]))
    destination = await db.get(ImportDestination, selection.destination_id)
    automatic = await db.scalar(
        select(AutomaticImport).where(AutomaticImport.inspection_id == row.id)
    )
    state = automatic.state if automatic else "review"
    message = automatic.message if automatic else "Confirm the files for your requested book."
    if plan:
        entries = list(
            await db.scalars(
                select(ImportEntry)
                .join(ImportRun)
                .where(ImportRun.plan_id == plan.id)
                .order_by(ImportEntry.created_at, ImportEntry.id)
            )
        )
        if entries:
            blocked = next(
                (item for item in entries if item.state in {"held", "cancel-held"}), None
            )
            if blocked:
                state, message = "held", entry_message(blocked)
            elif all(item.state in {"confirmed", "skipped"} for item in entries):
                state, message = "complete", "Imported and available in your library."
            elif all(item.state == "cancelled" for item in entries):
                state, message = "cancelled", "Import stopped. Downloaded files are preserved."
            else:
                current = next(
                    (
                        item
                        for item in entries
                        if item.state not in {"confirmed", "skipped", "cancelled"}
                    ),
                    entries[0],
                )
                state, message = current.state, entry_message(current)
    value.download = DownloadContext(
        catalog_language=work.language,
        attempt_id=attempt.id,
        work_id=work.id,
        title=work.title,
        authors=work.authors,
        cover_url=work.cover_url,
        medium=selection.frozen["requirements"]["medium"],
        destination=destination.backend_path if destination else None,
        destination_id=destination.id if destination else None,
        mode=destination.mode if destination else None,
        state=state,
        message=message,
        can_retry=bool(
            automatic
            and automatic.state == "held"
            and not automatic.import_run_id
            and not automatic.evidence.get("release_rejection")
            and not get_settings().recovery_mode
        ),
        ignored_paths=list((automatic.evidence or {}).get("ignored_paths", []))
        if automatic
        else [],
    )
    if row.state == "ready" and row.snapshot and not plan:
        from app.importing.grouping import current_grouping
        from app.importing.linked_download import file_match

        _, grouping = await current_grouping(db, row)
        value.download.file_conflicts = sorted(
            {
                conflict
                for group in grouping.groups
                for conflict in (await file_match(db, work, selection, row, group)).conflicts
            }
        )
    return value


@router.get("/inspections/{inspection_id}/preview/{index}", response_class=StreamingResponse)
async def preview_download(
    inspection_id: UUID, index: int, revision: str, request: Request, admin: Admin, db: Database
):
    from app.api.listen import _range
    from app.importing.workflow import source_matches

    row = await owned_inspection(db, admin.id, inspection_id)
    snapshot = row.snapshot
    roots = await import_sources(db)
    if (
        row.state != "ready"
        or not snapshot
        or revision != snapshot["revision"]
        or not source_matches(row, roots)
        or row.relative_path != snapshot["relative_path"]
    ):
        raise HTTPException(409, "Download changed. Refresh the review.")
    if not 0 <= index < len(snapshot["files"]):
        raise HTTPException(404, "File not found")
    item = snapshot["files"][index]
    types = {
        "epub": "application/epub+zip",
        "pdf": "application/pdf",
        "cbz": "application/vnd.comicbook+zip",
        "mp3": "audio/mpeg",
        "m4a": "audio/mp4",
        "m4b": "audio/mp4",
        "flac": "audio/flac",
        "ogg": "audio/ogg",
        "opus": "audio/ogg",
        "aac": "audio/aac",
        "wav": "audio/wav",
    }
    mime = types.get(item["extension"].lower().lstrip("."))
    if not mime or item["state"] != "inspected" or item["medium"] not in {"ebook", "audio"}:
        raise HTTPException(422, "This file cannot be previewed")
    size = item["identity"]["size"]
    partial = _range(request.headers.get("range"), size)
    start, end = partial or (0, size - 1)
    try:
        stream = await asyncio.to_thread(
            open_verified_file,
            roots[row.source_key],
            row.relative_path,
            snapshot.get("source_kind", "directory"),
            item,
        )
    except (ValueError, OSError) as exc:
        raise HTTPException(409, "The inspected file is no longer available") from exc

    async def chunks():
        with stream:
            stream.seek(start)
            remaining = end - start + 1
            while remaining:
                data = await asyncio.to_thread(stream.read, min(remaining, 256 * 1024))
                if not data:
                    break
                remaining -= len(data)
                yield data

    headers = {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline" if mime.startswith("audio/") else "attachment",
        "Accept-Ranges": "bytes",
        "Content-Length": str(end - start + 1),
    }
    if partial:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
    return StreamingResponse(
        chunks(), status_code=206 if partial else 200, media_type=mime, headers=headers
    )


@router.post("/inspections/{inspection_id}/decline-audio", status_code=204)
async def decline_audio(inspection_id: UUID, body: DeclineAudioInput, admin: Admin, db: Database):
    """Reject only the reviewed recording, not the request or a shared transfer."""
    from app.db.models import AcquisitionTarget, DownloadRecovery
    from app.domain import download_recovery, download_reviews
    from app.domain.download_attempts import locked
    from app.domain.download_memberships import for_attempt
    from app.domain.recovery_approvals import require_current
    from app.importing.grouping import current_grouping
    from app.importing.linked_download import inspection_match, reviewed_language_matches
    from app.importing.match_evidence import group_evidence

    if get_settings().recovery_mode:
        raise HTTPException(409, "Download changes are paused for recovery")
    await assert_admin(db, admin.id)
    await transaction_lock(db, f"inspection-plan:{inspection_id}")
    row = await db.get(DownloadInspection, inspection_id)
    if not row or row.owner_id != admin.id:
        raise HTTPException(404, "Inspection not found")
    stale = HTTPException(409, "This audio review has changed. Reopen the current request.")
    if (
        row.state != "ready"
        or not row.snapshot
        or row.snapshot["revision"] != body.inspection_revision
    ):
        raise stale
    attempt, selection = await locked(db, body.attempt_id)
    if not attempt or attempt.inspection_id != row.id:
        raise stale
    previous = await db.scalar(
        select(DownloadRecovery).where(DownloadRecovery.selection_id == selection.id)
    )
    # A lost response must not enqueue a second search.
    if previous and previous.evidence.get("declined_audio") == body.model_dump(mode="json"):
        return
    await download_reviews.validate_inspection(db, row.id)
    await require_current(db, "operation", row.operation_id)
    await require_current(db, "selection", selection.id)
    await download_reviews.requester_authority(db, selection)
    target = await db.get(AcquisitionTarget, selection.target_id)
    if (
        attempt.state != "complete"
        or len(await for_attempt(db, attempt.id)) != 1
        or selection.state != "committed"
        or selection.frozen["requirements"]["medium"] != "audio"
        or target.state != "wanted"
        or target.reservation_id != selection.reservation_id
        or (previous and (previous.state != "reconsidered" or previous.evidence.get("reported")))
        or await db.scalar(
            select(FrozenImportPlan.id).where(FrozenImportPlan.inspection_id == row.id)
        )
    ):
        raise stale
    revision, grouping = await current_grouping(db, row)
    if revision != body.grouping_revision or len(grouping.groups) != 1:
        raise stale
    group = grouping.groups[0]
    match = await inspection_match(db, row, group)
    if (
        group.medium != "audio"
        or not match
        or not reviewed_language_matches(
            match, group_evidence(row.snapshot, group), body.reviewed_language
        )
    ):
        raise stale
    await download_recovery.decline_audio(
        db, attempt, selection, admin.id, body.model_dump(mode="json")
    )
    await db.commit()


@router.post("/inspections/{inspection_id}/retry", response_model=InspectionView, status_code=202)
async def retry_download_import(inspection_id: UUID, admin: Admin, db: Database):
    row = await owned_inspection(db, admin.id, inspection_id)
    attempt = await db.scalar(
        select(DownloadAttempt).where(DownloadAttempt.inspection_id == row.id)
    )
    if not attempt:
        raise HTTPException(409, "This inspection is not linked to a completed download")
    from app.importing.automatic import retry_held

    if not await retry_held(db, attempt):
        raise HTTPException(
            409, "This import already has a plan or needs file review; refresh its status"
        )
    await db.commit()
    return await inspection(inspection_id, admin, db)


@router.post(
    "/inspections/{inspection_id}/editions",
    response_model=FileEditionView,
)
async def create_file_edition(
    inspection_id: UUID, body: FileEditionInput, admin: Admin, db: Database
):
    version, created = await attach_file_edition(
        db,
        admin,
        inspection_id,
        body.work_id,
        body.group_key,
        body.grouping_revision,
        reviewed_language=body.reviewed_language,
    )
    await db.commit()
    return FileEditionView(
        work_id=version.work_id,
        version_id=version.id,
        medium=version.medium,
        title=version.title,
        created=created,
    )


@router.post("/inspections/{inspection_id}/plans", response_model=FrozenPlanView, status_code=201)
async def freeze_plan(inspection_id: UUID, body: FreezeInput, admin: Admin, db: Database):
    # A saved language review can outlive a remount. Bind the plan to current
    # identities only after the complete original manifest checks out again.
    row = await plan_import_command(
        db,
        admin,
        inspection_id,
        body,
        recheck=any(selection.reviewed_language for selection in body.selections),
    )
    await db.commit()
    return row


@router.get("/plans/{plan_id}", response_model=FrozenPlanView)
async def frozen_plan(plan_id: UUID, admin: Admin, db: Database):
    row = await db.scalar(
        select(FrozenImportPlan).where(
            FrozenImportPlan.id == plan_id, FrozenImportPlan.owner_id == admin.id
        )
    )
    if not row:
        raise HTTPException(404, "Import plan not found")
    return row
