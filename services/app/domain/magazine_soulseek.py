"""Magazine issues from Soulseek, used when the indexed searches have nothing."""

import asyncio
import calendar
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException

from app.adapters.contracts import AdapterError, FailureKind
from app.adapters.slskd import SlskdClient, SlskdRelease, import_folder, leaf_name
from app.api import magazines
from app.db.models import SourceConnection
from app.db.session import session_factory
from app.domain import magazine_torrents, slskd_connection
from app.domain.downloaders import mapped_path
from app.importing.filesystem import beneath, directory, enumerate_files
from app.importing.magazine_pdf import preference, readable
from app.importing.storage import import_sources
from app.security import decrypt_secrets

STALLED = timedelta(hours=6)


async def settings(db, *, pending=False):
    """The connected Soulseek client and its mapped folder, or None."""
    row = await slskd_connection.integration(db)
    source = await db.get(SourceConnection, "slskd")
    if not row or not row.config.get("save_path"):
        return None
    if not pending and (
        not row.enabled or row.status != "connected" or not source or not source.enabled
    ):
        return None
    try:
        mapping = mapped_path(row, row.config["save_path"], await import_sources(db))
    except HTTPException:
        return None
    return row, mapping["worker_path"], source.generation if source else None


def queries(name, wanted):
    """Most specific first. Peers name dated issues by month more often than by number."""
    if wanted:
        dated = re.fullmatch(r"(\d{4})-(\d\d)(?:-\d\d)?", wanted)
        if dated:
            yield f"{name} {calendar.month_name[int(dated[2])]} {dated[1]}"
        else:
            words = magazine_torrents.words
            yield wanted if words(wanted).startswith(words(name)) else f"{name} {wanted}"
    yield name


def issue_of(name, stem, wanted, cursor):
    """The (number, title) this file is, if it is one we are after."""
    words = magazine_torrents.words
    key = magazine_torrents.issue_key(name, stem)
    if wanted:
        if key and key[1] == wanted:
            return key
        if words(stem) in {words(wanted), words(f"{name} {wanted}")}:
            return (key[0] if key else cursor), wanted
        return None
    if key and key[0] > cursor and (not cursor or (key[0] >= 1000000) == (cursor >= 1000000)):
        return key
    return None


def candidates(releases, name, wanted, cursor, skipped):
    found = []
    for release in releases:
        for file in release.files:
            leaf = leaf_name(file.filename)
            if (
                not readable(leaf)
                or not 0 < file.size <= magazines.LIMIT
                or f"{release.username}\n{file.filename}" in skipped
            ):
                continue
            key = issue_of(name, Path(leaf).stem, wanted, cursor)
            if key:
                found.append((key, release, file))
    found.sort(
        key=lambda c: (
            preference(leaf_name(c[2].filename)),
            not c[1].free_upload_slot,
            c[1].queue_length or 0,
            -(c[1].upload_speed or 0),
        )
    )
    return found


async def start(uid, lease, name, cursor, route, actor):
    async with session_factory()() as db:
        config = await settings(db)
    if not config:
        return None
    _, _, generation = config
    wanted = route.get("wanted")
    found = []
    for query in queries(name, wanted):
        releases, _ = await slskd_connection.search(
            actor,
            {"q": query, "title": name, "authors": [], "observed_at": datetime.now(UTC)},
            expected_generation=generation,
        )
        found = candidates(releases, name, wanted, cursor, set(route.get("skipped", [])))
        if found:
            break
    if not found:
        if wanted:
            raise HTTPException(404, "This issue is no longer available.")
        return "Watching for new issues", cursor, 30
    # The newest issue first time round, then oldest first so none are passed over.
    numbers = [c[0][0] for c in found]
    number = max(numbers) if not cursor and route.get("mode") != "all" else min(numbers)
    key, release, file = next(c for c in found if c[0][0] == number)
    if not cursor and route.get("mode") == "future" and not wanted:
        return "Watching for new issues", key[0], 30
    title = key[1]
    if magazines.key(Path(name, title + ".pdf")) in await asyncio.to_thread(magazines.shelf):
        return "Already saved · " + title, key[0], 30
    chosen = release.model_copy(update={"files": [file]})
    pending = {
        "client": "slskd",
        "slskd": chosen.model_dump(mode="json"),
        "batch": str(uuid4()),
        "number": key[0],
        "title": title,
        "at": datetime.now(UTC).isoformat(),
    }
    # Record the transfer before asking for it, so it is never requested twice.
    async with session_factory()() as db, db.begin():
        row = await magazine_torrents.active(db, uid, lease)
        row.torrent = {**route, "pending": pending, "status": "Submitting " + title}
    async with session_factory()() as db:
        client_row = (await settings(db))[0]
        api_key = decrypt_secrets(client_row.encrypted_secrets)["api_key"]
    async with SlskdClient(client_row.base_url, api_key) as client:
        await client.enqueue(chosen, attempt_id=pending["batch"])
    return "Queued · " + title, cursor, 0


