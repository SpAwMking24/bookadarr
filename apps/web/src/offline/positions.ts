import { useSyncExternalStore } from "react";

/** Listening positions for saved audio, kept here until the server has them. */
export interface LocalPosition {
  track: number;
  seconds: number;
  fraction: number;
  chapter: string | null;
  at: string;
  sent: boolean;
}

const KEY = "bookadarr:offline-positions";
const INDEX_KEY = "bookadarr:offline";
const listeners = new Set<() => void>();
let snapshot = read();

function read(): Record<string, LocalPosition> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function write(value: Record<string, LocalPosition>) {
  try {
    if (Object.keys(value).length)
      localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
  } catch {
    // Playback must carry on when storage is full.
  }
  snapshot = value;
  listeners.forEach((listener) => listener());
}

function isSaved(assetId: string) {
  try {
    const items = JSON.parse(localStorage.getItem(INDEX_KEY) || "[]");
    return items.some((item: { assetId: string }) => item.assetId === assetId);
  } catch {
    return false;
  }
}

export function rememberPosition(
  assetId: string,
  position: Omit<LocalPosition, "at" | "sent">,
): string | null {
  if (!isSaved(assetId)) return null;
  const at = new Date().toISOString();
  write({ ...read(), [assetId]: { ...position, at, sent: false } });
  return at;
}

/** Mark one position as stored on the server, unless a newer one replaced it. */
export function positionSent(assetId: string, at: string) {
  const all = read();
  if (all[assetId]?.at !== at) return;
  if (isSaved(assetId)) all[assetId] = { ...all[assetId], sent: true };
  else delete all[assetId];
  write(all);
}

export function forgetPosition(assetId: string) {
  const all = read();
  if (!all[assetId]?.sent) return;
  delete all[assetId];
  write(all);
}

export const localPosition = (assetId: string): LocalPosition | undefined =>
  read()[assetId];

export const unsentPositions = () =>
  Object.entries(read()).filter(([, value]) => !value.sent);

export const clearPositions = () => write({});

export function useLocalPositions() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
  );
}
