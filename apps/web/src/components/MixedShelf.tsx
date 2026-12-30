import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, result } from "../api/client";
import { plainRequest } from "../api/readingApps";
import { usePodcastAccess } from "../podcastAccess";
import { BookCard } from "../components";
import { PodcastCard, useDiscovery, useOpenPodcast } from "./PodcastDiscover";
import Cover from "./MagazineCover";
import ShelfPagination from "./ShelfPagination";
import BookLink from "./BookLink";
import BookCover from "./BookCover";
import "../magazines.css";

export function useMediaGenres(podcasts = true, includeMagazines = true) {
  const access = usePodcastAccess() && podcasts;
  const discovery = useDiscovery("", access);
  const directory = useQuery({
    queryKey: ["magazines", "discovery"],
    enabled: includeMagazines,
    queryFn: () => plainRequest<string[]>("/magazines/discovery"),
    staleTime: 21600000,
    retry: false,
  });
  const categories = useQuery({
    queryKey: ["magazines", "categories"],
    enabled: includeMagazines,
    queryFn: () =>
      plainRequest<Record<string, string[]>>("/magazines/categories"),
    staleTime: 3600000,
    retry: false,
  });
  const sections = Array.isArray(directory.data) ? directory.data : [];
  return {
    sections,
    magazines: [
      ...new Set([
        ...sections,
        ...Object.keys(categories.data || {}).filter(
          (k) =>
            Array.isArray(categories.data?.[k]) && categories.data?.[k].length,
        ),
      ]),
    ],
    shows: access ? discovery.data?.categories || [] : [],
    data: access ? discovery.data : undefined,
  };
}

type Issue = {
  name: string;
  cover: string;
  label: string;
  id: string;
  rank: number;
};
export default function MixedShelf({ hidden }: { hidden: string[] }) {
  const { sections, data } = useMediaGenres(!hidden.includes("podcasts"));
  const open = useOpenPodcast();
  const day = Math.floor(Date.now() / 86400000);
  const genres = sections
    .slice(0, 2)
    .map((_, i) => sections[(day + i) % sections.length]);
  const directories = useQueries({
    queries: genres.map((g) => ({
      queryKey: ["magazines", "discovery", g],
      queryFn: () =>
        plainRequest<Issue[]>("/magazines/discovery/" + encodeURIComponent(g)),
      staleTime: 21600000,
      retry: false,
    })),
  });
  const library = useQueries({
    queries: (["ebook", "audio"] as const).map((medium) => ({
      queryKey: ["mixed-library", medium],
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        result(
          await api.GET("/api/discovery/library", {
            signal,
            params: { query: { medium, page: 1, limit: 6 } },
          }),
        ),
      enabled: !hidden.includes("library"),
      staleTime: 300000,
      retry: false,
    })),
  });
  const trending = useQuery({
    queryKey: ["discover-hero"],
    enabled: !hidden.includes("trending"),
    staleTime: 300000,
    retry: false,
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/discovery/hardcover/{shelf}", {
          signal,
          params: { path: { shelf: "trending" }, query: { page: 1 } },
        }),
      ),
  });
  const recordings = hidden.includes("library")
    ? []
    : library[1].data?.items?.flatMap((i) =>
        i.work?.availability.audio ? [i.work] : [],
      ) || [];
  const audioIds = new Set(recordings.map((w) => w.id));
  const books = [
    ...(hidden.includes("trending") ? [] : trending.data?.items || []),
    ...(hidden.includes("library") ? [] : library[0].data?.items || []),
  ];
  const seen = new Set<string>();
  const ebooks = books.filter(({ book, work }) => {
    const key = work?.id || book.title;
    if (seen.has(key) || audioIds.has(key)) return false;
    seen.add(key);
    return !!work || !!book.external_id;
  });
  // If every recent ebook also has audio, keep both formats represented.
  if (!ebooks.length && recordings.length > 1) {
    const shared = books.find(
      ({ work }) => work?.availability.ebook && audioIds.has(work.id),
    );
    if (shared?.work) {
      ebooks.push(shared);
      recordings.splice(
        recordings.findIndex((w) => w.id === shared.work?.id),
        1,
      );
    }
  }
  const shows = [
    ...new Map(
      [...(data?.suggested?.[0]?.items || []), ...(data?.popular || [])].map(
        (s) => [s.feed_url, s],
      ),
    ).values(),
  ];
  const issues = directories.map((q) =>
    [...(Array.isArray(q.data) ? q.data : [])]
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 4),
  );
  const titles = new Set<string>();
  const magazines = Array.from({ length: 4 }, (_, i) =>
    issues.flatMap((rows) => (rows[i] ? [rows[i]] : [])),
  )
    .flat()
    .filter((m) => !titles.has(m.name) && titles.add(m.name));
  const cards = Array.from({ length: 6 }, (_, i) => {
    const entry = ebooks[i],
      audio = recordings[i],
      mag = magazines[i],
      show = shows[i];
    const b = entry?.book;
    return [
      b && (
        <li
          key={"book:" + (entry.work?.id || b.external_id || b.title)}
          data-kind="ebook"
        >
          {entry.work ? (
            <BookCard work={entry.work} medium="ebook" />
          ) : (
            <BookLink
              className="book-card"
              preview={b}
              to={
                "/discover/books/" +
                b.provider +
                "/" +
                encodeURIComponent(b.external_id!)
              }
            >
              <BookCover
                title={b.title}
                cover={b.cover_url}
                author={b.authors[0]}
                providerBook={{
                  provider: b.provider,
                  external_id: b.external_id!,
                }}
                medium="ebook"
              />
              <h3>{b.title}</h3>
              <p>{b.authors.join(", ")}</p>
            </BookLink>
          )}
        </li>
      ),
      mag && (
        <li key={"mag:" + mag.id} data-kind="magazine">
          <Link
            className="book-card"
            to="/discover?view=magazines"
            state={{ publication: mag.name }}
          >
            <Cover name={mag.name} issue={mag} />
            <h3>{mag.name}</h3>
            <p>{mag.label}</p>
          </Link>
        </li>
      ),
      audio && (
        <li key={audio.id} data-kind="audio">
          <BookCard work={audio} medium="audio" />
        </li>
      ),
      show && (
        <li key={show.feed_url} data-kind="podcast">
          <PodcastCard item={show} open={open} />
        </li>
      ),
    ];
  })
    .flat()
    .filter(Boolean);
  if (!cards.length) return null;
  return (
    <section className="discovery-section mixed-picks" aria-label="Your mix">
      <div className="section-heading discovery-heading">
        <h2>Your mix</h2>
        <ShelfPagination
          page={1}
          hasMore={false}
          busy={
            directories.some((q) => q.isFetching) ||
            library.some((q) => q.isFetching) ||
            trending.isFetching
          }
          onPage={() => {}}
          label="Your mix"
        />
      </div>
      <ul className="discovery-shelf">{cards}</ul>
      {open.isError && (
        <p role="status">Could not open this podcast. Try again.</p>
      )}
    </section>
  );
}
