import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api, result, type Work } from "../api/client";
import { podcastRequest, type PodcastResult } from "../api/podcasts";
import { plainRequest } from "../api/readingApps";
import { BookCard, Empty } from "../components";
import DiscoverSearch from "../components/DiscoverSearch";
import { useScope } from "../components/SearchScope";
import SearchAuthors, { matchingAuthors } from "../components/SearchAuthors";
import SearchResultRow from "../components/SearchResultRow";
import DiscoveryShelf, { type Shelf } from "../components/DiscoveryShelf";
import MagazineSearch from "../components/MagazineSearch";
import Cover from "../components/MagazineCover";
import type { components } from "../api/schema";
import { PodcastGrid } from "../components/PodcastDiscover";
import { areaLayout, useDisplayPreferences } from "../displayPreferences";
import { hasWords } from "../magazineResults";
import "../magazines.css";

export default function CombinedSearch({ admin }: { admin: boolean }) {
  const [params] = useSearchParams();
  const q = params.get("q")?.trim() || "";
  const { selected } = useScope();
  const ebook = selected.includes("ebook"),
    audio = selected.includes("audio");
  const local = useQuery({
    queryKey: ["works", "global-search", q],
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/catalog/works", {
          params: { query: { q, limit: 6 } },
          signal,
        }),
      ),
    enabled: !!q && (ebook || audio),
    retry: false,
  });
  const works =
    local.data?.items?.filter(
      (w) =>
        (ebook && audio) ||
        (ebook && w.availability.ebook) ||
        (audio && w.availability.audio),
    ) ?? [];
  return (
    <>
      <DiscoverSearch key={q} initial={q} />
      <h1 className="sr-only">Search results</h1>
      {!q ? (
        <Empty title="Search Discover">
          Enter a title, author, ISBN or show name.
        </Empty>
      ) : (
        <div className="combined-results" key={q}>
          {!!works.length && (
            <section>
              <div className="section-heading">
                <h2>In your catalog</h2>
              </div>
              <div className="book-grid">
                {works.map((work) => (
                  <BookCard key={work.id} work={work} />
                ))}
              </div>
            </section>
          )}
          {ebook && <Books q={q} local={works} audio={false} />}
          {audio && <Books q={q} local={works} audio />}
          {selected.includes("magazines") && <Magazines q={q} admin={admin} />}
          {selected.includes("podcasts") && <Podcasts q={q} />}
        </div>
      )}
    </>
  );
}

