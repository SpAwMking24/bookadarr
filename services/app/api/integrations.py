from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field, SecretStr, field_validator
from sqlalchemy import select, update

from app.adapters.audiobookshelf import Audiobookshelf
from app.adapters.contracts import AdapterError
from app.adapters.grimmory import Grimmory
from app.adapters.http import configured_url
from app.api.dependencies import Admin, Database
from app.api.operations import OperationView
from app.config import get_settings
from app.db.models import (
    AuditEvent,
    ImportDestination,
    Integration,
    Library,
    LibraryGrant,
    Operation,
)
from app.domain.operations import enqueue_sync
from app.security import decrypt_secrets, encrypt_secrets

router = APIRouter(prefix="/integrations", tags=["integrations"])


class ABSConnectionInput(BaseModel):
    kind: Literal["audiobookshelf", "grimmory"] = "audiobookshelf"
    name: str = Field(min_length=1, max_length=120, pattern=r"\S")
    base_url: str = Field(max_length=2000)
    public_url: str | None = Field(default=None, max_length=2000)
    token: SecretStr | None = Field(default=None, min_length=1, max_length=8192)
    username: SecretStr | None = Field(default=None, min_length=1, max_length=200)
    password: SecretStr | None = Field(default=None, min_length=1, max_length=1000)
    enabled: bool = True

    @field_validator("base_url", "public_url")
    @classmethod
    def validate_endpoint(cls, value):
        return configured_url(value) if value is not None else None


class ConnectionView(BaseModel):
    id: UUID
    kind: str
    name: str
    base_url: str
    public_url: str
    enabled: bool
    status: str
    has_token: bool
    version: str | None
    scan_supported: bool
    last_error: str | None
    last_success_at: datetime | None
    library_count: int | None = None
    book_count: int | None = None


def connection_view(value: Integration) -> ConnectionView:
    return ConnectionView(
        id=value.id,
        kind=value.kind,
        name=value.name,
        base_url=value.base_url,
        public_url=value.config.get("public_url") or value.base_url,
        enabled=value.enabled,
        status=value.status,
        has_token=bool(value.encrypted_secrets),
        version=value.capabilities.get("version"),
        scan_supported="scan" in value.capabilities.get("operations", []),
        last_error=value.last_error,
        last_success_at=value.last_success_at,
        library_count=value.capabilities.get("library_count"),
        book_count=value.capabilities.get("book_count"),
    )


async def connection_or_404(db, identifier):
    value = await db.get(Integration, identifier)
    if (
        not value
        or value.deleted_at
        or value.owner_id
        or value.kind not in {"audiobookshelf", "grimmory"}
    ):
        raise HTTPException(404, "Connection not found")
    return value


@router.get("", response_model=list[ConnectionView])
async def connections(admin: Admin, db: Database):
    records = (
        await db.scalars(
            select(Integration)
            .where(
                Integration.owner_id.is_(None),
                Integration.deleted_at.is_(None),
                Integration.kind.in_(["audiobookshelf", "grimmory"]),
            )
            .order_by(Integration.name)
        )
    ).all()
    return [connection_view(record) for record in records]


class ConnectionCheck(BaseModel):
    library_count: int
    book_count: int
    version: str | None


def connection_secrets(body: ABSConnectionInput, saved: dict | None = None) -> dict:
    saved = saved or {}
    if body.kind == "grimmory":
        if body.token:
            raise HTTPException(422, "Grimmory uses a username and password")
        username = body.username.get_secret_value() if body.username else saved.get("username")
        password = body.password.get_secret_value() if body.password else saved.get("password")
        if not username or not password:
            raise HTTPException(422, "Enter the Grimmory username and password")
        return {"username": username, "password": password}
    if body.username or body.password:
        raise HTTPException(422, "Audiobookshelf uses an API token")
    token = body.token.get_secret_value() if body.token else saved.get("token")
    if not token:
        raise HTTPException(422, "Enter an Audiobookshelf API token")
    return {"token": token}


async def inspect_connection(kind: str, endpoint: str, secrets: dict):
    client_type = Grimmory if kind == "grimmory" else Audiobookshelf
    credential = secrets if kind == "grimmory" else secrets["token"]
    try:
        async with client_type(endpoint, credential) as client:
            capabilities, _ = await client.authorize()
            libraries = await client.libraries()
            total = 0
            for library in libraries:
                _, count = await client.page(library["id"], 0)
                total += count
        return {
            **capabilities.model_dump(mode="json"),
            "library_count": len(libraries),
            "book_count": total,
        }
    except AdapterError as error:
        raise HTTPException(422, str(error)) from error


