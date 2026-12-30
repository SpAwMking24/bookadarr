import { useEffect, useRef, useState } from "react";
import { plainRequest } from "../api/readingApps";
import { useDiscovery } from "./PodcastDiscover";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, result } from "../api/client";
import { browseCache } from "../queryPolicies";
import { coverImage } from "../coverImages";
import { useCollections } from "./DiscoveryCollections";
import { useMediaGenres } from "./MixedShelf";
import { ArrowRight, ArrowUp, Newspaper, Podcast } from "lucide-react";

import { GENRES, GenreStack } from "./GenreStack";
export { GENRES } from "./GenreStack";

/** Words that place a book or collection in each genre tile. */
const GENRE_TERMS: Record<string, string[]> = {
  romance: ["romance", "romantasy"],
  mystery: ["mystery", "detective", "whodunit"],
  fantasy: ["fantasy", "romantasy"],
  "science-fiction": ["science fiction", "science-fiction", "sci-fi", "scifi"],
  crime: ["crime", "mystery", "detective"],
  horror: ["horror"],
  thriller: ["thriller", "suspense", "mystery"],
  history: ["history", "historical"],
};

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2)
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

type HighlightAuthor = {
  name: string;
  external_id?: string | null;
  image_url?: string | null;
};

export function AuthorAvatar({ author }: { author: HighlightAuthor }) {
  const [failed, setFailed] = useState(false);
  const src =
    author.image_url && !failed
      ? `/api/catalog/cover-image?url=${encodeURIComponent(author.image_url)}`
      : null;
  return (
    <span className="nn-author-avatar" aria-hidden="true">
      {src ? (
        <img
          className="nn-author-photo"
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        initials(author.name)
      )}
    </span>
  );
}

type TrendingAuthor = HighlightAuthor & { genres: string[] };

/** Authors of the trending books, with the genres their books carry. */
export function useTrendingAuthors(pages: number) {
  const queries = useQueries({
    queries: Array.from({ length: pages }, (_, i) => ({
      queryKey: ["trending-authors", i + 1],
      ...browseCache,
      staleTime: 300_000,
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        result(
          await api.GET("/api/discovery/hardcover/{shelf}", {
            signal,
            params: { path: { shelf: "trending" }, query: { page: i + 1 } },
          }),
        ),
    })),
  });
  const seen = new Map<string, TrendingAuthor>();
  for (const q of queries) {
    for (const item of q.data?.items || []) {
      const genres = (item.book.genres || []).map((g) => g.toLowerCase());
      const names: HighlightAuthor[] = [
        ...(item.book.author_profiles || []).map((p) => ({
          name: (p.name || "").trim(),
          external_id: p.external_id,
          image_url: p.image_url,
        })),
        ...(item.book.authors || []).map((n) => ({ name: n.trim() })),
      ];
      for (const a of names) {
        if (!a.name) continue;
        const key = a.name.toLowerCase();
        const existing = seen.get(key);
        if (!existing) seen.set(key, { ...a, genres: [...genres] });
        else {
          existing.external_id ||= a.external_id;
          existing.image_url ||= a.image_url;
          for (const g of genres)
            if (!existing.genres.includes(g)) existing.genres.push(g);
        }
      }
    }
  }
  return {
    authors: Array.from(seen.values()),
    loading: queries.some((q) => q.isPending),
  };
}

export function authorHasGenre(author: TrendingAuthor, slug: string) {
  const terms = GENRE_TERMS[slug] || [slug.replace(/-/g, " ")];
  return author.genres.some((g) => terms.some((t) => g.includes(t)));
}

