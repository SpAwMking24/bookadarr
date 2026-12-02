import { useState } from "react";
import { Check, CloudDownload, Loader2 } from "lucide-react";
import {
  formatBytes,
  offlineSupported,
  removeOffline,
  saveOffline,
  useOfflineBooks,
  useOfflineProgress,
} from "../offline/offlineStore";

/** Pill button that keeps one ebook or audiobook on this device for offline use. */
export default function SaveOffline({
  medium,
  assetId,
  workId,
}: {
  medium: "ebook" | "audio";
  assetId: string;
  workId?: string | null;
}) {
  const saved = useOfflineBooks().find((item) => item.assetId === assetId);
  const active = useOfflineProgress()[assetId];
  const [error, setError] = useState("");
  if (!offlineSupported()) return null;
  const label = medium === "ebook" ? "ebook" : "audiobook";
  const percent =
    active && active.total > 0
      ? Math.min(99, Math.round((active.done / active.total) * 100))
      : null;
  return (
    <>
      <button
        type="button"
        className="nn-pill-btn"
        disabled={!!active}
        aria-label={
          saved ? `Remove offline ${label}` : `Save ${label} offline`
        }
        title={saved ? `Saved on this device (${formatBytes(saved.bytes)}). Tap to remove.` : undefined}
        onClick={() => {
          setError("");
          if (saved) void removeOffline(assetId);
          else
            void saveOffline(medium, assetId, workId).catch((err: unknown) =>
              setError(err instanceof Error ? err.message : "Could not save offline."),
            );
        }}
      >
        {active ? (
          <Loader2 size={16} className="spin" aria-hidden="true" />
        ) : saved ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <CloudDownload size={16} aria-hidden="true" />
        )}
        {active
          ? percent === null
            ? "Saving…"
            : `Saving ${percent}%`
          : saved
            ? `Offline ${medium === "ebook" ? "ebook" : "audio"}`
            : medium === "ebook"
              ? "Save ebook offline"
              : "Save audio offline"}
      </button>
      {error && (
        <span role="alert" className="muted">
          {error}
        </span>
      )}
    </>
  );
}
