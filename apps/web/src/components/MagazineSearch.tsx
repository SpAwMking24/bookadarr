import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Newspaper } from "lucide-react";
import { plainRequest } from "../api/readingApps";
import { coverImage } from "../coverImages";
import { SampleReader } from "./BookPreview";
import { magazineText } from "../magazineText";

export type Entry = {
  title: string;
  date: string;
  publisher: string;
  description: string;
  cover: string;
  url: string;
  sample: string | null;
};
type Results = {
  items: { title: string; source: string; size: number | null }[];
  warning: string;
};

function resultCount(count: number) {
  return count === 1 ? "1 result" : count + " results";
}

function useLookup<T>(path: string, q: string) {
  return useQuery({
    queryKey: ["magazine-results", path, q],
    queryFn: () =>
      plainRequest<T>("/magazines/search/" + path, {
        method: "POST",
        body: JSON.stringify({ q }),
      }),
    enabled: !!q,
    staleTime: 300000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: false,
  });
}

export function CatalogueIssues({
  entries,
  follow,
  find,
}: {
  entries: Entry[];
  follow?: (name: string) => void;
  find?: (q: string) => void;
}) {
  const [sample, setSample] = useState<Entry | null>(null);
  return (
    <>
      <div className="mag-catalogue">
        {entries.map((entry) => (
          <article key={entry.url}>
            <a
              href={entry.url}
              target="_blank"
              rel="noreferrer"
              className="mag-cover"
              aria-label={"Open " + entry.title}
            >
              <Newspaper size={23} />
              {entry.cover && (
                <img
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  alt=""
                  src={coverImage(entry.cover)}
                  onError={(e) => (e.currentTarget.hidden = true)}
                />
              )}
            </a>
            <div>
              <strong>{entry.title}</strong>
              <p className="muted">
                {[entry.publisher, entry.date].filter(Boolean).join(" · ")}
              </p>
              {entry.description && (
                <details>
                  <summary>Issue details</summary>
                  <p>{entry.description}</p>
                </details>
              )}
              <div className="mag-results-actions">
                {follow && (
                  <button onClick={() => follow(entry.title)}>Follow</button>
                )}
                {entry.sample ? (
                  <button onClick={() => setSample(entry)}>Read sample</button>
                ) : (
                  <a href={entry.url} target="_blank" rel="noreferrer">
                    View issue
                  </a>
                )}
                {find && (
                  <button
                    onClick={() => {
                      find(
                        [
                          entry.title,
                          entry.date &&
                          !entry.title.includes(entry.date.slice(0, 4))
                            ? entry.date.slice(0, 4)
                            : "",
                        ]
                          .join(" ")
                          .trim()
                          .slice(0, 120),
                      );
                      document
                        .getElementById("mag-source-results")
                        ?.scrollIntoView({ block: "start" });
                    }}
                  >
                    Find releases
                  </button>
                )}
              </div>
            </div>
          </article>
        ))}
      </div>
      {sample?.sample && (
        <SampleReader
          title={sample.title}
          author={sample.publisher}
          volume={sample.sample}
          close={() => setSample(null)}
        />
      )}
    </>
  );
}

type Release = Results["items"][number];

const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/\.(pdf|epub|cbz|cbr)$/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function unique<T>(rows: T[], key: (row: T) => string) {
  return Array.from(new Map(rows.map((row) => [key(row), row])).values());
}

export default function MagazineSearch({
  follow,
  admin,
  term,
  catalogue,
  sources,
  setCatalogue,
  setSources,
  genres,
  genre,
  genreOf,
}: {
  admin: boolean;
  follow: (name: string) => void;
  term: string;
  catalogue: string;
  sources: string;
  setCatalogue: (q: string) => void;
  setSources: (q: string) => void;
  genres: string[];
  genre: string;
  genreOf: (title: string) => string;
}) {
  // One search asks every source; "Find releases" narrows the releases to one issue.
  const releaseQuery = admin ? sources || catalogue : "";
  const google = useLookup<Entry[]>("catalogue/google", catalogue);
  const internet = useLookup<Entry[]>("catalogue/archive", catalogue);
  const indexed = useLookup<Results>("releases/prowlarr", releaseQuery);
  const soulseek = useLookup<Results>("releases/slskd", releaseQuery);
  const lookups = [
    ...(catalogue ? [google, internet] : []),
    ...(releaseQuery ? [indexed, soulseek] : []),
  ];
  const entries = unique(
    catalogue ? [...(google.data ?? []), ...(internet.data ?? [])] : [],
    (e) => normal(e.title) + "|" + e.date,
  );
  const releases = unique<Release>(
    releaseQuery
      ? [...(indexed.data?.items ?? []), ...(soulseek.data?.items ?? [])]
      : [],
    (r) => normal(r.title) + "|" + Math.round((r.size ?? 0) / 1048576),
  );
  const searching = lookups.some((l) => l.isFetching);
  const problems = Array.from(
    new Set(
      [
        ...lookups.map((l) => l.error?.message),
        ...(releaseQuery
          ? [indexed.data?.warning, soulseek.data?.warning]
          : []),
      ].flatMap((m) => (m ? [magazineText(m)] : [])),
    ),
  );
  const shelves = Array.from(new Set([...genres, "Other"]))
    .filter((g) => !genre || g === genre)
    .map((g) => ({
      g,
      entries: entries.filter((e) => genreOf(e.title) === g),
      releases: releases.filter((r) => genreOf(r.title) === g),
    }))
    .filter((shelf) => shelf.entries.length || shelf.releases.length);
  const total = shelves.reduce(
    (n, shelf) => n + shelf.entries.length + shelf.releases.length,
    0,
  );
  const active = !!(catalogue || sources);
  return (
    <section className="mag-lookup">
      <div className="mag-results-actions">
        <button
          aria-pressed={active}
          onClick={() => {
            setCatalogue(active ? "" : term);
            setSources("");
          }}
        >
          {active ? "Hide results" : "Search all sources"}
        </button>
        {active && (
          <span className="muted" role="status">
            {searching
              ? "Searching…"
              : total
                ? resultCount(total)
                : "No matches"}
          </span>
        )}
      </div>
      {active && problems.length > 0 && (
        <p className="muted">
          {problems.join(" ")}{" "}
          <button
            onClick={() =>
              lookups.filter((l) => l.error).forEach((l) => l.refetch())
            }
          >
            Retry
          </button>
        </p>
      )}
      <div id="mag-source-results">
        {sources && (
          <p className="muted">Release matches for “{sources}” · Search only</p>
        )}
        {shelves.map((shelf) => (
          <section key={shelf.g} aria-label={shelf.g + " results"}>
            <h2>
              {shelf.g}
              <small>{shelf.entries.length + shelf.releases.length}</small>
            </h2>
            <CatalogueIssues
              entries={shelf.entries}
              follow={admin ? follow : undefined}
              find={admin ? setSources : undefined}
            />
            {shelf.releases.map((row, index) => (
              <div className="mag-release" key={index}>
                <span>{row.title}</span>
                {!!row.size && (
                  <small>{(row.size / 1048576).toFixed(1)} MB</small>
                )}
              </div>
            ))}
          </section>
        ))}
      </div>
    </section>
  );
}
