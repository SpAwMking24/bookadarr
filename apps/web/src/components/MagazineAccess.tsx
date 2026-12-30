import { useEffect, useRef, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Newspaper, LoaderCircle } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { plainRequest } from "../api/readingApps";
import { magazineText } from "../magazineText";

type Saved = { id: string; publication: string; title: string };
type Following = {
  publication: string;
  wanted?: string[];
  status?: string | null;
  error?: string;
};

const clean = (text: string) =>
  text
    .replace(/[\\/\x00-\x1f]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+/, "")
    .slice(0, 150)
    .trim();

/** One name per issue, shared with the download sources, so Read can find it. */
export function issueFile(entry: { title: string; date?: string }) {
  const [, year, month, day] =
    entry.date?.match(/^(\d{4})-(\d\d)(?:-(\d\d))?/) ?? [];
  if (month)
    return [year, month, day === "01" ? "" : day].filter(Boolean).join("-");
  const number = entry.title.match(
    /(?:\bissue|\bno\.|#)\s*#?\s*0*(\d{1,6})\b/i,
  );
  return number ? "Issue " + number[1] : clean(entry.title);
}

/** A newsstand cover label such as "JAN 27" as an issue name, or "" if unclear. */
export function coverIssue(label: string) {
  const [, day, name, year] =
    label
      .trim()
      .match(/^(?:(\d{1,2})\s+)?([a-z]{3,9})\.?\s*'?(\d{4}|\d\d)$/i) ?? [];
  const month = name
    ? "jan feb mar apr may jun jul aug sep oct nov dec"
        .split(" ")
        .indexOf(name.slice(0, 3).toLowerCase()) + 1
    : 0;
  if (month)
    return issueFile({
      title: label,
      date: [year.length === 2 ? "20" + year : year, month, day ?? ""]
        .filter(Boolean)
        .map((part) => String(part).padStart(2, "0"))
        .join("-"),
    });
  const file = issueFile({ title: label });
  return file.startsWith("Issue ") ? file : "";
}

/** The same download-then-read button ebook covers use, on every magazine. */
export default function MagazineAccess({
  publication,
  title,
  label,
  identifier,
  cover: artwork,
  genre,
  download,
  backIssues,
  children,
}: {
  publication: string;
  title: string;
  label: string;
  identifier?: string | null;
  cover?: string | null;
  genre?: string;
  download: boolean;
  backIssues?: () => void;
  /** The cover: clicking it does the same as the button. */
  children?: ReactNode;
}) {
  const cache = useQueryClient();
  const fromLibrary = useLocation().pathname === "/library";
  const saved = useQuery({
    queryKey: ["magazines", "saved"],
    queryFn: () => plainRequest<Saved[]>("/magazines"),
  });
  const follows = useQuery({
    queryKey: ["magazines", "subscriptions"],
    queryFn: () => plainRequest<Following[]>("/magazines/subscriptions"),
    enabled: download,
    // Watch a queued issue so its cover keeps filling and turns readable.
    refetchInterval: (query) =>
      query.state.data?.some((f) => f.wanted?.includes(title)) ? 5000 : false,
  });
  const same = (name: string) =>
    name.toLowerCase() === publication.toLowerCase();
  const issue = saved.data?.find(
    (i) => same(i.publication) && (!title || i.title === title),
  );
  const save = useMutation({
    mutationFn: () =>
      plainRequest<{ state: string }>("/magazines/search/download", {
        method: "POST",
        body: JSON.stringify({
          publication,
          title,
          identifier: identifier ?? "",
          cover:
            artwork?.startsWith("https://") && artwork.length <= 2000
              ? artwork
              : undefined,
          genre: genre || "Other",
        }),
      }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["magazines"] }),
  });
  const follow = title
    ? follows.data?.find(
        (f) => same(f.publication) && f.wanted?.includes(title),
      )
    : undefined;
  const busy = !issue && (save.isPending || !!follow);
  const percent = follow?.status?.startsWith(title + " ·")
    ? Number(follow.status.match(/(\d+)%/)?.[1] ?? 0)
    : 0;
  // A queued issue that has just arrived is no longer in the queue.
  const queued = useRef(false);
  useEffect(() => {
    if (queued.current && !follow)
      void cache.invalidateQueries({ queryKey: ["magazines", "saved"] });
    queued.current = !!follow;
  }, [follow, cache]);
  const art = (
    <span className="mag-art-state">
      {children}
      {busy &&
        (percent ? (
          <span className="cover-water" aria-hidden="true">
            <span className="cover-water-col water-ebook">
              <span
                className="cover-water-level"
                style={{ height: Math.max(8, percent) + "%" }}
              />
              <span className="cover-water-pct">{percent}%</span>
            </span>
          </span>
        ) : (
          <span className="cover-download-waiting" role="status">
            <span>Searching</span>
          </span>
        ))}
    </span>
  );
  const cover = !children ? null : issue ? (
    <Link
      className="mag-open"
      to={"/read/magazine/" + issue.id}
      state={{ fromLibrary }}
      aria-label={"Open " + label}
    >
      {art}
    </Link>
  ) : download ? (
    <button
      type="button"
      className="mag-open"
      aria-label={"Get " + label}
      onClick={() => {
        if (!save.isPending && saved.data) save.mutate();
      }}
    >
      {art}
    </button>
  ) : (
    <div className="mag-open">{art}</div>
  );
  if (fromLibrary && cover) return cover;
  if (!issue && !download && !backIssues) return cover;
  return (
    <>
      <div className="mag-access cover-quick-add">
        <div className="cover-quick-formats">
          {issue ? (
            <Link
              className="is-owned"
              to={"/read/magazine/" + issue.id}
              state={{ fromLibrary }}
              aria-label={"Read " + label}
            >
              <Newspaper size={18} aria-hidden="true" />
            </Link>
          ) : download ? (
            <button
              type="button"
              aria-label={"Download " + label}
              disabled={busy || !saved.data}
              onClick={() => save.mutate()}
            >
              {busy ? (
                <LoaderCircle size={18} className="spin" aria-hidden="true" />
              ) : (
                <Newspaper size={18} aria-hidden="true" />
              )}
            </button>
          ) : null}
          {backIssues && (
            <button
              type="button"
              aria-label={"Back issues of " + label}
              title="Back issues"
              onClick={backIssues}
            >
              <Archive size={18} aria-hidden="true" />
            </button>
          )}
        </div>
        {!issue && (busy || save.data?.state === "queued" || save.error) && (
          <span
            className="cover-quick-status"
            role={save.error ? "alert" : "status"}
            title={save.error ? magazineText(save.error.message) : undefined}
          >
            {save.error
              ? magazineText(save.error.message)
              : save.isPending
                ? "Downloading…"
                : "Queued"}
          </span>
        )}
      </div>
      {cover}
    </>
  );
}