def completed_file(root, release):
    wanted = release.files[0]
    leaf = leaf_name(wanted.filename)
    folder_name = import_folder(release)
    with directory(Path(root)) as folder, beneath(folder, folder_name, folder=True) as job:
        matches = [
            path
            for path, info in enumerate_files(job, max_entries=4000, max_depth=3)
            if info["size"] == wanted.size
            and Path(path).suffix.lower() == Path(leaf).suffix.lower()
        ]
    if not matches:
        raise HTTPException(409, "The finished file is not in the download folder yet.")
    matches.sort(key=lambda p: Path(p).name != leaf)
    return str(Path(folder_name, matches[0])), wanted.size


async def _drop(uid, lease, route, pending, release):
    """Forget a transfer that went nowhere and do not pick that copy again."""
    async with session_factory()() as db, db.begin():
        row = await magazine_torrents.active(db, uid, lease)
        updated = {k: v for k, v in row.torrent.items() if k != "pending"}
        skipped = [*route.get("skipped", []), f"{release.username}\n{release.files[0].filename}"]
        row.torrent = {**updated, "skipped": skipped[-50:]}


async def observe(uid, lease, name, cursor, route, actor):
    pending = route["pending"]
    release = SlskdRelease.model_validate(pending["slskd"])
    async with session_factory()() as db:
        config = await settings(db, pending=True)
        if not config:
            raise HTTPException(409, "Check the Soulseek connection and download folder.")
        client_row, root, _ = config
        api_key = decrypt_secrets(client_row.encrypted_secrets)["api_key"]
    stalled = datetime.now(UTC) - datetime.fromisoformat(pending["at"]) > STALLED
    async with SlskdClient(client_row.base_url, api_key) as client:
        try:
            state = await client.batch(pending["batch"], release)
        except AdapterError as error:
            if error.kind != FailureKind.NOT_FOUND:
                raise
            # Never accepted, or cleared from Soulseek: give it a while, then move on.
            if datetime.now(UTC) - datetime.fromisoformat(pending["at"]) < timedelta(minutes=10):
                raise HTTPException(409, "Waiting for download confirmation.") from error
            await _drop(uid, lease, route, pending, release)
            raise HTTPException(409, "That copy was not accepted. Trying another.") from error
        if state.state == "failed" or (stalled and not state.completed):
            try:
                await client.cancel(release.username, pending["batch"])
            except AdapterError:
                pass
            await _drop(uid, lease, route, pending, release)
            raise HTTPException(409, "That copy did not download. Trying another.")
    if not state.completed:
        return f"{pending['title']} · Downloading · {state.progress:.0%}", cursor, 0
    path, size = await asyncio.to_thread(completed_file, root, release)
    async with session_factory()() as db:
        await magazine_torrents.active(db, uid, lease)
    try:
        await asyncio.to_thread(
            magazine_torrents.import_pdf, root, name, {**pending, "path": path, "size": size}
        )
    except ValueError:
        await _drop(uid, lease, route, pending, release)
        raise
    done = 0 if route.get("mode") == "all" else 30
    return "Saved · " + pending["title"], pending["number"], done
