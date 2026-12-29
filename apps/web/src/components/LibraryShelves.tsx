import { useEffect, useRef } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  BookOpen,
  BookCopy,
  CalendarDays,
  Headphones,
  Library,
  Newspaper,
  Podcast,
  Users,
} from "lucide-react";
import { api, result, type Work } from "../api/client";
import {
  podcastRequest,
  podcastsKey,
  type PodcastOverview,
} from "../api/podcasts";
import { plainRequest } from "../api/readingApps";
import { coverImage } from "../coverImages";
import { GENRES, GenreStack } from "./GenreStack";
import type { PageTab } from "./PageTabs";

function art(w: Work, medium: "audio" | "ebook") {
  return w.cover_url
    ? coverImage(w.cover_url)
    : "/api/catalog/works/" + w.id + "/cover?medium=" + medium;
}

export default function LibraryShelves({
  tabs,
  online,
  podcasts,
}: {
  tabs: PageTab[];
  online: boolean;
  podcasts: boolean;
}) {
  const nav = useRef<HTMLElement>(null);
  const current = tabs.find((t) => t.current)?.label;
  useEffect(() => {
    const row = nav.current;
    const selected = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (row && selected && row.scrollWidth > row.clientWidth) {
      row.scrollLeft =
        selected.offsetLeft - (row.clientWidth - selected.offsetWidth) / 2;
    }
  }, [current]);
  const options = { enabled: online, staleTime: 300000, retry: false };
  const books = useQueries({
    queries: (["ebook", "audio"] as const).map((medium) => ({
      ...options,
      queryKey: ["library-shelf-art", medium],
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        result(
          await api.GET("/api/library/books", {
            signal,
            params: { query: { medium, sort: "recent", offset: 0, limit: 6 } },
          }),
        ),
    })),
  });
  const groups = useQueries({
    queries: (["authors", "series"] as const).map((kind) => ({
      ...options,
      queryKey: ["library-shelf-art", kind],
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        result(
          await api.GET("/api/library/groups/{kind}", {
            signal,
            params: { path: { kind }, query: { limit: 4, offset: 0 } },
          }),
        ),
    })),
  });
  const saved = useQuery({
    ...options,
    queryKey: ["magazines", "saved"],
    queryFn: () => plainRequest<{ cover?: string }[]>("/magazines"),
  });
  const shows = useQuery({
    ...options,
    enabled: online && podcasts,
    queryKey: podcastsKey,
    queryFn: () => podcastRequest<PodcastOverview>(),
  });
  const ebooks = (books[0].data?.items || []).map((w) => art(w, "ebook"));
  const audio = (books[1].data?.items || []).map((w) => art(w, "audio"));
  const grouped = groups.map((q) =>
    (q.data?.items || [])
      .flatMap((g) => g.books?.slice(0, 1) || [])
      .map((w) => art(w, w.availability?.ebook ? "ebook" : "audio")),
  );
  const magazines = Array.isArray(saved.data)
    ? saved.data.flatMap((i) => (i.cover ? [coverImage(i.cover)] : []))
    : [];
  const podcastsArt = podcasts
    ? [
        ...(shows.data?.following || []),
        ...(shows.data?.started || []),
        ...(shows.data?.fresh || []),
      ].flatMap((p) => (p.artwork_url ? [p.artwork_url] : []))
    : [];
  const shelves: Record<string, [typeof BookOpen, string[], number]> = {
    "All books": [
      Library,
      ebooks
        .flatMap((e, i) => [e, audio[i]])
        .concat(audio)
        .filter(Boolean),
      0,
    ],
    Ebooks: [BookOpen, ebooks, 1],
    Audiobooks: [Headphones, audio, 6],
    Magazines: [Newspaper, magazines, 2],
    Podcasts: [Podcast, podcastsArt, 4],
    Authors: [Users, grouped[0], 3],
    Series: [BookCopy, grouped[1], 7],
    Calendar: [CalendarDays, [], 5],
  };
  return (
    <nav
      ref={nav}
      aria-label="Library shelves"
      className="nn-genres library-tiles"
    >
      {tabs.map((tab) => {
        const [Icon, covers, color] = shelves[tab.label];
        return (
          <Link
            key={tab.label}
            to={tab.to}
            aria-current={tab.current ? "page" : undefined}
            className="nn-genre-tile"
            style={{ background: GENRES[color].bg }}
          >
            <span className="nn-genre-label">{tab.label}</span>
            {covers.length ? (
              <GenreStack
                covers={covers}
                square={tab.label === "Podcasts" || tab.label === "Audiobooks"}
              />
            ) : (
              <Icon className="shelf-symbol" aria-hidden="true" />
            )}
          </Link>
        );
      })}
    </nav>
  );
}
