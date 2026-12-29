"""Opt-in magazine subscriptions. Journal the identity before contacting qBittorrent."""

import asyncio
import calendar
import os
import re
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import select

from app.adapters.contracts import AdapterError
from app.adapters.prowlarr import MagazineSearch, MagnetRedirect
from app.adapters.qbittorrent import QbitClient, magnet_hashes, verify_association
from app.adapters.torrent_descriptor import inspect_torrent
from app.api import magazines
from app.config import get_settings
from app.db.models import Integration, MagazineSubscription, SourceConnection
from app.db.session import session_factory
from app.domain.downloaders import mapped_path, resolve_metadata
from app.domain.prowlarr_network import background_pause, prowlarr_call
from app.domain.source_network import check_actor
from app.importing.filesystem import beneath, directory
from app.importing.storage import import_sources
from app.security import decrypt_secrets


def words(text):
    return " ".join(re.findall(r"[^\W_]+", text.casefold()))


def issue_key(name, title):
    """Comparable monthly/daily dates or a separate numbered issue sequence."""
    prefix = words(name) + " "
    text = words(title)
    if not text.startswith(prefix):
        return None
    tail = text[len(prefix) :]
    tail = tail.removeprefix("magazine ")
    tail = re.sub(r"(?: (?:pdf|english|digital|retail|truepdf|true pdf))+$", "", tail)
    number = re.fullmatch(r"(?:issue|no|number) (\d{1,6})", tail)
    if number and int(number[1]):
        return int(number[1]), f"Issue {int(number[1])}"
    tail = re.sub(r"^(?:issue|no) \d+ ", "", tail)
    numeric = re.fullmatch(r"(20\d\d) (\d\d?)(?: (\d\d?))?", tail)
    if numeric:
        year, month, day = numeric.groups()
    else:
        match = re.fullmatch(r"(?:(\d\d?) )?([a-z]+)(?: (\d\d?))? (20\d\d)", tail)
        if not match or (match[1] and match[3]):
            return None
        day, year = match[1] or match[3], match[4]
        month = next(
            (
                i
                for i in range(1, 13)
                if match[2] in (calendar.month_name[i].lower(), calendar.month_abbr[i].lower())
            ),
            0,
        )
    try:
        value = date(int(year), int(month), int(day or 1))
    except ValueError:
        return None
    if value > datetime.now(UTC).date() + timedelta(days=93):
        return None
    return int(value.strftime("%Y%m%d")), value.isoformat() if day else value.isoformat()[:7]


async def configuration(db, actor, client_id, *, pending=False):
    await check_actor(db, actor, admin=True)
    source = await db.get(SourceConnection, "prowlarr")
    if not pending and (not source or not source.enabled or source.deleted_at):
        raise HTTPException(409, "Enable Prowlarr in Download sources.")
    client = await db.get(Integration, client_id)
    if (
        not client
        or client.kind != "qbittorrent"
        or client.owner_id
        or client.deleted_at
        or not client.enabled
        or not client.config.get("save_path")
        or client.status != "connected"
    ):
        raise HTTPException(
            409, "Enable and test the selected qBittorrent client and its download folder."
        )
    mapping = mapped_path(client, client.config["save_path"], await import_sources(db))
    return client, mapping["worker_path"], source.generation if source else None


