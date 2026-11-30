import { useState } from "react";
import { Link } from "react-router-dom";
import ContentSkeleton from "./ContentSkeleton";
import {
  AuthorAvatar,
  GENRES,
  authorHasGenre,
  useTrendingAuthors,
} from "./DiscoverHighlights";

/** Authors to explore, filtered by the genre they write in. */
export default function AuthorsBrowse() {
  const [genre, setGenre] = useState("");
  const { authors, loading } = useTrendingAuthors(5);
  const shown = genre
    ? authors.filter((author) => authorHasGenre(author, genre))
    : authors;
  return (
    <section className="nn-authors-page" aria-label="Authors">
      <div className="nn-section-head">
        <h2>Authors</h2>
      </div>
      <div className="library-media-chips" role="group" aria-label="Genre">
        <button
          type="button"
          aria-pressed={genre === ""}
          onClick={() => setGenre("")}
        >
          All
        </button>
        {GENRES.map((g) => (
          <button
            key={g.slug}
            type="button"
            aria-pressed={genre === g.slug}
            onClick={() => setGenre(g.slug)}
          >
            {g.label}
          </button>
        ))}
      </div>
      {loading && !authors.length && <ContentSkeleton />}
      {!loading && !shown.length && (
        <p className="muted">No authors found for this genre yet.</p>
      )}
      <div className="nn-authors-grid">
        {shown.map((author) => (
          <Link
            key={author.name}
            className="nn-author"
            to={
              author.external_id
                ? `/authors/hardcover/${encodeURIComponent(author.external_id)}`
                : `/search?q=${encodeURIComponent(author.name)}`
            }
          >
            <AuthorAvatar author={author} />
            <span className="nn-author-name">{author.name}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
