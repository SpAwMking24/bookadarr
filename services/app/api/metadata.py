import asyncio
import hashlib
import json
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field, SecretStr, ValidationError, model_validator
from sqlalchemy import case, exists, func, or_, select

from app.adapters.catalog_providers import GoogleBooks, Hardcover, OpenLibrary
from app.adapters.catalog_types import (
    CATALOG_PROVIDERS,
    BookData,
    Provider,
    SearchPage,
    SeriesData,
)
from app.adapters.contracts import AdapterError, FailureKind
from app.adapters.hardcover_authors import AuthorPage
from app.adapters.hardcover_details import ReaderDetails
from app.adapters.hardcover_lists import ChoicePage
from app.api.catalog import WorkInput, WorkView, work_view
from app.api.dependencies import Admin, CurrentUser, Database, Member
from app.api.operations import OperationView
from app.db.models import (
    AssetContains,
    AuditEvent,
    BookList,
    CatalogAccount,
    Integration,
    Library,
    LibraryAsset,
    ListObservation,
    ListSubscription,
    MetadataSettings,
    Operation,
    ProviderCache,
    ProviderObject,
    User,
    Version,
    Work,
    WorkMetadataSource,
)
from app.domain.availability import availability_for, owned_coverage
from app.domain.catalog_bindings import displayed_provider_works, visible_provider_works
from app.domain.catalog_display import display_family
from app.domain.catalog_enrichment import TERMINAL, effective_status, proposal, schedule_enrichment
from app.domain.catalog_metadata import (
    FIELDS,
    MetadataPreferences,
    attach_source,
    import_book,
    preferences,
    resolve_fields,
)
from app.domain.catalog_network import CatalogGateway
from app.domain.corrections import revision, source_state
from app.domain.hardcover_matching import MatchEvidence
from app.domain.hardcover_matching import lookup as lookup_hardcover
from app.domain.operations import transaction_lock
from app.domain.release_profiles import normalized
from app.domain.visibility import visible_library, visible_origin_work, visible_work
from app.domain.work_graph import canonical_work, family_ids
from app.importing.match_evidence import catalog_identifiers
from app.security import decrypt_secrets, encrypt_secrets

router = APIRouter(prefix="/metadata", tags=["metadata"])
MetadataField = Literal[
    "title", "authors", "description", "publication_year", "language", "cover_url"
]


class AccountInput(BaseModel):
    token: SecretStr | None = Field(default=None, min_length=1, max_length=8192)
    enabled: bool = True


class AccountView(BaseModel):
    configured: bool
    enabled: bool
    status: str
    last_error: str | None = None
    last_success_at: datetime | None = None
    suggest_series_gaps: bool = False


class SeriesSuggestionInput(BaseModel):
    enabled: bool


def account_view(row):
    return AccountView(
        configured=bool(row),
        enabled=bool(row and row.enabled),
        status=(row.status if row.enabled else "disabled") if row else "not-configured",
        last_error=row.last_error if row else None,
        last_success_at=row.last_success_at if row else None,
        suggest_series_gaps=bool(row and row.suggest_series_gaps),
    )


def adapter_http_error(error):
    status = {
        FailureKind.RATE_LIMIT: 429,
        FailureKind.NOT_FOUND: 404,
        FailureKind.AUTHENTICATION: 409,
        FailureKind.PERMISSION: 409,
        FailureKind.PARSER: 502,
    }.get(error.kind, 503)
    headers = {"Retry-After": str(error.retry_after)} if error.retry_after else None
    return HTTPException(status, str(error), headers=headers)


async def current_actor(db, user_id, *, edit=False, admin=False):
    user = await db.get(User, user_id, populate_existing=True)
    if not user or not user.active:
        raise HTTPException(401, "Your account is no longer active")
    if (edit and user.role == "viewer") or (admin and user.role != "admin"):
        raise HTTPException(403, "You no longer have permission for this operation")
    return user


SHARED_HARDCOVER_OPERATIONS = frozenset(
    {
        "discovery",
        "search",
        "book",
        "author",
        "author_books",
        "series",
        "related",
        "editions",
        "upcoming",
        "upcoming_month",
        "fetch",
        "fetch_many",
        "identifier_search",
        "title_search",
        "reader_details",
        "author_details",
        "community_lists",
        "community_list",
        "collection_page",
        "collection_snapshot",
    }
)


async def resolve_catalog_account(db, user_id):
    """Return the user's enabled Hardcover account, or fall back to an enabled admin account."""
    own = await db.get(CatalogAccount, user_id)
    if own and own.enabled:
        return own, False
    shared = await db.scalar(
        select(CatalogAccount)
        .join(User, User.id == CatalogAccount.user_id)
        .where(User.role == "admin", CatalogAccount.enabled.is_(True))
        .order_by(User.created_at.asc())
        .limit(1)
    )
    if shared:
        return shared, True
    return own, False


async def provider_call(
    db, user_id, provider, operation, *args, force=False, background=False, expected_generation=None
):
    token, generation, account_owner_id = None, None, user_id
    if provider == "hardcover":
        if operation in SHARED_HARDCOVER_OPERATIONS:
            account, _ = await resolve_catalog_account(db, user_id)
        else:
            account = await db.get(CatalogAccount, user_id)
        if not account or not account.enabled:
            raise HTTPException(409, "Connect your Hardcover account in Metadata settings first")
        account_owner_id = account.user_id
        if expected_generation is not None and account.generation != expected_generation:
            raise HTTPException(409, "Catalog credentials changed before refresh")
        if not force and account.status == FailureKind.AUTHENTICATION.value:
            raise AdapterError(
                FailureKind(account.status),
                "Reconnect or test your Hardcover account before browsing cached data.",
            )
        token, generation = decrypt_secrets(account.encrypted_token)["token"], account.generation
    scope = f"{account_owner_id}:{generation}" if provider == "hardcover" else "public"
    await db.rollback()
    from app.domain.catalog_refresh import schedule

    async def refresh():
        return await schedule(account_owner_id, provider, generation, operation, args)

    # No request transaction or connection is retained across provider I/O.
    async with CatalogGateway(
        provider,
        scope,
        token,
        force=force,
        cache=operation not in {"list_page", "list_choices", "shelf_choices", "reading_choices"},
        on_stale=refresh if background and not force else None,
    ) as gateway:
        from app.adapters.audible import Audible
        from app.adapters.custom_metadata import CustomMetadata, remember

        if provider == "googlebooks":
            adapter = GoogleBooks(gateway.request, await google_books_key(db))
        else:
            adapter = {
                "hardcover": Hardcover,
                "openlibrary": OpenLibrary,
                "audible": Audible,
                "custom": CustomMetadata,
            }[provider](gateway.request)
        try:
            async with asyncio.timeout(60):
                value = await getattr(adapter, operation)(*args)
                if provider == "custom" and operation == "search" and not gateway.stale:
                    await remember(value)
        except TimeoutError as error:
            raise AdapterError(
                FailureKind.TIMEOUT, "The catalog lookup took too long. Retry it."
            ) from error
        except AdapterError as error:
            if error.kind in {
                FailureKind.PARSER,
                FailureKind.AUTHENTICATION,
                FailureKind.PERMISSION,
            }:
                await gateway.invalidate()
            if provider == "hardcover" and error.kind == FailureKind.AUTHENTICATION:
                account = await db.get(
                    CatalogAccount,
                    account_owner_id,
                    populate_existing=True,
                    with_for_update=True,
                )
                if account and account.generation == generation:
                    account.status, account.last_error = error.kind.value, str(error)
                    await db.commit()
            raise
    await current_actor(db, user_id)
    if provider == "hardcover":
        account = await db.get(CatalogAccount, account_owner_id, populate_existing=True)
        if not account or not account.enabled or account.generation != generation:
            raise HTTPException(
                409, "Your catalog connection changed during this request. Retry it."
            )
    return value, gateway.stale, gateway.warning


