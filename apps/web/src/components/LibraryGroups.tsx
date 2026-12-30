import { usePagedQuery } from "../hooks/usePagedQuery";
import InfiniteScroll from "./InfiniteScroll";
import { useState } from "react";
import { ArrowLeft, ArrowUpRight, UserRound } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import LibraryToolbar from "./LibraryToolbar";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import { BookCard, Empty, Loading, Notice } from "../components";
import BookCover from "./BookCover";
import { useReaderDetails } from "./BookReaderDetails";
import FollowCatalog, {
  DownloadAllChoice,
  useFollowing,
} from "./FollowCatalog";

type Kind = "authors" | "series";
type Library = components["schemas"]["LibraryView"];
export default function LibraryGroups({
  kind,
  libraries,
  canEdit = false,
}: {
  kind: Kind;
  libraries: Library[];
  canEdit?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const group = params.get("group") || "";
  const q = (params.get("q") || "").slice(0, 300);
  const onlyFollowing = params.get("following") === "1";
  const rawLibrary = params.get("library") || "";
  const libraryId =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      rawLibrary,
    )
      ? rawLibrary
      : undefined;
  const medium =
    params.get("medium") === "ebook"
      ? "ebook"
      : params.get("medium") === "audio"
        ? "audio"
        : "any";
  const rawOffset = Number(params.get("offset"));
  const offset =
    Number.isSafeInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
  const title = kind === "authors" ? "Authors" : "Series";
  const query = usePagedQuery({
    queryKey: ["library-groups", kind, q, medium, libraryId],
    initial: 0,
    enabled: !group,
    queryFn: async (offset, signal) =>
      result(
        await api.GET("/api/library/groups/{kind}", {
          signal,
          params: {
            path: { kind },
            query: { q, medium, library_id: libraryId, offset, limit: 24 },
          },
        }),
      ),
    next: (last, pages) => {
      const count = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && count < last.total ? count : undefined;
    },
  });
  const books = usePagedQuery({
    queryKey: ["library-group-books", kind, group, medium, libraryId],
    initial: 0,
    enabled: !!group,
    queryFn: async (offset, signal) =>
      result(
        await api.GET("/api/library/groups/{kind}/books", {
          signal,
          params: {
            path: { kind },
            query: {
              name: group,
              medium,
              library_id: libraryId,
              offset,
              limit: 40,
            },
          },
        }),
      ),
    next: (last, pages) => {
      const count = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && count < last.total ? count : undefined;
    },
  });
  const active = group ? books : query;
  const loaded = books.data?.items ?? [];
  const shelf = distinctShelf(loaded);
  const total = Math.max(
    0,
    (active.data?.total || 0) - (group ? loaded.length - shelf.length : 0),
  );
  const change = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "offset") next.delete("offset");
    setParams(next);
  };
  const back = new URLSearchParams(params);
  back.delete("group");
  back.delete("offset");
  return (
    <section className="library-group-shelf" aria-label={`Library ${kind}`}>
      {group && (
        <Link className="back-link" to={`?${back}`}>
          <ArrowLeft size={16} /> All {kind}
        </Link>
      )}
      <div className="section-heading">
        <div>
          <h2>{group || `${title} in your collection`}</h2>
          <p className="muted">
            {group
              ? `Books ${kind === "authors" ? "by this author" : "in this series"} in your libraries.`
              : kind === "authors"
                ? "Explore the writers on your shelves."
                : "See the stories you’re collecting, one series at a time."}
          </p>
        </div>
        {active.data && !active.error && (
          <span className="count">
            {total}{" "}
            {group
              ? total === 1
                ? "book"
                : "books"
              : kind === "authors" && total === 1
                ? "author"
                : kind}
          </span>
        )}
      </div>
      <LibraryToolbar
        label={`Search ${kind}`}
        placeholder={kind === "authors" ? "Search authors" : "Search series"}
        q={group ? "" : q}
        onSearch={(value) => change("q", value)}
        medium={medium}
        onMedium={(value) => change("medium", value)}
        libraries={libraries}
        libraryId={libraryId || ""}
        onLibrary={(value) => change("library", value)}
        following={onlyFollowing}
        onFollowing={
          kind === "authors" && canEdit
            ? (on) => change("following", on ? "1" : "")
            : undefined
        }
        onClear={
          q || medium !== "any" || libraryId || onlyFollowing
            ? () => setParams({ view: kind, ...(group ? { group } : {}) })
            : null
        }
      />
      <Notice error={active.error} />
      {active.isPending && <Loading />}
      {active.error && (
        <button onClick={() => active.refetch()} disabled={active.isFetching}>
          Retry {kind}
        </button>
      )}
      {!active.error && active.data && (
        <>
          {group ? (
            kind === "authors" ? (
              <AuthorSections name={group} works={shelf} medium={medium} />
            ) : (
              <div className="book-grid library-grid">
                {shelf.map((work) => (
                  <BookCard key={work.id} work={work} medium={medium} />
                ))}
              </div>
            )
          ) : (
            <div className="library-group-grid">
              {query.data?.items.map((item) => {
                const next = new URLSearchParams(params);
                next.set("group", item.name);
                next.delete("offset");
                if (kind === "authors")
                  return (
                    <AuthorTile
                      key={item.key}
                      item={item}
                      to={`?${next}`}
                      canEdit={canEdit}
                      onlyFollowing={onlyFollowing}
                    />
                  );
                return (
                  <article className="library-group-card" key={item.key}>
                    <Link
                      to={`?${next}`}
                      className="library-group-link"
                      aria-label={`${item.name}, ${item.book_count} ${item.book_count === 1 ? "book" : "books"} in your collection`}
                    >
                      <div className="library-group-art" aria-hidden="true">
                        <GroupPortrait key={item.key} item={item} kind={kind} />
                        <div className="library-group-covers">
                          {item.books.map((work) => (
                            <BookCover
                              actions={false}
                              key={work.id}
                              title={work.title}
                              work={work}
                              medium="ebook"
                            />
                          ))}
                        </div>
                      </div>
                      <div className="library-group-caption">
                        <div>
                          <h3>{item.name}</h3>
                          <p>
                            {item.book_count}{" "}
                            {item.book_count === 1 ? "book" : "books"} in your
                            collection
                          </p>
                        </div>
                        <ArrowUpRight size={18} aria-hidden="true" />
                      </div>
                    </Link>
                    {kind === "series" && item.external_id && (
                      <Link
                        className="library-group-profile"
                        to={`/series/hardcover/${encodeURIComponent(item.external_id)}`}
                      >
                        Explore full series →
                      </Link>
                    )}
                  </article>
                );
              })}
            </div>
          )}
          {!active.data.items.length && (
            <Empty
              title={group ? "No books match this view" : `No ${kind} to show`}
            >
              {q || medium !== "any" || libraryId || offset
                ? "Try clearing the filters."
                : kind === "series"
                  ? "Series appear when books in your libraries have series metadata. You can check a book’s metadata from its detail page."
                  : "Authors appear here when matched books are available in your libraries."}
            </Empty>
          )}
          <InfiniteScroll query={active} />
        </>
      )}
    </section>
  );
}

