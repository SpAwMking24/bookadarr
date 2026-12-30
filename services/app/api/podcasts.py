"""Find, follow and play podcasts."""

import asyncio
import logging
import os
import shutil
from collections import Counter
from datetime import UTC, datetime, timedelta
from tempfile import NamedTemporaryFile
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert

from app.api.dependencies import CurrentUser, Database
from app.db.models import Podcast, PodcastEpisode, PodcastFollow, PodcastProgress
from app.domain import media_folders
from app.domain import podcast_charts as charts
from app.domain import podcasts as feeds


def require_podcasts(user: CurrentUser):
    if not user.can_use_podcasts:
        raise HTTPException(403, "Podcast access is not enabled for this account")


router = APIRouter(
    prefix="/podcasts",
    tags=["podcasts"],
    include_in_schema=False,
    dependencies=[Depends(require_podcasts)],
)
PAGE = 40
DONE = 0.98
TYPES = {
    "m4a": "audio/mp4",
    "aac": "audio/aac",
    "ogg": "audio/ogg",
    "opus": "audio/ogg",
}


class AddInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    feed_url: str = Field(min_length=4, max_length=2000)


class ProgressInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    seconds: float = Field(ge=0, le=1_000_000)
    fraction: float = Field(ge=0, le=1)


def _show(podcast: Podcast) -> dict:
    return {
        "id": podcast.id,
        "title": podcast.title,
        "author": podcast.author,
        "artwork_url": podcast.artwork_url,
    }


def _episode(episode, podcast, progress) -> dict:
    return {
        "id": episode.id,
        "title": episode.title,
        "description": episode.description,
        "artwork_url": episode.artwork_url or podcast.artwork_url,
        "duration": episode.duration,
        "published_at": episode.published_at,
        "podcast_id": podcast.id,
        "podcast_title": podcast.title,
        "seconds": progress.seconds if progress else 0,
        "fraction": progress.fraction if progress else 0,
    }


def _episodes(user):
    return (
        select(PodcastEpisode, Podcast, PodcastProgress)
        .join(Podcast, Podcast.id == PodcastEpisode.podcast_id)
        .outerjoin(
            PodcastProgress,
            and_(
                PodcastProgress.episode_id == PodcastEpisode.id,
                PodcastProgress.user_id == user.id,
            ),
        )
    )


@router.get("")
async def overview(user: CurrentUser, db: Database):
    newest = (
        select(PodcastEpisode.podcast_id, func.max(PodcastEpisode.published_at).label("latest"))
        .group_by(PodcastEpisode.podcast_id)
        .subquery()
    )
    following = await db.scalars(
        select(Podcast)
        .join(PodcastFollow, PodcastFollow.podcast_id == Podcast.id)
        .outerjoin(newest, newest.c.podcast_id == Podcast.id)
        .where(PodcastFollow.user_id == user.id)
        .order_by(newest.c.latest.desc().nulls_last(), Podcast.title)
    )
    started = await db.execute(
        _episodes(user)
        .where(PodcastProgress.seconds > 5, PodcastProgress.fraction < DONE)
        .order_by(PodcastProgress.updated_at.desc())
        .limit(6)
    )
    # Following a show does not turn its whole back catalogue into new episodes.
    fresh = await db.execute(
        _episodes(user)
        .join(PodcastFollow, PodcastFollow.podcast_id == Podcast.id)
        .where(
            PodcastFollow.user_id == user.id,
            PodcastEpisode.published_at > PodcastFollow.followed_at - timedelta(days=14),
            PodcastEpisode.published_at <= func.now(),
            or_(
                PodcastProgress.episode_id.is_(None),
                and_(PodcastProgress.seconds <= 5, PodcastProgress.fraction < DONE),
            ),
        )
        .order_by(PodcastEpisode.published_at.desc())
        .limit(30)
    )
    return {
        "following": [_show(row) for row in following],
        "started": [_episode(*row) for row in started],
        "fresh": [_episode(*row) for row in fresh],
    }