@router.get("/account", response_model=AccountView)
async def get_account(user: CurrentUser, db: Database):
    own = await db.get(CatalogAccount, user.id)
    if own and own.enabled:
        return account_view(own)
    resolved, is_shared = await resolve_catalog_account(db, user.id)
    if is_shared and resolved:
        return AccountView(
            configured=bool(own),
            enabled=True,
            status="shared",
            last_error=None,
            last_success_at=resolved.last_success_at,
            suggest_series_gaps=bool(own and own.suggest_series_gaps),
        )
    return account_view(own)


@router.put("/account", response_model=AccountView)
async def save_account(body: AccountInput, user: CurrentUser, db: Database):
    await transaction_lock(db, f"catalog-account:{user.id}")
    account = await db.get(CatalogAccount, user.id)
    if not account:
        if not body.token:
            raise HTTPException(422, "Enter your Hardcover API token")
        account = CatalogAccount(user_id=user.id, generation=0)
        db.add(account)
    token_changed = bool(
        body.token
        and (
            not account.encrypted_token
            or decrypt_secrets(account.encrypted_token)["token"] != body.token.get_secret_value()
        )
    )
    connection_changed = token_changed or account.enabled != body.enabled
    if token_changed:
        account.encrypted_token = encrypt_secrets({"token": body.token.get_secret_value()})
    account.enabled = body.enabled
    if connection_changed:
        account.status, account.last_error = "untested", None
        account.last_success_at = None
    account.generation += 1
    db.add(AuditEvent(actor_id=user.id, action="metadata.account.updated", entity_id=user.id))
    await db.commit()
    return account_view(account)


@router.put("/account/series-suggestions", response_model=AccountView)
async def save_series_suggestions(body: SeriesSuggestionInput, user: Member, db: Database):
    await transaction_lock(db, f"catalog-account:{user.id}")
    account = await db.get(CatalogAccount, user.id)
    if not account or not account.enabled:
        raise HTTPException(409, "Connect and enable your Hardcover account first")
    account.suggest_series_gaps = body.enabled
    if body.enabled:
        from app.domain.series_gap_watch import SCAN_TASK
        from app.jobs.queue import enqueue

        account.series_gap_checked_at = datetime.now(UTC)
        await enqueue(db, SCAN_TASK, user_id=str(user.id))
    db.add(
        AuditEvent(
            actor_id=user.id,
            action="metadata.series-suggestions.updated",
            entity_id=user.id,
        )
    )
    await db.commit()
    return account_view(account)


@router.post("/account/test", response_model=AccountView)
async def test_account(user: CurrentUser, db: Database):
    user_id = user.id
    account = await db.get(CatalogAccount, user_id)
    if not account or not account.enabled:
        raise HTTPException(409, "Connect and enable your Hardcover account first")
    generation = account.generation
    try:
        await provider_call(db, user_id, "hardcover", "test", force=True)
        status, message = "connected", None
    except AdapterError as error:
        status, message = error.kind.value, str(error)
    await transaction_lock(db, f"catalog-account:{user_id}")
    account = await db.get(CatalogAccount, user_id, populate_existing=True)
    if not account or account.generation != generation:
        raise HTTPException(409, "Connection settings changed during the test")
    account.status, account.last_error = status, message
    if status == "connected":
        account.last_success_at = datetime.now(UTC)
    await db.commit()
    return account_view(account)


@router.get("/preferences", response_model=MetadataPreferences)
async def get_preferences(user: CurrentUser, db: Database):
    return await preferences(db)


@router.put("/preferences", response_model=MetadataPreferences)
async def save_preferences(body: MetadataPreferences, user: Admin, db: Database):
    await transaction_lock(db, "metadata-preferences")
    row = await db.get(MetadataSettings, 1)
    if not row:
        row = MetadataSettings(id=1)
        db.add(row)
    kept = {k: v for k, v in (row.preferences or {}).items() if k in (_GB_KEY, _GB_OFF)}
    row.preferences = {**body.model_dump(), **kept}
    db.add(AuditEvent(actor_id=user.id, action="metadata.preferences.updated"))
    await db.commit()
    return body


_GB_KEY = "google_books_key"
_GB_OFF = "google_books_key_disabled"


async def google_books_key(db) -> str | None:
    """The key saved in Metadata settings, else the BOOK_GOOGLE_BOOKS_API_KEY environment value."""
    from cryptography.fernet import Fernet, InvalidToken

    from app.config import get_settings

    settings = get_settings()
    row = await db.get(MetadataSettings, 1)
    sealed = (row.preferences or {}).get(_GB_KEY) if row else None
    if row and (row.preferences or {}).get(_GB_OFF):
        return None
    if sealed:
        try:
            return Fernet(settings.encryption_key()).decrypt(sealed.encode()).decode()
        except (InvalidToken, RuntimeError):
            pass
    env = settings.google_books_api_key
    return env.get_secret_value() if env else None


class GoogleBooksKeyBody(BaseModel):
    key: str | None = Field(default=None, max_length=256)
    enabled: bool | None = None


async def _google_books_key_view(db):
    from app.config import get_settings

    row = await db.get(MetadataSettings, 1)
    saved = bool(row and (row.preferences or {}).get(_GB_KEY))
    env = bool(get_settings().google_books_api_key)
    enabled = not (row and (row.preferences or {}).get(_GB_OFF))
    return {
        "configured": saved or env,
        "enabled": enabled,
        "source": "settings" if saved else "environment" if env else None,
    }