@router.post("/check", response_model=ConnectionCheck)
async def check_connection(
    body: ABSConnectionInput, admin: Admin, db: Database, integration_id: UUID | None = None
):
    saved = None
    if integration_id:
        record = await connection_or_404(db, integration_id)
        if record.kind != body.kind:
            raise HTTPException(422, "A connection cannot change library apps")
        saved = decrypt_secrets(record.encrypted_secrets)
    return await inspect_connection(body.kind, body.base_url, connection_secrets(body, saved))


@router.post("", response_model=ConnectionView, status_code=201)
async def create_connection(body: ABSConnectionInput, admin: Admin, db: Database):
    secrets = connection_secrets(body)
    capabilities = await inspect_connection(body.kind, body.base_url, secrets)
    record = Integration(
        kind=body.kind,
        name=body.name.strip(),
        base_url=body.base_url,
        config={"public_url": body.public_url or body.base_url, "created_by": str(admin.id)},
        encrypted_secrets=encrypt_secrets(secrets),
        enabled=body.enabled,
        status="connected",
        capabilities=capabilities,
    )
    db.add(record)
    await db.flush()
    db.add(AuditEvent(actor_id=admin.id, action="integration.created", entity_id=record.id))
    await db.commit()
    return connection_view(record)


@router.put("/{integration_id}", response_model=ConnectionView)
async def update_connection(
    integration_id: UUID, body: ABSConnectionInput, admin: Admin, db: Database
):
    record = await connection_or_404(db, integration_id)
    if record.kind != body.kind:
        raise HTTPException(422, "A connection cannot change library apps")
    generation = record.credential_generation
    saved_secrets = decrypt_secrets(record.encrypted_secrets)
    secrets = connection_secrets(body, saved_secrets)
    capabilities = await inspect_connection(body.kind, body.base_url, secrets)
    await db.refresh(record, with_for_update=True)
    if record.deleted_at or record.credential_generation != generation:
        raise HTTPException(409, "Connection changed while checking. Try again.")
    access_changed = (
        record.base_url != body.base_url
        or saved_secrets != secrets
        or record.enabled != body.enabled
    )
    record.name, record.base_url, record.enabled = body.name.strip(), body.base_url, body.enabled
    record.config = {**record.config, "public_url": body.public_url or body.base_url}
    if body.token or body.username or body.password:
        record.encrypted_secrets = encrypt_secrets(secrets)
    if access_changed:
        record.credential_generation += 1
        record.lease_token, record.lease_until = None, None
        record.status, record.last_error, record.next_sync_at = "connected", None, None
        # Display-only edits must not hide libraries or invalidate verified routes.
        # Access changes still require a complete inventory under the new credentials.
        await db.execute(
            update(Library).where(Library.integration_id == record.id).values(accessible=False)
        )
    record.capabilities = capabilities
    db.add(AuditEvent(actor_id=admin.id, action="integration.updated", entity_id=record.id))
    await db.commit()
    return connection_view(record)


@router.post("/{integration_id}/test", response_model=ConnectionView)
async def test_connection(integration_id: UUID, admin: Admin, db: Database):
    record = await connection_or_404(db, integration_id)
    if not record.enabled:
        raise HTTPException(409, "Enable this connection before testing it")
    generation, endpoint, kind = record.credential_generation, record.base_url, record.kind
    secrets = decrypt_secrets(record.encrypted_secrets)
    credential = secrets if kind == "grimmory" else secrets["token"]
    client_type = Grimmory if kind == "grimmory" else Audiobookshelf
    await db.rollback()
    try:
        async with client_type(endpoint, credential) as client:
            capabilities, _ = await client.authorize()
            libraries = await client.libraries()
            book_count = 0
            for library in libraries:
                _, count = await client.page(library["id"], 0)
                book_count += count
        status, message = "connected", None
    except AdapterError as error:
        capabilities, status, message = None, error.kind.value, str(error)
    record = await connection_or_404(db, integration_id)
    await db.refresh(record, with_for_update=True)
    if record.deleted_at or record.credential_generation != generation:
        raise HTTPException(409, "Connection settings changed while the test was running")
    record.status, record.last_error = status, message
    if capabilities:
        record.capabilities = {
            **capabilities.model_dump(mode="json"),
            "library_count": len(libraries),
            "book_count": book_count,
        }
    await db.commit()
    return connection_view(record)


