"""Short-lived ebook copies for downloading in another format or sending to a Kindle.

Library files are only ever read. Every copy lives in a temporary folder of this process
and is removed after two hours; a restart forgets unfinished jobs.
"""

import asyncio
import os
import re
import shutil
import smtplib
import ssl
import tempfile
import time
from dataclasses import dataclass, field
from email.message import EmailMessage
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import HTTPException

from app.db.models import MailSettings
from app.security import decrypt_secrets

CONVERTER = "ebook-convert"
TARGETS = ("epub", "azw3", "mobi", "pdf")
SOURCES = {"epub", "azw3", "azw", "mobi", "pdf", "fb2"}
# Amazon accepts these as they are; everything else is converted first.
KINDLE_FORMATS = {"epub", "pdf"}
KINDLE_BYTES = 50 * 1024 * 1024
KEEP_SECONDS = 2 * 60 * 60
CONVERT_SECONDS = 15 * 60
ACTIVE_PER_USER = 3
PREFIX = "bookadarr-books-"


@dataclass
class Job:
    owner_id: UUID
    asset_id: UUID
    kind: str
    target: str
    folder: Path
    source: Path
    name: str
    state: str = "working"
    message: str = "Preparing your book"
    result: Path | None = None
    recipient: str | None = None
    mail: dict | None = None
    id: UUID = field(default_factory=uuid4)
    created: float = field(default_factory=time.monotonic)
    task: asyncio.Task | None = None


class Problem(Exception):
    """A failure with wording that is safe and useful to show."""


_jobs: dict[UUID, Job] = {}
_converting = asyncio.Semaphore(1)
_cleaned = False


def available() -> bool:
    return shutil.which(CONVERTER) is not None


def safe_name(title: str) -> str:
    name = re.sub(r'[\x00-\x1f\x7f<>:"/\\|?*]+', " ", title)
    return re.sub(r"\s+", " ", name).strip(" .")[:120] or "book"


def _sweep():
    global _cleaned
    now = time.monotonic()
    for key, job in list(_jobs.items()):
        if now - job.created > KEEP_SECONDS and job.state != "working":
            shutil.rmtree(job.folder, ignore_errors=True)
            _jobs.pop(key, None)
    if not _cleaned:
        _cleaned = True
        # Folders left by a process that stopped part-way through.
        for folder in Path(tempfile.gettempdir()).glob(f"{PREFIX}*"):
            try:
                if time.time() - folder.stat().st_mtime > KEEP_SECONDS:
                    shutil.rmtree(folder, ignore_errors=True)
            except OSError:
                continue


def find(job_id: UUID, owner_id: UUID) -> Job:
    _sweep()
    job = _jobs.get(job_id)
    if not job or job.owner_id != owner_id:
        raise HTTPException(404, "That file is no longer ready. Start it again")
    return job


async def _materialise(db, user, asset_id: UUID, folder: Path) -> Path:
    from app.api.reader import _load_readable_asset, reader_file

    _, _, _, info = await _load_readable_asset(db, user, asset_id)
    response = await reader_file(asset_id, user, db)
    path = folder / f"source.{info['format']}"
    written = 0
    with path.open("wb") as handle:
        async for chunk in response.body_iterator:
            data = chunk if isinstance(chunk, bytes) else bytes(chunk)
            await asyncio.to_thread(handle.write, data)
            written += len(data)
    expected = response.headers.get("content-length")
    if not written or (expected and int(expected) != written):
        raise HTTPException(502, "The book file could not be read completely. Try again")
    return path


async def start(db, user, asset_id: UUID, *, kind: str, target: str, title: str, **extra) -> Job:
    _sweep()
    active = [j for j in _jobs.values() if j.owner_id == user.id and j.state == "working"]
    for job in active:
        if (job.asset_id, job.kind) == (asset_id, kind) and target in {job.target, "kindle"}:
            return job
    if len(active) >= ACTIVE_PER_USER:
        raise HTTPException(429, "Three books are already being prepared. Wait for one to finish")
    owner_id = user.id
    folder = Path(tempfile.mkdtemp(prefix=PREFIX))
    try:
        source = await _materialise(db, user, asset_id, folder)
        origin = source.suffix.lstrip(".")
        if origin not in SOURCES:
            raise HTTPException(422, "Comic files cannot be converted")
        if kind == "kindle":
            target = origin if origin in KINDLE_FORMATS else "epub"
        if origin != target and not available():
            raise HTTPException(503, "Format conversion is not installed on this server")
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    job = Job(owner_id, asset_id, kind, target, folder, source, safe_name(title), **extra)
    _jobs[job.id] = job
    job.task = asyncio.create_task(_run(job))
    return job


