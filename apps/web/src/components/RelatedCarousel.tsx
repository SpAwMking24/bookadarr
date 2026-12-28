import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Play } from "lucide-react";
import { Link } from "react-router-dom";
import { api, result, type Work } from "../api/client";
import { browseCache } from "../queryPolicies";
import BookCover from "./BookCover";
import { useCardSnapshot, type CardPreview } from "./BookLink";

type CarouselEntry = {
  key: string;
  title: string;
  cover?: string | null;
  work?: Work | null;
  providerBook?: { provider: string; external_id: string };
  to: string;
  current?: boolean;
  preview?: CardPreview;
};

/** NovelNest-style horizontal shelf carousel below a book, with the selected book slightly larger. */
export default function RelatedCarousel({
  work,
  title,
  authors,
  hardcoverId,
}: {
  work?: Work | null;
  cover?: string | null;
  /** Needed when the book is not in the catalog yet. */
  title?: string;
  authors?: string[];
  hardcoverId?: string;
}) {
  const remember = useCardSnapshot();
  const bookTitle = work?.title ?? title ?? "";
  const bookAuthors = work?.authors ?? authors ?? [];
  const related = useQuery({
    queryKey: ["discovery", "related", work?.id ?? `hardcover:${hardcoverId}`],
    ...browseCache,
    enabled: !!work || !!hardcoverId,
    staleTime: 60_000,
    retry: false,
    queryFn: async () =>
      work
        ? result(
            await api.GET("/api/discovery/related/{work_id}", {
              params: { path: { work_id: work.id } },
            }),
          )
        : result(
            await api.GET("/api/discovery/related/hardcover/{external_id}", {
              params: { path: { external_id: hardcoverId! } },
            }),
          ),
  });

  const track = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  const primaryAuthor = bookAuthors[0] || "";
  const needsFallback =
    !related.isPending && (related.data?.items?.length || 0) < 3;

  const byAuthor = useQuery({
    queryKey: ["works", "carousel-author", primaryAuthor],
    enabled: needsFallback && !!primaryAuthor,
    staleTime: 60_000,
    queryFn: async () =>
      result(
        await api.GET("/api/catalog/works", {
          params: { query: { q: primaryAuthor, limit: 12 } },
        }),
      ),
  });

  const recentCatalog = useQuery({
    queryKey: ["works", "carousel-recent"],
    enabled: needsFallback,
    staleTime: 60_000,
    queryFn: async () =>
      result(
        await api.GET("/api/catalog/works", {
          params: { query: { limit: 12 } },
        }),
      ),
  });

  const norm = (t: string) =>
    t
      .toLowerCase()
      .replace(/^[\d\s.#:-]+/, "")
      .replace(/\(.*?\)/g, "")
      .trim();
  const seen = new Set<string>([
    ...(work ? [work.id] : []),
    bookTitle.toLowerCase(),
    norm(bookTitle),
  ]);
  const others: CarouselEntry[] = [];

  for (const item of related.data?.items || []) {
    const id =
      item.work?.id || `${item.book.provider}:${item.book.external_id}`;
    if (
      seen.has(id) ||
      seen.has(item.book.title.toLowerCase()) ||
      seen.has(norm(item.book.title))
    )
      continue;
    seen.add(id);
    seen.add(norm(item.book.title));
    others.push({
      key: id,
      title: item.book.title,
      cover: item.book.cover_url,
      work: item.work,
      preview: item.book,
      providerBook: item.book.external_id
        ? { provider: item.book.provider, external_id: item.book.external_id }
        : undefined,
      to: item.work
        ? `/books/${item.work.id}`
        : item.book.provider && item.book.external_id
          ? `/discover/books/${item.book.provider}/${encodeURIComponent(item.book.external_id)}`
          : `/search?q=${encodeURIComponent(item.book.title)}`,
    });
  }

  for (const list of [byAuthor.data?.items, recentCatalog.data?.items]) {
    for (const w of list || []) {
      if (others.length >= 10) break;
      if (
        seen.has(w.id) ||
        seen.has(w.title.toLowerCase()) ||
        seen.has(norm(w.title))
      )
        continue;
      seen.add(w.id);
      seen.add(norm(w.title));
      others.push({
        key: w.id,
        title: w.title,
        cover: w.cover_url,
        work: w,
        to: `/books/${w.id}`,
      });
    }
  }

  const entries = others;

  // Arrows appear only on the side that still has books out of view.
  useEffect(() => {
    const element = track.current;
    if (!element) return;
    const update = () =>
      setMore({
        left: element.scrollLeft > 4,
        right:
          element.scrollLeft + element.clientWidth < element.scrollWidth - 4,
      });
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [entries.length]);
  const slide = (direction: -1 | 1) =>
    track.current?.scrollBy({
      left: direction * track.current.clientWidth * 0.8,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });

  if (entries.length === 0) return null;
  return (
    <section className="nn-carousel-section" aria-label="Related books">
      <h2 className="nn-carousel-heading">Related books</h2>
      <div
        className="nn-carousel-frame"
        data-left={more.left || undefined}
        data-right={more.right || undefined}
      >
        <div className="nn-carousel" role="list" ref={track}>
          {entries.map((entry) => (
            <Link
              key={entry.key}
              role="listitem"
              to={entry.to}
              onClick={() => remember(entry.work, entry.preview)}
              aria-current={entry.current ? "page" : undefined}
              className={`nn-carousel-item${entry.current ? " is-current" : ""}`}
            >
              <div className="nn-carousel-cover">
                <BookCover
                  title={entry.title}
                  cover={entry.cover}
                  work={entry.work}
                  providerBook={entry.providerBook}
                  actions={false}
                />
                {entry.current && work?.availability.audio && (
                  <span className="nn-carousel-play" aria-hidden="true">
                    <Play size={14} fill="currentColor" />
                  </span>
                )}
              </div>
              <span className="nn-carousel-title" title={entry.title}>
                {entry.title}
              </span>
            </Link>
          ))}
        </div>
        {more.left && (
          <button
            type="button"
            className="nn-carousel-arrow is-left"
            aria-label="Show previous related books"
            onClick={() => slide(-1)}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        )}
        {more.right && (
          <button
            type="button"
            className="nn-carousel-arrow is-right"
            aria-label="Show more related books"
            onClick={() => slide(1)}
          >
            <ChevronRight size={22} aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  );
}
