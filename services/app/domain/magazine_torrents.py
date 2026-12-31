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

from app.adapters import nzbget, sabnzbd
from app.adapters.contracts import AdapterError, FailureKind
from app.adapters.nzb_descriptor import inspect_nzb
from app.adapters.prowlarr import MagazineSearch, MagnetRedirect
from app.adapters.qbittorrent import QbitClient, magnet_hashes, verify_association
from app.adapters.torrent_descriptor import inspect_torrent
from app.api import magazines
from app.config import get_settings
from app.db.models import Integration, MagazineSubscription, SourceConnection
from app.db.session import session_factory
from app.domain.downloader_defaults import protocol_default
from app.domain.downloaders import client_protocol, mapped_path, resolve_metadata
from app.domain.prowlarr_network import background_pause, prowlarr_call
from app.domain.release_profiles import profile_snapshot
from app.domain.source_network import check_actor
from app.importing.filesystem import beneath, directory, enumerate_files
from app.importing.magazine_pdf import preference, readable, write_pdf
from app.importing.naming import fingerprint
from app.importing.storage import import_sources
from app.security import decrypt_secrets

# Minutes to wait after each search in a row that brought nothing.
BACK_OFF = (30, 120, 360, 1440)


def words(text):
    return " ".join(re.findall(r"[^\W_]+", text.casefold()))


def issue_key(name, title):
    """Comparable monthly/daily dates or a separate numbered issue sequence."""
    prefix = words(name) + " "
    text = words(re.sub(r"#\s*(?=\d)", " Issue ", title))
    if name in {"Beano", "Phoenix Weekly"}:
        text = text.removeprefix("the ")
    if not text.startswith(prefix):
        return None
    tail = text[len(prefix) :]
    tail = tail.removeprefix("magazine ")
    noise = "pdf|cbz|cbr|epub|azw3|azw|mobi|fb2|english|digital|retail|truepdf|true pdf"
    tail = re.sub(rf"(?: (?:{noise}))+$", "", tail)
    if name in magazines.COMICS:
        tail = re.sub(r"^(?:prog|no|issue)?\s*(\d{1,6})(?: 20\d\d)?$", r"issue \1", tail)
    number = re.fullmatch(r"(?:issue|no|number) (\d{1,6})", tail)
    if number and int(number[1]):
        return int(number[1]), f"Issue {int(number[1])}"
    tail = re.sub(r"^(?:issue|no) \d+ ", "", tail)
    numeric = re.fullmatch(r"((?:19|20)\d\d) (\d\d?)(?: (\d\d?))?", tail)
    if numeric:
        year, month, day = numeric.groups()
    else:
        match = re.fullmatch(r"(?:(\d\d?) )?([a-z]+)(?: (\d\d?))? ((?:19|20)\d\d)", tail)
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


async def defaults(db, actor):
    prefs = (await profile_snapshot(db, actor)).preferences
    result = {}
    for protocol in ("nzb", "torrent"):
        uid = await protocol_default(db, prefs, protocol)
        if not uid:
            continue
        try:
            client, _, _ = await configuration(db, actor, uid)
        except HTTPException:
            continue
        if client_protocol(client.kind) == protocol:
            result[protocol] = str(uid)
    return result


async def configuration(db, actor, client_id, *, pending=False):
    await check_actor(db, actor, admin=True)
    source = await db.get(SourceConnection, "prowlarr")
    if not pending and (not source or not source.enabled or source.deleted_at):
        raise HTTPException(409, "Enable a search service in Settings → Download sources.")
    client = await db.get(Integration, client_id)
    if (
        not client
        or client.kind not in {"qbittorrent", "sabnzbd", "nzbget"}
        or client.owner_id
        or client.deleted_at
        or not client.enabled
        or not client.config.get("save_path")
        or client.status != "connected"
    ):
        raise HTTPException(409, "Enable and test the default download client and its folder.")
    mapping = mapped_path(client, client.config["save_path"], await import_sources(db))
    return client, mapping["worker_path"], source.generation if source else None