async def _run(job: Job):
    try:
        result = job.source
        if job.source.suffix != f".{job.target}":
            job.message = "Waiting for another book to finish"
            async with _converting:
                job.message = f"Converting to {job.target.upper()}"
                result = await convert(job.source, job.target, job.folder)
        if job.kind == "kindle":
            job.message = "Sending to your Kindle"
            if result.stat().st_size > KINDLE_BYTES:
                raise Problem("This book is over Amazon's 50 MB email limit")
            await asyncio.to_thread(
                send_mail,
                job.mail,
                job.recipient,
                job.name,
                "Sent from Bookadarr.",
                result,
                f"{job.name}.{job.target}",
            )
            job.message = "Sent. Amazon usually delivers it within a few minutes"
        else:
            job.message = "Ready"
        job.result = result
        job.state = "done"
    except Problem as error:
        job.state, job.message = "failed", str(error)
    except asyncio.CancelledError:
        job.state, job.message = "failed", "Bookadarr restarted. Try again"
        raise
    except Exception:
        job.state, job.message = "failed", "Something went wrong preparing this book"
    finally:
        job.mail = None
        if job.state == "failed" or job.kind == "kindle":
            job.result = None
            shutil.rmtree(job.folder, ignore_errors=True)


async def convert(source: Path, target: str, folder: Path) -> Path:
    output = folder / f"converted.{target}"
    home = folder / "home"
    home.mkdir(exist_ok=True)
    # The converter parses untrusted files, so it never sees this app's settings or secrets.
    environment = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "HOME": str(home),
        "LANG": "C.UTF-8",
        "TMPDIR": str(home),
        "CALIBRE_CONFIG_DIRECTORY": str(home / "config"),
        "QT_QPA_PLATFORM": "offscreen",
        "QTWEBENGINE_DISABLE_SANDBOX": "1",
    }
    process = await asyncio.create_subprocess_exec(
        "nice",
        "-n",
        "10",
        CONVERTER,
        str(source),
        str(output),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        env=environment,
        cwd=str(folder),
        start_new_session=True,
    )
    try:
        log, _ = await asyncio.wait_for(process.communicate(), CONVERT_SECONDS)
    except (TimeoutError, asyncio.CancelledError) as error:
        try:
            os.killpg(process.pid, 9)
        except ProcessLookupError:
            pass
        await process.wait()
        if isinstance(error, asyncio.CancelledError):
            raise
        raise Problem("This book took too long to convert") from error
    if process.returncode or not output.is_file() or not output.stat().st_size:
        if b"DRM" in log:
            raise Problem("This book is copy-protected, so it cannot be converted")
        raise Problem("This book could not be converted")
    return output


async def mail_settings(db) -> dict | None:
    row = await db.get(MailSettings, 1)
    return decrypt_secrets(row.encrypted) if row else None


def send_mail(settings, recipient, subject, body, attachment: Path | None = None, filename=None):
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = settings["sender"], recipient, subject
    message.set_content(body)
    if attachment:
        kind = "pdf" if attachment.suffix == ".pdf" else "epub+zip"
        message.add_attachment(
            attachment.read_bytes(), maintype="application", subtype=kind, filename=filename
        )
    context = ssl.create_default_context()
    try:
        if settings["security"] == "ssl":
            client = smtplib.SMTP_SSL(
                settings["host"], settings["port"], timeout=60, context=context
            )
        else:
            client = smtplib.SMTP(settings["host"], settings["port"], timeout=60)
        with client:
            if settings["security"] == "starttls":
                client.starttls(context=context)
            if settings.get("username"):
                client.login(settings["username"], settings.get("password") or "")
            client.send_message(message)
    except smtplib.SMTPAuthenticationError as error:
        raise Problem("The mail server did not accept the username or password") from error
    except smtplib.SMTPSenderRefused as error:
        if error.smtp_code in {523, 552}:
            raise Problem("This book is too large for your mail provider") from error
        raise Problem("The mail server refused the sender address") from error
    except smtplib.SMTPRecipientsRefused as error:
        raise Problem("The mail server refused the Kindle address") from error
    except smtplib.SMTPResponseException as error:
        if error.smtp_code in {523, 552}:
            raise Problem("This book is too large for your mail provider") from error
        raise Problem("The mail server refused the message") from error
    except ssl.SSLError as error:
        raise Problem("A secure connection failed. Check the port and security setting") from error
    except (OSError, smtplib.SMTPException) as error:
        raise Problem("The mail server could not be reached. Check its address and port") from error
