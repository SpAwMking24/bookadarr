import SectionSearch from "../components/SectionSearch";
import { usePagedQuery } from "../hooks/usePagedQuery";
import InfiniteScroll from "../components/InfiniteScroll";
import LibraryGroups from "../components/LibraryGroups";
import BookDialog from "../components/BookDialog";
import { lazy, Suspense, useEffect, useState } from "react";
import SuggestInput, { suggestLibrary } from "../components/SuggestInput";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, Headphones, Search, SlidersHorizontal } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api, result } from "../api/client";
import { fetchContinueReading } from "../api/reader";
import type { components } from "../api/schema";
import "../reader.css";
import "../library-lean.css";
import { BookCard, Empty, Loading, Notice } from "../components";
import AssetMatchForm from "../components/AssetMatchForm";
import CollectionContents from "./CollectionContents";
import LibraryShelves from "../components/LibraryShelves";
import OfflineShelf from "../components/OfflineShelf";
import { useOnline } from "../offline/useOnline";
import { usePodcastAccess } from "../podcastAccess";

const Podcasts = lazy(() => import("./Podcasts"));
const ReleaseCalendar = lazy(() => import("./ReleaseCalendar"));
const Magazines = lazy(() => import("./Magazines"));
const Following = lazy(() => import("./Following"));
type Asset = components["schemas"]["AssetView"];

function libraryApp(kind: string) {
  return kind === "grimmory" ? "Grimmory" : "Library";
}
type Medium = "any" | "ebook" | "audio";
type AssetState =
  | "any"
  | "present"
  | "stale"
  | "missing-suspected"
  | "missing-confirmed"
  | "scope-unavailable"
  | "moved";
