import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { plainRequest } from "../api/readingApps";
import { SampleReader } from "./BookPreview";
import MagazineAccess, { issueFile } from "./MagazineAccess";
import Cover from "./MagazineCover";
import { hasWords, searchCards } from "../magazineResults";
import SearchPlaceholders, { PlaceholderCard } from "./SearchPlaceholders";

export type Entry = {
  title: string;
  date: string;
  publisher: string;
  description: string;
  cover: string;
  url: string;
  sample: string | null;
  archive?: string | null;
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

type Grid = { "data-size": string; "data-style": string };

export function CatalogueIssues({
  entries,
  grid,
  download = false,
  publication,
}: {
  entries: Entry[];
  grid: Grid;
  download?: boolean;
  publication: string;
}) {
  const [sample, setSample] = useState<Entry | null>(null);
  return (
    <>
      <div className="mag-grid mag-shelf" {...grid}>
        {entries.map((entry) => {
          const inner = (
            <>
              <Cover name={publication} issue={entry} />
              <span className="mag-name">
                <strong>{entry.title}</strong>
                <span>
                  {[entry.publisher, entry.date].filter(Boolean).join(" · ")}
                </span>
              </span>
            </>
          );
          return (
            <article key={entry.url}>
              <MagazineAccess
                publication={publication}
                title={issueFile(entry)}
                cover={entry.cover}
                label={entry.title}
                identifier={
                  entry.archive ??
                  entry.url.match(
                    /^https:\/\/archive\.org\/details\/([^/?#]+)$/,
                  )?.[1]
                }
                download={download}
              />
              {entry.sample ? (
                <button
                  className="mag-open"
                  aria-label={"Read sample of " + entry.title}
                  onClick={() => setSample(entry)}
                >
                  {inner}
                </button>
              ) : (
                <a
                  className="mag-open"
                  aria-label={"Open " + entry.title}
                  href={entry.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {inner}
                </a>
              )}
            </article>
          );
        })}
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

export default function MagazineSearch({
  open,
  grid,
  admin,
  catalogue,
  genres,
  genre,
  genreOf,
  heading,
  bookGrid = false,
}: {
  bookGrid?: boolean;
  heading?: string;
  open: (name: string) => void;
  grid: Grid;
  admin: boolean;
  catalogue: string;
  genres: string[];
  genre: string;
  genreOf: (title: string) => string;
}) {
  // One search asks every source; issues offered by several are shown once.
  const releaseQuery = admin ? catalogue : "";
  const google = useLookup<Entry[]>("catalogue/google", catalogue);
  const internet = useLookup<Entry[]>("catalogue/archive", catalogue);
  const indexed = useLookup<Results>("releases/prowlarr", releaseQuery);
  const soulseek = useLookup<Results>("releases/slskd", releaseQuery);
  const lookups = [
    ...(catalogue ? [google, internet] : []),
    ...(releaseQuery ? [indexed, soulseek] : []),
  ];
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const cards = catalogue
    ? searchCards(
        catalogue,
        [...(google.data ?? []), ...(internet.data ?? [])].filter((e) =>
          hasWords(e.title, catalogue),
        ),
        (releaseQuery
          ? [...(indexed.data?.items ?? []), ...(soulseek.data?.items ?? [])]
          : []
        ).filter((r) => hasWords(r.title, catalogue)),
      )
    : [];
  const searching = lookups.some((l) => l.isFetching);
  const unavailable = lookups.length > 0 && lookups.every((l) => l.isError);
  const shelves = Array.from(new Set([...genres, "Other"]))
    .filter((g) => !genre || g === genre)
    .map((g) => ({ g, cards: cards.filter((c) => genreOf(c.name) === g) }))
    .filter((shelf) => shelf.cards.length);
  const total = shelves.reduce((n, shelf) => n + shelf.cards.length, 0);
  const active = !!catalogue;
  return (
    <section className="mag-lookup">
      {bookGrid && (
        <div className="section-heading discovery-heading">
          <h2>{heading}</h2>
          <div className="search-count">
            {!!total && <span className="count">{total} loaded</span>}
            {total > 6 && (
              <button
                aria-expanded={!!expanded.Other}
                onClick={() => setExpanded((old) => ({ Other: !old.Other }))}
              >
                {expanded.Other ? "Show less" : "View all"}
              </button>
            )}
          </div>
        </div>
      )}
      {active && searching && !total && <SearchPlaceholders />}
      {active && !searching && (!bookGrid || !total) && (
        <p className="muted" role="status">
          {total
            ? resultCount(total)
            : unavailable
              ? "No results available right now."
              : "No matches"}
        </p>
      )}
      <div id="mag-source-results">
        {shelves.map((shelf) => {
          const limit = bookGrid ? 6 : 10;
          const limited = shelf.cards.length > limit;
          return (
            <section
              key={shelf.g}
              aria-label={(heading ?? shelf.g) + " results"}
            >
              {!bookGrid && (
                <h2>
                  {heading ?? shelf.g}
                  <small>{shelf.cards.length}</small>
                  {limited && (
                    <button
                      className="mag-show-all"
                      aria-expanded={!!expanded[shelf.g]}
                      onClick={() =>
                        setExpanded((p) => ({ ...p, [shelf.g]: !p[shelf.g] }))
                      }
                    >
                      {expanded[shelf.g] ? "Show less" : "View all"}
                    </button>
                  )}
                </h2>
              )}
              <div
                className={
                  bookGrid ? "explore-books mag-shelf" : "mag-grid mag-shelf"
                }
                {...grid}
              >
                {(limited && !expanded[shelf.g]
                  ? shelf.cards.slice(0, limit)
                  : shelf.cards
                ).map((card) => {
                  const label = [card.name, card.label]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <article key={card.key}>
                      <MagazineAccess
                        publication={card.name}
                        title={card.file}
                        cover={card.cover}
                        label={label}
                        identifier={card.identifier}
                        genre={shelf.g}
                        download={admin}
                      />
                      <button
                        className="mag-open"
                        aria-label={"View issues of " + label}
                        onClick={() => open(card.name)}
                      >
                        <Cover
                          name={card.name}
                          issue={{
                            label: card.label,
                            cover: card.cover,
                            file: card.file,
                          }}
                        />
                        <span className="mag-name">
                          <strong>{card.name}</strong>
                          {card.label && <span>{card.label}</span>}
                        </span>
                      </button>
                    </article>
                  );
                })}
                {bookGrid &&
                  searching &&
                  Array.from(
                    { length: Math.max(0, 6 - shelf.cards.length) },
                    (_, i) => <PlaceholderCard key={"pending-" + i} />,
                  )}
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}
