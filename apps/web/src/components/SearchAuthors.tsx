import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, UserRound } from "lucide-react";
import BookCover from "./BookCover";
import { useReaderDetails } from "./BookReaderDetails";
import "../entity-details.css";

export type SearchAuthor = {
  name: string;
  books: Array<{
    title: string;
    cover_url?: string | null;
    provider: string;
    external_id: string;
  }>;
};

const norm = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** Authors whose name matches the search, with the books found for each. */
export function matchingAuthors(
  query: string,
  items: Array<{
    title: string;
    authors?: string[] | null;
    cover_url?: string | null;
    provider: string;
    external_id: string;
  }>,
  max = 6,
): SearchAuthor[] {
  const words = norm(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const found = new Map<string, SearchAuthor>();
  for (const item of items) {
    for (const name of item.authors || []) {
      const lower = norm(name);
      if (!words.every((w) => lower.includes(w))) continue;
      const entry = found.get(lower) || { name, books: [] };
      entry.books.push(item);
      found.set(lower, entry);
    }
  }
  return [...found.values()]
    .sort((a, b) => b.books.length - a.books.length)
    .slice(0, max);
}

function AuthorResult({ author }: { author: SearchAuthor }) {
  const first = author.books.find((b) => b.provider === "hardcover");
  const details = useReaderDetails(first?.external_id || undefined);
  const [failed, setFailed] = useState<string>();
  const profile = (details.data?.authors || []).find(
    (a) => norm(a.name) === norm(author.name),
  );
  const src = profile?.image_url;
  const to = profile?.external_id
    ? `/authors/hardcover/${profile.external_id}`
    : `/search?q=${encodeURIComponent(author.name)}`;
  const count = `${author.books.length} ${author.books.length === 1 ? "book" : "books"} found`;
  return (
    <article className="library-group-card library-author-tile">
      <div className="library-group-art">
        <div className="library-author-side">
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
        </div>
        <Link to={to} className="library-group-covers" aria-hidden="true" tabIndex={-1}>
          {author.books.slice(0, 4).map((book) => (
            <BookCover
              actions={false}
              key={`${book.provider}:${book.external_id}`}
              title={book.title}
              cover={book.cover_url}
            />
          ))}
        </Link>
      </div>
      <div className="library-author-details">
        <Link to={to} className="library-author-name" aria-label={`${author.name}, ${count}`}>
          <h3>{author.name}</h3>
          <ArrowUpRight size={18} aria-hidden="true" />
        </Link>
        <p className="library-author-count">{count}</p>
        {profile?.bio && <p className="library-author-bio">{profile.bio}</p>}
      </div>
    </article>
  );
}

export default function SearchAuthors({ authors }: { authors: SearchAuthor[] }) {
  if (!authors.length) return null;
  return (
    <section aria-label="Authors">
      <div className="section-heading">
        <h2>Authors</h2>
      </div>
      <div className="library-group-grid">
        {authors.map((author) => (
          <AuthorResult key={norm(author.name)} author={author} />
        ))}
      </div>
    </section>
  );
}
