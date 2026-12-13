import { usePagedQuery } from "../hooks/usePagedQuery";
import { browseCache, refreshPending } from "../queryPolicies";
import InfiniteScroll from "../components/InfiniteScroll";
import BookLink from "../components/BookLink";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, UserRound } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { api, result } from "../api/client";
import { BookCard, Loading, Notice } from "../components";
import BookCover from "../components/BookCover";

import FollowCatalog, {
  DownloadAllChoice,
  useFollowing,
} from "../components/FollowCatalog";
import { FollowFilterEditor } from "../components/FollowFilters";

export default function AuthorDetail({ canEdit }: { canEdit: boolean }) {
  const { externalId = "" } = useParams();
  return (
    <AuthorContent key={externalId} externalId={externalId} canEdit={canEdit} />
  );
}
function AuthorContent({
  externalId,
  canEdit,
}: {
  externalId: string;
  canEdit: boolean;
}) {
  const [bioOpen, setBioOpen] = useState(false);
  const [sort, setSort] = useState<"date" | "title">("date");
  const [imageFailed, setImageFailed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const query = usePagedQuery({
    queryKey: ["author", externalId],
    ...browseCache,
    refetchInterval: refreshPending,
    queryFn: async (page, signal) => {
      const data = result(
        await api.GET("/api/metadata/authors/hardcover/{external_id}", {
          params: { path: { external_id: externalId }, query: { page } },
          signal,
        }),
      );
      return { ...data, items: data.books };
    },
    next: (last, pages) =>
      last.has_more && pages.length < 100 ? pages.length + 1 : undefined,
    staleTime: 300_000,
    retry: false,
  });
  const author = query.data?.author;
  const following = useFollowing();
  const existingFollow = following.data?.find(
    (f) => f.source_kind === "author" && f.external_id === externalId,
  );
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [author?.external_id]);
  if (query.isPending) return <Loading />;
  if (!query.data || !author)
    return (
      <section className="reader-page">
        <Link to="/" className="back-link">
          <ArrowLeft size={16} /> Back to catalog
        </Link>
        <h1>Author details unavailable</h1>
        <Notice error={query.error} />
        <button onClick={() => query.refetch()} disabled={query.isFetching}>
          Try again
        </button>
        <Link to="/metadata">Catalog connection settings</Link>
      </section>
    );
  const data = query.data;
  const knownWorks = Object.assign(
    {},
    ...(query.loadedPages || []).map((p) => p.known_works || {}),
  );
  const sorted =
    sort === "title"
      ? [...data.items].sort((a, b) =>
          a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
        )
      : data.items;
  return (
    <article className="reader-page catalog-reader entity-detail">
      <div className="book-topbar">
        <Link to="/" className="back-link">
          <ArrowLeft size={16} /> Back to catalog
        </Link>
      </div>
      <header className="entity-hero">
        <div className="author-portrait">
          {author.image_url && !imageFailed ? (
            <img
              src={author.image_url}
              alt={author.name}
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
            />
          ) : (
            <UserRound size={72} aria-hidden="true" />
          )}
        </div>
        <div className="entity-hero-copy">
          <p className="eyebrow">THE AUTHOR</p>
          <h1 ref={heading} tabIndex={-1}>
            {author.name}
          </h1>
          {author.bio && (
            <>
              <p
                id="author-bio"
                className={bioOpen ? "entity-bio-full" : "entity-bio-preview"}
              >
                {author.bio}
              </p>
              <button
                type="button"
                className="entity-bio-more"
                aria-expanded={bioOpen}
                aria-controls="author-bio"
                onClick={() => setBioOpen(!bioOpen)}
              >
                {bioOpen ? "Less" : "More"}
              </button>
            </>
          )}
          {canEdit && (
            <div className="entity-hero-actions">
              {canEdit && (
                <FollowCatalog
                  kind="author"
                  externalId={externalId}
                  name={author.name}
                />
              )}
            </div>
          )}
          {canEdit && existingFollow && (
            <FollowFilterEditor
              key={
                existingFollow.list_id +
                ":" +
                existingFollow.subscription.generation
              }
              follow={existingFollow}
            />
          )}
        </div>
      </header>
      {data.warning && (
        <p className="notice" role="status">
          {data.warning}
        </p>
      )}
      <div>
        {
          <section className="book-tab-section">
            <div className="book-tab-heading author-books-heading">
              <h2 className="sr-only">Books</h2>
              <label className="author-books-sort">
                <span className="sr-only">Sort books</span>
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as "date" | "title")}
                >
                  <option value="date">Publication date</option>
                  <option value="title">A to Z</option>
                </select>
              </label>
              {canEdit && (
                <DownloadAllChoice externalId={externalId} name={author.name} />
              )}
            </div>
            <div className="entity-book-grid">
              {sorted.map((book) => {
                const work = knownWorks[book.external_id];
                return work ? (
                  <BookCard
                    key={book.external_id}
                    work={work}
                    cover={book.cover_url}
                    hideAuthor
                  />
                ) : (
                  <BookLink
                    key={book.external_id}
                    className="book-card discovery-book"
                    to={`/discover/books/hardcover/${book.external_id}`}
                    aria-label={`View ${book.title}`}
                  >
                    <BookCover
                      title={book.title}
                      cover={book.cover_url}
                      providerBook={{
                        provider: "hardcover",
                        external_id: book.external_id,
                      }}
                    />
                    <h3>{book.title}</h3>
                    <p>{book.publication_year || "Publication date unknown"}</p>
                  </BookLink>
                );
              })}
            </div>
            {!data.items.length && (
              <p className="notice">
                No books are available on this page. Check back as the catalog
                grows.
              </p>
            )}
            <InfiniteScroll query={query} />
          </section>
        }
      </div>
    </article>
  );
}