@router.post("/{integration_id}/sync", response_model=OperationView, status_code=202)
async def sync_connection(
    integration_id: UUID,
    admin: Admin,
    db: Database,
    idempotency_key: str = Header(min_length=8, max_length=200),
):
    record = await connection_or_404(db, integration_id)
    if not record.enabled or get_settings().recovery_mode:
        raise HTTPException(409, "Sync is paused or this connection is disabled")
    operation = await enqueue_sync(db, admin.id, record.id, idempotency_key)
    record.next_sync_at = datetime.now(UTC)
    await db.commit()
    return operation


@router.get("/{integration_id}/sync/{operation_id}", response_model=OperationView)
async def sync_status(integration_id: UUID, operation_id: UUID, admin: Admin, db: Database):
    await connection_or_404(db, integration_id)
    # Sync jobs are shared per connection, including scheduled jobs owned by the
    # first admin. Permit admins to observe only this connection's library sync.
    operation = await db.scalar(
        select(Operation).where(
            Operation.id == operation_id,
            Operation.integration_id == integration_id,
            Operation.kind == "library.sync",
        )
    )
    if not operation:
        raise HTTPException(
            404, "Library sync no longer available. Refresh libraries or sync again."
        )
    return operation


class LocalFoldersView(BaseModel):
    integration_id: UUID | None
    libraries: list[dict]
    destinations_moved: int
    verifications_started: int
    disabled_connections: list[str]


async def move_requests(db, integration_id, replaced, by_medium):
    """Point requests and downloads at the folder libraries instead of the old ones.

    A request remembers the library it should land in. Once the old library
    connection is disabled those requests show as unavailable, so each one moves
    to the folder library that now holds that format.
    """
    from app.db.models import (
        AcquisitionIntent,
        AcquisitionReservation,
        ImportEntry,
        MonitoredRelease,
    )

    current = set(
        (await db.scalars(select(Library.id).where(Library.integration_id == integration_id))).all()
    )

    def target(medium, value):
        if not value:
            return None
        try:
            old = UUID(str(value))
        except ValueError:
            return None
        if old in current:
            return None
        return replaced.get((medium, old)) or by_medium.get(medium)

    for model in (AcquisitionIntent, ImportEntry, MonitoredRelease):
        rows = (
            await db.scalars(
                select(model).where(
                    model.specification.has_key("ebook_library_id")
                    | model.specification.has_key("audio_library_id")
                )
            )
        ).all()
        for row in rows:
            spec = dict(row.specification or {})
            changed = False
            for medium in ("ebook", "audio"):
                new = target(medium, spec.get(medium + "_library_id"))
                if new:
                    spec[medium + "_library_id"] = str(new)
                    changed = True
            if changed:
                row.specification = spec
    reservations = (
        await db.scalars(
            select(AcquisitionReservation).where(
                AcquisitionReservation.destination_id.is_not(None),
                AcquisitionReservation.destination_id.not_in(current),
                AcquisitionReservation.state.in_(["planned", "selected", "committed"]),
            )
        )
    ).all()
    for reservation in reservations:
        medium = (reservation.requirements or {}).get("medium")
        new = replaced.get((medium, reservation.destination_id)) or by_medium.get(medium)
        if not new and len(set(by_medium.values())) == 1:
            new = next(iter(by_medium.values()))
        if new:
            reservation.destination_id, reservation.scope = new, str(new)
    await db.flush()


def folder_libraries(media):
    """Describe each library folder; the same path always gets the same library id."""
    import re

    libraries = []
    for path, kinds in sorted(media.items()):
        name = (
            "Books"
            if kinds == {"ebook", "audio"}
            else "Ebooks"
            if kinds == {"ebook"}
            else "Audiobooks"
        )
        slug = re.sub(r"[^A-Za-z0-9_-]+", "-", path.strip("/"))[-50:].strip("-") or "library"
        libraries.append({"id": slug, "name": name, "path": path})
    names = [library["name"] for library in libraries]
    for library in libraries:
        if names.count(library["name"]) > 1:
            library["name"] = f"{library['name']} ({library['path']})"[:200]
    return libraries


class LibraryFoldersInput(BaseModel):
    ebook: str | None = Field(default=None, max_length=1024)
    audio: str | None = Field(default=None, max_length=1024)
    magazine: str | None = Field(default=None, max_length=1024)
    podcast: str | None = Field(default=None, max_length=1024)


