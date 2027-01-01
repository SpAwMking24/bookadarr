"""Installed build identity and a cached check of public GitHub releases."""

import re
import threading
from dataclasses import dataclass
from importlib.metadata import version
from pathlib import Path
from time import monotonic, time
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.api.dependencies import Admin, CurrentUser
from app.config import get_settings

router = APIRouter()
_lock = threading.Lock()


@dataclass(frozen=True)
class ReleaseCheck:
    checked_at: int
    expires: float
    manual_after: float
    latest: str | None
    status: str
    retry_at: int | None


_cache: dict[str, ReleaseCheck] = {}
_BUILD = re.compile(r"\d+\.\d+\.\d+-dev\.(\d{1,10})\+[a-f0-9]{12}")
_HEARTBEAT = Path("/run/bookadarr-updater")
_REQUEST = Path("/tmp/bookadarr-update-request")
_FAILED = Path("/run/bookadarr-update-failed")
_EVENTS = Path("/run/bookadarr-update-events")
_STAGES = {
    "pulling": "Downloading the Docker image.",
    "verifying": "Image downloaded. Checking build number and revision.",
    "rollback_ready": "Image verified. Previous image saved for rollback.",
    "restarting": "Restarting the Bookadarr container.",
    "checking": "New container started. Checking its health.",
    "healthy": "Docker reports the new container is healthy.",
    "timeout": "Health check timed out. Check the server logs.",
    "failed": "Docker update failed. Check the server logs.",
}


def fresh(path: Path, seconds: int) -> bool:
    try:
        return 0 <= time() - path.lstat().st_mtime < seconds
    except OSError:
        return False


@router.get("/application/update-log", include_in_schema=False)
def update_log(admin: Admin):
    """Only report known milestones, never host log text or command output."""
    events = []
    try:
        if fresh(_REQUEST, 900):
            events.append(
                {"at": int(_REQUEST.lstat().st_mtime), "message": "Waiting for the host updater."}
            )
        if fresh(_EVENTS, 3600) and not _EVENTS.is_symlink() and _EVENTS.is_file():
            stat = _EVENTS.stat()
            if stat.st_size <= 1024 and (
                not events or stat.st_mtime_ns >= _REQUEST.lstat().st_mtime_ns
            ):
                for line in _EVENTS.read_bytes().splitlines():
                    match = re.fullmatch(rb"([0-9]{10}) ([a-z_]+)", line)
                    if match and (stage := match[2].decode()) in _STAGES:
                        events.append(
                            {"at": int(match[1]), "message": _STAGES[stage], "stage": stage}
                        )
    except OSError:
        pass
    return events


def latest_build(repository: str) -> tuple[str | None, str]:
    response = httpx.get(
        f"https://api.github.com/repos/{repository}/actions/workflows/publish-container.yml/runs",
        params={"branch": "main", "event": "push", "status": "success", "per_page": 1},
        headers={"Accept": "application/vnd.github+json"},
        timeout=5,
    )
    response.raise_for_status()
    runs = response.json().get("workflow_runs")
    if not isinstance(runs, list) or not runs:
        return None, "unavailable"
    run = runs[0]
    number = run.get("run_number")
    if (
        run.get("head_branch") != "main"
        or run.get("event") != "push"
        or run.get("conclusion") != "success"
        or type(number) is not int
        or not 0 < number < 10**10
    ):
        return None, "unavailable"
    return f"Build {number}", "checked"


def rate_limit_delay(response: httpx.Response) -> int | None:
    """Observe GitHub's cooldown, without treating all permission errors as limits."""
    if response.status_code not in (403, 429):
        return None
    headers = response.headers
    exhausted = headers.get("x-ratelimit-remaining") == "0"
    after = headers.get("retry-after", "")
    if response.status_code == 403 and not exhausted and not after:
        return None
    reset = headers.get("x-ratelimit-reset", "")
    if after.isascii() and after.isdigit() and len(after) <= 9:
        return max(1, int(after)) + 2
    if exhausted and reset.isascii() and reset.isdigit() and len(reset) <= 10:
        delta = int(reset) - int(time())
        if 0 < delta <= 86400:
            return delta + 2
    return 60