@router.get("/search")
async def search(user: CurrentUser, q: str = Query(min_length=1, max_length=200)):
    """Apple's public podcast directory. No key is needed."""
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.get(
                "https://itunes.apple.com/search",
                params={"term": q.strip(), "media": "podcast", "country": "GB", "limit": 24},
            )
        response.raise_for_status()
        rows = response.json().get("results", [])
    except (httpx.HTTPError, ValueError, AttributeError):
        raise HTTPException(503, "Podcast search is not answering. Try again") from None
    return [charts.shown(row) for row in rows if isinstance(row, dict) and row.get("feedUrl")]


@router.get("/discover")
async def discover(user: CurrentUser, db: Database, category: str = Query("", max_length=100)):
    """Popular podcasts, with picks from the categories this listener follows most."""
    if category and category not in charts.CATEGORIES:
        raise HTTPException(422, "Choose one of the listed categories")
    followed = (
        await db.execute(
            select(Podcast.feed_url, Podcast.title, Podcast.category)
            .join(PodcastFollow, PodcastFollow.podcast_id == Podcast.id)
            .where(PodcastFollow.user_id == user.id)
        )
    ).all()
    await db.close()
    known = {row.feed_url for row in followed} | {row.title.casefold() for row in followed}

    def new(rows):
        return [
            row
            for row in rows
            if row["feed_url"] not in known and row["title"].casefold() not in known
        ]

    async def suggested(name):
        try:
            return {"category": name, "items": new(await charts.chart(name))[:20]}
        except charts.ChartError:
            return {"category": name, "items": []}

    try:
        popular = await charts.chart(category)
    except charts.ChartError:
        raise HTTPException(503, "Podcast charts are not answering. Try again") from None
    liked = Counter(row.category for row in followed if row.category in charts.CATEGORIES)
    picks = [] if category else [await suggested(name) for name, _ in liked.most_common(2)]
    return {
        "categories": list(charts.CATEGORIES),
        "suggested": [pick for pick in picks if pick["items"]],
        "popular": new(popular),
    }


@router.post("")
async def add(data: AddInput, user: CurrentUser, db: Database):
    try:
        found = await feeds.add_podcast(db, data.feed_url)
    except feeds.FeedError as error:
        raise HTTPException(422, str(error)) from None
    await db.commit()
    return {"id": found}


async def _load_episode(db, user, episode_id):
    row = (await db.execute(_episodes(user).where(PodcastEpisode.id == episode_id))).first()
    if not row:
        raise HTTPException(404, "This episode is no longer available")
    return row


@router.get("/episodes/{episode_id}")
async def episode(episode_id: UUID, user: CurrentUser, db: Database):
    """The same shape the audiobook player uses, with a single track."""
    found, podcast, progress = await _load_episode(db, user, episode_id)
    return {
        "asset_id": f"podcast:{found.id}",
        "work_id": None,
        "podcast_id": podcast.id,
        "title": found.title,
        "authors": [podcast.title],
        "cover_url": found.artwork_url or podcast.artwork_url,
        "tracks": [
            {
                "index": 0,
                "filename": found.title,
                "format": found.audio_format,
                "size": None,
                "duration": found.duration,
                "chapters": [],
                "src": f"/api/podcasts/episodes/{found.id}/audio",
            }
        ],
        "progress": {
            "cfi": f"track:0@{progress.seconds:.1f}",
            "fraction": progress.fraction,
            "chapter": None,
            "updated_at": progress.updated_at,
        }
        if progress
        else None,
    }


async def keep_episode(chunks, path, expected):
    """Keep only complete, explicitly saved episodes. Device saves survive disk errors."""
    temp = None
    try:
        try:
            if shutil.disk_usage(path.parent).free > expected + 256 * 1024**2:
                temp = NamedTemporaryFile(dir=path.parent)
        except OSError:
            logging.warning("Podcast folder unavailable; saving on device only")
        size = 0
        async for part in chunks:
            size += len(part)
            if temp and size <= expected:
                try:
                    await asyncio.to_thread(temp.write, part)
                except OSError:
                    temp.close()
                    temp = None
                    logging.warning("Podcast folder write failed; saving on device only")
            yield part
        if temp and size == expected:
            try:
                temp.flush()
                os.link(temp.name, path)
            except FileExistsError:
                pass
            except OSError:
                logging.warning("Cannot publish saved podcast episode")
    finally:
        if temp:
            temp.close()


