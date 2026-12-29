import SectionSearch from "../components/SectionSearch";
import { bookDescription } from "../bookDescription";
import SuggestInput, { suggestDiscover } from "../components/SuggestInput";
import BookSearchInput from "../components/BookSearchInput";
import InfiniteScroll from "../components/InfiniteScroll";
import BookCover from "../components/BookCover";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Check, Search } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import SearchAuthors, { matchingAuthors } from "../components/SearchAuthors";
import DiscoveryShelf, { type Shelf } from "../components/DiscoveryShelf";
import SearchResultRow from "../components/SearchResultRow";
import { BookCard, Empty, Loading, Notice } from "../components";

type Book = components["schemas"]["BookData"];
type Work = components["schemas"]["WorkView"];
type Provider = Book["provider"];
const providerNames: Record<string, string> = {
  hardcover: "Hardcover",
  openlibrary: "Open Library",
  audible: "Audible",
  custom: "Custom metadata",
};
export const providerName = (provider: string) =>
  providerNames[provider] || provider;

export default function ProviderSearch({
  canEdit,
  matchWorkId,
  onMatched,
  onImported,
  initialQuery = "",
}: {
  initialQuery?: string;
  canEdit: boolean;
  matchWorkId?: string;
  onMatched?: () => void;
  /** Embedded choice: the chosen book is added to the catalog and handed back. */
  onImported?: (work: Work) => void;
}) {
  const embedded = Boolean(matchWorkId || onImported);
  const [routeParams, setRouteParams] = useSearchParams();
  const [matchParams, setMatchParams] = useState(
    () => new URLSearchParams({ q: initialQuery, provider: "hardcover" }),
  );
  const params = embedded ? matchParams : routeParams;
  const setParams = (values: Record<string, string>) => {
    if (embedded) setMatchParams(new URLSearchParams(values));
    else setRouteParams(values);
  };
  const q = params.get("q") || "";
  const selectedProvider = params.get("provider");
  const provider =
    selectedProvider === "hardcover" ||
    selectedProvider === "openlibrary" ||
    selectedProvider === "audible" ||
    selectedProvider === "custom"
      ? selectedProvider
      : "automatic";
  const [input, setInput] = useState(q);
  const [selected, setSelected] = useState<Book | null>(null);
  const selectedButton = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    setInput(q);
    setSelected(null);
  }, [q, provider]);
  const capabilities = useQuery({
    queryKey: ["metadata-capabilities"],
    queryFn: async () => result(await api.GET("/api/metadata/capabilities")),
    staleTime: 300_000,
  });
  const local = useQuery({
    queryKey: ["works", "global-search", q],
    queryFn: async () =>
      result(
        await api.GET("/api/catalog/works", {
          params: { query: { q, limit: 6 } },
        }),
      ),
    enabled: !embedded && Boolean(q.trim()),
  });
  const search = useInfiniteQuery({
    queryKey: ["provider-search", q, provider],
    initialPageParam: { page: 1, provider: provider as Provider | "automatic" },
    queryFn: async ({ pageParam, signal }) =>
      result(
        await api.GET("/api/metadata/search", {
          params: { query: { q, ...pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last, pages) =>
      last.has_more && pages.length < 100
        ? {
            page: pages.length + 1,
            provider: last.provider as Provider | "automatic",
          }
        : undefined,
    enabled: Boolean(q.trim()),
    retry: false,
  });
  const data = useMemo(() => {
    const first = search.data?.pages[0];
    return first
      ? { ...first, items: search.data!.pages.flatMap((page) => page.items) }
      : undefined;
  }, [search.data]);
  const query = { ...search, data, loadedPages: search.data?.pages };
  const knownWorks = Object.assign(
    {},
    ...(query.loadedPages || []).map((p) => p.known_works || {}),
  );
  const localIds = new Set(
    ((!embedded && local.data?.items) || []).map((work) => work.id),
  );
  const providerItems =
    query.data?.items.filter((book) => {
      const known = knownWorks[book.external_id];
      // Audible results identify recordings. Several ASINs can belong to the same
      // work, and a local work result does not replace those edition choices.
      if (embedded || !known || book.provider === "audible") return true;
      if (localIds.has(known.id)) return false;
      localIds.add(known.id);
      return true;
    }) || [];
  return (
    <>
      {!embedded && <h1 className="sr-only">Search books</h1>}
      {embedded && <h3>Find the correct catalog record</h3>}
      {!embedded ? (
        <SectionSearch>
          <form
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              setSelected(null);
              setParams({ q: input, provider });
            }}
          >
            <Search size={18} aria-hidden />
            <BookSearchInput
              aria-label="Search books or authors"
              placeholder="Search books or authors"
              value={input}
              onValue={setInput}
              required
              maxLength={300}
              provider={provider}
            />
            <button type="submit" disabled={!input.trim()}>
              Search
            </button>
          </form>
        </SectionSearch>
      ) : (
        <form
          className="panel library-filters catalog-search-form"
          onSubmit={(event) => {
            event.preventDefault();
            setSelected(null);
            setParams({ q: input, provider });
          }}
        >
          <label className="grow">
            Title, author or identifier
            <SuggestInput
              suggest={suggestDiscover}
              value={input}
              onValue={setInput}
              required
              maxLength={300}
            />
          </label>
          <label>
            Catalog provider
            <select
              value={provider}
              onChange={(e) => {
                setSelected(null);
                setParams({ q, provider: e.target.value });
              }}
            >
              <option value="automatic">Automatic</option>
              <option value="hardcover">Online catalogue</option>
              <option value="openlibrary">Open Library</option>
              <option value="audible">Audiobook recordings</option>
              {capabilities.data?.custom_metadata && (
                <option value="custom">Regional / custom catalog</option>
              )}
            </select>
          </label>
          <button className="primary" disabled={!input.trim()}>
            <Search size={16} />
            Search books
          </button>
        </form>
      )}
      {!embedded &&
      q.trim() &&
      provider === "audible" &&
      local.data?.items.length ? (
        <section className="search-local" aria-label="Matches in your catalog">
          <div className="section-heading">
            <h2>In your catalog</h2>
            {local.data?.total ? (
              <Link to={`/?q=${encodeURIComponent(q)}`}>
                View all {local.data.total} catalog matches →
              </Link>
            ) : null}
          </div>
          <Notice error={local.error} />
          {local.isPending ? <Loading /> : null}
          {local.data?.items.length ? (
            <div className="book-grid">
              {local.data.items.map((work) => (
                <BookCard key={work.id} work={work} />
              ))}
            </div>
          ) : local.data ? (
            <p className="muted">
              No matching titles in your accessible catalog.
            </p>
          ) : null}
        </section>
      ) : null}
      {query.data?.did_you_mean && (
        <p className="muted" role="status">
          Showing typo-corrected results for{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              const corrected = query.data?.did_you_mean;
              if (!corrected) return;
              setInput(corrected);
              setSelected(null);
              setParams({ q: corrected, provider });
            }}
          >
            {query.data.did_you_mean}
          </button>
        </p>
      )}
      {query.data?.warning && (
        <p className="notice" role="status">
          {query.data.warning}
        </p>
      )}
      {query.error && (
        <div className="notice error search-failed" role="alert">
          <span>The search did not get through. Try again in a moment.</span>
          <button type="button" onClick={() => void query.refetch()}>
            Retry
          </button>
        </div>
      )}
      {q && query.isFetching && <Loading />}
      {!q && (
        <Empty title="A title is just the beginning">
          Search by book, author or ISBN. Automatic uses your connected catalog
          with a fallback when needed.
        </Empty>
      )}
      {query.data && !embedded && query.data.provider !== "audible" && (
        <>
          <SearchAuthors authors={matchingAuthors(q, providerItems)} />
          {providerItems.length ? (
            <DiscoveryShelf
              grid
              shelf={
                {
                  title: "Books",
                  attribution: "",
                  status: "ready",
                  page: 1,
                  has_more: false,
                  stale: false,
                  items: providerItems.map((book) => ({
                    book: { ...book, authors: book.authors || [], genres: [] },
                    work: knownWorks[book.external_id] || null,
                    reason: "",
                  })),
                } as unknown as Shelf
              }
              controls={
                <span className="count">
                  {providerItems.length} books loaded
                </span>
              }
            />
          ) : query.data.items.length ? (
            <p className="muted">
              These results are already shown in your catalog matches above.
            </p>
          ) : (
            <Empty title="No matching books">
              Try a shorter title, another author spelling or a different
              catalog.
            </Empty>
          )}
          <InfiniteScroll query={query} />
        </>
      )}
      {query.data && (embedded || query.data.provider === "audible") && (
        <>
          <div className="section-heading">
            <h2>
              {query.data.provider === "hardcover"
                ? "Book results"
                : `${providerName(query.data.provider)} results`}
            </h2>
            <span className="muted">{providerItems.length} books loaded</span>
          </div>
          {providerItems.length ? (
            <div className={embedded ? "provider-results" : "result-list"}>
              {providerItems.map((book) => {
                const known = knownWorks[book.external_id];
                const content = (
                  <>
                    <div className="provider-cover">
                      <BookCover
                        title={book.title}
                        cover={book.cover_url}
                        work={known}
                        providerBook={book}
                        actions={false}
                      />
                    </div>
                    <span>
                      <strong>{book.title}</strong>
                      <small>
                        {(book.authors || []).join(", ") || "Author unknown"}
                      </small>
                      <small>{book.publication_year || "Year unknown"}</small>
                      {known ? (
                        <SearchAvailability work={known} />
                      ) : (
                        <small>Library match not established</small>
                      )}
                    </span>
                  </>
                );
                return !embedded ? (
                  <SearchResultRow
                    key={`${book.provider}:${book.external_id}`}
                    book={book}
                    known={known}
                    format={book.provider === "audible" ? "audio" : "ebook"}
                    to={
                      known && book.provider !== "audible"
                        ? `/books/${known.id}`
                        : `/discover/books/${book.provider}/${encodeURIComponent(book.external_id)}`
                    }
                    state={{ search: `/search?${params.toString()}` }}
                  />
                ) : (
                  <button
                    className="provider-result"
                    key={`${book.provider}:${book.external_id}`}
                    onClick={(event) => {
                      selectedButton.current = event.currentTarget;
                      setSelected(book);
                    }}
                    aria-pressed={
                      selected?.external_id === book.external_id &&
                      selected.provider === book.provider
                    }
                  >
                    {content}
                  </button>
                );
              })}
            </div>
          ) : query.data.items.length ? (
            <p className="muted">
              These results are already shown in your catalog matches above.
            </p>
          ) : (
            <Empty title="No matching books">
              Try a shorter title, another author spelling or a different
              catalog.
            </Empty>
          )}
          <InfiniteScroll query={query} />
        </>
      )}
      {selected && (
        <Preview
          key={`${selected.provider}:${selected.external_id}`}
          provider={selected.provider}
          externalId={selected.external_id}
          canEdit={canEdit}
          matchWorkId={matchWorkId}
          onMatched={onMatched}
          onImported={onImported}
          onClose={() => {
            setSelected(null);
            selectedButton.current?.focus();
          }}
        />
      )}
    </>
  );
}