@router.get("/google-books-key", include_in_schema=False)
async def get_google_books_key(user: Admin, db: Database):
    return await _google_books_key_view(db)


@router.put("/google-books-key", include_in_schema=False)
async def save_google_books_key(body: GoogleBooksKeyBody, user: Admin, db: Database):
    from cryptography.fernet import Fernet

    from app.config import get_settings

    await transaction_lock(db, "metadata-preferences")
    row = await db.get(MetadataSettings, 1)
    if not row:
        row = MetadataSettings(id=1)
        db.add(row)
    prefs = dict(row.preferences or {})
    if body.key is not None:
        key = body.key.strip()
        if key:
            prefs[_GB_KEY] = Fernet(get_settings().encryption_key()).encrypt(key.encode()).decode()
        else:
            prefs.pop(_GB_KEY, None)
    if body.enabled is not None:
        if body.enabled:
            prefs.pop(_GB_OFF, None)
        else:
            prefs[_GB_OFF] = True
    row.preferences = prefs
    db.add(AuditEvent(actor_id=user.id, action="metadata.google_books_key.updated"))
    await db.commit()
    return await _google_books_key_view(db)


@router.post("/google-books-key/test", include_in_schema=False)
async def test_google_books_key(user: Admin, db: Database):
    key = await google_books_key(db)
    if not key:
        return {"ok": False, "message": "No Google Books key is saved or it is disabled."}
    try:
        async with httpx.AsyncClient(timeout=10) as http:
            response = await http.get(
                "https://www.googleapis.com/books/v1/volumes",
                params={"q": "intitle:dune", "maxResults": 1, "key": key},
            )
    except httpx.HTTPError:
        return {"ok": False, "message": "Could not reach Google Books."}
    if response.status_code == 200:
        return {"ok": True, "message": "Google Books key verified."}
    try:
        detail = response.json()["error"]["message"]
    except (ValueError, KeyError, TypeError):
        detail = f"Google answered {response.status_code}."
    return {"ok": False, "message": detail[:200]}


class MetadataSearchPage(SearchPage):
    known_works: dict[str, WorkView] = Field(default_factory=dict)
    did_you_mean: str | None = None


async def known_works(db, user, provider, external_ids, books=None):
    matched = (
        await displayed_provider_works(db, user, provider, books)
        if books is not None
        else await visible_provider_works(db, user, [(provider, value) for value in external_ids])
    )
    availability = await availability_for(db, user, list({work.id for work in matched.values()}))
    return {
        external_id: work_view(work, availability[work.id])
        for (_, external_id), work in matched.items()
    }


class MetadataCapabilities(BaseModel):
    custom_metadata: bool
    audible_region: str
    proxy_configured: bool
    nyt_configured: bool


@router.get("/capabilities", response_model=MetadataCapabilities)
async def capabilities(user: CurrentUser):
    from app.config import get_settings

    settings = get_settings()
    return MetadataCapabilities(
        custom_metadata=bool(settings.custom_metadata_url),
        audible_region=settings.audible_region,
        proxy_configured=bool(settings.metadata_proxy_url),
        nyt_configured=bool(settings.nyt_api_key),
    )


_PREVIEW_CACHE: dict[str, tuple[float, str | None]] = {}


@router.get("/google-preview", include_in_schema=False)
async def google_preview(
    user: CurrentUser,
    isbns: str = Query(default="", max_length=120),
    title: str = Query(default="", max_length=300),
    author: str = Query(default="", max_length=200),
) -> dict[str, str | None]:
    """Find an embeddable Google Books sample by ISBN without an API key."""
    import re
    import time

    import httpx

    wanted = [i for i in re.findall(r"\d{13}|\d{9}[\dXx]", isbns.replace("-", ""))][:4]
    if not wanted and not title.strip():
        return {"volume_id": None}
    cache_key = ",".join(wanted) or f"{title.strip().lower()}|{author.strip().lower()}"
    hit = _PREVIEW_CACHE.get(cache_key)
    if hit and time.time() - hit[0] < 86400:
        return {"volume_id": hit[1]}
    volume: str | None = None
    failed = False
    try:
        if not wanted:
            raise ValueError("no isbn")
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.get(
                "https://books.google.com/books",
                params={
                    "jscmd": "viewapi",
                    "bibkeys": ",".join(f"ISBN:{i}" for i in wanted[:12]),
                    "callback": "cb",
                },
            )
        body = response.text
        start, end = body.find("("), body.rfind(")")
        data = json.loads(body[start + 1 : end]) if response.is_success and start >= 0 else {}
        for entry in data.values():
            if entry.get("embeddable") and entry.get("preview") in {"partial", "full"}:
                match = re.search(r"[?&]id=([\w-]+)", entry.get("preview_url", ""))
                if match:
                    volume = match.group(1)
                    break
    except (httpx.HTTPError, ValueError):
        volume = None
        failed = True
    if volume is None and title.strip():
        try:
            base = title.split(":")[0].strip().replace('"', "")
            query = f'intitle:"{base}"' + (
                f' inauthor:"{author.strip().replace(chr(34), "")}"' if author.strip() else ""
            )
            async with httpx.AsyncClient(timeout=8.0) as client:
                feed = await client.get(
                    "https://www.google.com/books/feeds/volumes",
                    params={"q": query, "max-results": 10, "alt": "json"},
                )
            wanted_title = re.sub(r"\W+", " ", base.lower()).strip()
            for entry in feed.json().get("feed", {}).get("entry", []) if feed.is_success else []:
                name = ((entry.get("dc$title") or [{}])[0]).get("$t", "")
                if not re.sub(r"\W+", " ", name.lower()).strip().startswith(wanted_title):
                    continue
                view = (entry.get("gbs$viewability") or {}).get("value", "")
                embed = (entry.get("gbs$embeddability") or {}).get("value", "")
                if view.endswith(("#view_partial", "#view_all_pages")) and embed.endswith(
                    "#embeddable"
                ):
                    volume = entry["id"]["$t"].rsplit("/", 1)[-1]
                    break
        except (httpx.HTTPError, ValueError, KeyError):
            volume = None
            failed = True
    if failed and volume is None and wanted:
        # Network trouble must not be remembered as "no sample".
        if not title.strip():
            return {"volume_id": None}
    if len(_PREVIEW_CACHE) > 2000:
        _PREVIEW_CACHE.clear()
    _PREVIEW_CACHE[cache_key] = (time.time(), volume)
    return {"volume_id": volume}


