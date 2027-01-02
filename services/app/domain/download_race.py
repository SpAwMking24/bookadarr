"""Bounded public-torrent alternatives under one request and one import."""

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select

from app.adapters.contracts import AdapterError
from app.adapters.qbittorrent import verify_association
from app.config import get_settings
from app.db.models import AuditEvent, DownloadIdentityClaim
from app.db.session import session_factory
from app.domain import download_attempts as downloads
from app.domain import download_memberships, download_recovery
from app.domain.acquisition_selection import prepare
from app.domain.operations import transaction_lock
from app.importing.naming import fingerprint
from app.jobs.queue import enqueue
from app.security import decrypt_secrets


async def width(db, body, payload, possible):
    if (
        not body.download_when_ready
        or body.result_id
        or payload.get("recovery_selection_id")
        or payload["command"].get("chosen_by_user")
        or (payload.get("series_authority") or {}).get("pack_origin")
        or len(possible) < 2
        or not eligible(possible[0])
    ):
        return 1
    config = await download_recovery.configuration(db)
    return config.parallel_copies if config.defaults.enabled else 1


def eligible(item):
    release = item[2]
    return (
        release.source in {"prowlarr", "audiobookbay"}
        and release.protocol == "torrent"
        and (release.seeders or 0) > 0
        and not item[3]
    )


def next_candidate(possible, payload, limit):
    verified = payload.get("verified", {})
    if (
        payload.get("race_closed")
        or not verified.get(str(possible[0][1].id), {}).get("public_copy")
        or not eligible(possible[0])
    ):
        return None
    for item in [p for p in possible if eligible(p)][:limit]:
        if str(item[1].id) not in verified:
            return item
    return None


def digests(descriptor):
    return {descriptor[k] for k in ("infohash_v1", "infohash_v2") if descriptor.get(k)}


def root(descriptor):
    return descriptor["files"][0]["path"].split("/")[0].casefold()


async def prepare_options(db, user, body, evidence, ranked, payload, limit, descriptor, route, key):
    if (
        limit <= 1
        or route["downloader"].kind != "qbittorrent"
        or not ranked
        or str(ranked[0][1].id) != evidence["result_id"]
        or not eligible(ranked[0])
        or evidence.get("coverage")
        or getattr(descriptor, "private", True)
    ):
        return []
    primary = descriptor.model_dump(mode="json")
    used, paths = digests(primary), {root(primary)}
    endpoint = fingerprint({"url": route["downloader"].base_url.rstrip("/")})
    options = []
    for item in [p for p in ranked if eligible(p)][1:limit]:
        rid = str(item[1].id)
        entry = payload["verified"].get(rid)
        if (
            not entry
            or not entry.get("public_copy")
            or entry.get("coverage")
            or item[2].medium not in (None, payload["requirements"]["medium"])
        ):
            continue
        proof = {
            **evidence,
            "result_id": rid,
            "reported_seeders": item[2].seeders,
            "source_observed_at": item[2].observed_at.isoformat(),
            "inspected_formats": entry["formats"],
        }
        proof.pop("source_popularity", None)
        try:
            async with db.begin_nested():
                candidate = await prepare(
                    db,
                    user,
                    body.model_copy(update={"artifact_id": UUID(entry["artifact_id"])}),
                    key + ":alt:" + str(len(options)),
                    automatic_evidence=proof,
                    preview_only=True,
                )
                downloads.inspection_path(candidate)
        except (HTTPException, AdapterError):
            continue
        desc = candidate.frozen["descriptor"]
        ids = digests(desc)
        if (
            not ids
            or desc.get("private") is not False
            or ids & used
            or root(desc) in paths
            or candidate.frozen["requirements"] != payload["requirements"]
            or await db.scalar(
                select(DownloadIdentityClaim.id)
                .where(
                    DownloadIdentityClaim.active.is_(True),
                    DownloadIdentityClaim.endpoint_key == endpoint,
                    DownloadIdentityClaim.torrent_hash.in_(ids),
                )
                .limit(1)
            )
        ):
            continue
        used.update(ids)
        paths.add(root(desc))
        options.append(
            {
                "artifact_id": entry["artifact_id"],
                "command": candidate.command,
                "frozen": candidate.frozen,
            }
        )
    return options


def variant(selection, option):
    return SimpleNamespace(
        **{
            k: getattr(selection, k)
            for k in (
                "id",
                "owner_id",
                "intent_id",
                "target_id",
                "reservation_id",
                "downloader_id",
                "destination_id",
                "state",
            )
        },
        artifact_id=UUID(option["artifact_id"]),
        frozen=option["frozen"],
        command=option["command"],
    )


def tag(identifier, index):
    return "book-search:" + str(identifier) + (f"-copy-{index}" if index else "")


async def observe(client, selection, label):
    route = selection.frozen["downloader"]
    states = await downloads.find(client, selection, label)
    return verify_association(
        states,
        tag=label,
        hashes=downloads.hashes(selection),
        save_path=route["save_path"],
        category=route["category"],
    )


