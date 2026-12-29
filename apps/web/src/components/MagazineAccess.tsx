import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, BookOpen, LoaderCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { plainRequest } from "../api/readingApps";
import { magazineText } from "../magazineText";

type Saved = { id: string; publication: string; title: string };
type Following = { publication: string; wanted?: string[]; error?: string };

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

/** The same download-then-read button ebook covers use, on every magazine. */
export default function MagazineAccess({
  publication,
  title,
  label,
  identifier,
  genre,
  download,
  backIssues,
}: {
  publication: string;
  title: string;
  label: string;
  identifier?: string | null;
  genre?: string;
  download: boolean;
  backIssues?: () => void;
}) {
  const cache = useQueryClient();
  const saved = useQuery({
    queryKey: ["magazines", "saved"],
    queryFn: () => plainRequest<Saved[]>("/magazines"),
  });
  const follows = useQuery({
    queryKey: ["magazines", "subscriptions"],
    queryFn: () => plainRequest<Following[]>("/magazines/subscriptions"),
    enabled: download,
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
          genre: genre || "Other",
        }),
      }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["magazines"] }),
  });
  if (!issue && !download && !backIssues) return null;
  const queued =
    !!title &&
    follows.data?.some((f) => same(f.publication) && f.wanted?.includes(title));
  const busy = save.isPending || queued;
  return (
    <div className="mag-access cover-quick-add">
      <div className="cover-quick-formats">
        {issue ? (
          <Link
            className="is-owned"
            to={"/read/magazine/" + issue.id}
            aria-label={"Read " + label}
          >
            <BookOpen size={18} aria-hidden="true" />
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
              <BookOpen size={18} aria-hidden="true" />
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
  );
}
