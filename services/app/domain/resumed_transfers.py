"""Observe existing transfers after automatic holds without submitting a second copy."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import or_, select

from app.adapters.contracts import AdapterError
from app.adapters.qbittorrent import verify_association
from app.config import get_settings
from app.db.models import (
    AcquisitionReservation,
    AcquisitionSelection,
    AcquisitionTarget,
    AutomaticImport,
    DownloadAttempt,
    DownloadIdentityClaim,
    DownloadRecovery,
    Integration,
    Operation,
    SourceArtifact,
)
from app.db.session import session_factory
from app.domain import (
    acquisition,
    download_memberships,
    download_recovery,
    download_reviews,
    list_policies,
    release_blocklist,
    series_acquisition,
)
from app.domain import (
    download_attempts as downloads,
)
from app.domain.downloaders import SETTINGS_LOCK, mapped_path
from app.domain.operations import transaction_lock
from app.domain.recovery_approvals import require_current
from app.importing.naming import fingerprint
from app.importing.storage import import_sources
from app.security import decrypt_secrets

logger = logging.getLogger(__name__)
ERRORS = (
    "Downloader reported error",
    "Downloader reported missingFiles",
    "Downloader reported failed",
    "Downloader reported Failed",
    "Downloader reported Aborted",
)
STALLS = ("No seeders for ", "No progress for ")


def eligible(reason):
    return reason in ERRORS or reason.startswith(STALLS)


class Ineligible(Exception):
    """Roll back all provisional repairs, leaving the existing hold intact."""


def route(client, attempt):
    return (
        client
        and client.kind in {"qbittorrent", "transmission", "deluge", "sabnzbd", "nzbget", "slskd"}
        and client.enabled
        and not client.deleted_at
        and client.status == "connected"
        and fingerprint({"url": client.base_url.rstrip("/")}) == attempt.endpoint_key
    )


async def probe(client, credentials, selection, attempt):
    """Use the same identity checks as ordinary monitoring. No add/start/cancel."""
    kind, endpoint = client.kind, client.base_url
    tag = downloads.attempt_tag(attempt)
    path = client.config["save_path"]
    category = selection.frozen["downloader"]["category"]
    if kind == "slskd":
        from app.adapters.slskd import SlskdClient, SlskdRelease

        release = SlskdRelease.model_validate(selection.frozen["release"])
        async with SlskdClient(endpoint, credentials["api_key"]) as remote:
            state = await remote.batch(str(attempt.id), release)
            state.save_path = path
            return state
    async with downloads.transfer_client(kind, endpoint, credentials) as remote:
        await remote.capabilities()
        states = await downloads.find(remote, selection, tag)
        if len(states) != 1:
            return None
        if kind == "sabnzbd":
            return await downloads.verify_sab(
                remote, states, tag=tag, save_path=path, category=category
            )
        if kind == "nzbget":
            return downloads.verify_nzb(states, tag=tag, save_path=path, category=category)
        from app.adapters.torrent_rpc import verify_untagged

        verify = verify_untagged if kind == "deluge" else verify_association
        return verify(
            states, tag=tag, hashes=downloads.hashes(selection), save_path=path, category=category
        )


def monitoring(row):
    return row.state == "held" or (row.state == "queued" and row.evidence.get("retry_at"))


async def check(identifier):
    # Never hold request locks or a database connection over the network.
    factory = session_factory()
    async with factory() as db:
        row = await db.get(DownloadRecovery, identifier)
        if (
            not row
            or not monitoring(row)
            or not eligible(row.reason)
            or row.evidence.get("reported")
        ):
            return
        attempt = await db.get(DownloadAttempt, row.attempt_id)
        selection = await db.get(AcquisitionSelection, row.selection_id)
        client = await db.get(Integration, selection.downloader_id)
        if not route(client, attempt) or not attempt.external_may_exist:
            return
        generation = client.credential_generation
        kind, original_path = client.kind, client.config["save_path"]
        credentials = decrypt_secrets(client.encrypted_secrets)
        attempt_id = attempt.id
    async with asyncio.timeout(25):
        observed = await probe(client, credentials, selection, attempt)
    if (
        not observed
        or not observed.association_verified
        or getattr(observed, "failed", False)
        or (
            not observed.completed and not getattr(observed, "progress", 0) and row.reason in ERRORS
        )
    ):
        return
    async with factory() as db, db.begin():
        attempt, selection = await downloads.locked(db, attempt_id)
        row = await db.get(DownloadRecovery, identifier, with_for_update=True)
        if (
            not row
            or not monitoring(row)
            or not eligible(row.reason)
            or row.evidence.get("reported")
            or row.evidence.get("replacement_attempt_id")
            or row.selection_id != selection.id
            or selection.state != "cancelled"
            or attempt.state != "held"
            or attempt.message != row.reason
            or not attempt.external_may_exist
            or attempt.inspection_id
            or attempt.run_token
            or (
                selection.frozen.get("selected_paths")
                and not (attempt.receipt or {}).get("file_selection_start_attempted")
            )
            or len(await download_memberships.for_attempt(db, attempt.id)) != 1
            or not download_recovery.policy_for(
                await download_recovery.configuration(db), selection
            ).enabled
            or await db.scalar(
                select(AutomaticImport.id).where(AutomaticImport.attempt_id == attempt.id)
            )
        ):
            return
        latest = await db.scalar(
            select(DownloadRecovery.id)
            .join(AcquisitionSelection, AcquisitionSelection.id == DownloadRecovery.selection_id)
            .where(AcquisitionSelection.target_id == selection.target_id)
            .order_by(DownloadRecovery.created_at.desc(), DownloadRecovery.id)
            .limit(1)
        )
        if latest != row.id or await db.scalar(
            select(AcquisitionSelection.id)
            .where(
                AcquisitionSelection.target_id == selection.target_id,
                AcquisitionSelection.state != "cancelled",
            )
            .limit(1)
        ):
            return
        if row.replacement_id:
            op = await db.get(Operation, row.replacement_id)
            if (
                not op
                or op.status not in {"held", "failed"}
                or op.payload.get("selection_id")
                or op.payload.get("download_id")
            ):
                return
        frozen = selection.frozen
        await require_current(db, "selection", row.root_selection_id)
        await list_policies.require_authority(
            db,
            selection.owner_id,
            (frozen.get("automatic_selection") or {}).get("list_authority"),
            intent_id=selection.intent_id,
        )
        await series_acquisition.require_authority(
            db,
            selection.owner_id,
            (frozen.get("automatic_selection") or {}).get("series_authority"),
            intent_id=selection.intent_id,
        )
        owner, intent, destination = await download_reviews.requester_authority(db, selection)
        artifact = await db.get(SourceArtifact, selection.artifact_id)
        await transaction_lock(db, f"source:{artifact.source_key}")
        await transaction_lock(db, SETTINGS_LOCK)
        client = await db.get(Integration, selection.downloader_id, populate_existing=True)
        if not route(client, attempt) or client.credential_generation != generation:
            return
        path = client.config["save_path"]
        mapping = mapped_path(client, path, await import_sources(db))
        # A client-side alias may have changed, never the worker folder, source,
        # relative path, endpoint, category, or approved library.
        if (
            client.kind != kind
            or original_path != path
            or mapping != {**frozen["mapping"], "download_path": path}
            or client.config.get("category", "") != frozen["downloader"]["category"]
        ):
            return
        hashes = downloads.identities(selection)
        claims = set(
            await db.scalars(
                select(DownloadIdentityClaim.torrent_hash).where(
                    DownloadIdentityClaim.attempt_id == attempt.id,
                    DownloadIdentityClaim.endpoint_key == attempt.endpoint_key,
                    DownloadIdentityClaim.active.is_(True),
                )
            )
        )
        if not hashes or not hashes.issubset(claims):
            return
        if (
            observed.external_id != (attempt.observation or {}).get("external_id")
            or (
                not frozen.get("selected_paths")
                and not getattr(observed, "all_files_selected", True)
            )
            or (
                not observed.completed
                and observed.state
                not in {
                    "4",
                    "Downloading",
                    "DOWNLOADING",
                    "downloading",
                    "forcedDL",
                    "stalledDL",
                    "metaDL",
                    "uploading",
                    "forcedUP",
                    "stalledUP",
                    "queuedUP",
                    "stoppedUP",
                    "pausedUP",
                }
            )
            or downloads.transfer_stage(selection, observed)[0] == "held"
        ):
            return
        block = await release_blocklist.blocked(
            db,
            intent.work_id,
            frozen["requirements"]["medium"],
            frozen["release"],
            frozen["descriptor"],
        )
        if not block:
            return
        await db.refresh(block, with_for_update=True)
        _, keys = release_blocklist.release_keys(frozen["release"], frozen["descriptor"])
        if (
            not block.active
            or not block.automatic
            or block.actor_id != owner.id
            or block.reason != row.reason
            or "release:" + block.release_key not in keys
        ):
            return
        remaining = getattr(observed, "amount_left", None)
        last_remaining = (attempt.observation or {}).get("amount_left")
        if (
            row.reason.startswith(STALLS)
            and not observed.completed
            and not (
                remaining is not None and last_remaining is not None and remaining < last_remaining
            )
            and (
                getattr(observed, "progress", 0)
                <= ((attempt.observation or {}).get("progress") or 0)
                and downloads.transfer_stage(selection, observed)[0] != "complete"
            )
        ):
            # Never cycle an unchanged stall through cancellation and resubmission.
            # Refresh exhausted results at most three times, leaving the original
            # monitored between searches. Preserve the replacement cap and consent.
            now = datetime.now(UTC)
            rounds = int(row.evidence.get("stall_round", 0))
            config = await download_recovery.configuration(db)
            policy = download_recovery.policy_for(config, selection)
            interval = policy.stall_hours
            if (
                download_recovery.public_default(config, selection)
                and download_recovery.dry_swarm(None, observed, now)[0]
            ):
                interval = 1
            row.evidence = {**row.evidence, "observed_stall": now.isoformat()}
            attempt.observation = observed.model_dump(mode="json")
            if (
                rounds >= 3
                or not policy.stall_hours
                or not row.replacement_id
                or row.message.startswith("Tried ")
                or row.root_selection_id != selection.id
                or not (frozen.get("automatic_selection") or {}).get("dispatch_approval")
                or (frozen.get("automatic_selection") or {}).get("chosen_by_user")
                or not get_settings().download_dispatch_enabled
                or now
                < datetime.fromisoformat(
                    row.evidence.get("stall_retry", row.created_at.isoformat())
                )
                + timedelta(hours=max(1, interval) * 2**rounds)
            ):
                return
            row.evidence = {
                **row.evidence,
                "stall_round": rounds + 1,
                "stall_retry": now.isoformat(),
                "saved_exhausted": True,
            }
            row.search_id = row.replacement_id = None
            row.state, row.message = (
                "queued",
                "Checking alternative releases for a stalled download",
            )
            row.job_id = await download_recovery.enqueue(
                db, download_recovery.KIND, recovery_id=str(row.id)
            )
            return
        block.active = False
        # Archive the finished recovery in the attempt receipt and audit log.
        # A future, independent failure needs its own unique recovery command.
        row.message = "Reconnected to the original download"
        await download_recovery.event(db, row, "resumed")
        receipt = attempt.receipt or {}
        attempt.receipt = {
            **receipt,
            "resumed_transfers": [
                *receipt.get("resumed_transfers", []),
                {
                    "recovery_id": str(row.id),
                    "reason": row.reason,
                    "evidence": row.evidence,
                    "previous_mapping": frozen["mapping"],
                    "previous_downloader": frozen["downloader"],
                    "at": datetime.now(UTC).isoformat(),
                },
            ],
        }
        await db.delete(row)
        await db.flush()
        await acquisition.evaluate(db, owner, intent)
        target = await db.get(AcquisitionTarget, selection.target_id)
        if target.state != "wanted" or not target.reservation_id:
            raise Ineligible
        reservation = await db.get(AcquisitionReservation, target.reservation_id)
        rule = frozen["requirements"]
        if (
            reservation.state != "planned"
            or reservation.destination_id not in {None, destination.library_id}
            or acquisition.intersect_rules(rule, reservation.requirements) != rule
        ):
            raise Ineligible
        reservation.state = "committed"
        selection.reservation_id = reservation.id
        selection.state, selection.message = "committed", "Reconnected to the original download"
        selection.frozen = {
            **frozen,
            "mapping": mapping,
            "downloader": {**frozen["downloader"], "generation": generation, "save_path": path},
        }
        await db.flush()
        await downloads.authority(db, selection, wanted=True, dispatch_consent=False)
        attempt.recovery_observation = {}
        attempt.observation = observed.model_dump(mode="json")
        await downloads.record(db, attempt, "downloading", selection.message, poll=True)
        # The ordinary monitor re-verifies completion, files and import policy.
        # external_may_exist remains true, so it can only observe, never submit.
        attempt.next_check_at = datetime.now(UTC)
        logger.info("Reconnected original transfer %s", attempt.id)


async def scan():
    if get_settings().recovery_mode:
        return
    now = datetime.now(UTC)
    async with session_factory()() as db, db.begin():
        # Some transports hold an already submitted attempt without creating
        # a replacement. Reuse the normal observer only for committed requests.
        due = DownloadAttempt.receipt["held_check_after"].astext
        ordinary = list(
            await db.scalars(
                select(DownloadAttempt)
                .join(AcquisitionSelection, AcquisitionSelection.id == DownloadAttempt.selection_id)
                .where(
                    DownloadAttempt.state == "held",
                    or_(
                        DownloadAttempt.next_check_at.is_(None),
                        DownloadAttempt.next_check_at <= now,
                    ),
                    DownloadAttempt.external_may_exist.is_(True),
                    DownloadAttempt.inspection_id.is_(None),
                    AcquisitionSelection.state == "committed",
                    ~select(DownloadRecovery.id)
                    .where(DownloadRecovery.attempt_id == DownloadAttempt.id)
                    .exists(),
                    or_(due.is_(None), due <= now.isoformat()),
                )
                .order_by(due.asc().nulls_first(), DownloadAttempt.id)
                .limit(3)
                .with_for_update(skip_locked=True, of=DownloadAttempt)
            )
        )
        ordinary_ids = [attempt.id for attempt in ordinary]
        for attempt in ordinary:
            attempt.receipt = {
                **(attempt.receipt or {}),
                "held_check_after": (now + timedelta(minutes=10)).isoformat(),
            }
        rows = list(
            await db.scalars(
                select(DownloadRecovery)
                .join(DownloadAttempt, DownloadAttempt.id == DownloadRecovery.attempt_id)
                .where(
                    (DownloadRecovery.state == "held")
                    | (
                        (DownloadRecovery.state == "queued")
                        & DownloadRecovery.evidence["retry_at"].astext.is_not(None)
                    ),
                    or_(
                        DownloadRecovery.reason.in_(ERRORS),
                        *(DownloadRecovery.reason.startswith(reason) for reason in STALLS),
                    ),
                    DownloadAttempt.state == "held",
                    DownloadAttempt.external_may_exist.is_(True),
                    DownloadRecovery.evidence["reported"].as_boolean().is_not(True),
                    (
                        DownloadRecovery.evidence["resume_after"].astext.is_(None)
                        | (DownloadRecovery.evidence["resume_after"].astext <= now.isoformat())
                    ),
                )
                .order_by(
                    DownloadRecovery.evidence["resume_after"].astext.asc().nulls_first(),
                    DownloadRecovery.created_at.desc(),
                )
                .limit(5)
                .with_for_update(skip_locked=True, of=DownloadRecovery)
            )
        )
        ids = [row.id for row in rows]
        for row in rows:
            row.evidence = {
                **row.evidence,
                "resume_after": (now + timedelta(minutes=5)).isoformat(),
            }
    for identifier in ids:
        try:
            await check(identifier)
        except (HTTPException, AdapterError, Ineligible, TimeoutError, ValueError) as exc:
            logger.info("Retained transfer hold %s (%s)", identifier, type(exc).__name__)
        except Exception:
            logger.exception("Could not check transfer recovery %s", identifier)
    for identifier in ordinary_ids:
        try:
            await downloads.run(identifier, held_only=True)
        except Exception:
            logger.exception("Could not observe held transfer %s", identifier)