async def search(
    actor,
    name,
    cursor,
    generation,
    protocols=("torrent",),
    *,
    comics=False,
    wanted=None,
    verify_issue=None,
    misses=0,
):
    categories = {7000, 7010, 7030} if comics else {7000, 7010}
    if await background_pause():
        raise HTTPException(429, "Search paused temporarily. Bookadarr will retry automatically.")
    sources, _ = await prowlarr_call(actor, "indexers", expected_generation=generation)
    eligible = [
        s
        for s in sources
        if s.enabled
        and not s.excluded
        and s.supports_search
        and s.protocol in protocols
        and (not s.categories or categories.intersection(s.categories))
    ]
    if not eligible:
        raise HTTPException(409, "No enabled indexer supports magazine searches.")
    choices = []
    failures = 0
    deferred = []
    eligible.sort(key=lambda s: (7030 if comics else 7010) not in s.categories)
    preferred = [
        next(s for s in eligible if s.protocol == p)
        for p in protocols
        if any(s.protocol == p for s in eligible)
    ]
    ordered = preferred + [s for s in eligible if s not in preferred]
    if wanted and misses:
        # Rotate the bounded source window instead of exhausting the same six.
        offset = (misses * 5) % len(ordered)
        ordered = ordered[offset:] + ordered[:offset]
    inspected = 0
    for position, source in enumerate(ordered[:6]):
        if position >= 2 and choices:
            break
        if await background_pause():
            if choices:
                break
            raise HTTPException(
                429, "Search paused temporarily. Bookadarr will retry automatically."
            )
        try:
            batch, _ = await prowlarr_call(
                actor,
                "search",
                MagazineSearch(
                    q=name + (" " + wanted if wanted and misses % 2 == 0 else ""),
                    indexer_id=source.id,
                    limit=50,
                    comics=comics,
                ),
                expected_generation=generation,
                background=True,
            )
        except AdapterError as exc:
            if exc.indexer_id is not None:
                deferred.append(exc)
                continue
            if exc.retry_after:
                if choices:
                    break
                raise
            failures += 1
            continue
        for hit in sorted(batch.hits, key=lambda item: -(item.release.seeders or 0)):
            item = hit.release
            if (
                not hit.reference
                or not item.acquisition_supported
                or item.protocol != source.protocol
                or (item.protocol == "torrent" and not item.seeders)
                or (item.size_bytes or 0) > magazines.LIMIT
                or (item.categories and not categories.intersection(item.categories))
            ):
                continue
            key = issue_key(name, item.title)
            if (
                key
                and (not wanted or key[1] == wanted)
                and key[0] > cursor
                and (not cursor or (key[0] >= 1000000) == (cursor >= 1000000))
            ):
                if wanted and verify_issue:
                    # Stop only on verified content, not a promising title. Keep
                    # the original five-inspection cap across all fallback sources.
                    inspected += 1
                    try:
                        if await verify_issue(key, hit):
                            return [(key, hit)]
                    except AdapterError as exc:
                        if exc.indexer_id is not None:
                            deferred.append(exc)
                        elif exc.retry_after:
                            raise
                    if inspected >= 5:
                        break
                    continue
                choices.append((key, hit))
        if inspected >= 5:
            break
    if not choices and deferred:
        raise min(deferred, key=lambda e: e.resume_at)
    if not choices and failures:
        raise HTTPException(502, "Some download sources did not respond.")
    if inspected and not choices:
        raise HTTPException(409, "No verified single file matched the issue.")
    choices.sort(key=lambda c: (c[1].release.protocol != "nzb", -(c[1].release.seeders or 0)))
    choices.sort(key=lambda c: c[0][0], reverse=not cursor)
    return choices


async def inspect_hit(actor, client, generation, name, key, hit):
    result, _ = await prowlarr_call(
        actor, "resolve", (hit.release, hit.reference), expected_generation=generation
    )
    if hit.release.protocol == "nzb":
        if isinstance(result, MagnetRedirect):
            return None
        descriptor = inspect_nzb(result.content)
        files = sorted(
            (
                f
                for f in descriptor.files
                if readable(f.path) and issue_key(name, Path(f.path).stem) == key
            ),
            key=lambda f: preference(f.path),
        )
        extras = (".par2", ".nfo", ".sfv", ".txt", ".url", ".jpg", ".jpeg", ".png")
        if (
            not files
            or descriptor.content_bytes > magazines.LIMIT
            or any(
                not readable(f.path) and not f.path.lower().endswith(extras)
                for f in descriptor.files
            )
        ):
            return None
        return result.content, dict(
            number=key[0], title=key[1], tag="book-search:mag-" + uuid4().hex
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
        not readable(file.path)
        or not 0 < file.size_bytes <= magazines.LIMIT
        or issue_key(name, Path(file.path).stem) != key
    ):
        return None
    return data, dict(
        hashes=hashes,
        private=descriptor.private,
        indexer_id=getattr(hit.release, "indexer_id", None),
        path=file.path,
        size=file.size_bytes,
        number=key[0],
        title=key[1],
        tag="book-search:mag-" + uuid4().hex,
    )