_AUDIO_SAMPLE_CACHE: dict[str, tuple[float, dict[str, str] | None]] = {}


def _plain(value: str) -> str:
    """Lower-case words only, without bracketed notes such as "(Unabridged)"."""
    import re

    return re.sub(r"\W+", " ", re.sub(r"[(\[].*?[)\]]", " ", value).casefold()).strip()


def match_audio_sample(results: list, title: str, author: str) -> dict[str, str] | None:
    """The first audiobook whose title and author both match, never a near miss."""
    wanted, surname = _plain(title.split(":")[0]), _plain(author.split(",")[0]).split()[-1:]
    if not wanted or not surname:
        return None
    for entry in results:
        url = str(entry.get("previewUrl") or "")
        names = _plain(str(entry.get("artistName") or "")).split()
        name = str(entry.get("collectionName") or "")
        if (
            _plain(name.split(":")[0]) in {wanted, _plain(title)}
            and surname[0] in names
            and is_apple_audio(url)
        ):
            return {"url": url, "link": str(entry.get("collectionViewUrl") or "")}
    return None


def is_apple_audio(url: str) -> bool:
    return url.startswith("https://audio-ssl.itunes.apple.com/")


@router.get("/audio-sample", include_in_schema=False)
async def audio_sample(
    user: CurrentUser,
    title: str = Query(min_length=1, max_length=300),
    author: str = Query(default="", max_length=200),
) -> dict[str, str | None]:
    """Find a short audiobook sample in Apple's public catalogue. No key is needed."""
    import time

    empty = {"url": None, "link": None}
    key = f"{_plain(title)}|{_plain(author)}"
    hit = _AUDIO_SAMPLE_CACHE.get(key)
    if hit and time.time() - hit[0] < 86400:
        return hit[1] or empty
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.get(
                "https://itunes.apple.com/search",
                params={
                    "term": f"{title.split(':')[0]} {author.split(',')[0]}".strip(),
                    "media": "audiobook",
                    "country": "GB",
                    "limit": 15,
                },
            )
        response.raise_for_status()
        found = match_audio_sample(response.json().get("results", []), title, author)
    except (httpx.HTTPError, ValueError):
        # Network trouble must not be remembered as "no sample".
        return empty
    if len(_AUDIO_SAMPLE_CACHE) > 2000:
        _AUDIO_SAMPLE_CACHE.clear()
    _AUDIO_SAMPLE_CACHE[key] = (time.time(), found)
    return found or empty


@router.get("/search", response_model=MetadataSearchPage)
async def search(
    user: CurrentUser,
    db: Database,
    q: str = Query(min_length=1, max_length=300),
    provider: Literal["automatic", "hardcover", "openlibrary", "audible", "custom"] = "automatic",
    page: int = Query(default=1, ge=1, le=100),
):
    if not q.strip():
        raise HTTPException(422, "Enter a title, author or identifier")
    import asyncio

    from app.domain.smart_search import (
        apple_suggestions,
        corrected_query,
        is_identifier_query,
        score_book,
    )

    raw_q = q.strip()
    user_id = user.id
    selected = provider
    settings = await preferences(db)
    language = settings.language if settings.filter_language else None
    if provider == "automatic":
        account, _ = await resolve_catalog_account(db, user_id)
        selected = settings.primary if account and account.enabled else "openlibrary"
    warning = None
    # Query Apple's public audiobook API in parallel to fix typos without extra waiting.
    suggestions_task = (
        asyncio.create_task(apple_suggestions(raw_q))
        if page == 1 and not is_identifier_query(raw_q)
        else None
    )
    try:
        result, stale, warning = await provider_call(
            db, user_id, selected, "search", raw_q, page, language
        )
    except AdapterError as error:
        if provider != "automatic" or selected != "hardcover":
            if suggestions_task:
                suggestions_task.cancel()
            raise adapter_http_error(error) from error
        try:
            result, stale, _ = await provider_call(
                db, user_id, "openlibrary", "search", raw_q, page, language
            )
            warning = "Hardcover is unavailable; showing Open Library results. " + str(error)
        except AdapterError as fallback_error:
            if suggestions_task:
                suggestions_task.cancel()
            raise adapter_http_error(fallback_error) from fallback_error

    did_you_mean: str | None = None
    if suggestions_task is not None:
        try:
            suggestions = await suggestions_task
        except Exception:
            suggestions = []
        did_you_mean = corrected_query(raw_q, suggestions)
        if did_you_mean:
            best_literal = max(
                (score_book(raw_q, item.title, item.authors) for item in result.items),
                default=0.0,
            )
            if len(result.items) < 5 or best_literal < 78.0:
                try:
                    corrected_res, corrected_stale, _ = await provider_call(
                        db, user_id, result.provider, "search", did_you_mean, page, language
                    )
                except AdapterError:
                    corrected_res, corrected_stale = None, True
                if corrected_res and corrected_res.items and not corrected_stale:
                    seen: set[tuple[str, str]] = set()
                    merged = []
                    for item in (*corrected_res.items, *result.items):
                        sig = (item.provider, item.external_id)
                        if sig not in seen:
                            seen.add(sig)
                            merged.append(item)
                    merged.sort(
                        key=lambda item: score_book(did_you_mean, item.title, item.authors),
                        reverse=True,
                    )
                    result = result.model_copy(
                        update={
                            "items": merged,
                            "total": max(result.total or 0, corrected_res.total or 0, len(merged)),
                        }
                    )
                    stale = False

    if provider == "automatic" and page == 1 and not result.items and not stale:
        from app.config import get_settings

        search_q = did_you_mean or raw_q
        for fallback in [
            *(["openlibrary"] if result.provider != "openlibrary" else []),
            "audible",
            *(["custom"] if get_settings().custom_metadata_url else []),
        ]:
            try:
                candidate, fallback_stale, _ = await provider_call(
                    db, user_id, fallback, "search", search_q, page, language
                )
            except AdapterError:
                continue
            if candidate.items and not fallback_stale:
                result, stale = candidate, False
                warning = (
                    "The primary catalog had no results; showing supplemental matches for review."
                )
                break
    user = await current_actor(db, user_id)
    return MetadataSearchPage(
        **result.model_dump(exclude={"stale", "warning"}),
        stale=stale,
        warning=warning,
        did_you_mean=did_you_mean,
        known_works=await known_works(
            db, user, result.provider, [book.external_id for book in result.items], result.items
        ),
    )


class BookPreview(BaseModel):
    book: BookData
    stale: bool = False
    warning: str | None = None
    work: WorkView | None = None


