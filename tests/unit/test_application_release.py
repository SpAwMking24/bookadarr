from types import SimpleNamespace

import httpx
import pytest

from app.api import application_release as release


@pytest.mark.parametrize("number,available", [(99, False), (112, False), (113, True)])
def test_main_build_update(monkeypatch, settings, number, available):
    settings.build_version = "1.1.4-dev.112+c57cf1622614"
    calls = []

    def get(url, **kwargs):
        assert url.endswith("/actions/workflows/publish-container.yml/runs")
        calls.append(url)
        run = dict(head_branch="main", event="push", conclusion="success", run_number=number)
        return httpx.Response(200, json={"workflow_runs": [run]}, request=httpx.Request("GET", url))

    monkeypatch.setattr(release.httpx, "get", get)
    assert release.application_release().update_available is available
    assert release.check_release(True).latest_version == f"Build {number}"
    assert len(calls) == 1
    now = release.monotonic()
    monkeypatch.setattr(release, "monotonic", lambda: now + 31)
    release.check_release(True)
    assert len(calls) == 2


@pytest.mark.parametrize(
    "code,headers,delay",
    [
        (403, {"x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900"}, 902),
        (429, {"retry-after": "40"}, 42),
        (403, {"x-ratelimit-remaining": "0", "x-ratelimit-reset": "invalid"}, 60),
    ],
)
def test_automatic_update_check_respects_github_reset(monkeypatch, settings, code, headers, delay):
    settings.build_version = "1.1.4-dev.140+1a7952f8e4d7"
    now = 1000
    monkeypatch.setattr(release, "time", lambda: now)
    monkeypatch.setattr(release, "monotonic", lambda: now)
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        req = httpx.Request("GET", url)
        if len(calls) == 1:
            return httpx.Response(code, headers=headers, request=req)
        run = dict(head_branch="main", event="push", conclusion="success", run_number=141)
        return httpx.Response(200, json={"workflow_runs": [run]}, request=req)

    monkeypatch.setattr(release.httpx, "get", get)
    limited = release.application_release()
    assert limited.status == "rate-limited" and not limited.update_available
    assert limited.retry_at == now + delay
    now += delay - 1
    assert release.check_release(True) == limited
    assert len(calls) == 1
    now += 1
    recovered = release.application_release()
    assert recovered.update_available and recovered.latest_version == "Build 141"
    assert recovered.retry_at is None and recovered.checked_at == now
    assert len(calls) == 2


def test_update_requires_helper_matching_target_and_single_request(monkeypatch, settings, tmp_path):
    settings.build_version = "1.1.4-dev.112+c57cf1622614"
    settings.release_repository = "SpAwMking24/bookadarr"
    monkeypatch.setattr(release, "latest_build", lambda repo: ("Build 113", "checked"))
    monkeypatch.setattr(release, "_HEARTBEAT", tmp_path / "ready")
    monkeypatch.setattr(release, "_REQUEST", tmp_path / "request")
    body = release.InstallRequest(target="Build 113")
    with pytest.raises(release.HTTPException):
        release.install_update(body, None)
    release._HEARTBEAT.touch()
    with pytest.raises(release.HTTPException):
        release.install_update(release.InstallRequest(target="Build 999"), None)
    assert release.install_update(body, None).install_status == "pending"
    assert release._REQUEST.read_text() == "113\n"
    with pytest.raises(release.HTTPException):
        release.install_update(body, None)


def test_update_log_filters_host_output_and_resets_on_new_request(monkeypatch, tmp_path):
    import os

    monkeypatch.setattr(release, "_REQUEST", tmp_path / "request")
    monkeypatch.setattr(release, "_EVENTS", tmp_path / "events")
    release._EVENTS.write_text(
        "1798642800 pulling\n1798642801 unknown\nraw output\n1798642802 healthy\n"
    )
    assert [item["stage"] for item in release.update_log(None)] == ["pulling", "healthy"]
    old = release.time() - 10
    os.utime(release._EVENTS, (old, old))
    release._REQUEST.touch()
    assert [item["message"] for item in release.update_log(None)] == [
        "Waiting for the host updater."
    ]


def test_unsigned_update_request_is_denied():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(release.router)
    assert TestClient(app).get("/application/update-log").status_code in (401, 403)
    response = TestClient(app).post("/application/update", json={"target": "Build 123"})
    assert response.status_code in (401, 403)


@pytest.fixture(autouse=True)
def settings(monkeypatch):
    release._cache.clear()
    release._history.clear()
    config = SimpleNamespace(build_version="v1.9.0", release_repository="owner/book-search")
    monkeypatch.setattr(release, "get_settings", lambda: config)
    return config