function MediaStack({ name, podcast }: { name: string; podcast: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const shows = useDiscovery(name, visible && podcast);
  const magazines = useQuery({
    queryKey: ["magazines", "discovery", name],
    enabled: visible && !podcast,
    queryFn: () =>
      plainRequest<{ cover?: string; rank: number }[]>(
        "/magazines/discovery/" + encodeURIComponent(name),
      ),
    retry: false,
    staleTime: 21600000,
  });
  const covers = podcast
    ? (shows.data?.popular || []).flatMap((s) =>
        s.artwork_url ? [s.artwork_url] : [],
      )
    : [...(Array.isArray(magazines.data) ? magazines.data : [])]
        .sort((a, b) => a.rank - b.rank)
        .flatMap((m) => (m.cover ? [coverImage(m.cover)] : []));
  return (
    <span ref={ref} className="genre-art" aria-hidden="true">
      <GenreStack covers={covers.slice(0, 10)} square={podcast} />
    </span>
  );
}

/** Featured authors and genre tiles across formats. */
export default function DiscoverHighlights({
  authorsOnly = false,
  format,
}: { authorsOnly?: boolean; format?: "ebook" | "magazine" | "podcast" } = {}) {
  const allowShows = !authorsOnly && (!format || format === "podcast");
  const allowMags = !authorsOnly && (!format || format === "magazine");
  const genres = useMediaGenres(allowShows, allowMags);
  const magazines = allowMags ? genres.magazines : [];
  const shows = allowShows ? genres.shows : [];
  const books = !format || format === "ebook";
  const [expanded, setExpanded] = useState(false);
  const media = [
    ...magazines.map((name) => ({
      name,
      type: "Magazines",
      Icon: Newspaper,
      to: "/discover?view=magazines&genre=" + encodeURIComponent(name),
    })),
    ...shows.map((name) => ({
      name,
      type: "Podcasts",
      Icon: Podcast,
      to: "/discover?view=podcasts&category=" + encodeURIComponent(name),
    })),
  ];
  const extra = expanded
    ? media
    : format
      ? media.slice(0, 4)
      : media.filter((_, i) => i === 0 || i === magazines.length);
  const trending = useQuery({
    queryKey: ["discover-hero"],
    ...browseCache,
    enabled: books,
    staleTime: 300_000,
    retry: false,
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/discovery/hardcover/{shelf}", {
          signal,
          params: { path: { shelf: "trending" }, query: { page: 1 } },
        }),
      ),
  });

  const items = trending.data?.items || [];
  // More authors than one row holds; the row shows as many as the screen fits.
  const authors = useTrendingAuthors(authorsOnly ? 2 : 0).authors.slice(0, 40);

  const collections = useCollections({ limit: 100 });
  // Two or three covers that really belong to the genre, rotated daily so the
  // tiles stay fresh. Nothing unrelated is shown when a genre has no books yet.
  function coversForGenre(slug: string, idx: number) {
    const terms = GENRE_TERMS[slug] || [slug.replace(/-/g, " ")];
    const hit = (text: string) =>
      terms.some((term) => text.toLowerCase().includes(term));
    const pool: string[] = [];
    for (const c of collections.data?.items || []) {
      if (c.genres.some((g) => hit(g)) || hit(c.category || "") || hit(c.title))
        pool.push(...c.covers.map((cover) => coverImage(cover)));
    }
    for (const i of items)
      if (i.book.cover_url && i.book.genres.some((g) => hit(g)))
        pool.push(i.book.cover_url);
    const unique = Array.from(new Set(pool));
    if (unique.length <= 3) return unique;
    const day = Math.floor(Date.now() / 86_400_000);
    const start = (day * 3 + idx) % unique.length;
    return [0, 1, 2].map((n) => unique[(start + n) % unique.length]);
  }

  return (
    <div className="nn-highlights">
      {authorsOnly && authors.length > 0 && (
        <section className="nn-section" aria-label="Featured authors">
          <div className="nn-section-head">
            <h2>Authors</h2>
          </div>
          <div className="nn-authors">
            {authors.map((author) => (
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
          <Link className="discover-more" to="/discover?view=authors">
            View all <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </section>
      )}
      {!authorsOnly && (
        <section className="nn-section" aria-label="Browse genres">
          <div className="nn-section-head">
            <h2>Genres</h2>
          </div>
          <div className="nn-genres">
            {extra.map(({ type, name, Icon, to }, idx) => (
              <Link
                key={to}
                to={to}
                className="nn-genre-tile media-genre"
                style={{ background: GENRES[(idx + 2) % GENRES.length].bg }}
              >
                <span className="nn-genre-label">
                  <small>
                    <Icon size={15} aria-hidden="true" />
                    {type}
                  </small>
                  {name}
                </span>
                <MediaStack name={name} podcast={type === "Podcasts"} />
              </Link>
            ))}
            {books &&
              GENRES.slice(0, expanded ? undefined : 4 - extra.length).map(
                (genre, idx) => {
                  const covers = coversForGenre(genre.slug, idx);
                  return (
                    <Link
                      key={genre.slug}
                      className="nn-genre-tile"
                      style={{ background: genre.bg }}
                      to={`/discover?view=browse&genre=${encodeURIComponent(genre.slug)}`}
                    >
                      <span className="nn-genre-label">{genre.label}</span>
                      <GenreStack covers={covers} />
                    </Link>
                  );
                },
              )}
          </div>
          {books || media.length > 4 ? (
            <button
              type="button"
              className="discover-more"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? (
                <>
                  Show less <ArrowUp size={16} aria-hidden="true" />
                </>
              ) : (
                <>
                  View all <ArrowRight size={16} aria-hidden="true" />
                </>
              )}
            </button>
          ) : (
            <Link
              className="discover-more"
              to={
                format === "podcast"
                  ? "/discover?view=podcasts"
                  : "/discover?view=magazines"
              }
            >
              View all <ArrowRight size={16} aria-hidden="true" />
            </Link>
          )}
        </section>
      )}
    </div>
  );
}