def import_pdf(root, name, pending):
    def copy(output):
        with directory(Path(root)) as folder, beneath(folder, pending["path"]) as fd:
            if os.fstat(fd).st_size != pending["size"]:
                raise ValueError
            try:
                write_pdf(fd, Path(pending["path"]).suffix, output)
            except ValueError as exc:
                raise HTTPException(422, "Unable to read the downloaded file.") from exc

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


def completed_pdf(root, location, state, name, pending):
    relative = Path(state.save_path).relative_to(location["save_path"])
    with directory(Path(root)) as folder, beneath(folder, str(relative), folder=True) as job:
        pdfs = sorted(
            (
                (path, info["size"])
                for path, info in enumerate_files(job, max_entries=128, max_depth=4)
                if readable(path)
                and issue_key(name, Path(path).stem) == (pending["number"], pending["title"])
            ),
            key=lambda found: preference(found[0]),
        )
    if not pdfs or not 0 < pdfs[0][1] <= magazines.LIMIT:
        raise HTTPException(409, "Completed folder does not contain one matching issue.")
    return {**pending, "path": str(relative / pdfs[0][0]), "size": pdfs[0][1]}


async def archive_first(uid, lease, actor, name, cursor, route):
    def sequence(issue):
        # Compare publisher months and years on the same scale as indexed dates.
        title = issue["title"]
        if re.fullmatch(r"\d{4}(-\d\d)?", title):
            return int(title.replace("-", "").ljust(8, "0")) + (101 if len(title) == 4 else 1)
        return magazines.issue_number(issue)

    issues = await asyncio.to_thread(magazines.archive, name, fresh_only=True)
    ordered = sorted((i for i in issues if sequence(i) > cursor), key=sequence)
    if not ordered:
        return "Watching for new issues", cursor, 60
    if not cursor and route["mode"] == "future":
        return "Watching for new issues", sequence(ordered[-1]), 60
    issue = ordered[-1] if not cursor and route["mode"] != "all" else ordered[0]
    async with session_factory()() as db:
        await active(db, uid, lease)
        await check_actor(db, actor, admin=True)
    await asyncio.to_thread(magazines.save_issue, name, issue)
    return (
        "Saved · " + issue["title"],
        sequence(issue),
        0 if issue != ordered[-1] else 60,
    )


