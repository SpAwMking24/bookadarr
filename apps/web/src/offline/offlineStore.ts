import { coverImage } from "../coverImages";
import { useSyncExternalStore } from "react";
import { ApiError } from "../api/client";
import { fetchListenBook, fetchReaderBook } from "../api/reader";
import type { ListenBook, ReaderBook } from "../api/reader";
import type { Episode } from "../api/podcasts";
import { clearPositions, forgetPosition } from "./positions";

type Medium = "ebook" | "audio" | "podcast";

/** Books and episodes the user chose to keep on this device. Files live in Cache Storage. */
const OFFLINE_CACHE = "bookadarr-offline-v1";
const INDEX_KEY = "bookadarr:offline";

interface OfflineBook {
  assetId: string;
  workId: string | null;
  medium: Medium;
  title: string;
  authors: string[];
  coverUrl: string | null;
  bytes: number;
  savedAt: string;
  /** What the podcast pages need to list a saved episode without a connection. */
  episode?: Episode;
}

interface OfflineProgress {
  assetId: string;
  done: number;
  total: number;
}

let progress: Record<string, OfflineProgress> = {};
const listeners = new Set<() => void>();
let snapshot = readIndex();

function readIndex(): OfflineBook[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(INDEX_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function emit() {
  snapshot = readIndex();
  listeners.forEach((listener) => listener());
}

function writeIndex(items: OfflineBook[]) {
  localStorage.setItem(INDEX_KEY, JSON.stringify(items));
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOfflineBooks(): OfflineBook[] {
  return useSyncExternalStore(subscribe, () => snapshot);
}

let progressSnapshot = progress;
export function useOfflineProgress(): Record<string, OfflineProgress> {
  return useSyncExternalStore(subscribe, () => progressSnapshot);
}

function setProgress(value: OfflineProgress | null, assetId: string) {
  progress = { ...progress };
  if (value) progress[assetId] = value;
  else delete progress[assetId];
  progressSnapshot = progress;
  listeners.forEach((listener) => listener());
}

export function offlineSupported(): boolean {
  return typeof caches !== "undefined" && "serviceWorker" in navigator;
}

const key = (path: string) => path;

async function putJson(cache: Cache, path: string, value: unknown) {
  await cache.put(
    key(path),
    new Response(JSON.stringify(value), {
      headers: { "Content-Type": "application/json" },
    }),
  );
}

async function putStream(
  cache: Cache,
  path: string,
  onBytes: (count: number) => void,
  signal?: AbortSignal,
  onSize?: (size: number) => void,
): Promise<number> {
  const response = await fetch(path, {
    credentials: "same-origin",
    signal,
    headers: path.startsWith("/api/podcasts/episodes/")
      ? { "X-Bookadarr-Save": "offline" }
      : undefined,
  });
  if (!response.ok || !response.body)
    throw new ApiError(
      "Could not download this file for offline use.",
      response.status,
    );
  const [forCache, forCount] = response.body.tee();
  const headers = new Headers();
  headers.set(
    "Content-Type",
    response.headers.get("Content-Type") || "application/octet-stream",
  );
  const length = response.headers.get("Content-Length");
  if (length) headers.set("Content-Length", length);
  if (length) onSize?.(Number(length));
  const counting = (async () => {
    const reader = forCount.getReader();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return total;
      total += value.byteLength;
      onBytes(value.byteLength);
    }
  })();
  await cache.put(key(path), new Response(forCache, { status: 200, headers }));
  return counting;
}

/** Every address the app may request for a cover, so it renders offline. */
function coverAddresses(url: string): string[] {
  if (url.startsWith("https://")) {
    return [coverImage(url, 320), coverImage(url, 640), coverImage(url, 1200)];
  }
  return url.startsWith("/") ? [url] : [];
}

async function putCover(cache: Cache, url: string | null) {
  if (!url) return;
  for (const address of coverAddresses(url)) {
    try {
      if (await cache.match(key(address))) continue;
      const response = await fetch(address, { credentials: "same-origin" });
      if (response.ok) await cache.put(key(address), response);
    } catch {
      // The cover is optional.
    }
  }
}

/** Fetch covers for books saved before covers were cached in every size. */
export async function refreshOfflineCovers(): Promise<void> {
  if (!offlineSupported() || !navigator.onLine) return;
  const cache = await caches.open(OFFLINE_CACHE);
  for (const item of readIndex()) await putCover(cache, item.coverUrl);
}

/** Preload the reader and player code so they still open without a connection. */
async function warmCode(medium: Medium) {
  try {
    if (medium === "ebook") await import("../pages/EbookReader");
    if (medium === "podcast") {
      await import("../pages/Podcasts");
      await import("../pages/PodcastDetail");
    } else await import("../pages/MyLibrary");
  } catch {
    // Code is also pre-cached by the service worker.
  }
}

export async function saveOffline(
  medium: Medium,
  assetId: string,
  workId?: string | null,
  signal?: AbortSignal,
  episode?: Episode,
): Promise<void> {
  if (!offlineSupported())
    throw new Error("This browser cannot save books offline.");
  const cache = await caches.open(OFFLINE_CACHE);
  if (navigator.storage?.persist) void navigator.storage.persist();
  // The service worker keeps the latest session so saved books open without a connection.
  await fetch("/api/auth/me", { credentials: "same-origin" }).catch(
    () => undefined,
  );
  let title = "";
  let authors: string[] = [];
  let cover: string | null = null;
  let total = 0;
  let bytes = 0;
  setProgress({ assetId, done: 0, total: 0 }, assetId);
  try {
    if (medium === "ebook") {
      const book: ReaderBook = await fetchReaderBook(assetId, signal);
      ({ title, authors } = book);
      cover = book.cover_url;
      total = book.size || 0;
      await putJson(cache, `/api/reader/assets/${assetId}`, book);
      if (book.work_id)
        await putJson(cache, `/api/reader/works/${book.work_id}/ebook`, book);
      await putCover(cache, cover);
      bytes = await putStream(
        cache,
        `/api/reader/assets/${assetId}/file`,
        (n) => {
          const current = progress[assetId];
          setProgress(
            { assetId, done: (current?.done || 0) + n, total },
            assetId,
          );
        },
        signal,
      );
    } else if (medium === "podcast") {
      const path = episodePath(assetId);
      const book: ListenBook = await fetchListenBook(assetId, signal);
      ({ title, authors } = book);
      cover = book.cover_url && `${path}/artwork`;
      await putCover(cache, cover);
      if (cover && !(await cache.match(cover))) cover = null;
      bytes = await putStream(
        cache,
        `${path}/audio`,
        (n) => {
          const current = progress[assetId];
          setProgress(
            { assetId, done: (current?.done || 0) + n, total },
            assetId,
          );
        },
        signal,
        (size) => (total = size),
      );
      if (!bytes) throw new Error("The podcast's server sent an empty file.");
      await putJson(cache, path, { ...book, cover_url: cover });
    } else {
      const book: ListenBook = await fetchListenBook(assetId, signal);
      ({ title, authors } = book);
      cover = book.cover_url;
      total = book.tracks.reduce((sum, track) => sum + (track.size || 0), 0);
      await putJson(cache, `/api/listen/assets/${assetId}`, book);
      if (book.work_id)
        await putJson(cache, `/api/listen/works/${book.work_id}/audio`, book);
      await putCover(cache, cover);
      for (const track of book.tracks) {
        bytes += await putStream(
          cache,
          `/api/listen/assets/${assetId}/tracks/${track.index}`,
          (n) => {
            const current = progress[assetId];
            setProgress(
              { assetId, done: (current?.done || 0) + n, total },
              assetId,
            );
          },
          signal,
        );
      }
    }
    void warmCode(medium);
    const entry: OfflineBook = {
      assetId,
      workId: workId ?? null,
      medium,
      title,
      authors,
      coverUrl: cover,
      bytes,
      savedAt: new Date().toISOString(),
      ...(episode && { episode: { ...episode, artwork_url: cover } }),
    };
    writeIndex([
      entry,
      ...readIndex().filter((item) => item.assetId !== assetId),
    ]);
  } catch (error) {
    await removeFiles(medium, assetId, cache).catch(() => undefined);
    throw error;
  } finally {
    setProgress(null, assetId);
  }
}

const episodePath = (assetId: string) =>
  `/api/podcasts/episodes/${assetId.slice("podcast:".length)}`;

async function removeFiles(medium: Medium, assetId: string, cache?: Cache) {
  const store = cache || (await caches.open(OFFLINE_CACHE));
  const prefix =
    medium === "podcast"
      ? episodePath(assetId)
      : medium === "ebook"
        ? `/api/reader/assets/${assetId}`
        : `/api/listen/assets/${assetId}`;
  for (const request of await store.keys()) {
    const path = new URL(request.url).pathname;
    if (path === prefix || path.startsWith(`${prefix}/`))
      await store.delete(request);
  }
}

export async function removeOffline(assetId: string): Promise<void> {
  const item = readIndex().find((entry) => entry.assetId === assetId);
  if (item) {
    await removeFiles(item.medium, assetId);
    const store = await caches.open(OFFLINE_CACHE);
    if (item.workId)
      await store.delete(
        item.medium === "ebook"
          ? `/api/reader/works/${item.workId}/ebook`
          : `/api/listen/works/${item.workId}/audio`,
      );
    if (item.coverUrl)
      for (const address of coverAddresses(item.coverUrl))
        await store.delete(address);
  }
  writeIndex(readIndex().filter((entry) => entry.assetId !== assetId));
  forgetPosition(assetId);
}

/** Forget everything on this device, used when signing out. */
export async function clearOffline(): Promise<void> {
  try {
    localStorage.removeItem(INDEX_KEY);
    clearPositions();
    if (typeof caches !== "undefined") await caches.delete(OFFLINE_CACHE);
  } catch {
    // Nothing to clear.
  }
  emit();
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}