function GroupPortrait({
  item,
  kind,
}: {
  item: components["schemas"]["LibraryGroup"];
  kind: Kind;
}) {
  const query = useReaderDetails(item.hardcover_book_id || undefined);
  const [failed, setFailed] = useState<string>();
  const normalize = (name: string) =>
    name.trim().replace(/\s+/g, " ").toLowerCase();
  const authors = query.data?.authors || [];
  const author =
    kind === "authors"
      ? authors.find(
          (author) => normalize(author.name) === normalize(item.name),
        )
      : authors.find((author) => author.image_url) || authors[0];
  const src = author?.image_url;
  return (
    <span className="library-group-portrait">
      {src && src !== failed ? (
        <img
          src={src}
          alt={author.name}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(src)}
        />
      ) : (
        <UserRound size={32} />
      )}
    </span>
  );
}

function AuthorTile({
  item,
  to,
  canEdit,
  onlyFollowing,
}: {
  item: components["schemas"]["LibraryGroup"];
  to: string;
  canEdit: boolean;
  onlyFollowing: boolean;
}) {
  const query = useReaderDetails(item.hardcover_book_id || undefined);
  const following = useFollowing();
  const [failed, setFailed] = useState<string>();
  const norm = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
  const author = (query.data?.authors || []).find(
    (a) => norm(a.name) === norm(item.name),
  );
  const externalId = author?.external_id;
  const follow = externalId
    ? (Array.isArray(following.data) ? following.data : []).find(
        (f) => f.source_kind === "author" && f.external_id === externalId,
      )
    : undefined;
  const src = author?.image_url;
  const count = `${item.book_count} ${item.book_count === 1 ? "book" : "books"} in your collection`;
  if (onlyFollowing && !follow) return null;
  return (
    <article className="library-group-card library-author-tile">
      <div className="library-group-art">
        <div className="library-author-side">
          <span className="library-group-portrait">
            {src && src !== failed ? (
              <img
                src={src}
                alt={item.name}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setFailed(src)}
              />
            ) : (
              <UserRound size={32} />
            )}
          </span>
          {canEdit && externalId && (
            <FollowCatalog
              kind="author"
              externalId={externalId}
              name={item.name}
              compact
            />
          )}
        </div>
        <Link
          to={to}
          className="library-group-covers"
          aria-hidden="true"
          tabIndex={-1}
        >
          {item.books.map((work) => (
            <BookCover
              actions={false}
              key={work.id}
              title={work.title}
              work={work}
              medium="ebook"
            />
          ))}
        </Link>
      </div>
      <div className="library-author-details">
        <Link
          to={to}
          className="library-author-name"
          aria-label={`${item.name}, ${count}`}
        >
          <h3>{item.name}</h3>
          <ArrowUpRight size={18} aria-hidden="true" />
        </Link>
        <p className="library-author-count">{count}</p>
        {author?.bio && <p className="library-author-bio">{author.bio}</p>}
        {author?.bio && externalId && (
          <Link
            className="reader-action-link"
            to={`/authors/hardcover/${externalId}`}
          >
            Read biography →
          </Link>
        )}
        {canEdit && follow && (
          <>
            <DownloadAllChoice externalId={externalId!} name={item.name} />
          </>
        )}
      </div>
    </article>
  );
}

