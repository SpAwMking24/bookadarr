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

function Listings({
  follow,
  name,
  source,
  query,
  find,
}: {
  name: string;
  source: string;
  query: string;
  find?: (q: string) => void;
  follow?: (name: string) => void;
}) {
  const result = useLookup<Entry[]>("catalogue/" + source, query);
  if (!query) return null;
  return (
    <section>
      <h2>
        {name}
        <small>
          {result.isFetching
            ? "Searching…"
            : result.data?.length
              ? resultCount(result.data.length)
              : result.error
                ? "Unavailable"
                : "No matches"}
        </small>
      </h2>
      {result.error && (
        <p className="muted" role="status">
          {magazineText(result.error.message)}{" "}
          <button onClick={() => result.refetch()}>Retry</button>
        </p>
      )}
      <CatalogueIssues
        entries={result.data ?? []}
        follow={follow}
        find={find}
      />
    </section>
  );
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

function Releases({
  name,
  source,
  query,
}: {
  name: string;
  source: string;
  query: string;
}) {
  const result = useLookup<Results>("releases/" + source, query);
  if (!query) return null;
  return (
    <section>
      <h2>
        {name}
        <small>
          {result.isFetching
            ? "Searching…"
            : result.error
              ? "Unavailable"
              : result.data?.items.length
                ? resultCount(result.data.items.length)
                : "No matches"}
        </small>
      </h2>
      {result.error && (
        <p className="muted" role="status">
          {magazineText(result.error.message)}{" "}
          <button onClick={() => result.refetch()}>Retry</button>
        </p>
      )}
      {result.data?.warning && (
        <p className="muted">{magazineText(result.data.warning)}</p>
      )}
      {result.data?.items.map((row, index) => (
        <div className="mag-release" key={index}>
          <span>{row.title}</span>
          <small>
            {/prowlarr/i.test(row.source) ? "Download source" : row.source}
            {row.size ? " · " + (row.size / 1048576).toFixed(1) + " MB" : ""}
          </small>
        </div>
      ))}
    </section>
  );
}

export default function MagazineSearch({
  follow,
  admin,
  term,
  catalogue,
  sources,
  setCatalogue,
  setSources,
}: {
  admin: boolean;
  follow: (name: string) => void;
  term: string;
  catalogue: string;
  sources: string;
  setCatalogue: (q: string) => void;
  setSources: (q: string) => void;
}) {
  return (
    <section className="mag-lookup">
      <div className="mag-results-actions">
        <button
          aria-pressed={!!catalogue}
          onClick={() => setCatalogue(catalogue ? "" : term)}
        >
          {catalogue ? "Hide catalogues" : "Search catalogues"}
        </button>
        {admin && (
          <button
            aria-pressed={!!sources}
            onClick={() => setSources(sources ? "" : term)}
          >
            {sources ? "Hide sources" : "Search download sources"}
          </button>
        )}
      </div>
      {admin && (
        <div id="mag-source-results">
          {sources && (
            <p className="muted">
              Release matches for “{sources}” · Search only
            </p>
          )}
          <Releases source="prowlarr" name="Indexed releases" query={sources} />
          <Releases source="slskd" name="Soulseek" query={sources} />
        </div>
      )}
      <Listings
        follow={admin ? follow : undefined}
        source="google"
        name="Google Books"
        query={catalogue}
        find={admin ? setSources : undefined}
      />
      <Listings
        follow={admin ? follow : undefined}
        source="archive"
        name="Internet Archive"
        query={catalogue}
        find={admin ? setSources : undefined}
      />
    </section>
  );
}