_history: dict[str, tuple[float, str, list["ApplicationReleaseNote"]]] = {}
_NOTES_LIMIT = 16_000
_HISTORY_LIMIT = 20
_PUBLISHED = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z")
_TAG = re.compile(r"[A-Za-z0-9_.+-]{1,80}")


def stable_version(tag: str) -> tuple[int, int, int] | None:
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?", tag)
    return tuple(map(int, match.groups())) if match else None


class ApplicationRelease(BaseModel):
    installed_version: str
    installed_url: str | None
    latest_version: str | None
    release_url: str | None
    update_available: bool
    status: str
    checked_at: int | None = None
    retry_at: int | None = None
    updater_ready: bool = False
    install_status: str = "idle"


@router.get("/application/release", response_model=ApplicationRelease)
def application_release() -> ApplicationRelease:
    return check_release(False)


@router.post("/application/check", response_model=ApplicationRelease)
def check_now(user: CurrentUser) -> ApplicationRelease:
    return check_release(True)


def check_release(refresh: bool) -> ApplicationRelease:
    settings = get_settings()
    installed = settings.build_version or f"{version('bookadarr')}-dev"
    repository = settings.release_repository
    base = f"https://github.com/{repository}/releases" if repository else None
    latest = None
    status = "unconfigured"
    build = _BUILD.fullmatch(installed)
    key = repository + (":main" if build else ":stable")
    checked_at = None
    retry_at = None
    if repository:
        with _lock:
            cached = _cache.get(key)
            if (
                cached is None
                or cached.expires <= monotonic()
                or (refresh and cached.manual_after <= monotonic())
            ):
                status = "unavailable"
                cooldown = None
                try:
                    if build:
                        latest, status = latest_build(repository)
                    else:
                        response = httpx.get(
                            f"https://api.github.com/repos/{repository}/releases/latest",
                            headers={"Accept": "application/vnd.github+json"},
                            timeout=5,
                        )
                        if response.status_code == 404:
                            status = "no-release"
                        else:
                            response.raise_for_status()
                            data = response.json()
                            tag = data.get("tag_name")
                            if (
                                isinstance(tag, str)
                                and stable_version(tag)
                                and not data.get("draft")
                                and not data.get("prerelease")
                            ):
                                latest = tag
                                status = "checked"
                except httpx.HTTPStatusError as exc:
                    cooldown = rate_limit_delay(exc.response)
                    if cooldown:
                        status = "rate-limited"
                except (httpx.HTTPError, ValueError, AttributeError):
                    pass
                stamp, now = int(time()), monotonic()
                delay = cooldown or (120 if status == "unavailable" else 3600)
                cached = _cache[key] = ReleaseCheck(
                    checked_at=stamp,
                    expires=now + delay,
                    manual_after=now + (cooldown or 30),
                    latest=latest,
                    status=status,
                    retry_at=stamp + delay if status in {"rate-limited", "unavailable"} else None,
                )
            latest, status = cached.latest, cached.status
            checked_at, retry_at = cached.checked_at, cached.retry_at
    current = stable_version(installed)
    newer = stable_version(latest) if latest else None
    available = bool(current and newer and newer > current)
    url = f"{base}/tag/{quote(latest, safe='')}" if base and latest else base
    ready = False
    state = "idle"
    if build and repository:
        url = f"https://github.com/{repository}/actions/workflows/publish-container.yml"
        available = bool(latest and int(latest.split()[1]) > int(build[1]))
        ready = repository.lower() == "spawmking24/bookadarr" and fresh(_HEARTBEAT, 150)
        if fresh(_REQUEST, 900):
            state = "pending"
        elif fresh(_FAILED, 3600):
            state = "failed"
    return ApplicationRelease(
        installed_version=installed,
        installed_url=f"{base}/tag/{quote(installed, safe='')}" if base and current else base,
        latest_version=latest,
        release_url=url,
        update_available=available,
        checked_at=checked_at,
        retry_at=retry_at,
        updater_ready=ready,
        install_status=state,
        status=status,
    )


