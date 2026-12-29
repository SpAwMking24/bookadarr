import { useQuery } from "@tanstack/react-query";
import { Newspaper } from "lucide-react";
import { plainRequest } from "../api/readingApps";
import Cover from "../components/MagazineCover";
import { magazineText } from "../magazineText";
import "../magazines.css";
import type { RequestFilter } from "./requestFilters";

type Item = {
  publication: string;
  title: string;
  state: "queued" | "downloading" | "failed";
  progress: number | null;
  message: string | null;
};

const shown: Partial<Record<RequestFilter, Item["state"][]>> = {
  open: ["downloading", "queued", "failed"],
  downloading: ["downloading", "queued", "failed"],
  attention: ["failed"],
};

/** The same words ebook rows use. */
function status(item: Item) {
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

/** Magazine issues, listed in Downloads beside the books. */
export default function MagazineDownloads({
  filter,
  q,
}: {
  filter: RequestFilter;
  q: string;
}) {
  const downloads = useQuery({
    queryKey: ["magazines", "downloads"],
    queryFn: () => plainRequest<Item[]>("/magazines/downloads"),
    refetchInterval: 10000,
  });
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const items = (downloads.data ?? []).filter((item) => {
    const text = `${item.publication} ${item.title}`.toLowerCase();
    return (
      !!shown[filter]?.includes(item.state) &&
      words.every((word) => text.includes(word))
    );
  });
  if (!items.length) return null;
  return (
    <section className="requests-board" aria-label="Magazine downloads">
      <div className="request-ledger-scroll">
        <table className="request-ledger">
          <caption className="sr-only">Magazine downloads</caption>
          <thead>
            <tr>
              <th>Magazine</th>
              <th>Type</th>
              <th />
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr
                className="request-ledger-row"
                key={`${item.publication}/${item.title}/${item.state}`}
              >
                <td>
                  <div className="request-book-cell">
                    <div className="request-cover mag-row-cover">
                      <Cover name={item.publication} issue={item} />
                    </div>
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
                <td className="request-added" />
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
                      {status(item)}
                    </span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
