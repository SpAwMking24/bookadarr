"""Shared PostgreSQL snapshots for public magazine listings, never personal shelves."""

import hashlib
from datetime import timedelta

import httpx
from fastapi import HTTPException

from app.adapters.contracts import AdapterError, FailureKind
from app.domain.cache_entries import read_through


async def snapshot(name, fetch):
    key = hashlib.sha256(f"magazine:v1:{name}".encode()).hexdigest()

    async def load():
        try:
            rows = await fetch()
        except (
            AdapterError,
            httpx.HTTPError,
            HTTPException,
            ValueError,
            KeyError,
            TypeError,
            AttributeError,
        ) as error:
            raise AdapterError(FailureKind.UNAVAILABLE, "Magazine catalogue unavailable") from error
        if not rows:
            raise AdapterError(FailureKind.UNAVAILABLE, "Empty magazine catalogue")
        return {"rows": rows}

    try:
        value, _ = await read_through(key, load, fresh_for=timedelta(hours=6))
        return value["rows"]
    except AdapterError:
        return []