type AssetSort = "title" | "recent";
export default function MyLibrary({
  canEdit = false,
}: {
  admin?: boolean;
  canEdit?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const podcasts = usePodcastAccess();
  const podcastShelf = podcasts && params.get("view") === "podcasts";
  const magazineShelf = params.get("view") === "magazines";
  const calendar = params.get("view") === "calendar";
  const q = (params.get("q") || "").slice(0, 300);
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(q), [q]);
  const rawLibrary = params.get("library") || "";
  const libraryId =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      rawLibrary,
    )
      ? rawLibrary
      : "";
  const followingView = canEdit && params.get("view") === "following";
  const groupView =
    params.get("view") === "authors" || params.get("view") === "series"
      ? (params.get("view") as "authors" | "series")
      : null;
  const medium: Medium =
    params.get("medium") === "ebook"
      ? "ebook"
      : params.get("medium") === "audio"
        ? "audio"
        : "any";
  const state: AssetState = "any";
  const sort: AssetSort = params.get("sort") === "recent" ? "recent" : "title";
  const rawOffset = Number(params.get("offset") || 0);
  const offset =
    Number.isSafeInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
  function change(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "offset") next.delete("offset");
    setParams(next);
  }
  const online = useOnline();
  const onBooks =
    !calendar &&
    !magazineShelf &&
    !podcastShelf &&
    !groupView &&
    !followingView;
  function bookShelf(kind: Medium) {
    const next = new URLSearchParams(onBooks ? params : undefined);
    next.delete("offset");
    next.delete("view");
    if (kind === "any") next.delete("medium");
    else next.set("medium", kind);
    return "/library" + (next.size ? "?" + next : "");
  }
  const filtered = !!(q || libraryId || medium !== "any");
  const libraries = useQuery({
    queryKey: ["libraries"],
    enabled: !calendar && !magazineShelf && !podcastShelf,
    refetchOnMount: "always",
    queryFn: async () => result(await api.GET("/api/library/libraries")),
  });
  return (
    <>
      <h1 className="sr-only">My Library</h1>
      <LibraryShelves
        podcasts={podcasts}
        online={online}
        tabs={[
          {
            to: bookShelf("any"),
            label: "All books",
            current: onBooks && medium === "any",
          },
          {
            to: bookShelf("ebook"),
            label: "Ebooks",
            current: onBooks && medium === "ebook",
          },
          {
            to: bookShelf("audio"),
            label: "Audiobooks",
            current: onBooks && medium === "audio",
          },
          {
            to: "/library?view=magazines",
            label: "Magazines",
            current: magazineShelf,
          },
          ...(podcasts
            ? [
                {
                  to: "/library?view=podcasts",
                  label: "Podcasts",
                  current: podcastShelf,
                },
              ]
            : []),
          {
            to: "/library?view=authors",
            label: "Authors",
            current: groupView === "authors",
          },
          {
            to: "/library?view=series",
            label: "Series",
            current: groupView === "series",
          },
          {
            to: "/library?view=calendar",
            label: "Calendar",
            current: calendar,
          },
        ]}
      />
      {calendar ? (
        <ReleaseCalendar canEdit={canEdit} />
      ) : magazineShelf ? (
        <Magazines admin={false} library />
      ) : podcastShelf ? (
        <Podcasts />
      ) : followingView ? (
        <Suspense fallback={<Loading />}>
          <Following />
        </Suspense>
      ) : groupView ? (
        <>
          {online && <Notice error={libraries.error} />}
          <LibraryGroups
            key={groupView}
            kind={groupView}
            libraries={libraries.data || []}
            canEdit={canEdit}
          />
        </>
      ) : (
        <>
          {online && <Notice error={libraries.error} />}
          <div className="library-controls">
            <SectionSearch>
              <form
                className="library-find"
                role="search"
                aria-label="Search library books"
                onSubmit={(event) => {
                  event.preventDefault();
                  change(
                    "q",
                    String(
                      new FormData(event.currentTarget).get("q") || "",
                    ).trim(),
                  );
                }}
              >
                <Search size={18} aria-hidden="true" />
                <SuggestInput
                  suggest={suggestLibrary}
                  value={draft}
                  onValue={setDraft}
                  name="q"
                  aria-label="Search your library"
                  maxLength={300}
                  type="search"
                  enterKeyHint="search"
                  placeholder="Search title, author or narrator"
                />
              </form>
            </SectionSearch>
            <div
              className="library-media-chips"
              role="group"
              aria-label="Media"
            >
              <details className="library-more">
                <summary>
                  <SlidersHorizontal size={15} aria-hidden="true" /> Filters
                </summary>
                <div className="library-filters library-shelf-filters">
                  <label>
                    Library
                    <select
                      value={libraryId}
                      onChange={(event) => {
                        event.currentTarget
                          .closest("details")
                          ?.removeAttribute("open");
                        change("library", event.target.value);
                      }}
                    >
                      <option value="">All accessible libraries</option>
                      {libraries.data?.map((library) => (
                        <option key={library.id} value={library.id}>
                          {library.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Sort books
                    <select
                      value={sort}
                      onChange={(event) => {
                        event.currentTarget
                          .closest("details")
                          ?.removeAttribute("open");
                        change("sort", event.target.value);
                      }}
                    >
                      <option value="title">Title</option>
                      <option value="recent">Recently observed</option>
                    </select>
                  </label>
                </div>
              </details>
            </div>
          </div>
          {(filtered || sort !== "title" || offset > 0) && (
            <button type="button" onClick={() => setParams({})}>
              Reset library view
            </button>
          )}
          {sort === "recent" && (
            <p className="muted">
              Newest first observed by this app. Initial sync includes older
              books; repeated syncs do not reset this order.
            </p>
          )}
          {!q && !libraryId && <ContinueShelf medium={medium} />}
          {online ? (
            <LibraryBooks
              q={q}
              medium={medium}
              state={state}
              sort={sort}
              libraryId={libraryId}
            />
          ) : (
            <OfflineShelf q={q} medium={medium} />
          )}
        </>
      )}
    </>
  );
}

function ContinueShelf({ medium }: { medium: Medium }) {
  const query = useQuery({
    queryKey: ["continue-reading", medium],
    queryFn: ({ signal }) => fetchContinueReading(signal, medium),
    staleTime: 30_000,
    retry: false,
  });
  const items = (Array.isArray(query.data) ? query.data : []).filter(
    (item) => medium === "any" || (item.medium || "ebook") === medium,
  );
  if (!items.length) return null;
  return (
    <section className="continue-shelf" aria-label="Continue">
      <h2>Continue</h2>
      <div className="continue-shelf-row">
        {items.map((item) => {
          const audio = item.medium === "audio";
          const pct = Math.round(item.fraction * 100);
          return (
            <Link
              key={item.asset_id}
              to={
                audio && item.work_id
                  ? `/books/${item.work_id}`
                  : `/read/${item.asset_id}`
              }
              className="continue-tile"
              title={`${item.title} · ${pct}%`}
            >
              <span className="continue-tile-cover">
                <BookOpen size={20} aria-hidden="true" />
                {(item.cover_url || item.work_id) && (
                  <img
                    src={
                      item.cover_url ||
                      `/api/catalog/works/${item.work_id}/cover?medium=${audio ? "audio" : "ebook"}`
                    }
                    alt=""
                    loading="lazy"
                    onError={(event) => (event.currentTarget.hidden = true)}
                  />
                )}
                <span className="continue-tile-kind" aria-hidden="true">
                  {audio ? <Headphones size={12} /> : <BookOpen size={12} />}
                </span>
                <span className="continue-tile-bar" aria-hidden="true">
                  <span style={{ width: `${Math.max(3, pct)}%` }} />
                </span>
              </span>
              <strong>{item.title}</strong>
              <small>{pct}%</small>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function LibraryBooks({
  q,
  medium,
  state,
  sort,
  libraryId,
}: {
  q: string;
  medium: Medium;
  state: AssetState;
  sort: AssetSort;
  libraryId: string;
}) {
  const books = usePagedQuery({
    queryKey: ["library-books", q, medium, state, sort, libraryId],
    queryFn: async (offset, signal) =>
      result(
        await api.GET("/api/library/books", {
          signal,
          params: {
            query: {
              q,
              medium,
              state,
              sort,
              library_id: libraryId || undefined,
              offset,
              limit: 40,
            },
          },
        }),
      ),
    initial: 0,
    next: (last, pages) => {
      const count = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && count < last.total ? count : undefined;
    },
    refetchInterval: 10_000,
    retry: false,
  });
  return (
    <section aria-label="Library books">
      <Notice error={books.error} />
      {books.isPending && <Loading />}
      {books.error && (
        <button onClick={() => books.refetch()} disabled={books.isFetching}>
          Retry library books
        </button>
      )}
      {books.data && (
        <>
          <div className="section-heading">
            <h2>{q ? "Matching books" : "Your bookshelf"}</h2>
            <span className="count">
              {books.data.total} {books.data.total === 1 ? "book" : "books"}
            </span>
          </div>
          {books.data.items.length ? (
            <div className="book-grid library-grid">
              {books.data.items.map((work) => (
                <BookCard key={work.id} work={work} medium={medium} />
              ))}
            </div>
          ) : (
            <Empty title="No library books to show">
              Try another filter or <Link to="/search">find a book</Link>.
            </Empty>
          )}
          <InfiniteScroll query={books} />
        </>
      )}
    </section>
  );
}

export function LibraryAssets({
  workId,
  compact = false,
  libraryId,
  review = false,
  admin = false,
  q = "",
  medium = "any",
  state = "any",
  sort = "title",
  filtered = false,
}: {
  workId?: string;
  compact?: boolean;
  libraryId?: string;
  review?: boolean;
  admin?: boolean;
  q?: string;
  medium?: Medium;
  state?: AssetState;
  sort?: AssetSort;
  filtered?: boolean;
}) {
  const [fileDetails, setFileDetails] = useState<Asset | null>(null);
  const [matching, setMatching] = useState<Asset | null>(null);
  const [collection, setCollection] = useState<Asset | null>(null);
  const assets = usePagedQuery({
    queryKey: ["assets", workId, libraryId, review, q, medium, state, sort],
    queryFn: async (offset, signal) =>
      result(
        await api.GET("/api/library/assets", {
          signal,
          params: {
            query: {
              work_id: workId,
              library_id: libraryId || undefined,
              needs_review: review,
              q,
              medium,
              state,
              sort,
              offset,
              limit: 40,
            },
          },
        }),
      ),
    initial: 0,
    next: (last, pages) => {
      const count = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && count < last.total ? count : undefined;
    },
    refetchInterval: 15000,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  return (
    <section aria-label="Library copies">
      <Notice error={assets.error} />
      {assets.error && (
        <button disabled={assets.isFetching} onClick={() => assets.refetch()}>
          Retry library copies
        </button>
      )}
      {assets.data && (
        <p className="muted" role="status">
          {assets.data.total}{" "}
          {assets.data.total === 1 ? "library copy" : "library copies"}
          {filtered
            ? assets.data.total === 1
              ? " matches this view"
              : " match this view"
            : ""}
        </p>
      )}
      {fileDetails && (
        <BookDialog title="Files & location" close={() => setFileDetails(null)}>
          <h2>{fileDetails.library_name}</h2>
          <p className="muted book-dialog-book-title">{fileDetails.title}</p>
          {fileDetails.files?.length ? (
            <ul className="library-files">
              {fileDetails.files.map((file, index) => (
                <li key={`${file.path}:${index}`}>
                  <code>{file.path}</code>
                  <span className="muted">
                    {file.format.toUpperCase()}
                    {file.size != null
                      ? ` · ${(file.size / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`
                      : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              File locations have not been supplied by this library yet.
            </p>
          )}
          {fileDetails.last_seen_at && (
            <p className="muted">
              Last seen {new Date(fileDetails.last_seen_at).toLocaleString()}
            </p>
          )}
          <a href={fileDetails.open_url} target="_blank" rel="noreferrer">
            Open in {libraryApp(fileDetails.server_kind)} →
          </a>
        </BookDialog>
      )}
      {!assets.error && matching && (
        <AssetMatchForm asset={matching} close={() => setMatching(null)} />
      )}
      {!assets.error && collection && (
        <CollectionContents
          asset={collection}
          close={() => setCollection(null)}
        />
      )}
      {assets.isPending ? (
        <Loading />
      ) : assets.data?.items.length ? (
        compact ? (
          <div className="book-table-scroll">
            <table className="book-data-table library-copy-table">
              <thead>
                <tr>
                  <th>Edition / recording</th>
                  <th>Library</th>
                  <th>Files</th>
                  <th>Availability</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {assets.data.items.map((asset) => (
                  <tr key={asset.id}>
                    <td>
                      <strong>
                        {asset.medium === "audio" ? "Audiobook" : "Ebook"}
                      </strong>
                      <small>{asset.title}</small>
                      {asset.medium === "audio" && (
                        <small>
                          {asset.narrators.length
                            ? `Narrated by ${asset.narrators.join(", ")}`
                            : "Narrator not supplied"}
                        </small>
                      )}
                      <small>
                        {asset.formats
                          .map((value) => value.toUpperCase())
                          .join(" / ")}
                      </small>
                    </td>
                    <td>
                      {asset.library_name}
                      {asset.collection && <small>Part of a collection</small>}
                    </td>
                    <td>
                      <button
                        className="text-button"
                        onClick={() => setFileDetails(asset)}
                      >
                        {asset.files?.length || 0}{" "}
                        {asset.files?.length === 1 ? "file" : "files"} ·
                        Location
                      </button>
                    </td>
                    <td>
                      <span
                        className={
                          asset.state === "present" && asset.full_content
                            ? "status owned"
                            : "status"
                        }
                      >
                        {(
                          {
                            present: asset.full_content
                              ? "Available"
                              : "Needs verification",
                            stale: "Last known",
                            "missing-suspected": "Checking",
                            "missing-confirmed": "Missing",
                            "scope-unavailable": "Access changed",
                            moved: "Moved",
                          } as Record<string, string>
                        )[asset.state] || asset.state.replaceAll("-", " ")}
                      </span>
                    </td>
                    <td>
                      <div className="table-actions">
                        {asset.medium === "ebook" &&
                          asset.state !== "missing-confirmed" && (
                            <Link to={`/read/${asset.id}`}>Read</Link>
                          )}
                        <a
                          href={asset.open_url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open in ${libraryApp(asset.server_kind)}`}
                        >
                          Open ↗
                        </a>
                        {admin && (
                          <button
                            className="text-button"
                            onClick={() => {
                              setCollection(null);
                              setMatching(asset);
                            }}
                          >
                            Correct match
                          </button>
                        )}
                        {admin && asset.collection && (
                          <button
                            className="text-button"
                            onClick={() => {
                              setMatching(null);
                              setCollection(asset);
                            }}
                          >
                            Collection
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="activity-list">
            {assets.data.items.map((asset) => (
              <article className="activity-row library-copy" key={asset.id}>
                <div className="grow">
                  <h2>
                    {asset.collection_work_id || asset.work_ids.length === 1 ? (
                      <Link
                        to={`/books/${asset.collection_work_id || asset.work_ids[0]}`}
                      >
                        {asset.title}
                      </Link>
                    ) : (
                      asset.title
                    )}
                  </h2>
                  {!!asset.authors?.length && (
                    <p className="muted">{asset.authors.join(", ")}</p>
                  )}
                  <p>
                    {asset.medium === "audio" ? "Audiobook" : "Ebook"}
                    {asset.narrators.length
                      ? ` · ${asset.collection ? "Collection narrators: " : ""}${asset.narrators.join(", ")}`
                      : ""}{" "}
                    ·{" "}
                    {asset.formats
                      .map((format) => format.toUpperCase())
                      .join(" / ")}
                  </p>
                  <p className="muted">
                    {asset.library_name} ·{" "}
                    {asset.full_content
                      ? asset.collection
                        ? "In collection · Verified complete books"
                        : "Full book"
                      : "Supplementary or needs verification"}
                  </p>
                  {workId && (
                    <details className="library-file-details">
                      <summary>
                        Files & location
                        {asset.files?.length
                          ? ` · ${asset.files.length} ${asset.files.length === 1 ? "file" : "files"}`
                          : ""}
                      </summary>
                      {asset.files?.length ? (
                        <ul className="library-files">
                          {asset.files.map((file, index) => (
                            <li key={`${file.path}:${index}`}>
                              <code>{file.path}</code>
                              <span className="muted">
                                {file.format.toUpperCase()}
                                {file.size != null
                                  ? ` · ${(file.size / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`
                                  : ""}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="muted">
                          File locations will appear after a library sync
                          supplies them.
                        </p>
                      )}
                      {asset.last_seen_at && (
                        <p className="muted">
                          Last seen{" "}
                          <time dateTime={asset.last_seen_at}>
                            {new Date(asset.last_seen_at).toLocaleString()}
                          </time>
                        </p>
                      )}
                    </details>
                  )}
                  {asset.collection && (
                    <ul aria-label="Collection contents">
                      {asset.contents?.map((book) => (
                        <li key={book.work_id}>
                          <Link to={`/books/${book.work_id}`}>
                            {book.title}
                          </Link>
                          {!book.verified && " · Needs verification"}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="activity-meta">
                  <span className="status">
                    {(
                      {
                        present: "Available",
                        stale: "Last known availability",
                        "missing-suspected": "Checking availability",
                        "missing-confirmed": "Missing",
                        "scope-unavailable": "Access changed",
                        moved: "Moved",
                      } as Record<string, string>
                    )[asset.state] || asset.state.replaceAll("-", " ")}
                  </span>
                  {asset.match_status === "needs-review" && (
                    <span className="status">Needs matching</span>
                  )}
                  <div className="button-row">
                    {asset.medium === "ebook" &&
                      asset.state !== "missing-confirmed" && (
                        <Link
                          className="button-link primary"
                          to={`/read/${asset.id}`}
                        >
                          Read ebook
                        </Link>
                      )}
                    <a href={asset.open_url} target="_blank" rel="noreferrer">
                      Open in {libraryApp(asset.server_kind)}
                    </a>
                    {admin && (
                      <button
                        onClick={() => {
                          setMatching(null);
                          setCollection(asset);
                        }}
                      >
                        Review collection contents
                      </button>
                    )}
                    {admin && (
                      <button
                        onClick={() => {
                          setCollection(null);
                          setMatching(asset);
                        }}
                      >
                        Correct match
                      </button>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )
      ) : (
        !assets.isError && (
          <Empty
            title={
              review && !filtered
                ? "All caught up"
                : "No library copies to show"
            }
          >
            {filtered
              ? "No copies match these filters. Try another title, author, narrator or media type."
              : review
                ? "No items need matching in this view."
                : "A completed library sync brings accessible books and recordings here."}
          </Empty>
        )
      )}
      <InfiniteScroll query={assets} />
    </section>
  );
}
