import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ChevronUp,
  ChevronDown,
  GripVertical,
  ArrowRight,
  Library,
  ListMusic,
  Trophy,
  Layers,
} from "lucide-react";
import { plainRequest } from "../api/readingApps";
import { useDiscovery, useOpenPodcast } from "./PodcastDiscover";
import { GenreStack } from "./GenreStack";
import "./discover-modules.css";

export function Shortcuts({
  books,
  awards,
}: {
  books: string[];
  awards: string[];
}) {
  return (
    <section aria-label="Lists & series">
      <div className="nn-section-head">
        <h2>Lists &amp; series</h2>
      </div>
      <div className="nn-genres">
        {(
          [
            ["yours", "My lists", ListMusic, [], "#365975"],
            ["series", "My series", Layers, [], "#764352"],
            ["collections", "Collections", Library, books, "#346344"],
            ["awards", "Awards", Trophy, awards, "#88642b"],
          ] as const
        ).map(([view, title, Icon, covers, color]) => (
          <Link
            key={view}
            className="nn-genre-tile"
            style={{
              background: `linear-gradient(125deg,${color},color-mix(in srgb,${color} 52%,#15151b))`,
            }}
            to={"/discover?view=" + view}
          >
            <span className="nn-genre-label">
              <Icon size={21} />
              {title}
            </span>
            {covers.length > 0 && <GenreStack covers={[...covers]} />}
          </Link>
        ))}
      </div>
    </section>
  );
}
export function RankedShows() {
  const { data, isPending } = useDiscovery();
  const open = useOpenPodcast();
  const shows = data?.popular?.length
    ? data.popular
    : data?.suggested?.[0]?.items || [];
  return (
    <section aria-label="Podcasts">
      <div className="nn-section-head">
        <h2>Podcasts</h2>
      </div>
      <div className="chart-shows">
        {shows.slice(0, 6).map((show, i) => (
          <button
            key={show.feed_url}
            disabled={open.isPending}
            onClick={() => open.mutate(show.feed_url)}
          >
            <b>{i + 1}</b>
            {show.artwork_url ? (
              <img src={show.artwork_url} alt="" referrerPolicy="no-referrer" />
            ) : (
              <span />
            )}
            <span>
              {show.title}
              <small>{show.author}</small>
            </span>
          </button>
        ))}
      </div>
      {!shows.length && (
        <p>{isPending ? "Loading…" : "No podcasts to show yet."}</p>
      )}
      {open.isError && (
        <p role="alert">Could not open this podcast. Try again.</p>
      )}
      <Link className="discover-more" to="/discover?view=podcasts">
        View all <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </section>
  );
}
export function TopMagazines() {
  const chart = useQuery({
    queryKey: ["magazines", "top", "uk"],
    queryFn: () =>
      plainRequest<
        { id: string; name: string; cover: string; label: string }[]
      >("/magazines/discovery/top/uk/chart"),
    staleTime: 21600000,
    retry: false,
  });
  const issues = Array.isArray(chart.data) ? chart.data : [];
  return (
    <section aria-label="Top magazines">
      <div className="nn-section-head">
        <h2>Top magazines · UK</h2>
      </div>
      <div className="chart-issues">
        {issues.map((issue) => (
          <Link
            key={issue.id}
            to="/discover?view=magazines"
            state={{ publication: issue.name }}
            title={issue.name + " · " + issue.label}
          >
            <img
              alt={issue.name}
              src={issue.cover}
              referrerPolicy="no-referrer"
            />
          </Link>
        ))}
      </div>
      {!issues.length && (
        <p>{chart.isPending ? "Loading…" : "No chart available right now."}</p>
      )}
      <Link className="discover-more" to="/discover?view=magazines">
        View all <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </section>
  );
}
export function ModuleControls({
  title,
  index,
  count,
  busy,
  move,
}: {
  title: string;
  index: number;
  count: number;
  busy: boolean;
  move: (index: number) => void;
}) {
  return (
    <div className="module-tools">
      <span
        draggable={!busy}
        onDragStart={(e) =>
          e.dataTransfer.setData("application/bookadarr-module", String(index))
        }
        title={"Drag " + title}
      >
        <GripVertical size={17} />
      </span>
      <button
        disabled={busy || !index}
        aria-label={"Move " + title + " up"}
        onClick={() => move(index - 1)}
      >
        <ChevronUp size={17} />
      </button>
      <button
        disabled={busy || index === count - 1}
        aria-label={"Move " + title + " down"}
        onClick={() => move(index + 1)}
      >
        <ChevronDown size={17} />
      </button>
    </div>
  );
}