function Books({
  q,
  local,
  audio,
}: {
  q: string;
  local: Work[];
  audio: boolean;
}) {
  type Provider = "automatic" | components["schemas"]["BookData"]["provider"];
  const provider = audio ? "audible" : "automatic";
  const title = audio ? "Audiobooks" : "Ebooks";
  const [limit, setLimit] = useState(audio ? 3 : 6);
  const search = useInfiniteQuery({
    queryKey: ["provider-search", q, provider],
    initialPageParam: {
      page: 1,
      provider: provider as Provider,
    },
    queryFn: async ({ pageParam, signal }) =>
      result(
        await api.GET("/api/metadata/search", {
          params: { query: { q, ...pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last, pages) =>
      last.has_more && pages.length < 100
        ? { page: pages.length + 1, provider: last.provider as Provider }
        : undefined,
    retry: false,
  });
  const pages = search.data?.pages ?? [];
  const known: Record<string, Work> = Object.assign(
    {},
    ...pages.map((p) => p.known_works),
  );
  const seen = new Set(local.map((w) => w.id));
  const items = pages
    .flatMap((p) => p.items ?? [])
    .filter((b) => {
      if ((b.provider === "audible") !== audio) return false;
      const id = (!audio && known[b.external_id]?.id) || b.external_id;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  const shown = items.slice(0, limit);
  const correction = pages[0]?.did_you_mean;
  return (
    <section aria-label={title}>
      {correction && (
        <p>
          Showing results for{" "}
          <Link to={"/search?q=" + encodeURIComponent(correction)}>
            {correction}
          </Link>
        </p>
      )}
      {!audio && <SearchAuthors authors={matchingAuthors(q, items)} />}
      {audio || !shown.length ? (
        <div className="section-heading">
          <h2>{title}</h2>
        </div>
      ) : (
        <DiscoveryShelf
          grid
          medium="ebook"
          controls={<span className="count">{items.length} loaded</span>}
          shelf={
            {
              title,
              attribution: "",
              status: "ready",
              page: 1,
              has_more: false,
              stale: false,
              items: shown.map((book) => ({
                book: { ...book, authors: book.authors || [], genres: [] },
                work: known[book.external_id] || null,
                reason: "",
              })),
            } as unknown as Shelf
          }
        />
      )}
      {audio && (
        <div className="result-list">
          {shown.map((book) => (
            <SearchResultRow
              key={book.external_id}
              book={book}
              known={known[book.external_id]}
              format="audio"
              to={
                "/discover/books/audible/" +
                encodeURIComponent(book.external_id)
              }
              state={{ search: "/search?q=" + encodeURIComponent(q) }}
            />
          ))}
        </div>
      )}
      {search.isError ? (
        <p role="alert">
          The search did not get through. Try again in a moment.{" "}
          <button
            onClick={() =>
              search.isFetchNextPageError
                ? search.fetchNextPage()
                : search.refetch()
            }
          >
            Retry
          </button>
        </p>
      ) : search.isFetching ? (
        <p role="status">Searching…</p>
      ) : items.length === 0 ? (
        <p className="muted">No additional matches</p>
      ) : null}
      {(items.length > limit || search.hasNextPage) && !search.isError && (
        <button
          className="search-more"
          disabled={search.isFetching}
          onClick={() => {
            if (items.length <= limit) void search.fetchNextPage();
            setLimit((n) => n + 12);
          }}
        >
          More {title.toLowerCase()}
        </button>
      )}
    </section>
  );
}

function Magazines({ q, admin }: { q: string; admin: boolean }) {
  const navigate = useNavigate();
  const prefs = useDisplayPreferences();
  const { layout, cover } = areaLayout(prefs, "magazines");
  const grid = {
    "data-size": layout,
    "data-style": cover === "default" ? prefs.coverStyle : cover,
  };
  const [expanded, setExpanded] = useState(false);
  const saved = useQuery({
    queryKey: ["magazines", "saved"],
    queryFn: () =>
      plainRequest<{ id: string; publication: string; title: string }[]>(
        "/magazines",
      ),
    retry: false,
  });
  const matches =
    saved.data?.filter((i) => hasWords(i.publication + " " + i.title, q)) ?? [];
  return (
    <section className="magazines">
      <div className="section-heading">
        <h2>Magazines</h2>
      </div>
      {!!matches.length && (
        <>
          <h3>
            In library ({matches.length}){" "}
            {matches.length > 6 && (
              <button onClick={() => setExpanded(!expanded)}>
                {expanded ? "Show less" : "View all"}
              </button>
            )}
          </h3>
          <div className="mag-grid mag-shelf" {...grid}>
            {(expanded ? matches : matches.slice(0, 6)).map((i) => (
              <article key={i.id}>
                <Link className="mag-open" to={"/read/magazine/" + i.id}>
                  <Cover issue={i} name={i.publication} localOnly />
                  <span className="mag-name">
                    <strong>{i.publication}</strong>
                    <span>{i.title}</span>
                  </span>
                </Link>
              </article>
            ))}
          </div>
        </>
      )}
      {q.length >= 2 && q.length <= 120 ? (
        <MagazineSearch
          admin={admin}
          catalogue={q}
          grid={grid}
          genres={[]}
          genre=""
          genreOf={() => "Other"}
          heading="Issues"
          open={(publication) =>
            navigate("/discover?view=magazines", { state: { publication } })
          }
        />
      ) : (
        <p>Use 2 to 120 characters to search for issues.</p>
      )}
    </section>
  );
}

function Podcasts({ q }: { q: string }) {
  const [all, setAll] = useState(false);
  const search = useQuery({
    queryKey: ["podcast-search", q],
    queryFn: () =>
      podcastRequest<PodcastResult[]>("/search?q=" + encodeURIComponent(q)),
    enabled: q.length <= 200,
    retry: false,
  });
  const items = search.data ?? [];
  return (
    <section>
      <div className="section-heading">
        <h2>Podcasts</h2>
        {items.length > 6 && (
          <button onClick={() => setAll(!all)}>
            {all ? "Show less" : "View all"}
          </button>
        )}
      </div>
      {q.length > 200 ? (
        <p>Use up to 200 characters for podcasts.</p>
      ) : search.isError ? (
        <p>
          Podcast search unavailable.{" "}
          <button onClick={() => search.refetch()}>Retry</button>
        </p>
      ) : search.isPending ? (
        <p role="status">Searching…</p>
      ) : items.length ? (
        <PodcastGrid items={all ? items : items.slice(0, 6)} />
      ) : (
        <p className="muted">No matches</p>
      )}
    </section>
  );
}