async def poll(client, attempt, selection, primary, token, *, launch):
    """Mark each submission durably first. Never resubmit an uncertain copy."""
    identifier = attempt.id
    options = selection.frozen["race_options"]
    started = set((attempt.receipt or {}).get("started_copies", []))
    found = [(0, primary)] if primary else []
    for index, option in enumerate(options, 1):
        other = variant(selection, option)
        label = tag(identifier, index)
        try:
            if index not in started:
                if not launch or not primary or any(s.completed for _, s in found):
                    continue
                if await downloads.find(client, other, label):
                    continue
                async with session_factory()() as db, db.begin():
                    current, saved = await downloads.locked(db, identifier)
                    config = await download_recovery.configuration(db)
                    if (
                        current.run_token != token
                        or current.lease_until <= datetime.now(UTC)
                        or len(await download_memberships.for_attempt(db, identifier)) != 1
                    ):
                        break
                    if not config.defaults.enabled or index >= config.parallel_copies:
                        continue
                    await transaction_lock(db, downloads.DEFAULTS_LOCK)
                    await downloads.authority(db, saved, wanted=True)
                    _, content = await downloads.selection_authority(
                        db, variant(saved, option), wanted=True
                    )
                    started.add(index)
                    current.receipt = {**(current.receipt or {}), "started_copies": sorted(started)}
                route = other.frozen["downloader"]
                await client.submit(
                    content,
                    attempt_tag=label,
                    save_path=route["save_path"],
                    category=route["category"],
                )
            state = await observe(client, other, label)
            if state:
                found.append((index, state))
        except (HTTPException, AdapterError, TimeoutError):
            continue
    candidates = [selection, *(variant(selection, opt) for opt in options)]
    finished = [
        (i, s)
        for i, s in found
        if s.completed and downloads.transfer_stage(candidates[i], s)[0] == "complete"
    ]
    if finished:
        return min(
            finished, key=lambda pair: (getattr(pair[1], "completed_at", None) or 2**62, pair[0])
        )
    # Do not treat a single dead branch as evidence the entire group failed.
    live = [(i, s) for i, s in found if not s.completed and not s.reported_complete]
    if not live:
        return None, None
    _, best = max(
        live,
        key=lambda pair: (
            bool(pair[1].download_speed),
            pair[1].state not in {"missingFiles", "error", "stoppedDL", "pausedDL"},
            bool(pair[1].seeders or pair[1].swarm_seeds),
            pair[1].progress,
        ),
    )
    return None, best


async def elect(db, attempt, selection, index, *, observed_config=None):
    if len(await download_memberships.for_attempt(db, attempt.id)) != 1:
        raise HTTPException(409, "Shared downloads cannot change copies")
    options = selection.frozen["race_options"]
    original = {k: v for k, v in selection.frozen.items() if k != "race_options"}
    entries = [
        {
            "artifact_id": str(selection.artifact_id),
            "frozen": original,
            "command": selection.command,
        },
        *options,
    ]
    started = [0, *(attempt.receipt or {}).get("started_copies", [])]
    if index not in started:
        raise HTTPException(409, "Unrecorded download copy")
    winner = entries[index]
    # Keep all original, immutable choices in the receipt for reconciliation.
    attempt.receipt = {**(attempt.receipt or {}), "winner": index, "copies": entries}
    selection.artifact_id = UUID(winner["artifact_id"])
    selection.frozen = winner["frozen"]
    selection.command = winner["command"]
    await db.flush()
    await downloads.authority(db, selection, wanted=False, configuration=observed_config)
    db.add(
        AuditEvent(
            actor_id=attempt.owner_id,
            action="acquisition.download.copy-won",
            entity_id=attempt.id,
            detail={"winner": index, "started": started},
        )
    )
    if len(started) > 1:
        await enqueue(db, "acquisition.stop-copies", attempt_id=str(attempt.id))


async def stop_others(identifier):
    if get_settings().recovery_mode:
        return
    async with session_factory()() as db, db.begin():
        attempt, selection = await downloads.locked(db, identifier)
        receipt = attempt.receipt or {}
        if (
            attempt.state != "complete"
            or "winner" not in receipt
            or len(await download_memberships.for_attempt(db, identifier)) != 1
        ):
            return
        winner = receipt["winner"]
        if str(selection.artifact_id) != receipt["copies"][winner]["artifact_id"]:
            return
        downloader, _ = await downloads.authority(db, selection, wanted=False)
        if (
            not downloader.enabled
            or downloader.kind != "qbittorrent"
            or fingerprint({"url": downloader.base_url.rstrip("/")}) != attempt.endpoint_key
        ):
            return
        claims = set(
            await db.scalars(
                select(DownloadIdentityClaim.torrent_hash).where(
                    DownloadIdentityClaim.attempt_id == identifier,
                    DownloadIdentityClaim.active.is_(True),
                    DownloadIdentityClaim.endpoint_key == attempt.endpoint_key,
                )
            )
        )
        credentials = decrypt_secrets(downloader.encrypted_secrets)
    retry = False
    async with downloads.transfer_client("qbittorrent", downloader.base_url, credentials) as client:
        for i in [0, *receipt.get("started_copies", [])]:
            if i == winner:
                continue
            loser = variant(selection, receipt["copies"][i])
            ids = downloads.hashes(loser)
            if not ids.issubset(claims) or ids & downloads.hashes(selection):
                continue
            label = tag(identifier, i)
            try:
                state = await observe(client, loser, label)
                if not state:
                    retry = True
                    continue
                if state.tags != {label} or state.identities != ids or state.auto_managed:
                    continue
                if state.state in {"pausedDL", "stoppedDL", "pausedUP", "stoppedUP"}:
                    continue
                if not await client.cleanup_transfer(state.external_id, remove=False):
                    retry = True
            except (AdapterError, TimeoutError):
                retry = True
    if retry:
        raise RuntimeError("Waiting to verify remaining download copies")