@router.get("/books/{provider}/{external_id}", response_model=BookPreview)
async def preview(provider: Provider, external_id: str, user: CurrentUser, db: Database):
    user_id = user.id
    try:
        book, stale, warning = await provider_call(
            db, user_id, provider, "fetch", external_id, background=True
        )
        user = await current_actor(db, user_id)
        matched = await known_works(db, user, book.provider, [book.external_id], [book])
        return BookPreview(
            book=book, stale=stale, warning=warning, work=matched.get(book.external_id)
        )
    except AdapterError as error:
        raise adapter_http_error(error) from error


@router.get("/books/hardcover/{external_id}/reader-details", response_model=ReaderDetails)
async def reader_details(external_id: str, user: CurrentUser, db: Database):
    try:
        details, stale, warning = await provider_call(
            db, user.id, "hardcover", "reader_details", external_id, background=True
        )
        return details.model_copy(update={"stale": stale, "warning": warning})
    except AdapterError as error:
        raise adapter_http_error(error) from error


class AuthorPreview(AuthorPage):
    known_works: dict[str, WorkView] = Field(default_factory=dict)


@router.get("/authors/hardcover/{external_id}", response_model=AuthorPreview)
async def author_details(
    external_id: str,
    user: CurrentUser,
    db: Database,
    page: int = Query(default=1, ge=1, le=100),
):
    user_id = user.id
    try:
        details, stale, warning = await provider_call(
            db, user_id, "hardcover", "author_details", external_id, page, background=True
        )
        user = await current_actor(db, user_id)
        return AuthorPreview(
            **details.model_dump(exclude={"stale", "warning"}),
            stale=stale,
            warning=warning,
            known_works=await known_works(
                db, user, "hardcover", [book.external_id for book in details.books], details.books
            ),
        )
    except AdapterError as error:
        raise adapter_http_error(error) from error


@router.post("/books/{provider}/{external_id}/import", response_model=WorkView)
async def add_catalog_book(provider: Provider, external_id: str, user: Member, db: Database):
    user_id = user.id
    try:
        book, _, _ = await provider_call(db, user_id, provider, "fetch", external_id)
    except AdapterError as error:
        raise adapter_http_error(error) from error
    user = await current_actor(db, user_id, edit=True)
    work = await import_book(db, user, book)
    await schedule_enrichment(db, user, work)
    db.add(AuditEvent(actor_id=user_id, action="metadata.book.imported", entity_id=work.id))
    await db.flush()
    availability = (await availability_for(db, user, [work.id]))[work.id]
    await db.commit()
    return work_view(work, availability)


async def accessible_work(db, user, work_id, *, lock=False):
    canonical = await canonical_work(db, work_id)
    query = select(Work).where(
        Work.id == canonical.id, visible_work(user), Work.redirect_to.is_(None)
    )
    if lock:
        query = query.with_for_update()
    work = await db.scalar(query)
    if not work:
        raise HTTPException(404, "Book not found")
    return work


class ReaderMatch(BaseModel):
    candidates: list[BookData] = Field(default_factory=list)
    book: BookData | None = None
    status: Literal["matched", "unmatched", "disabled", "pending"] = "unmatched"
    basis: str | None = None
    reason: str | None = None


async def reader_lookup_identity(db, user, work_id):
    work = await accessible_work(db, user, work_id)
    settings = await preferences(db)
    # An explicit rejection is durable, including rejected sources in merged works.
    rejected = await db.scalar(
        select(WorkMetadataSource.id).where(
            WorkMetadataSource.work_id.in_(family_ids(work.id)),
            WorkMetadataSource.provider == "hardcover",
            WorkMetadataSource.accepted.is_(False),
        )
    )
    if (
        not settings.automatic_enrichment
        or work.metadata_fields.get("identity_rejected")
        or rejected
    ):
        return None
    snapshots = list(
        await db.scalars(
            select(LibraryAsset.metadata_snapshot)
            .join(AssetContains, AssetContains.asset_id == LibraryAsset.id)
            .join(Library, Library.id == LibraryAsset.library_id)
            .join(Integration, Integration.id == Library.integration_id)
            .where(
                AssetContains.work_id.in_(family_ids(work.id)),
                AssetContains.verified.is_(True),
                LibraryAsset.full_content.is_(True),
                LibraryAsset.state.in_(["present", "stale"]),
                Library.accessible.is_(True),
                Integration.enabled.is_(True),
                visible_library(user),
            )
        )
    )
    # RSS imports keep ISBNs in the observation, not in a library edition.
    # Existing shelves must provide the same evidence as newly followed ones.
    observations = await db.scalars(
        select(ListObservation.snapshot)
        .join(ListSubscription, ListSubscription.id == ListObservation.subscription_id)
        .join(BookList, BookList.id == ListSubscription.list_id)
        .where(
            BookList.owner_id == user.id,
            ListSubscription.provider == "goodreads",
            ListObservation.work_id.in_(family_ids(work.id)),
            ListObservation.present.is_(True),
            ListObservation.excluded.is_(False),
        )
    )
    for snapshot in observations:
        if (
            not snapshot.get("identity_changed")
            and normalized(snapshot.get("title", "")) == normalized(work.title)
            and {normalized(a) for a in snapshot.get("authors", [])}
            == {normalized(a) for a in work.authors}
        ):
            snapshots.append(
                {
                    "identifiers": {
                        key: snapshot[key] for key in ("isbn", "isbn13") if snapshot.get(key)
                    }
                }
            )
    identifiers = sorted(
        set().union(*(catalog_identifiers(row.get("identifiers") or {}) for row in snapshots))
    )
    series = sorted(
        {
            (
                entry["name"].strip(),
                str(entry["sequence"]).strip() or None
                if type(entry.get("sequence")) in (str, int, float)
                else None,
            )
            for row in snapshots
            for entry in row.get("series") or []
            if isinstance(entry, dict)
            and isinstance(entry.get("name"), str)
            and entry["name"].strip()
        },
        key=str,
    )
    evidence = MatchEvidence(
        title=work.title,
        authors=work.authors,
        language=work.language,
        identifiers=identifiers,
        series=series,
    )
    return (work.id, evidence.model_dump_json())