const CREDIT_SPLIT = /\s*(?:[;&]|,(?!\s*(?:jr|sr|ii|iii|iv)\b)|\s+and\s+)\s*/i;

function credits(authors: string[]) {
  return authors
    .flatMap((value) => value.split(CREDIT_SPLIT))
    .map((value) => value.trim())
    .filter(Boolean);
}

const sameName = (a: string, b: string) =>
  a.toLowerCase().replace(/\s+/g, " ") === b.toLowerCase().replace(/\s+/g, " ");

type ShelfWork = components["schemas"]["WorkView"];
const normalize = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .trim()
    .replace(/\s+/g, " ");

// Keep a real work link that serves every displayed format. Never fabricate
// availability across two records or change the server's pagination offsets.
function distinctShelf(works: ShelfWork[]) {
  const buckets = new Map<string, ShelfWork[]>();
  const seen = new Set<string>();
  for (const work of works) {
    if (seen.has(work.id)) continue;
    seen.add(work.id);
    const names = [
      ...new Set(credits(work.authors || []).map(normalize)),
    ].sort();
    const key = names.length
      ? JSON.stringify([normalize(work.title), names])
      : work.id;
    const bucket = buckets.get(key) ?? [];
    bucket.push(work);
    buckets.set(key, bucket);
  }
  const covers = (a: ShelfWork, b: ShelfWork) =>
    (["ebook", "audio"] as const).every(
      (format) =>
        !b.availability[format] ||
        (a.availability[format] &&
          (!a.availability[`${format}_stale`] ||
            b.availability[`${format}_stale`])),
    );
  return [...buckets.values()].flatMap((bucket) => {
    const languages = new Set(
      bucket.map((w) => w.language?.toLowerCase()).filter(Boolean),
    );
    const kept: ShelfWork[] = [];
    for (const work of bucket) {
      const compatible = (other: ShelfWork) =>
        languages.size <= 1 ||
        other.language?.toLowerCase() === work.language?.toLowerCase();
      if (kept.some((other) => compatible(other) && covers(other, work)))
        continue;
      for (let i = kept.length - 1; i >= 0; i--) {
        if (compatible(kept[i]) && covers(work, kept[i])) kept.splice(i, 1);
      }
      kept.push(work);
    }
    return kept;
  });
}

/** The author's own books first, then one section per co-author. */
function AuthorSections({
  name,
  works,
  medium,
}: {
  name: string;
  works: components["schemas"]["WorkView"][];
  medium: Parameters<typeof BookCard>[0]["medium"];
}) {
  const own: typeof works = [];
  const others = new Map<string, typeof works>();
  for (const work of works) {
    const partners = credits(work.authors || []).filter(
      (credit, index, all) =>
        !sameName(credit, name) &&
        all.findIndex((value) => sameName(value, credit)) === index,
    );
    if (!partners.length) own.push(work);
    else
      for (const partner of partners)
        others.set(partner, [...(others.get(partner) || []), work]);
  }
  const grid = (items: typeof works) => (
    <div className="book-grid library-grid">
      {items.map((work) => (
        <BookCard key={work.id} work={work} medium={medium} />
      ))}
    </div>
  );
  return (
    <>
      {own.length > 0 && grid(own)}
      {[...others.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([partner, items]) => (
          <section className="author-coauthor" key={partner}>
            <h3>Also written with {partner}</h3>
            {grid(items)}
          </section>
        ))}
    </>
  );
}