class InstallRequest(BaseModel):
    target: str


@router.post("/application/update", response_model=ApplicationRelease, status_code=202)
def install_update(body: InstallRequest, admin: Admin) -> ApplicationRelease:
    release = check_release(True)
    if (
        not release.updater_ready
        or not release.update_available
        or (body.target != release.latest_version or release.install_status == "pending")
    ):
        raise HTTPException(409, "Update unavailable or already requested. Check again.")
    try:
        with _REQUEST.open("x") as request:
            request.write(body.target.split()[1] + "\n")
    except OSError:
        raise HTTPException(409, "Update request unavailable. Check the host updater.") from None
    return release.model_copy(update={"install_status": "pending"})


class ApplicationReleaseNote(BaseModel):
    version: str
    name: str
    notes: str
    url: str
    published_at: str | None
    prerelease: bool


class ApplicationReleaseHistory(BaseModel):
    installed_version: str
    status: str
    releases: list[ApplicationReleaseNote]


def release_url(repository: str, tag: str, provided: object) -> str:
    prefix = f"https://github.com/{repository}/"
    if (
        isinstance(provided, str)
        and provided.startswith(prefix)
        and " " not in provided
        and len(provided) <= 500
    ):
        return provided
    return f"{prefix}releases/tag/{quote(tag, safe='')}"


def release_note(repository: str, item: object) -> ApplicationReleaseNote | None:
    if not isinstance(item, dict) or item.get("draft"):
        return None
    tag = item.get("tag_name")
    if not isinstance(tag, str) or not _TAG.fullmatch(tag):
        return None
    name = item.get("name")
    title = name.strip() if isinstance(name, str) and name.strip() else tag
    body = item.get("body")
    notes = body.replace("\r\n", "\n").replace("\x00", "").strip() if isinstance(body, str) else ""
    if len(notes) > _NOTES_LIMIT:
        notes = notes[:_NOTES_LIMIT].rstrip() + "…"
    published = item.get("published_at")
    when = published if isinstance(published, str) and _PUBLISHED.fullmatch(published) else None
    return ApplicationReleaseNote(
        version=tag,
        name=title[:200],
        notes=notes,
        url=release_url(repository, tag, item.get("html_url")),
        published_at=when,
        prerelease=bool(item.get("prerelease")),
    )


def load_release_history(repository: str) -> tuple[str, list[ApplicationReleaseNote]]:
    with _lock:
        cached = _history.get(repository)
        if cached is not None and cached[0] > monotonic():
            return cached[1], list(cached[2])
        status = "unavailable"
        notes: list[ApplicationReleaseNote] = []
        try:
            response = httpx.get(
                f"https://api.github.com/repos/{repository}/releases",
                params={"per_page": _HISTORY_LIMIT},
                headers={"Accept": "application/vnd.github+json"},
                timeout=5,
            )
            if response.status_code == 404:
                status = "no-release"
            else:
                response.raise_for_status()
                payload = response.json()
                if isinstance(payload, list):
                    notes = [
                        note
                        for item in payload
                        if (note := release_note(repository, item)) is not None
                    ]
                    status = "checked" if notes else "no-release"
        except (httpx.HTTPError, ValueError, AttributeError):
            pass
        _history[repository] = (monotonic() + 3600, status, notes)
        return status, list(notes)


@router.get("/application/releases", response_model=ApplicationReleaseHistory)
def application_releases() -> ApplicationReleaseHistory:
    settings = get_settings()
    installed = settings.build_version or f"{version('bookadarr')}-dev"
    repository = settings.release_repository
    if not repository:
        return ApplicationReleaseHistory(
            installed_version=installed, status="unconfigured", releases=[]
        )
    status, releases = load_release_history(repository)
    return ApplicationReleaseHistory(installed_version=installed, status=status, releases=releases)
