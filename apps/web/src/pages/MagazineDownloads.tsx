import { useState } from "react";
import { coverIssue } from "../components/MagazineAccess";
import Cover from "../components/MagazineCover";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Newspaper, X } from "lucide-react";
import { plainRequest } from "../api/readingApps";
import BookDialog from "../components/BookDialog";
import DownloadAttention from "./DownloadAttention";
import { downloadSettingsAction } from "./downloadSettingsAction";
import { ContextLink } from "../components/NavigationContinuity";
import RetryCountdown from "../components/RetryCountdown";
import { magazineText } from "../magazineText";
import { issueGroup } from "../hooks/useDownloadQueue";

export type MagazineDownload = {
  cover?: string | null;
  genre?: string | null;
  publication: string;
  title: string;
  state: "queued" | "downloading" | "failed";
  progress: number | null;
  message: string | null;
  retry_at?: string | null;
  retry_reason?: string | null;
  date: string;
};

/** The same words ebook rows use. */
export function magazineStatus(item: MagazineDownload) {
  if (item.state === "downloading") {
    return item.progress === null
      ? "Downloading"
      : `${Math.round(item.progress * 100)}%`;
  }
  return issueGroup(item) === "review" ? "Needs attention" : "Queued";
}

type Edition = { label: string; cover: string };

function IssueAttention({ item }: { item: MagazineDownload }) {
  const action = downloadSettingsAction(item.message || "") ?? {
    next: "Check that the magazine source is connected and available.",
    settings: "/settings#sources",
    label: "Download sources",
  };
  return (
    <DownloadAttention
      title={`${item.publication} · ${item.title || "Latest issue"}`}
      reason={magazineText(
        item.message || "The issue could not be downloaded.",
      )}
      next={action.next}
    >
      {() => (
        <ContextLink className="control-action primary" to={action.settings}>
          {action.label}
        </ContextLink>
      )}
    </DownloadAttention>
  );
}
type Publication = Edition & { name: string; id: string };

function IssueArt({ item }: { item: MagazineDownload }) {
  const genre = item.genre;
  const directory = useQuery({
    queryKey: ["magazines", "discovery", genre],
    queryFn: () =>
      plainRequest<Publication[]>(
        "/magazines/discovery/" + encodeURIComponent(genre!),
      ),
    enabled: !item.cover && !!genre && genre !== "Other",
    staleTime: 21600000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const listing = Array.isArray(directory.data)
    ? directory.data.find(
        (x) => x.name.toLowerCase() === item.publication.toLowerCase(),
      )
    : undefined;
  const matches = (edition: Edition) =>
    !item.title ||
    edition.label === item.title ||
    coverIssue(edition.label || "") === item.title;
  const current = listing && matches(listing) ? listing.cover : undefined;
  const history = useQuery({
    queryKey: ["magazines", "history", genre, listing?.id],
    queryFn: () =>
      plainRequest<Edition[]>(
        "/magazines/discovery/" +
          encodeURIComponent(genre!) +
          "/" +
          listing!.id,
      ),
    enabled: !item.cover && !current && !!listing?.id && !!item.title,
    staleTime: 21600000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const cover =
    item.cover ||
    current ||
    (Array.isArray(history.data)
      ? history.data.find(matches)?.cover
      : undefined);
  return (
    <div className="request-cover issue-art" aria-hidden="true">
      <Cover
        name={item.publication}
        localOnly={directory.isLoading || history.isLoading}
        issue={{ title: item.title, cover }}
      />
    </div>
  );
}

/** Magazine issues, as rows of the same table as the books. */
export default function MagazineRows({
  items,
  shown,
  date,
}: {
  items: MagazineDownload[];
  shown: Set<MagazineDownload>;
  date: (value: string) => string;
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
          hidden={!shown.has(item)}
          className="request-ledger-row"
          data-state={
            item.state === "downloading" ? "Downloading" : magazineStatus(item)
          }
          key={`${item.publication}/${item.title}`}
        >
          <td>
            <div className="request-book-cell">
              <IssueArt item={item} />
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
              <span className="issue-transfer">
                {item.state === "downloading" && item.progress !== null && (
                  <progress
                    max={1}
                    value={item.progress}
                    aria-label={`${item.publication} download progress`}
                  />
                )}
                {issueGroup(item) === "review" ? (
                  <IssueAttention item={item} />
                ) : (
                  <span
                    className="muted"
                    title={magazineText(item.message ?? "") || undefined}
                  >
                    <span>
                      {item.state === "downloading" && item.progress !== null
                        ? "Downloading · "
                        : ""}
                      {magazineStatus(item)}
                    </span>
                    {item.state !== "downloading" && item.retry_at && (
                      <RetryCountdown
                        at={item.retry_at}
                        reason={item.retry_reason}
                      />
                    )}
                  </span>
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