@router.get("/library-folders", include_in_schema=False)
def media_folder_settings(admin: Admin):
    from app.domain import media_folders

    paths = media_folders.read()
    if not paths.get("magazine") and media_folders.DEFAULT_MAGAZINES.is_dir():
        paths["magazine"] = str(media_folders.DEFAULT_MAGAZINES)
    return paths


def prepare_folder(path, roots):
    """A writable folder inside a mounted volume, created when it does not exist yet."""
    import os
    from pathlib import Path

    folder = Path(path)
    root = next((root for root in roots if folder.is_relative_to(root)), None)
    if not root:
        mounted = ", ".join(str(root) for root in roots) or "none"
        raise HTTPException(
            422,
            f"{path} is not inside a folder shared with Bookadarr (found: {mounted}). "
            "Add it to volumes in your compose file, then restart.",
        )
    try:
        if folder.resolve() != folder:
            raise HTTPException(422, "Select a mounted folder, not a symbolic link.")
        folder.mkdir(parents=True, exist_ok=True)
        # A symlink could point outside the shared folders.
        inside = folder.resolve(strict=True).is_relative_to(root)
        writable = os.access(folder, os.R_OK | os.W_OK | os.X_OK)
    except OSError:
        inside, writable = True, False
    if not inside:
        raise HTTPException(422, f"{path} points outside the folders shared with Bookadarr.")
    if not writable:
        raise HTTPException(
            422,
            f"Bookadarr cannot write to {path}. Set PUID and PGID to the owner of that folder, "
            "or give that user write access.",
        )


@router.post("/library-folders", response_model=LocalFoldersView, include_in_schema=False)
async def choose_library_folders(body: LibraryFoldersInput, admin: Admin, db: Database):
    """Keep shared media paths separate from the book scan and import destinations."""
    import asyncio
    from pathlib import Path

    from pydantic import ValidationError

    from app.adapters.local_library import LOCAL_URL, encode_token
    from app.api.library_folders import FolderInput, choose
    from app.domain import media_folders
    from app.domain.download_folders import browse_roots
    from app.importing.destination_view import view
    from app.importing.storage import storage_settings

    settings = await storage_settings(db)
    chosen = {}
    for medium in ("ebook", "audio", "magazine", "podcast"):
        if value := (getattr(body, medium) or "").strip():
            try:
                chosen[medium] = FolderInput.worker_folder(value)
            except (ValueError, ValidationError) as error:
                raise HTTPException(422, "Use a full folder path, such as /data/ebooks") from error
    changes = {m: chosen.pop(m, "") for m in ("magazine", "podcast") if m in body.model_fields_set}
    if not chosen and not changes:
        raise HTTPException(422, "Choose at least one library folder")
    paths = media_folders.read()
    for medium, path in changes.items():
        if path:
            paths[medium] = path
        else:
            paths.pop(medium, None)
    magazine = Path(paths.get("magazine", media_folders.DEFAULT_MAGAZINES))
    podcast = Path(paths["podcast"]) if paths.get("podcast") else None
    if podcast and (magazine.is_relative_to(podcast) or podcast.is_relative_to(magazine)):
        raise HTTPException(422, "Choose separate magazine and podcast folders.")
    for path in filter(None, changes.values()):
        for source in (Path("/data/downloads"), *settings.import_sources.values()):
            if Path(path).is_relative_to(source) or source.is_relative_to(path):
                raise HTTPException(422, "Choose a library folder separate from downloads.")
    for book in [*settings.import_destinations.values(), *chosen.values()]:
        for extra in (magazine, podcast):
            if extra and (extra.is_relative_to(book) or Path(book).is_relative_to(extra)):
                raise HTTPException(
                    422, "Keep magazines and podcasts outside scanned book folders."
                )
    volumes = await asyncio.to_thread(browse_roots, settings, include_libraries=True)
    for path in set(chosen.values()) | set(filter(None, changes.values())):
        await asyncio.to_thread(prepare_folder, path, volumes)
    if not chosen:
        await asyncio.to_thread(media_folders.write, paths)
        return LocalFoldersView(
            integration_id=None,
            libraries=[],
            destinations_moved=0,
            verifications_started=0,
            disabled_connections=[],
        )
    rows = (
        await db.scalars(
            select(ImportDestination).where(
                ImportDestination.deleted_at.is_(None),
                ImportDestination.workflow == "library",
            )
        )
    ).all()
    media = {}
    for row in rows:
        if row.medium not in chosen and row.root_key in settings.import_destinations:
            path = str(settings.import_destinations[row.root_key])
            media.setdefault(path, set()).add(row.medium)
    for medium, path in chosen.items():
        media.setdefault(path, set()).add(medium)
    libraries = folder_libraries(media)
    token = encode_token(libraries)
    capabilities = await inspect_connection("audiobookshelf", LOCAL_URL, {"token": token})
    record = await local_connection(db)
    if record:
        record.encrypted_secrets = encrypt_secrets({"token": token})
        record.enabled, record.status, record.last_error = True, "connected", None
        record.credential_generation += 1
    else:
        record = Integration(
            kind="audiobookshelf",
            name="Bookadarr folders",
            base_url=LOCAL_URL,
            config={"public_url": LOCAL_URL, "created_by": str(admin.id), "local_folders": True},
            encrypted_secrets=encrypt_secrets({"token": token}),
            enabled=True,
            status="connected",
        )
        db.add(record)
    record.capabilities = capabilities
    await db.flush()
    by_path = {}
    for library in libraries:
        row = await db.scalar(
            select(Library).where(
                Library.integration_id == record.id, Library.external_id == library["id"]
            )
        )
        if not row:
            row = Library(integration_id=record.id, external_id=library["id"], name=library["name"])
            db.add(row)
        row.name, row.accessible = library["name"], True
        await db.flush()
        by_path[library["path"]] = row.id
    await db.commit()
    for medium, path in chosen.items():
        existing = await db.scalar(
            select(ImportDestination).where(ImportDestination.root_key == f"library-{medium}")
        ) or next((row for row in rows if row.medium == medium), None)
        if existing:
            await db.refresh(existing)
            if (
                not existing.deleted_at
                and existing.library_id == by_path[path]
                and existing.backend_path == path
            ):
                continue
        await choose(
            medium,
            FolderInput(
                library_id=by_path[path],
                backend_path=path,
                local_path=path,
                destination_id=existing.id if existing and not existing.deleted_at else None,
                expected_revision=(await view(db, existing)).revision if existing else None,
                automatic=True,
            ),
            admin,
            db,
        )
    # Verify the folders with any connected download client and read the books already there.
    result = await use_local_folders(admin, db)
    if changes:
        await asyncio.to_thread(media_folders.write, paths)
    return result