async def alternative_issue(uid, lease, actor, name, wanted):
    """Try exact publisher and freely readable archive copies, never a nearby date."""
    from app.api import magazine_search as catalog

    async with session_factory()() as db:
        await active(db, uid, lease)
        await check_actor(db, actor, admin=True)
    if name in magazines.ARCHIVES:
        try:
            listing = await asyncio.to_thread(magazines.archive, name, fresh_only=True)
            issue = next((i for i in listing if i["title"] == wanted), None)
            if issue and issue.get("pdf"):
                async with session_factory()() as db:
                    await active(db, uid, lease)
                    await check_actor(db, actor, admin=True)
                await asyncio.to_thread(magazines.save_issue, name, issue)
                return True
        except HTTPException as exc:
            if exc.status_code not in {404, 502}:
                raise
    phrase = " ".join(re.findall(r"[^\W_]+", re.sub(r"^the\s+", "", name, flags=re.I)))
    if not phrase:
        return False
    rows = await catalog.snapshot(
        "back:archive:" + phrase.casefold(), lambda: catalog.archive_issues(phrase)
    )
    if not wanted:
        # One-off "latest" requests must never silently accept a historical scan.
        # Only consider an explicit recent issue date in the publication title.
        recent = []
        today = datetime.now(UTC).date()
        for row in rows:
            key = issue_key(name, row["title"])
            if not key or key[0] < 1000000:
                continue
            issued = datetime.strptime(str(key[0]), "%Y%m%d").date()
            if today - timedelta(days=62) <= issued <= today:
                recent.append((key, row))
        if not recent:
            return False
        newest = max(key for key, _ in recent)
        wanted = newest[1]
        rows = [row for key, row in recent if key == newest]
    seen = set()
    for row in rows:
        match = catalog.back_issue(name, row)
        if not match:
            continue
        entry = match[1]
        exact = issue_key(name, row["title"])
        if exact and exact[1] != wanted:
            continue
        if (
            not exact
            and entry["title"].casefold() != wanted.casefold()
            and not (
                entry["date"] == wanted
                and "Issue " not in entry["title"]
                and re.fullmatch(r"\d{4}-\d{2}(?:-\d{2})?", wanted)
            )
        ):
            continue
        link = re.fullmatch(r"https://archive\.org/details/(\w[\w.-]{0,155})", entry["url"], re.A)
        if not link or link[1] in seen:
            continue
        seen.add(link[1])
        try:
            issue = await catalog.direct_issue(name, wanted, link[1])
            async with session_factory()() as db:
                await active(db, uid, lease)
                await check_actor(db, actor, admin=True)
            await asyncio.to_thread(magazines.save_issue, name, issue)
            return True
        except HTTPException as exc:
            if exc.status_code not in {404, 409, 502} or "already downloading" in str(exc.detail):
                raise
        if len(seen) >= 3:
            break
    return False


async def advance(uid, lease, name, cursor, route):
    from app.domain import magazine_soulseek

    actor = UUID(route["actor"])
    pending = route.get("pending")
    wanted = route.get("wanted")
    # A copy can arrive between retries. Finish the exact request without
    # another search, but never abandon a transfer already being tracked.
    if wanted and not pending:
        held = await asyncio.to_thread(magazines.shelf)
        if any(p.parent.name.lower() == name.lower() and p.stem == wanted for p in held.values()):
            return "Already saved · " + wanted, cursor, 30
    if pending and pending.get("client") == "slskd":
        return await magazine_soulseek.observe(uid, lease, name, cursor, route, actor)
    if not pending and route.get("archive") and not wanted:
        try:
            return await archive_first(uid, lease, actor, name, cursor, route)
        except HTTPException as exc:
            if exc.status_code != 502:
                raise
    if pending:
        result = await from_indexers(uid, lease, name, cursor, route)
        if not route.get("_replace"):
            return result
        # Keep following the old transfer unless a different verified copy
        # is journalled. Do not advance the subscription or rotate its queue.
        alternate = {k: v for k, v in route.items() if k not in {"pending", "_replace"}}
        return await from_indexers(uid, lease, name, cursor, alternate, replacing=pending)
    missing = None
    try:
        result = await from_indexers(uid, lease, name, cursor, route)
        if not result[0].startswith("Watching"):
            return result
    except (HTTPException, AdapterError) as exc:
        async with session_factory()() as db:
            row = await db.get(MagazineSubscription, uid)
            # Something was already sent to a download client: keep following it.
            if not row or (row.torrent or {}).get("pending"):
                raise
        missing, result = exc, None
    # Independent sources do not share the indexer's cooldown. Each source
    # still checks its own limits before doing any work.
    if wanted or route.get("mode") == "once":
        saved = await alternative_issue(uid, lease, actor, name, wanted)
        if saved:
            return "Saved · " + (wanted or "Latest issue"), cursor, 0
    try:
        fallback = await magazine_soulseek.start(uid, lease, name, cursor, route, actor)
    except AdapterError as exc:
        if exc.kind in {FailureKind.RATE_LIMIT, FailureKind.TIMEOUT, FailureKind.UNAVAILABLE}:
            route["_independent_pause"] = True
            busy = AdapterError(
                exc.kind,
                "A magazine source is busy. Bookadarr will try again.",
                retry_after=exc.retry_after,
            )
            busy.resume_at = exc.resume_at
            raise busy from exc
        raise
    except HTTPException as exc:
        if (
            exc.status_code == 404
            and missing
            and (
                isinstance(missing, AdapterError)
                or isinstance(missing, HTTPException)
                and missing.status_code == 429
            )
        ):
            raise missing from exc
        raise
    if fallback:
        return fallback
    if missing:
        raise missing
    return result


