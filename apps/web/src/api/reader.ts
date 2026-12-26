import { ApiError, getCsrf } from "./client";
import {
  localPosition,
  positionSent,
  rememberPosition,
  unsentPositions,
} from "../offline/positions";

export interface ReadingProgress {
  cfi: string | null;
  fraction: number;
  chapter: string | null;
  updated_at: string;
}

export interface ReaderBook {
  asset_id: string;
  work_id: string | null;
  title: string;
  authors: string[];
  cover_url: string | null;
  format: string;
  filename: string;
  size: number | null;
  progress: ReadingProgress | null;
}

interface ContinueReadingItem {
  asset_id: string;
  work_id: string | null;
  title: string;
  authors: string[];
  cover_url: string | null;
  format: string;
  fraction: number;
  chapter: string | null;
  updated_at: string;
  medium?: "ebook" | "audio";
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let detail = "Could not load ebook.";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new ApiError(detail, response.status);
  }
  return (await response.json()) as T;
}

export async function fetchWorkEbook(
  workId: string,
  signal?: AbortSignal,
): Promise<ReaderBook | null> {
  const response = await fetch(`/api/reader/works/${workId}/ebook`, {
    credentials: "same-origin",
    signal,
  });
  return readJson<ReaderBook | null>(response);
}

export async function fetchReaderBook(
  assetId: string,
  signal?: AbortSignal,
): Promise<ReaderBook> {
  const response = await fetch(`/api/reader/assets/${assetId}`, {
    credentials: "same-origin",
    signal,
  });
  return readJson<ReaderBook>(response);
}

export async function fetchReaderFile(
  assetId: string,
  filename: string,
  signal?: AbortSignal,
): Promise<File> {
  const timeout = new AbortController();
  const timer = window.setTimeout(() => timeout.abort(), 120_000);
  signal?.addEventListener("abort", () => timeout.abort());
  let response: Response;
  try {
    response = await fetch(`/api/reader/assets/${assetId}/file`, {
      credentials: "same-origin",
      signal: timeout.signal,
    });
  } catch (err) {
    window.clearTimeout(timer);
    if (signal?.aborted) throw err;
    throw new ApiError(
      "The library server took too long to send this ebook.",
      504,
    );
  }
  if (!response.ok) {
    let detail = "Could not load ebook file.";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      // ignore
    }
    throw new ApiError(detail, response.status);
  }
  let blob: Blob;
  try {
    blob = await response.blob();
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError("The ebook download was interrupted.", 502);
  } finally {
    window.clearTimeout(timer);
  }
  return new File([blob], filename, {
    type: blob.type || "application/octet-stream",
  });
}

export async function saveReadingProgress(
  assetId: string,
  progress: { cfi: string | null; fraction: number; chapter: string | null },
  keepalive = false,
): Promise<ReadingProgress | null> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const csrf = getCsrf();
  if (csrf) headers["X-CSRF-Token"] = csrf;
  const response = await fetch(`/api/reader/assets/${assetId}/progress`, {
    method: "PUT",
    credentials: "same-origin",
    headers,
    body: JSON.stringify(progress),
    keepalive,
  });
  if (!response.ok) return null;
  return (await response.json()) as ReadingProgress;
}

export async function fetchContinueReading(
  signal?: AbortSignal,
  medium: "any" | "ebook" | "audio" = "any",
): Promise<ContinueReadingItem[]> {
  const response = await fetch(`/api/reader/continue?medium=${medium}`, {
    credentials: "same-origin",
    signal,
  });
  return readJson<ContinueReadingItem[]>(response);
}

interface ListenChapter {
  title: string;
  start: number;
  end: number | null;
}

export interface ListenTrack {
  index: number;
  filename: string;
  format: string;
  size: number | null;
  duration: number | null;
  chapters: ListenChapter[];
  /** Set for podcast episodes, which are not files in the library. */
  src?: string;
}

export interface ListenBook {
  asset_id: string;
  work_id: string | null;
  title: string;
  authors: string[];
  cover_url: string | null;
  tracks: ListenTrack[];
  progress: ReadingProgress | null;
  podcast_id?: string;
}

type ListenProgress = {
  track: number;
  seconds: number;
  fraction: number;
  chapter: string | null;
};

const PODCAST = "podcast:";
/** Player identity for an episode, beside the audiobook asset ids. */
export const episodeAsset = (episodeId: string) => PODCAST + episodeId;
const listenPath = (assetId: string) =>
  assetId.startsWith(PODCAST)
    ? `/api/podcasts/episodes/${assetId.slice(PODCAST.length)}`
    : `/api/listen/assets/${assetId}`;

export async function fetchWorkAudio(
  workId: string,
  signal?: AbortSignal,
): Promise<ListenBook | null> {
  const response = await fetch(`/api/listen/works/${workId}/audio`, {
    credentials: "same-origin",
    signal,
  });
  return readJson<ListenBook | null>(response);
}

export async function fetchListenBook(
  assetId: string,
  signal?: AbortSignal,
): Promise<ListenBook> {
  const response = await fetch(listenPath(assetId), {
    credentials: "same-origin",
    signal,
  });
  return withLocalPosition(assetId, await readJson<ListenBook>(response));
}

/** Saved audio resumes from this device when it was the last place listened to. */
function withLocalPosition(assetId: string, book: ListenBook): ListenBook {
  const local = localPosition(assetId);
  if (!local || Date.parse(book.progress?.updated_at || "") >= Date.parse(local.at))
    return book;
  return {
    ...book,
    progress: {
      cfi: `track:${local.track}@${local.seconds}`,
      fraction: local.fraction,
      chapter: local.chapter,
      updated_at: local.at,
    },
  };
}

export async function saveListenProgress(
  assetId: string,
  progress: ListenProgress,
  keepalive = false,
): Promise<void> {
  const at = rememberPosition(assetId, progress);
  const response = await putProgress(assetId, progress, keepalive);
  if (at && response.ok) positionSent(assetId, at);
}

/** Send positions from offline listening, unless another device moved on since. */
export async function sendOfflinePositions(): Promise<void> {
  for (const [assetId, local] of unsentPositions()) {
    const { at, track, seconds, fraction, chapter } = local;
    try {
      const response = await fetch(listenPath(assetId), {
        credentials: "same-origin",
      });
      if (response.status === 404) {
        positionSent(assetId, at);
        continue;
      }
      const book = await readJson<ListenBook>(response);
      if (Date.parse(book.progress?.updated_at || "") >= Date.parse(at)) {
        positionSent(assetId, at);
        continue;
      }
      const saved = await putProgress(assetId, { track, seconds, fraction, chapter });
      if (saved.ok) positionSent(assetId, at);
    } catch {
      return; // Still offline: try again on the next connection.
    }
  }
}

async function putProgress(
  assetId: string,
  progress: ListenProgress,
  keepalive = false,
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const csrf = getCsrf();
  if (csrf) headers["X-CSRF-Token"] = csrf;
  return fetch(`${listenPath(assetId)}/progress`, {
    method: "PUT",
    credentials: "same-origin",
    headers,
    body: JSON.stringify(
      assetId.startsWith(PODCAST)
        ? { seconds: progress.seconds, fraction: progress.fraction }
        : progress,
    ),
    keepalive,
  });
}

/** Parse the stored `track:<index>@<seconds>` position. */
export function parseListenPosition(
  value: string | null | undefined,
): { track: number; seconds: number } | null {
  const match = /^track:(\d+)@([\d.]+)$/.exec(value || "");
  return match ? { track: Number(match[1]), seconds: Number(match[2]) } : null;
}