@router.get("/works/{work_id}/reader-match", response_model=ReaderMatch)
async def reader_match(work_id: UUID, user: CurrentUser, db: Database, background: bool = False):
    """Read-only reader metadata for inventory books without a provider binding.

    Never creates catalog identities or claims edition ownership from a search result.
    Provider calls use the same account-scoped cache and fences as Discover.
    """
    user_id = user.id
    identity = await reader_lookup_identity(db, user, work_id)
    if not identity:
        return ReaderMatch(status="disabled")
    canonical_id, raw = identity
    account = await db.get(CatalogAccount, user_id)
    if not account or not account.enabled:
        return ReaderMatch(status="disabled")
    if account.status == FailureKind.AUTHENTICATION.value:
        raise HTTPException(409, "Reconnect your Hardcover account before browsing metadata")
    generation = account.generation
    from app.domain.catalog_network import catalog_endpoint

    key = hashlib.sha256(
        json.dumps(
            [
                "reader-match-v1",
                str(user_id),
                generation,
                str(canonical_id),
                raw,
                catalog_endpoint("hardcover"),
            ]
        ).encode()
    ).hexdigest()
    cached = await db.get(ProviderCache, key)
    if cached and cached.expires_at > datetime.now(UTC):
        return ReaderMatch.model_validate(cached.value)
    if background:
        from app.domain.catalog_refresh import schedule

        await db.rollback()
        queued = await schedule(user_id, "local", generation, "reader_match", [str(work_id), key])
        return ReaderMatch(status="pending" if queued else "disabled")
    evidence = MatchEvidence.model_validate_json(raw)
    try:

        async def call(operation, *args):
            return await provider_call(db, user_id, "hardcover", operation, *args)

        match = await lookup_hardcover(evidence, call)
        user = await current_actor(db, user_id)
        if await reader_lookup_identity(db, user, canonical_id) != identity:
            return ReaderMatch(reason="Library evidence changed during lookup. Retry the match.")
        account = await db.get(CatalogAccount, user_id, populate_existing=True)
        if not account or not account.enabled or account.generation != generation:
            return ReaderMatch(status="disabled")
        result = ReaderMatch(**match.model_dump())
        from app.domain.display_refresh import save_result

        await save_result(db, key, result.model_dump(mode="json"))
        if result.book:
            remember_match(user_id, generation, identity, result)
        return result
    except AdapterError as error:
        raise adapter_http_error(error) from error


# Verified lookups by (user, account generation, evidence). Saving a match the reader
# just saw reuses the result instead of repeating every provider call. Per process;
# a miss only means one fresh lookup.
_VERIFIED: dict[tuple, tuple[float, ReaderMatch]] = {}
_VERIFIED_SECONDS = 300


def remember_match(user_id, generation, identity, match):
    now = asyncio.get_running_loop().time()
    for key in [key for key, (at, _) in _VERIFIED.items() if now - at > _VERIFIED_SECONDS]:
        del _VERIFIED[key]
    if len(_VERIFIED) < 2000:
        _VERIFIED[(user_id, generation, identity)] = (now, match)


def recent_match(user_id, generation, identity):
    at, match = _VERIFIED.get((user_id, generation, identity), (None, None))
    if at is None or asyncio.get_running_loop().time() - at > _VERIFIED_SECONDS:
        return None
    return match


class ReaderMatchBatch(BaseModel):
    work_ids: list[UUID] = Field(min_length=1, max_length=8)


class ReaderMatchResults(BaseModel):
    results: dict[UUID, ReaderMatch]


@router.post("/reader-matches", response_model=ReaderMatchResults)
async def reader_matches(body: ReaderMatchBatch, user: CurrentUser, db: Database):
    """One request for the visible cards of a shelf page. Each book is checked on its own."""
    user_id, results = user.id, {}
    for index, work_id in enumerate(dict.fromkeys(body.work_ids)):
        try:
            results[work_id] = await reader_match(
                work_id, await current_actor(db, user_id), db, background=True
            )
        except HTTPException as error:
            if error.status_code in (401, 403):
                raise
            if error.status_code in (429, 503):
                # The provider asked us to wait. The remaining books would fail the same way.
                for rest in list(dict.fromkeys(body.work_ids))[index:]:
                    results[rest] = ReaderMatch(reason=str(error.detail))
                break
            results[work_id] = ReaderMatch(reason=str(error.detail))
    return ReaderMatchResults(results=results)


@router.post("/works/{work_id}/match-hardcover", response_model=ReaderMatch)
async def save_hardcover_match(work_id: UUID, user: Admin, db: Database):
    """Persist only a freshly verified match, with an evidence fence and audit trail."""
    user_id = user.id
    before = await reader_lookup_identity(db, user, work_id)
    if not before:
        return ReaderMatch(
            status="disabled",
            reason="Automatic matching is disabled or a previous match was rejected.",
        )
    existing = await db.scalar(
        select(WorkMetadataSource.id).where(
            WorkMetadataSource.work_id.in_(family_ids(work_id)),
            WorkMetadataSource.provider == "hardcover",
            WorkMetadataSource.accepted.is_(True),
        )
    )
    if existing:
        return ReaderMatch(
            status="disabled", reason="This book already has a saved Hardcover match."
        )
    account = await db.get(CatalogAccount, user_id)
    match = account and account.enabled and recent_match(user_id, account.generation, before)
    if not match:
        match = await reader_match(work_id, user, db)
    if not match.book:
        return match
    user = await current_actor(db, user_id, admin=True)
    work = await accessible_work(db, user, work_id, lock=True)
    if await reader_lookup_identity(db, user, work_id) != before:
        raise HTTPException(409, "Library evidence changed. Retry the match.")
    existing = await db.scalar(
        select(WorkMetadataSource.id).where(
            WorkMetadataSource.work_id.in_(family_ids(work.id)),
            WorkMetadataSource.provider == "hardcover",
        )
    )
    if existing:
        raise HTTPException(
            409, "The saved match changed during lookup. Review it before continuing."
        )
    await attach_source(db, work, match.book, verified_match=True)
    from app.domain.catalog_enrichment import schedule_recording

    await schedule_recording(db, user, work)
    db.add(
        AuditEvent(
            actor_id=user_id,
            action="metadata.source.auto-matched",
            entity_id=work.id,
            detail={
                "provider": "hardcover",
                "external_id": match.book.external_id,
                "basis": match.basis,
                "evidence": MatchEvidence.model_validate_json(before[1]).model_dump(mode="json"),
            },
        )
    )
    await db.commit()
    return match


class SourceView(BaseModel):
    id: UUID
    work_id: UUID | None = None
    revision: str | None = None
    provider: Provider
    external_id: str
    title: str
    fetched_at: datetime
    cover_url: str | None
    editions_more: bool
    series: list[SeriesData]
    book: BookData | None = None


class VersionView(BaseModel):
    id: UUID
    work_id: UUID | None = None
    abridged: bool | None = None
    medium: str
    title: str | None
    language: str | None
    narrators: list[str]
    publication_year: int | None
    identifiers: dict[str, Any]
    runtime_minutes: int | None = None
    owned: bool
    needs_review: bool