async def from_indexers(uid, lease, name, cursor, route, *, replacing=None):
    actor = UUID(route["actor"])
    pending = route.get("pending")
    wanted = replacing["title"] if replacing else route.get("wanted")
    clients = route.get("clients")
    if clients is None:
        clients = {"torrent": route.get("client")}
    elif not clients:
        async with session_factory()() as db:
            clients = await defaults(db, actor)
    available = {}
    async with session_factory()() as db:
        for protocol, identifier in clients.items():
            if pending and identifier != pending.get("client", route.get("client")):
                continue
            try:
                config = await configuration(db, actor, UUID(identifier), pending=bool(pending))
            except HTTPException:
                if pending or len(clients) == 1:
                    raise
                continue
            if client_protocol(config[0].kind) == protocol:
                available[protocol] = config
    if not available:
        raise HTTPException(409, "Check the default download clients in Settings.")
    client, root, generation = next(iter(available.values()))
    if not pending:
        verified = None

        async def verify_issue(key, hit):
            nonlocal verified
            candidate, _, revision = available[hit.release.protocol]
            verified = await inspect_hit(actor, candidate, revision, name, key, hit)
            if verified and replacing:
                excluded = [*replacing.get("excluded", []), *replacing["hashes"]]
                paths = [*replacing.get("excluded_paths", []), replacing["path"].casefold()]
                if (
                    set(verified[1].get("hashes", [])).intersection(excluded)
                    or verified[1].get("path", "").casefold() in paths
                ):
                    verified = None
                else:
                    verified[1]["excluded"] = excluded
                    verified[1]["excluded_paths"] = paths
                    verified[1]["replacements"] = replacing.get("replacements", 0) + 1
            return verified is not None

        choices = await search(
            actor,
            name,
            0,
            generation,
            available,
            comics=route.get("genre") == "Comics",
            wanted=wanted,
            verify_issue=verify_issue if wanted else None,
            misses=int(route.get("misses", 0)),
        )
        history = {i["title"]: i for i in route.get("issues", [])}
        for (_, title), _hit in choices:
            history[title] = {
                "id": magazines.key(Path(name, title + ".pdf")),
                "title": title,
                "publication": name,
                "indexed": True,
            }
        route["issues"] = list(history.values())[-500:]
        if wanted:
            choices = [c for c in choices if c[0][1] == wanted]
            if not choices:
                raise HTTPException(404, "This issue is no longer available.")
        elif cursor:
            choices = [
                c
                for c in choices
                if c[0][0] > cursor and (c[0][0] >= 1000000) == (cursor >= 1000000)
            ]
        if (cursor or route.get("mode") == "all") and not wanted:
            choices.sort(key=lambda c: c[0][0])
        if not choices:
            return "Watching for new issues", cursor, 30
        key = choices[0][0]
        if not cursor and route.get("mode") == "future" and not wanted:
            return "Watching for new issues", key[0], 30
        if magazines.key(Path(name, key[1] + ".pdf")) in await asyncio.to_thread(magazines.shelf):
            return "Already saved · " + key[1], key[0], 30
        deferred = []
        for candidate, hit in choices[:5]:
            if candidate != key:
                break
            client, root, generation = available[hit.release.protocol]
            try:
                result = verified or await inspect_hit(actor, client, generation, name, key, hit)
            except AdapterError as exc:
                if exc.indexer_id is not None:
                    deferred.append(exc)
                    continue
                if exc.retry_after:
                    raise
                continue
            if result:
                data, pending = result
                pending["client"] = str(client.id)
                break
        if not pending:
            if deferred:
                raise min(deferred, key=lambda e: e.resume_at)
            raise HTTPException(409, "No verified single file matched the issue.")
    client_id = client.id
    location = dict(
        save_path=client.config["save_path"], category=client.config.get("category", "")
    )
    binding = dict(**location, root=root, generation=client.credential_generation)
    endpoint = fingerprint({"url": client.base_url.rstrip("/"), "kind": client.kind})
    if route.get("pending"):
        previous = pending["binding"]
        # A path alias can change after a storage repair. Only observe the
        # original tagged issue, never submit it again or move its local root.
        alias = (
            client.kind == "qbittorrent"
            and pending.get("hashes")
            and previous["save_path"] != binding["save_path"]
            and previous["root"] == root
            and previous["category"] == location["category"]
        )
        if pending.get("endpoint", endpoint) != endpoint or (previous != binding and not alias):
            raise HTTPException(409, "Download settings changed. Check the pending transfer.")
    creds = decrypt_secrets(client.encrypted_secrets)
    if client.kind == "sabnzbd":
        transport = sabnzbd.SabClient(client.base_url, creds["api_key"])
    elif client.kind == "nzbget":
        transport = nzbget.NzbClient(
            client.base_url, creds.get("username", ""), creds.get("password", "")
        )
    else:
        transport = QbitClient(client.base_url, creds["username"], creds["password"])
    async with transport as transfer:
        states = await transfer.find(
            attempt_tag=pending["tag"], torrent_hash=pending.get("hashes", [None])[0]
        )
        if not route.get("pending"):
            if states:
                raise HTTPException(409, "This issue is already downloading under another request.")
            if await transfer.download_location(location["category"]) != location["save_path"]:
                raise HTTPException(409, "Check the download category and folder mapping.")
            pending["binding"] = binding
            pending["endpoint"] = endpoint
            async with session_factory()() as db, db.begin():
                row = await active(db, uid, lease)
                if replacing and (row.torrent.get("pending") or {}).get("tag") != replacing["tag"]:
                    raise HTTPException(409, "The issue changed during search.")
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
                await transfer.submit(data, attempt_tag=pending["tag"], **location)
            except TimeoutError as exc:
                raise HTTPException(
                    504, "Submission timed out. Checking the download before continuing."
                ) from exc
            return "Queued · " + pending["title"], cursor, 0
        if client.kind == "sabnzbd":
            state = await sabnzbd.reconcile_association(
                transfer, states, tag=pending["tag"], **location
            )
        elif client.kind == "nzbget":
            state = nzbget.verify_association(states, tag=pending["tag"], **location)
        else:
            state = verify_association(
                states, tag=pending["tag"], hashes=set(pending["hashes"]), **location
            )
        if not state:
            raise HTTPException(
                409, "Waiting for download confirmation. No duplicate will be sent."
            )
        if getattr(state, "failed", False):
            raise HTTPException(409, "Download failed. Check the job in your download client.")
        if not state.completed:
            if client.kind == "qbittorrent" and pending.get("private") is False:
                from app.domain import download_recovery as recovery

                now = datetime.now(UTC)
                async with session_factory()() as db, db.begin():
                    row = await active(db, uid, lease)
                    current = row.torrent.get("pending") or {}
                    if current.get("tag") != pending["tag"]:
                        raise HTTPException(409, "The issue changed during observation.")
                    config = await recovery.configuration(db)
                    policy = config.defaults
                    dry, reason = recovery.dry_swarm(
                        None if row.last_error else current.get("dry"), state, now
                    )
                    evidence = {"dry": dry}
                    if (
                        reason
                        and policy.enabled
                        and policy.stall_hours == 24
                        and policy.cleanup == "leave"
                        and "prowlarr" not in config.sources
                        and f"prowlarr:{pending.get('indexer_id')}" not in config.sources
                        and pending.get("replacements", 0) < 3
                    ):
                        route["_replace"] = True
                        evidence["dry"] = {}
                    row.torrent = {**row.torrent, "pending": {**current, **evidence}}
            progress = f" · {state.progress:.0%}" if hasattr(state, "progress") else ""
            return f"{pending['title']} · Downloading{progress}", cursor, 0
        if client.kind != "qbittorrent":
            pending = await asyncio.to_thread(completed_pdf, root, location, state, name, pending)
        elif (
            len(state.files) != 1
            or state.files[0].relative_path != pending["path"]
            or state.files[0].size_bytes != pending["size"]
        ):
            raise HTTPException(409, "Completed files differ from the inspected issue.")
    async with session_factory()() as db:
        await active(db, uid, lease)
        current, folder, _ = await configuration(db, actor, client_id, pending=True)
        if (
            current.credential_generation != binding["generation"]
            or folder != root
            or current.config["save_path"] != binding["save_path"]
            or current.config.get("category", "") != binding["category"]
        ):
            raise HTTPException(409, "Download settings changed during verification.")
    await asyncio.to_thread(import_pdf, root, name, pending)
    return "Saved · " + pending["title"], pending["number"], 0 if route.get("mode") == "all" else 30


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
        paused = False
        retry_seconds = 0
        retry_reason = None
        delay = 15
        try:
            async with asyncio.timeout(240):
                status, number, delay = await advance(uid, lease, name, cursor, route)
        except HTTPException as exc:
            error = str(exc.detail)
            paused = exc.status_code == 429
            retry_reason = "rate_limit" if paused else None
        except AdapterError as exc:
            error = str(exc)
            paused = exc.kind in {
                FailureKind.RATE_LIMIT,
                FailureKind.TIMEOUT,
                FailureKind.UNAVAILABLE,
            }
            retry_reason = exc.kind.value if paused else None
            retry_seconds = exc.retry_after or 0
            if exc.resume_at:
                retry_seconds = max(
                    retry_seconds, (exc.resume_at - datetime.now(UTC)).total_seconds()
                )
        except TimeoutError:
            error, paused, retry_reason, retry_seconds = "Search timed out.", True, "timeout", 60
        except (OSError, ValueError):
            error = "Check your download sources and mapped PDF folder."
        async with session_factory()() as db, db.begin():
            row = await db.get(MagazineSubscription, uid, with_for_update=True)
            if not row or row.next_check != lease:
                continue
            if not error:
                updated = {**row.torrent, "status": status}
                if "issues" in route:
                    updated["issues"] = route["issues"]
                if number > cursor or status.startswith(("Saved ·", "Already saved ·")):
                    updated.pop("pending", None)
                    queued = list(updated.pop("queue", []))
                    if updated.pop("wanted", None):
                        number = cursor
                    if queued:
                        updated["wanted"], delay = queued.pop(0), 0
                        updated["queue"] = queued
                    elif updated.get("mode") == "once":
                        await db.delete(row)
                        continue
                row.torrent = updated
                row.last_issue = number
            elif (
                (not paused or route.get("_independent_pause"))
                and row.torrent.get("queue")
                and not row.torrent.get("pending")
            ):
                # An issue nobody has must not hold up the ones queued behind it.
                queued = [*row.torrent["queue"]]
                if row.torrent.get("wanted"):
                    queued.append(row.torrent["wanted"])
                row.torrent = {**row.torrent, "wanted": queued.pop(0), "queue": queued}
            row.last_error = error
            row.torrent = {**row.torrent, "retry_reason": retry_reason}
            row.checked_at = datetime.now(UTC)
            row.next_check = row.checked_at + timedelta(minutes=delay)
            if not error:
                if row.torrent.get("misses"):
                    row.torrent = {k: v for k, v in row.torrent.items() if k != "misses"}
            elif paused:
                # Keep the same issue and any existing transfer identity. A pause
                # isn't a miss, and the ordinary error delay shouldn't apply.
                resume = None if route.get("_independent_pause") else await background_pause()
                row.next_check = max(
                    resume or row.checked_at,
                    row.checked_at + timedelta(seconds=max(15, retry_seconds)),
                )
            elif not row.torrent.get("pending"):
                resume = await background_pause()
                if resume:
                    # Nothing was searched; come back when searching reopens.
                    row.next_check = max(resume, row.next_check)
                else:
                    misses = int(row.torrent.get("misses", 0)) + 1
                    wait = BACK_OFF[min(misses, len(BACK_OFF)) - 1]
                    if row.torrent.get("queue"):
                        # Give every requested issue a turn before backing off the batch.
                        count = len(row.torrent["queue"]) + 1
                        wait = (
                            5
                            if misses % count
                            else min(120, BACK_OFF[min(misses // count, len(BACK_OFF)) - 1])
                        )
                    row.torrent = {**row.torrent, "misses": misses}
                    row.next_check = row.checked_at + timedelta(minutes=wait)
