import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Newspaper, X } from "lucide-react";
import { plainRequest } from "../api/readingApps";
import BookDialog from "../components/BookDialog";
import RetryCountdown from "../components/RetryCountdown";
import { magazineText } from "../magazineText";
import type { RequestFilter } from "./requestFilters";

export type MagazineDownload = {
  publication: string;
  title: string;
  state: "queued" | "downloading" | "failed";
  progress: number | null;
  message: string | null;
  retry_at?: string | null;
  retry_reason?: string | null;
  date: string;
};

const shown: Partial<Record<RequestFilter, MagazineDownload["state"][]>> = {
  open: ["downloading", "queued", "failed"],
  downloading: ["downloading", "queued", "failed"],
  attention: ["failed"],
};

/** The same words ebook rows use. */
export function magazineStatus(item: MagazineDownload) {
  if (item.state === "downloading") {
    return item.progress === null
      ? "Downloading"
      : `${Math.round(item.progress * 100)}%`;
  }
  const message = item.message ?? "";
  if (item.state === "queued" || /busy|paused|already running/i.test(message))
    return "Queued";
  if (/no longer available|did not respond|match|found/i.test(message))
    return "Waiting for source";
  return "Download not started";
}

export function useMagazineDownloads(
  enabled: boolean,
  filter: RequestFilter,
  q: string,
) {
  const downloads = useQuery({
    queryKey: ["magazines", "downloads"],
    queryFn: () => plainRequest<MagazineDownload[]>("/magazines/downloads"),
    refetchInterval: 10000,
    enabled,
  });
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = enabled && Array.isArray(downloads.data) ? downloads.data : [];
  return all.filter((item) => {
    const text = `${item.publication} ${item.title}`.toLowerCase();
    return (
      !!shown[filter]?.includes(item.state) &&
      words.every((word) => text.includes(word))
    );
  });
}

/** Magazine issues, as rows of the same table as the books. */
export default function MagazineRows({
  items,
  date,
  cover,
}: {
  items: MagazineDownload[];
  date: (value: string) => string;
  cover: (title: string, url: string | null) => ReactNode;
}) {
  const cache = useQueryClient();
  const [asked, setAsked] = useState<MagazineDownload | null>(null);
  const cancel = useMutation({
    mutationFn: (item: MagazineDownload) =>
      plainRequest(
        "/magazines/downloads?" +
          new URLSearchParams({
            publication: item.publication,
            title: item.title,
          }),
        { method: "DELETE" },
      ),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["magazines"] }),
  });
  return (
    <tbody aria-label="Magazine downloads">
      {items.map((item) => (
        <tr
          className="request-ledger-row"
          key={`${item.publication}/${item.title}`}
        >
          <td>
            <div className="request-book-cell">
              {cover(
                item.publication,
                /^(\d{4}-\d\d(-\d\d)?|Issue \d+)$/.test(item.title)
                  ? "/api/magazines/search/cover?" +
                      new URLSearchParams({
                        publication: item.publication,
                        issue: item.title,
                      })
                  : null,
              )}
              <div className="request-row-identity">
                <h2>{item.publication}</h2>
                <p className="request-row-meta">
                  {item.title || "Latest issue"}
                </p>
              </div>
            </div>
          </td>
          <td>
            <span className="request-medium">
              <Newspaper size={14} aria-hidden />
              Magazine
            </span>
          </td>
          <td className="request-added">{date(item.date)}</td>
          <td>
            <div className="request-state-line">
              {item.state === "downloading" && item.progress !== null && (
                <progress
                  max={1}
                  value={item.progress}
                  aria-label={`${item.publication} download progress`}
                />
              )}
              <span
                className="muted"
                title={magazineText(item.message ?? "") || undefined}
              >
                <span>{magazineStatus(item)}</span>
                {item.state !== "downloading" && item.retry_at && (
                  <RetryCountdown
                    at={item.retry_at}
                    reason={item.retry_reason}
                  />
                )}
              </span>
              <button
                type="button"
                className="request-cancel"
                aria-label="Cancel request"
                title="Cancel request"
                data-danger
                disabled={cancel.isPending}
                onClick={() => setAsked(item)}
              >
                <X size={12} aria-hidden />
              </button>
            </div>
          </td>
        </tr>
      ))}
      {asked && (
        <tr>
          <td colSpan={4} className="request-dialog-cell">
            <BookDialog
              className="confirmation-dialog"
              title="Cancel request"
              close={() => setAsked(null)}
            >
              <p className="confirmation-title">
                {asked.publication} · {asked.title || "Latest issue"}
              </p>
              <p className="muted">
                Stop requesting this issue? This won’t remove magazines from
                your library.
              </p>
              <div className="actions">
                <button onClick={() => setAsked(null)}>Keep request</button>
                <button
                  data-danger
                  onClick={() => {
                    cancel.mutate(asked);
                    setAsked(null);
                  }}
                >
                  Cancel request
                </button>
              </div>
            </BookDialog>
          </td>
        </tr>
      )}
    </tbody>
  );
}