class MetadataView(BaseModel):
    fields: dict[str, Any]
    sources: list[SourceView]
    versions: list[VersionView]
    versions_total: int
    offset: int
    limit: int
    cover_choices: list[str]
    enrichment: OperationView | None = None
    enrichment_retryable: bool = False


@router.get("/works/{work_id}", response_model=MetadataView)
async def work_metadata(
    work_id: UUID,
    user: CurrentUser,
    db: Database,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=40, ge=1, le=100),
    scope: Literal["identity", "display"] = "identity",
    medium: Literal["ebook", "audio", "print", "unknown"] | None = None,
):
    work = await accessible_work(db, user, work_id)
    work_id = work.id
    members = display_family(user, work_id) if scope == "display" else family_ids(work_id)
    sources = (
        await db.scalars(
            select(WorkMetadataSource)
            .join(Work, WorkMetadataSource.work_id == Work.id)
            .where(
                visible_origin_work(user),
                WorkMetadataSource.work_id.in_(members),
                WorkMetadataSource.provider.in_(CATALOG_PROVIDERS),
                WorkMetadataSource.accepted.is_(True),
            )
            .order_by(WorkMetadataSource.provider, WorkMetadataSource.external_id)
        )
    ).all()
    source_views, covers = [], []
    for source in sources:
        try:
            book = BookData.model_validate(source.snapshot)
        except ValidationError:
            continue
        source_views.append(
            SourceView(
                id=source.id,
                work_id=source.work_id,
                revision=revision(await source_state(db, work, source))
                if user.role == "admin" and scope == "identity"
                else None,
                provider=book.provider,
                external_id=book.external_id,
                title=book.title,
                fetched_at=source.fetched_at,
                cover_url=book.cover_url,
                editions_more=book.editions_more,
                series=book.series,
                book=book,
            )
        )
        covers.extend([book.cover_url, *(edition.cover_url for edition in book.editions)])
    # Public catalog editions are visible; an inventory-only version requires a library grant.
    catalog_version = exists(
        select(ProviderObject.id)
        .join(WorkMetadataSource, ProviderObject.metadata_source_id == WorkMetadataSource.id)
        .join(Work, Work.id == WorkMetadataSource.work_id)
        .where(
            visible_origin_work(user),
            ProviderObject.work_id.in_(members),
            ProviderObject.version_id == Version.id,
            ProviderObject.kind == "edition",
            WorkMetadataSource.accepted.is_(True),
            WorkMetadataSource.provider.in_(CATALOG_PROVIDERS),
        )
    )
    from app.importing.file_editions import FILE_EDITION_PROVIDER

    accessible_asset = (
        select(LibraryAsset.id)
        .join(Library)
        .join(Integration)
        .join(AssetContains)
        .where(
            LibraryAsset.version_id == Version.id,
            AssetContains.work_id.in_(members),
            Library.accessible.is_(True),
            Integration.enabled.is_(True),
            visible_library(user),
        )
    )
    file_edition = exists(
        select(ProviderObject.id).where(
            ProviderObject.version_id == Version.id,
            ProviderObject.provider == FILE_EDITION_PROVIDER,
            ProviderObject.kind == "edition",
            ProviderObject.match_status == "matched",
            ProviderObject.work_id.in_(members),
        )
    )
    owned = exists(
        accessible_asset.where(owned_coverage(), LibraryAsset.state.in_(["present", "stale"]))
    )
    conditions = [Version.work_id.in_(members)]
    if medium is not None:
        conditions.append(Version.medium == medium)
    conditions.append(or_(catalog_version, exists(accessible_asset), file_edition))
    needs_review = exists(
        select(ProviderObject.id).where(
            ProviderObject.version_id == Version.id, ProviderObject.match_status == "needs-review"
        )
    )
    language = (await preferences(db)).language.casefold()
    preferred_language = case((func.lower(Version.language) == language, 0), else_=1)
    rows = (
        await db.execute(
            select(Version, owned, needs_review)
            .where(*conditions)
            .order_by(preferred_language, Version.medium, Version.publication_year, Version.id)
            .offset(offset)
            .limit(limit)
        )
    ).all()
    total = await db.scalar(select(func.count()).select_from(Version).where(*conditions))
    enrichment = await db.scalar(
        select(Operation)
        .where(
            Operation.kind == "metadata.enrich",
            Operation.payload["work_id"].astext == str(work_id),
            Operation.owner_id == user.id,
        )
        .order_by(Operation.created_at.desc(), Operation.id)
        .limit(1)
    )
    enrichment_view = OperationView.model_validate(enrichment) if enrichment else None
    if enrichment:
        status = await effective_status(db, enrichment)
        enrichment_view = OperationView.model_validate(enrichment)
        if status != enrichment.status:
            enrichment_view = enrichment_view.model_copy(
                update={
                    "status": status,
                    "message": "The metadata worker ended before completion; retry the lookup",
                }
            )
    return MetadataView(
        enrichment=enrichment_view,
        enrichment_retryable=bool(
            user.role == "admin"
            and enrichment
            and enrichment_view.status in TERMINAL
            and await proposal(db, work, await preferences(db))
        ),
        fields=work.metadata_fields.get("fields", {}),
        sources=source_views,
        versions=[
            VersionView(
                id=version.id,
                work_id=version.work_id,
                abridged=version.abridged,
                medium=version.medium,
                title=version.title,
                language=version.language,
                narrators=version.narrators,
                runtime_minutes=version.runtime_minutes,
                publication_year=version.publication_year,
                identifiers=version.identifiers,
                owned=available,
                needs_review=review,
            )
            for version, available, review in rows
        ],
        versions_total=total or 0,
        offset=offset,
        limit=limit,
        cover_choices=list(dict.fromkeys(value for value in covers if value)),
    )


class MatchInput(BaseModel):
    provider: Provider
    external_id: str = Field(min_length=1, max_length=200)
    confirm_match: bool = False


@router.post("/works/{work_id}/enrichment", response_model=OperationView, status_code=202)
async def retry_enrichment(work_id: UUID, user: Admin, db: Database):
    work = await accessible_work(db, user, work_id, lock=True)
    operation = await schedule_enrichment(db, user, work, retry=True)
    if not operation:
        raise HTTPException(409, "No automatic secondary lookup is needed or enabled for this book")
    await db.commit()
    return operation