@pytest.mark.parametrize(
    ("installed", "latest", "available"),
    [
        ("v1.9.0", "v1.10.0", True),
        ("1.10.0", "v1.10.0", False),
        ("v2.0.0", "v1.10.0", False),
        ("1.0.0-dev", "v1.10.0", False),
    ],
)
def test_versions_and_cache(monkeypatch, settings, installed, latest, available):
    settings.build_version = installed
    calls = []

    def get(url, **kwargs):
        calls.append(url)
        return httpx.Response(200, json={"tag_name": latest}, request=httpx.Request("GET", url))

    monkeypatch.setattr(release.httpx, "get", get)
    data = release.application_release()
    assert data.update_available is available
    assert data.release_url == f"https://github.com/owner/book-search/releases/tag/{latest}"
    assert release.application_release() == data
    assert len(calls) == 1


def test_failed_check_preserves_installed_version(monkeypatch):
    def get(*args, **kwargs):
        raise httpx.ConnectError("offline")

    monkeypatch.setattr(release.httpx, "get", get)
    data = release.application_release()
    assert data.installed_version == "v1.9.0"
    assert data.status == "unavailable"
    assert not data.update_available


def test_unconfigured_does_not_contact_github(monkeypatch, settings):
    settings.release_repository = ""
    monkeypatch.setattr(release.httpx, "get", lambda *args, **kwargs: pytest.fail("network"))
    data = release.application_release()
    assert data.status == "unconfigured"
    assert data.release_url is None


def test_release_history_notes_and_cache(monkeypatch):
    calls = []
    payload = [
        {
            "tag_name": "v1.10.0",
            "name": "Bookadarr v1.10.0",
            "body": "## Features\n\n- Lists",
            "html_url": "https://github.com/owner/book-search/releases/tag/v1.10.0",
            "published_at": "2026-09-21T13:58:30Z",
            "draft": False,
            "prerelease": False,
        },
        {"tag_name": "v1.9.0", "draft": True, "body": "hidden"},
        {
            "tag_name": "v1.8.0",
            "body": None,
            "html_url": "https://evil.example/phish",
            "prerelease": True,
        },
        {"tag_name": "../secret", "body": "nope"},
        {"tag_name": "v1.7.0", "body": "x" * 20_000},
    ]

    def get(url, **kwargs):
        calls.append((url, kwargs.get("params")))
        return httpx.Response(200, json=payload, request=httpx.Request("GET", url))

    monkeypatch.setattr(release.httpx, "get", get)
    data = release.application_releases()
    assert data.status == "checked"
    assert [item.version for item in data.releases] == ["v1.10.0", "v1.8.0", "v1.7.0"]
    assert data.releases[0].name == "Bookadarr v1.10.0"
    assert data.releases[0].notes == "## Features\n\n- Lists"
    assert data.releases[0].published_at == "2026-09-21T13:58:30Z"
    assert data.releases[0].url.endswith("/releases/tag/v1.10.0")
    assert data.releases[1].prerelease
    assert data.releases[1].notes == ""
    assert data.releases[1].url == "https://github.com/owner/book-search/releases/tag/v1.8.0"
    assert data.releases[2].notes.endswith("…")
    assert len(data.releases[2].notes) < 20_000
    assert release.application_releases() == data
    assert calls == [("https://api.github.com/repos/owner/book-search/releases", {"per_page": 20})]


def test_release_history_unconfigured_does_not_contact_github(monkeypatch, settings):
    settings.release_repository = ""
    monkeypatch.setattr(release.httpx, "get", lambda *args, **kwargs: pytest.fail("network"))
    data = release.application_releases()
    assert data.status == "unconfigured"
    assert data.releases == []


def test_release_history_failure(monkeypatch):
    def get(*args, **kwargs):
        raise httpx.ConnectError("offline")

    monkeypatch.setattr(release.httpx, "get", get)
    data = release.application_releases()
    assert data.status == "unavailable"
    assert data.releases == []


@pytest.mark.parametrize("payload", [{}, []])
def test_release_history_without_notes(monkeypatch, payload):
    monkeypatch.setattr(
        release.httpx,
        "get",
        lambda url, **kwargs: httpx.Response(200, json=payload, request=httpx.Request("GET", url)),
    )
    data = release.application_releases()
    assert data.releases == []
    assert data.status == ("unavailable" if isinstance(payload, dict) else "no-release")


@pytest.mark.parametrize(
    "payload", [{"tag_name": "v2.0.0-rc.1"}, {"tag_name": "v2.0.0", "draft": True}, []]
)
def test_invalid_or_unstable_release(monkeypatch, payload):
    monkeypatch.setattr(
        release.httpx,
        "get",
        lambda url, **kwargs: httpx.Response(200, json=payload, request=httpx.Request("GET", url)),
    )
    assert not release.application_release().update_available
