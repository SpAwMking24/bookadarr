import { useQuery } from "@tanstack/react-query";
import { Newspaper } from "lucide-react";
import { Link } from "react-router-dom";
import { plainRequest } from "../api/readingApps";
import Cover from "../components/MagazineCover";
import { magazineText } from "../magazineText";
import "../magazines.css";
import type { RequestFilter } from "./requestFilters";

type Item = {
  publication: string;
  title: string;
  state: "queued" | "downloading" | "failed" | "saved";
  progress: number | null;
  message: string | null;
  id: string | null;
  date: string | null;
};

const shown: Partial<Record<RequestFilter, Item["state"][]>> = {
  all: ["downloading", "queued", "failed", "saved"],
  open: ["downloading", "queued", "failed"],
  downloading: ["downloading", "queued", "failed", "saved"],
  attention: ["failed"],
  library: ["saved"],
};

function status(item: Item) {
  if (item.state === "saved") return "In library";
  if (item.state === "queued") return "Queued";
  if (item.state === "failed") return magazineText(item.message ?? "Waiting");
  return item.progress === null
    ? "Downloading"
    : `Downloading · ${Math.round(item.progress * 100)}%`;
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
  let finished = 0;
  const items = (downloads.data ?? []).filter((item) => {
    const text = `${item.publication} ${item.title}`.toLowerCase();
    if (!shown[filter]?.includes(item.state)) return false;
    if (!words.every((word) => text.includes(word))) return false;
    // Keep the finished ones from pushing the books off the page.
    return item.state !== "saved" || filter === "library" || ++finished <= 10;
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
              <th>Date added</th>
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
                      <h2>
                        {item.id ? (
                          <Link to={"/read/magazine/" + item.id}>
                            {item.publication}
                          </Link>
                        ) : (
                          item.publication
                        )}
                      </h2>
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
                <td className="request-added">
                  {item.date &&
                    new Date(item.date).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                    })}
                </td>
                <td>
                  <div className="request-state-line">
                    {item.state === "downloading" && item.progress !== null && (
                      <progress
                        max={1}
                        value={item.progress}
                        aria-label={`${item.publication} download progress`}
                      />
                    )}
                    <span className="request-status">{status(item)}</span>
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