@router.post("/works/{work_id}/source", response_model=WorkView)
async def match_source(work_id: UUID, body: MatchInput, user: Admin, db: Database):
    user_id = user.id
    await accessible_work(db, user, work_id)
    if not body.confirm_match:
        linked = await db.scalar(
            select(WorkMetadataSource.id).where(
                WorkMetadataSource.work_id.in_(family_ids(work_id)),
                WorkMetadataSource.provider == body.provider,
                WorkMetadataSource.external_id == body.external_id,
                WorkMetadataSource.accepted.is_(True),
            )
        )
        if not linked:
            raise HTTPException(409, "Preview the catalog result and confirm this book match")
    try:
        book, stale, _ = await provider_call(
            db, user_id, body.provider, "fetch", body.external_id, force=True
        )
        if stale:
            raise HTTPException(
                503,
                "The provider is unavailable. Existing metadata was preserved; "
                "retry the refresh later.",
            )
    except AdapterError as error:
        raise adapter_http_error(error) from error
    user = await current_actor(db, user_id, admin=True)
    work = await accessible_work(db, user, work_id, lock=True)
    await attach_source(db, work, book, explicit=body.confirm_match)
    await schedule_enrichment(db, user, work)
    db.add(
        AuditEvent(
            actor_id=user_id,
            action="metadata.source.matched" if body.confirm_match else "metadata.source.refreshed",
            entity_id=work_id,
        )
    )
    availability = (await availability_for(db, user, [work_id]))[work_id]
    await db.commit()
    return work_view(work, availability)


@router.post("/works/{work_id}/source/editions", response_model=WorkView)
async def load_editions(work_id: UUID, body: MatchInput, user: Admin, db: Database):
    user_id = user.id
    await accessible_work(db, user, work_id)
    source = await db.scalar(
        select(WorkMetadataSource).where(
            WorkMetadataSource.work_id.in_(family_ids(work_id)),
            WorkMetadataSource.provider == body.provider,
            WorkMetadataSource.external_id == body.external_id,
            WorkMetadataSource.accepted.is_(True),
        )
    )
    if not source:
        raise HTTPException(404, "Match this catalog source first")
    offset = source.snapshot.get("next_edition_offset")
    if not isinstance(offset, int) or offset <= 0:
        raise HTTPException(409, "All currently listed editions have been loaded")
    if offset > 10000:
        raise HTTPException(
            409, "This book reached the edition lookup limit. Review its catalog match."
        )
    try:
        book, stale, _ = await provider_call(
            db, user_id, body.provider, "fetch", body.external_id, offset
        )
        if stale:
            raise HTTPException(503, "The provider is unavailable. Retry loading editions later.")
    except AdapterError as error:
        raise adapter_http_error(error) from error
    user = await current_actor(db, user_id, admin=True)
    work = await accessible_work(db, user, work_id, lock=True)
    await attach_source(db, work, book)
    db.add(
        AuditEvent(
            actor_id=user_id,
            action="metadata.editions.loaded",
            entity_id=work_id,
            detail={"provider": body.provider, "offset": offset},
        )
    )
    availability = (await availability_for(db, user, [work_id]))[work_id]
    await db.commit()
    return work_view(work, availability)


class EditValues(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=600)
    authors: list[str] | None = Field(default=None, max_length=30)
    description: str | None = Field(default=None, max_length=30000)
    language: str | None = Field(default=None, max_length=20)
    publication_year: int | None = Field(default=None, ge=0, le=9999)
    cover_url: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def valid(self):
        if "title" in self.model_fields_set:
            if self.title is None:
                raise ValueError("A title cannot be cleared")
            self.title = WorkInput.title_is_not_blank(self.title)
        if "authors" in self.model_fields_set:
            if self.authors is None:
                raise ValueError("Use an empty author list to clear authors")
            self.authors = WorkInput.validate_authors(self.authors)
        return self


class MetadataEdit(BaseModel):
    values: EditValues = Field(default_factory=EditValues)
    unlock: list[MetadataField] = Field(default_factory=list, max_length=6)

    @model_validator(mode="after")
    def distinct(self):
        if set(self.values.model_fields_set) & set(self.unlock):
            raise ValueError("Do not edit and unlock the same field in one operation")
        return self


@router.patch("/works/{work_id}", response_model=WorkView)
async def edit_metadata(work_id: UUID, body: MetadataEdit, user: Admin, db: Database):
    work = await accessible_work(db, user, work_id, lock=True)
    changes = body.values.model_dump(exclude_unset=True)
    if changes.get("cover_url"):
        choices = (await work_metadata(work_id, user, db, 0, 1)).cover_choices
        if changes["cover_url"] not in choices:
            raise HTTPException(422, "Choose a cover from this book's matched catalog sources")
    fields = dict(work.metadata_fields.get("fields", {}))
    before = {name: getattr(work, name) for name in FIELDS}
    for name, value in changes.items():
        setattr(work, name, value)
        fields[name] = {
            "value": value,
            "provider": "manual",
            "locked": True,
            "reason": "Protected user edit",
            "observed_at": datetime.now(UTC).isoformat(),
        }
    for name in body.unlock:
        if name in fields:
            fields[name] = {**fields[name], "locked": False, "reason": "Provider refresh enabled"}
    work.metadata_fields = {**work.metadata_fields, "fields": fields}
    await resolve_fields(db, work, await preferences(db))
    db.add(
        AuditEvent(
            actor_id=user.id,
            action="metadata.fields.edited",
            entity_id=work_id,
            detail={
                "before": before,
                "after": {name: getattr(work, name) for name in FIELDS},
                "unlocked": body.unlock,
            },
        )
    )
    availability = (await availability_for(db, user, [work_id]))[work_id]
    await db.commit()
    return work_view(work, availability)


@router.get("/hardcover-lists", response_model=ChoicePage)
async def hardcover_lists(
    user: Member,
    db: Database,
    mode: Literal["owned", "followed", "public"] = "owned",
    cursor: int = Query(default=0, ge=0, le=2147483647),
):
    user_id = user.id
    account = await db.get(CatalogAccount, user_id)
    if not account or not account.enabled:
        raise HTTPException(409, "Connect your Hardcover account in Metadata settings first")
    generation = account.generation
    try:
        value, _, _ = await provider_call(
            db, user_id, "hardcover", "list_choices", mode, cursor, force=True
        )
    except AdapterError as error:
        raise adapter_http_error(error) from error
    # Loading lists verifies the saved token even without an explicit connection test.
    await transaction_lock(db, f"catalog-account:{user_id}")
    account = await db.get(CatalogAccount, user_id, populate_existing=True)
    if not account or not account.enabled or account.generation != generation:
        raise HTTPException(409, "Your catalog connection changed during this request. Retry it.")
    account.status, account.last_error = "connected", None
    account.last_success_at = datetime.now(UTC)
    await db.commit()
    return value