function SearchAvailability({
  work,
}: {
  work: components["schemas"]["WorkView"];
}) {
  return (
    <span className="media-badges">
      <span className={work.availability.owned ? "status owned" : "status"}>
        {work.availability.owned ? (
          <Check size={12} aria-hidden="true" />
        ) : null}
        {work.availability.owned ? "In library" : "In catalog"}
      </span>
      {work.availability.ebook ? <span>Ebook</span> : null}
      {work.availability.audio ? <span>Audio</span> : null}
      {work.availability.stale ? <span>Last known availability</span> : null}
      {work.availability.in_collection ? <span>In collection</span> : null}
    </span>
  );
}

export function Preview({
  provider,
  externalId,
  canEdit,
  matchWorkId,
  onMatched,
  onImported,
  onClose,
}: {
  provider: Provider;
  externalId: string;
  canEdit: boolean;
  matchWorkId?: string;
  onMatched?: () => void;
  onImported?: (work: Work) => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const previewElement = useRef<HTMLElement | null>(null);
  useEffect(() => {
    previewElement.current?.focus({ preventScroll: true });
    previewElement.current?.scrollIntoView({ block: "start" });
  }, []);
  const client = useQueryClient();
  const preview = useQuery({
    queryKey: ["provider-book", provider, externalId],
    queryFn: async () =>
      result(
        await api.GET("/api/metadata/books/{provider}/{external_id}", {
          params: { path: { provider, external_id: externalId } },
        }),
      ),
    retry: false,
  });
  const save = useMutation({
    mutationFn: async () =>
      matchWorkId
        ? result(
            await api.POST("/api/metadata/works/{work_id}/source", {
              params: { path: { work_id: matchWorkId } },
              body: { provider, external_id: externalId, confirm_match: true },
            }),
          )
        : result(
            await api.POST(
              "/api/metadata/books/{provider}/{external_id}/import",
              { params: { path: { provider, external_id: externalId } } },
            ),
          ),
    onSuccess: (work) => {
      client.invalidateQueries({ queryKey: ["works"] });
      client.invalidateQueries({ queryKey: ["discovery"] });
      client.invalidateQueries({ queryKey: ["provider-search"] });
      client.invalidateQueries({ queryKey: ["provider-book"] });
      if (matchWorkId) {
        onMatched?.();
        onClose();
      } else if (onImported) onImported(work);
      else navigate(`/books/${work.id}`);
    },
  });
  const existing = preview.data?.work;
  const book = preview.data?.book;
  return (
    <section
      ref={previewElement}
      tabIndex={-1}
      className="panel catalog-preview"
      aria-label="Catalog preview"
    >
      <div className="section-heading">
        <p className="eyebrow">
          {provider === "hardcover" ? "BOOK" : providerName(provider)} · PREVIEW
        </p>
        <button onClick={onClose}>Close preview</button>
      </div>
      <Notice error={preview.error || save.error} />
      {preview.isPending && <Loading />}
      {preview.data?.warning && (
        <p className="notice">{preview.data.warning}</p>
      )}
      {book && (
        <>
          <h2>{book.title}</h2>
          <p>{(book.authors || []).join(", ")}</p>
          <p className="description">
            {bookDescription(book.description) || "No description provided."}
          </p>
          {(book.series || []).length > 0 && (
            <p className="muted">
              {(book.series || [])
                .map(
                  (series) =>
                    `${series.name}${series.position ? ` · Book ${series.position}` : ""}`,
                )
                .join("; ")}
            </p>
          )}
          <p>
            {(book.editions || []).length} catalog editions loaded
            {book.editions_more ? " · More editions exist at the provider" : ""}
            .
          </p>
          <p className="muted">
            {matchWorkId
              ? "Use this book for its description, authors and reviews. Your library copies stay in place."
              : "Adding a catalog title does not download it or mark it as owned."}
          </p>
          {existing && !matchWorkId ? (
            <>
              <SearchAvailability work={existing} />
              {onImported ? (
                <button
                  className="primary"
                  onClick={() => onImported(existing)}
                >
                  Use this book
                </button>
              ) : (
                <Link className="back-link" to={`/books/${existing.id}`}>
                  Open existing book →
                </Link>
              )}
            </>
          ) : null}
          {canEdit && (matchWorkId || !existing) && (
            <button
              className="primary"
              onClick={() => save.mutate()}
              disabled={save.isPending}
            >
              {save.isPending
                ? "Saving…"
                : matchWorkId || onImported
                  ? "Use this book"
                  : "Add to catalog"}
            </button>
          )}
        </>
      )}
    </section>
  );
}
