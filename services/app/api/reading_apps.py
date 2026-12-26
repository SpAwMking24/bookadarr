"""Feed password, format conversion, Kindle delivery and upgrade choices."""

import asyncio
import re
import secrets
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.api.dependencies import Admin, CurrentUser, Database, Member
from app.api.reader import MEDIA_TYPES, _asset_work, _load_readable_asset
from app.config import get_settings
from app.db.models import MailSettings, ReaderSettings
from app.domain import ebook_files
from app.security import encrypt_secrets, token_hash

router = APIRouter(prefix="/reading-apps", tags=["reading apps"], include_in_schema=False)
EMAIL = r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$"
KINDLE = r"[a-z0-9._+-]+@(free\.)?kindle\.com"
Trimmed = StringConstraints(strip_whitespace=True)


class KindleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: Annotated[str, Trimmed] = Field(default="", max_length=254)


class UpgradeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ebooks: bool
    audio: bool


class MailInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    host: Annotated[str, Trimmed] = Field(
        min_length=1, max_length=253, pattern=r"^[A-Za-z0-9.:-]+$"
    )
    port: int = Field(ge=1, le=65535)
    security: Literal["starttls", "ssl", "none"] = "starttls"
    username: Annotated[str, Trimmed] = Field(default="", max_length=254)
    password: str | None = Field(default=None, max_length=500)
    sender: Annotated[str, Trimmed] = Field(max_length=254, pattern=EMAIL)


class ConvertInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    format: Literal["epub", "azw3", "mobi", "pdf"]


async def _settings(db, user) -> ReaderSettings:
    row = await db.get(ReaderSettings, user.id)
    if not row:
        row = ReaderSettings(user_id=user.id, upgrade_ebooks=False, upgrade_audio=False)
        db.add(row)
        await db.flush()
    return row


@router.get("")
async def overview(user: CurrentUser, db: Database):
    row = await db.get(ReaderSettings, user.id)
    mail = await ebook_files.mail_settings(db)
    return {
        "feed_url": f"{get_settings().public_url.rstrip('/')}/opds",
        "username": user.username,
        "feed_enabled": bool(row and row.feed_token_hash),
        "kindle_email": (row.kindle_email if row else None) or "",
        "upgrade_ebooks": bool(row and row.upgrade_ebooks),
        "upgrade_audio": bool(row and row.upgrade_audio),
        "convert_available": ebook_files.available(),
        "mail_ready": mail is not None,
        "mail_sender": mail["sender"] if mail else None,
        "mail": (
            {key: mail[key] for key in ("host", "port", "security", "username", "sender")}
            | {"password_saved": bool(mail.get("password"))}
            if mail and user.role == "admin"
            else None
        ),
    }


@router.post("/feed-password")
async def create_feed_password(user: CurrentUser, db: Database):
    letters = "abcdefghjkmnpqrstuvwxyz23456789"
    password = "-".join("".join(secrets.choice(letters) for _ in range(4)) for _ in range(4))
    (await _settings(db, user)).feed_token_hash = token_hash(password)
    await db.commit()
    return {"password": password}


@router.delete("/feed-password", status_code=204)
async def remove_feed_password(user: CurrentUser, db: Database):
    (await _settings(db, user)).feed_token_hash = None
    await db.commit()


@router.put("/kindle", status_code=204)
async def save_kindle(body: KindleInput, user: CurrentUser, db: Database):
    email = body.email.lower()
    if email and not (
        re.fullmatch(EMAIL, email) and email.endswith(("@kindle.com", ".kindle.com"))
    ):
        raise HTTPException(422, "Use your Send to Kindle address, which ends in @kindle.com")
    (await _settings(db, user)).kindle_email = email or None
    await db.commit()


@router.put("/upgrades", status_code=204)
async def save_upgrades(body: UpgradeInput, user: Member, db: Database):
    row = await _settings(db, user)
    row.upgrade_ebooks, row.upgrade_audio = body.ebooks, body.audio
    await db.commit()


@router.put("/mail", status_code=204)
async def save_mail(body: MailInput, user: Admin, db: Database):
    previous = await ebook_files.mail_settings(db) or {}
    value = body.model_dump()
    if body.password is None:
        # Never hand a saved password to a different server or account.
        same = all(previous.get(key) == value[key] for key in ("host", "username"))
        if previous.get("password") and not same:
            raise HTTPException(422, "Enter the password again for the new mail server")
        value["password"] = previous.get("password")
    row = await db.get(MailSettings, 1)
    if row:
        row.encrypted = encrypt_secrets(value)
    else:
        db.add(MailSettings(id=1, encrypted=encrypt_secrets(value)))
    await db.commit()


@router.delete("/mail", status_code=204)
async def remove_mail(user: Admin, db: Database):
    if row := await db.get(MailSettings, 1):
        await db.delete(row)
        await db.commit()


@router.post("/mail/test")
async def test_mail(user: Admin, db: Database):
    mail = await ebook_files.mail_settings(db)
    if not mail:
        raise HTTPException(409, "Save the mail settings first")
    await db.rollback()
    try:
        await asyncio.to_thread(
            ebook_files.send_mail,
            mail,
            mail["sender"],
            "Bookadarr test",
            "Bookadarr can send email. Send to Kindle is ready.",
        )
    except ebook_files.Problem as error:
        raise HTTPException(502, str(error)) from error
    return {"message": f"Test email sent to {mail['sender']}"}


def _view(job: ebook_files.Job):
    return {"id": str(job.id), "state": job.state, "message": job.message, "format": job.target}


async def _title(db, asset, info):
    work = await _asset_work(db, asset)
    return work.title if work else asset.title or info["filename"].rsplit(".", 1)[0]


@router.post("/assets/{asset_id}/convert")
async def convert_book(asset_id: UUID, body: ConvertInput, user: CurrentUser, db: Database):
    asset, _, _, info = await _load_readable_asset(db, user, asset_id)
    title = await _title(db, asset, info)
    return _view(
        await ebook_files.start(db, user, asset_id, kind="convert", target=body.format, title=title)
    )


@router.post("/assets/{asset_id}/kindle")
async def send_to_kindle(asset_id: UUID, user: CurrentUser, db: Database):
    row = await db.get(ReaderSettings, user.id)
    if not row or not row.kindle_email:
        raise HTTPException(409, "Add your Kindle address in Settings first")
    mail = await ebook_files.mail_settings(db)
    if not mail:
        raise HTTPException(409, "An administrator needs to add the mail settings first")
    asset, _, _, info = await _load_readable_asset(db, user, asset_id)
    title = await _title(db, asset, info)
    return _view(
        await ebook_files.start(
            db,
            user,
            asset_id,
            kind="kindle",
            target="kindle",
            title=title,
            recipient=row.kindle_email,
            mail=mail,
        )
    )


@router.get("/jobs/{job_id}")
async def job_status(job_id: UUID, user: CurrentUser):
    return _view(ebook_files.find(job_id, user.id))


@router.get("/jobs/{job_id}/file")
async def job_file(job_id: UUID, user: CurrentUser, db: Database):
    job = ebook_files.find(job_id, user.id)
    if job.state != "done" or not job.result or not job.result.is_file():
        raise HTTPException(409, "This file is not ready")
    # Access may have changed since the copy was made.
    await _load_readable_asset(db, user, job.asset_id)
    return FileResponse(
        job.result,
        media_type=MEDIA_TYPES[job.target],
        filename=f"{job.name}.{job.target}",
        headers={"Cache-Control": "private, no-store"},
    )