async def search(actor, name, cursor, generation):
    if await background_pause():
        raise HTTPException(429, "Waiting for Prowlarr's search budget.")
    sources, _ = await prowlarr_call(actor, "indexers", expected_generation=generation)
    eligible = [
        s
        for s in sources
        if s.enabled
        and not s.excluded
        and s.supports_search
        and s.protocol == "torrent"
        and (not s.categories or {7000, 7010}.intersection(s.categories))
    ]
    if not eligible:
        raise HTTPException(409, "No enabled torrent indexer supports magazine searches.")
    choices = []
    failures = 0
    for source in sorted(eligible, key=lambda s: 7010 not in s.categories)[:4]:
        if await background_pause():
            raise HTTPException(429, "Waiting for Prowlarr's search budget.")
        try:
            batch, _ = await prowlarr_call(
                actor,
                "search",
                MagazineSearch(q=name, indexer_id=source.id, limit=50),
                expected_generation=generation,
            )
        except AdapterError as exc:
            if exc.retry_after:
                raise
            failures += 1
            continue
        for hit in batch.hits:
            item = hit.release
            if (
                not hit.reference
                or not item.acquisition_supported
                or item.protocol != "torrent"
                or item.seeders == 0
                or (item.size_bytes or 0) > magazines.LIMIT
                or (item.categories and not {7000, 7010}.intersection(item.categories))
            ):
                continue
            key = issue_key(name, item.title)
            if (
                key
                and key[0] > cursor
                and (not cursor or (key[0] >= 1000000) == (cursor >= 1000000))
            ):
                choices.append((key, hit))
    if not choices and failures:
        raise HTTPException(502, "Some Prowlarr indexers did not respond.")
    choices.sort(key=lambda c: -(c[1].release.seeders or 0))
    choices.sort(key=lambda c: c[0][0], reverse=not cursor)
    return choices


async def inspect_hit(actor, client, generation, name, key, hit):
    result, _ = await prowlarr_call(
        actor, "resolve", (hit.release, hit.reference), expected_generation=generation
    )
    expected = {
        hit.release.details[k] for k in ("infohash_v1", "infohash_v2") if hit.release.details.get(k)
    }
    if isinstance(result, MagnetRedirect):
        expected.update(magnet_hashes(result.magnet))
        data, _ = await resolve_metadata(
            actor, client.id, result.magnet, expected_generation=client.credential_generation
        )
    else:
        data = result.content
    descriptor = await inspect_torrent(data)
    hashes = [h for h in (descriptor.infohash_v1, descriptor.infohash_v2) if h]
    if not hashes or not expected.issubset(hashes) or len(descriptor.files) != 1:
        return None
    file = descriptor.files[0]
    if (
        not file.path.lower().endswith(".pdf")
        or not 0 < file.size_bytes <= magazines.LIMIT
        or issue_key(name, Path(file.path).stem) != key
    ):
        return None
    return data, dict(
        hashes=hashes,
        path=file.path,
        size=file.size_bytes,
        number=key[0],
        title=key[1],
        tag="book-search:mag-" + uuid4().hex,
    )


def import_pdf(root, name, pending):
    def copy(output):
        with directory(Path(root)) as folder, beneath(folder, pending["path"]) as fd:
            size = pending["size"]
            if os.fstat(fd).st_size != size:
                raise ValueError
            while output.tell() < size:
                chunk = os.read(fd, min(size - output.tell(), 65536))
                if not chunk or (not output.tell() and not chunk.startswith(b"%PDF-")):
                    raise ValueError
                output.write(chunk)
            output.seek(max(0, size - 4096))
            if b"%%EOF" not in output.read():
                raise ValueError

    title = pending["title"]
    magazines.save_issue(
        name, {"id": magazines.key(Path(name, title + ".pdf")), "title": title}, copy_pdf=copy
    )


async def active(db, uid, lease):
    row = await db.get(MagazineSubscription, uid, with_for_update=True)
    if (
        not row
        or row.next_check != lease
        or get_settings().recovery_mode
        or not get_settings().download_dispatch_enabled
    ):
        raise HTTPException(409, "Subscription changed or downloads disabled.")
    return row