@router.get("/episodes/{episode_id}/audio")
async def audio(episode_id: UUID, request: Request, user: CurrentUser, db: Database):
    found, _, _ = await _load_episode(db, user, episode_id)
    url, fallback = found.audio_url, TYPES.get(found.audio_format, "audio/mpeg")
    key = (user.id, episode_id)
    extension = found.audio_format if found.audio_format in TYPES else "mp3"
    folder = media_folders.root("podcast")
    path = folder / f"{episode_id}.{extension}" if folder else None
    # Listening can take hours, so do not hold a database connection for it.
    await db.close()
    if path and not path.is_symlink() and path.is_file() and path.stat().st_size:
        return FileResponse(
            path, media_type=fallback, headers={"Cache-Control": "private, no-store"}
        )
    try:
        response, chunks = await feeds.open_audio(key, url, request.headers.get("range"))
    except feeds.FeedError as error:
        raise HTTPException(502, str(error)) from None
    kind = response.headers.get("content-type", "").split(";")[0].strip().lower()
    headers = {
        name: response.headers[name]
        for name in ("content-length", "content-range", "accept-ranges")
        if name in response.headers
    }
    length = headers.get("content-length", "")
    if (
        path
        and request.headers.get("x-bookadarr-save") == "offline"
        and response.status_code == 200
        and "range" not in request.headers
        and length.isdecimal()
        and 0 < int(length) <= 1024**3
    ):
        chunks = keep_episode(chunks, path, int(length))
    return StreamingResponse(
        chunks,
        status_code=response.status_code,
        media_type=kind if kind.startswith("audio/") else fallback,
        headers={**headers, "Cache-Control": "private, no-store"},
    )


@router.get("/episodes/{episode_id}/artwork")
async def artwork(episode_id: UUID, user: CurrentUser, db: Database):
    found, podcast, _ = await _load_episode(db, user, episode_id)
    urls = [url for url in (found.artwork_url, podcast.artwork_url) if url]
    await db.close()
    for url in dict.fromkeys(urls):
        try:
            picture = await feeds.fetch_artwork(url)
        except feeds.FeedError:
            continue
        return Response(
            picture, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"}
        )
    raise HTTPException(404, "This episode has no picture")


@router.put("/episodes/{episode_id}/progress", status_code=204)
async def save_progress(episode_id: UUID, data: ProgressInput, user: CurrentUser, db: Database):
    await _load_episode(db, user, episode_id)
    values = {
        "seconds": data.seconds,
        "fraction": data.fraction,
        "updated_at": datetime.now(UTC),
    }
    await db.execute(
        insert(PodcastProgress)
        .values(user_id=user.id, episode_id=episode_id, **values)
        .on_conflict_do_update(index_elements=["user_id", "episode_id"], set_=values)
    )
    await db.commit()


@router.get("/{podcast_id}")
async def detail(
    podcast_id: UUID, user: CurrentUser, db: Database, page: int = Query(default=1, ge=1, le=100)
):
    podcast = await db.get(Podcast, podcast_id)
    if not podcast:
        raise HTTPException(404, "This podcast is no longer available")
    rows = (
        await db.execute(
            _episodes(user)
            .where(PodcastEpisode.podcast_id == podcast_id)
            .order_by(PodcastEpisode.published_at.desc().nulls_last(), PodcastEpisode.id)
            .offset((page - 1) * PAGE)
            .limit(PAGE + 1)
        )
    ).all()
    return {
        **_show(podcast),
        "description": podcast.description,
        "error": podcast.error,
        "following": bool(await db.get(PodcastFollow, (user.id, podcast_id))),
        "episodes": [_episode(*row) for row in rows[:PAGE]],
        "more": len(rows) > PAGE,
    }


@router.put("/{podcast_id}/follow", status_code=204)
async def follow(podcast_id: UUID, user: CurrentUser, db: Database):
    if not await db.get(Podcast, podcast_id):
        raise HTTPException(404, "This podcast is no longer available")
    await db.execute(
        insert(PodcastFollow)
        .values(user_id=user.id, podcast_id=podcast_id)
        .on_conflict_do_nothing()
    )
    await db.commit()


@router.delete("/{podcast_id}/follow", status_code=204)
async def unfollow(podcast_id: UUID, user: CurrentUser, db: Database):
    await db.execute(
        delete(PodcastFollow).where(
            PodcastFollow.user_id == user.id, PodcastFollow.podcast_id == podcast_id
        )
    )
    await db.commit()