async def local_connection(db):
    from app.adapters.local_library import LOCAL_URL

    return await db.scalar(
        select(Integration).where(
            Integration.owner_id.is_(None),
            Integration.deleted_at.is_(None),
            Integration.kind == "audiobookshelf",
            Integration.base_url == LOCAL_URL,
        )
    )


@router.post("/local-folders", response_model=LocalFoldersView, include_in_schema=False)
async def use_local_folders(admin: Admin, db: Database):
    """Use Bookadarr's own folders as the library instead of Audiobookshelf or Grimmory.

    Every library folder Bookadarr already imports into becomes a Bookadarr folder
    library, the folders are re-pointed at it and re-verified, and the old library
    server connections are disabled (not deleted). Files are never moved or changed.
    """
    from uuid import uuid4

    from app.adapters.local_library import LOCAL_URL, encode_token, is_local
    from app.domain.downloaders import TRANSFER_KINDS
    from app.importing.destination_view import view
    from app.importing.storage import storage_settings
    from app.jobs.queue import enqueue

    settings = await storage_settings(db)
    destinations = (
        await db.scalars(
            select(ImportDestination).where(
                ImportDestination.deleted_at.is_(None),
                ImportDestination.workflow == "library",
            )
        )
    ).all()
    roots = {
        row.root_key: settings.import_destinations[row.root_key]
        for row in destinations
        if row.root_key in settings.import_destinations
    }
    if not roots:
        raise HTTPException(422, "Add a library folder first, then switch to Bookadarr folders")
    media = {}
    for row in destinations:
        if row.root_key in roots:
            media.setdefault(str(roots[row.root_key]), set()).add(row.medium)
    libraries = folder_libraries(media)
    token = encode_token(libraries)
    existing = await local_connection(db)
    capabilities = await inspect_connection("audiobookshelf", LOCAL_URL, {"token": token})
    if existing:
        record = existing
        record.encrypted_secrets = encrypt_secrets({"token": token})
        record.enabled, record.status, record.last_error = True, "connected", None
        record.capabilities = capabilities
        record.credential_generation += 1
    else:
        record = Integration(
            kind="audiobookshelf",
            name="Bookadarr folders",
            base_url=LOCAL_URL,
            config={"public_url": LOCAL_URL, "created_by": str(admin.id), "local_folders": True},
            encrypted_secrets=encrypt_secrets({"token": token}),
            enabled=True,
            status="connected",
            capabilities=capabilities,
        )
        db.add(record)
    await db.flush()
    by_path = {}
    for library in libraries:
        row = await db.scalar(
            select(Library).where(
                Library.integration_id == record.id, Library.external_id == library["id"]
            )
        )
        if not row:
            row = Library(integration_id=record.id, external_id=library["id"], name=library["name"])
            db.add(row)
        row.name, row.accessible = library["name"], True
        await db.flush()
        by_path[library["path"]] = row
    moved, verify, replaced, by_medium = 0, [], {}, {}
    for row in destinations:
        if row.root_key not in roots:
            continue
        target = by_path[str(roots[row.root_key])]
        previous = row.probe or {}
        routes = previous.get("download_routes") or ([previous] if previous else [])
        downloader_ids = [
            item["setup_downloader"]["id"] for item in routes if item.get("setup_downloader")
        ]
        if row.library_id and row.library_id != target.id:
            replaced[(row.medium, row.library_id)] = target.id
        by_medium.setdefault(row.medium, target.id)
        if row.library_id != target.id or row.backend_path != str(roots[row.root_key]):
            row.library_id, row.backend_path = target.id, str(roots[row.root_key])
            row.probe, row.probe_token, row.probe_operation_id = None, None, None
            moved += 1
        verify.append((row, downloader_ids))
    await db.flush()
    disabled = []
    for other in (
        await db.scalars(
            select(Integration).where(
                Integration.owner_id.is_(None),
                Integration.deleted_at.is_(None),
                Integration.kind.in_(["audiobookshelf", "grimmory"]),
                Integration.id != record.id,
                Integration.enabled.is_(True),
            )
        )
    ).all():
        if not is_local(other.base_url):
            other.enabled = False
            disabled.append(other.name)
    await move_requests(db, record.id, replaced, by_medium)
    # People who could see the old libraries keep access to the folder libraries.
    granted = set(
        (
            await db.scalars(
                select(LibraryGrant.user_id)
                .join(Library, Library.id == LibraryGrant.library_id)
                .join(Integration, Integration.id == Library.integration_id)
                .where(
                    Integration.kind.in_(["audiobookshelf", "grimmory"]),
                    Integration.id != record.id,
                )
            )
        ).all()
    )
    for user_id in granted:
        for target in by_path.values():
            if not await db.get(LibraryGrant, (user_id, target.id)):
                db.add(LibraryGrant(user_id=user_id, library_id=target.id))
    db.add(AuditEvent(actor_id=admin.id, action="integration.local_folders", entity_id=record.id))
    await db.flush()
    from app.importing.setup_verification import prepare_probe

    downloaders = (
        await db.scalars(
            select(Integration).where(
                Integration.kind.in_(list(TRANSFER_KINDS)),
                Integration.deleted_at.is_(None),
                Integration.enabled.is_(True),
                Integration.status == "connected",
            )
        )
    ).all()
    started = 0
    for row, preferred in verify:
        if row.probe and row.probe.get("status") == "verified":
            continue
        choice = next(
            (d for d in downloaders if str(d.id) in preferred),
            downloaders[0] if downloaders else None,
        )
        if not choice:
            continue
        try:
            operation = await prepare_probe(
                db,
                destination_id=row.id,
                downloader_id=choice.id,
                downloader_generation=choice.credential_generation,
                expected_revision=(await view(db, row)).revision,
                actor_id=admin.id,
                idempotency_key=f"local-folders:{row.id}:{uuid4()}",
            )
        except HTTPException:
            continue
        operation.job_id = await enqueue(db, "organization.probe", operation_id=str(operation.id))
        started += 1
    await enqueue_sync(db, admin.id, record.id, f"local-folders-sync:{uuid4()}")
    record.next_sync_at = datetime.now(UTC)
    await db.commit()
    return LocalFoldersView(
        integration_id=record.id,
        libraries=libraries,
        destinations_moved=moved,
        verifications_started=started,
        disabled_connections=disabled,
    )