async def advance(uid, lease, name, cursor, route):
    actor, client_id = UUID(route["actor"]), UUID(route["client"])
    pending = route.get("pending")
    async with session_factory()() as db:
        client, root, generation = await configuration(db, actor, client_id, pending=bool(pending))
    location = dict(
        save_path=client.config["save_path"], category=client.config.get("category", "")
    )
    binding = dict(**location, root=root, generation=client.credential_generation)
    if pending and pending["binding"] != binding:
        raise HTTPException(409, "qBittorrent settings changed. Check the pending transfer.")
    if not pending:
        choices = await search(actor, name, cursor, generation)
        if not choices:
            return "Watching for new issues", cursor, 30
        key = choices[0][0]
        if magazines.key(Path(name, key[1] + ".pdf")) in await asyncio.to_thread(magazines.shelf):
            return "Already saved · " + key[1], key[0], 30
        for candidate, hit in choices[:3]:
            if candidate != key:
                break
            result = await inspect_hit(actor, client, generation, name, key, hit)
            if result:
                data, pending = result
                break
        if not pending:
            raise HTTPException(409, "No verified single PDF matched the issue.")
    creds = decrypt_secrets(client.encrypted_secrets)
    async with QbitClient(client.base_url, creds["username"], creds["password"]) as qbit:
        states = await qbit.find(attempt_tag=pending["tag"], torrent_hash=pending["hashes"][0])
        if not route.get("pending"):
            if states:
                raise HTTPException(
                    409, "This torrent is already in qBittorrent under another tag."
                )
            if await qbit.download_location(location["category"]) != location["save_path"]:
                raise HTTPException(
                    409, "Check the qBittorrent category and download path mapping."
                )
            pending["binding"] = binding
            async with session_factory()() as db, db.begin():
                row = await active(db, uid, lease)
                current, path, source = await configuration(db, actor, client_id)
                if (
                    current.credential_generation != client.credential_generation
                    or path != root
                    or source != generation
                ):
                    raise HTTPException(409, "Download settings changed during search.")
                row.torrent = {
                    **route,
                    "pending": pending,
                    "status": "Submitting " + pending["title"],
                }
            try:
                await qbit.submit(data, attempt_tag=pending["tag"], **location)
            except TimeoutError as exc:
                raise HTTPException(
                    504, "Submission timed out. Checking qBittorrent before continuing."
                ) from exc
            return "Queued · " + pending["title"], cursor, 0
        state = verify_association(
            states, tag=pending["tag"], hashes=set(pending["hashes"]), **location
        )
        if not state:
            raise HTTPException(
                409, "Waiting for qBittorrent confirmation. No duplicate will be sent."
            )
        if not state.completed:
            return f"{pending['title']} · {state.state} · {state.progress:.0%}", cursor, 0
        if (
            len(state.files) != 1
            or state.files[0].relative_path != pending["path"]
            or state.files[0].size_bytes != pending["size"]
        ):
            raise HTTPException(409, "Completed files differ from the inspected issue.")
    async with session_factory()() as db:
        await active(db, uid, lease)
        await check_actor(db, actor, admin=True)
    await asyncio.to_thread(import_pdf, root, name, pending)
    return "Saved · " + pending["title"], pending["number"], 30


async def refresh_torrents():
    async with session_factory()() as db:
        ids = list(
            await db.scalars(
                select(MagazineSubscription.id)
                .where(
                    MagazineSubscription.torrent.is_not(None),
                    MagazineSubscription.next_check <= datetime.now(UTC),
                )
                .order_by(MagazineSubscription.next_check)
                .limit(4)
            )
        )
    for uid in ids:
        async with session_factory()() as db, db.begin():
            now = datetime.now(UTC)
            row = await db.get(MagazineSubscription, uid, with_for_update=True)
            if not row or row.next_check > now:
                continue
            lease = now + timedelta(minutes=10)
            row.next_check = lease
            name, cursor, route = row.publication, row.last_issue, row.torrent
        error = None
        delay = 15
        try:
            async with asyncio.timeout(240):
                status, number, delay = await advance(uid, lease, name, cursor, route)
        except HTTPException as exc:
            error = str(exc.detail)
        except AdapterError as exc:
            error = str(exc)
        except (TimeoutError, OSError, ValueError):
            error = "Check Prowlarr, qBittorrent and the mapped PDF folder."
        async with session_factory()() as db, db.begin():
            row = await db.get(MagazineSubscription, uid, with_for_update=True)
            if not row or row.next_check != lease:
                continue
            if not error:
                updated = {**row.torrent, "status": status}
                if number > cursor:
                    updated.pop("pending", None)
                row.torrent = updated
                row.last_issue = number
            row.last_error = error
            row.checked_at = datetime.now(UTC)
            row.next_check = row.checked_at + timedelta(minutes=delay)
