import { Link } from "react-router-dom";
import { useState } from "react";
import { FilterSearch } from "../components/SectionSearch";
import { useQuery } from "@tanstack/react-query";
import { Empty, Loading, Notice } from "../components";
import PodcastEpisodes, {
  PodcastArt,
  useSavedEpisodes,
} from "../components/PodcastEpisodes";
import { useOnline } from "../offline/useOnline";
import {
  podcastRequest,
  podcastsKey,
  type PodcastOverview,
  type Episode,
} from "../api/podcasts";
import "../podcasts.css";

export default function Podcasts() {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = (episode: Episode) =>
    (episode.podcast_title + " " + episode.title)
      .toLowerCase()
      .includes(needle);
  const search = (
    <FilterSearch
      label="Search your podcasts and episodes"
      value={query}
      change={setQuery}
    />
  );
  const overview = useQuery({
    queryKey: podcastsKey,
    refetchOnMount: "always",
    queryFn: () => podcastRequest<PodcastOverview>(),
  });
  const data = overview.data && {
    following: overview.data.following.filter((item) =>
      (item.title + " " + (item.author ?? "")).toLowerCase().includes(needle),
    ),
    started: overview.data.started.filter(matches),
    fresh: overview.data.fresh.filter(matches),
  };
  const online = useOnline();
  const saved = useSavedEpisodes().filter(matches);
  const savedIds = new Set(saved.map((episode) => episode.id));
  const fresh = data?.fresh.filter((episode) => !savedIds.has(episode.id));
  const onDevice = !!saved.length && (
    <>
      <h2>On this device</h2>
      <PodcastEpisodes episodes={saved} showPodcast />
    </>
  );
  if (!online)
    return (
      <section className="podcasts-page">
        <h1>Podcasts</h1>
        {search}
        {onDevice ||
          (needle ? (
            <Empty title="No matching episodes">Try another title.</Empty>
          ) : (
            <Empty title="No saved episodes">
              Save an episode while you are connected to play it offline.
            </Empty>
          ))}
      </section>
    );
  return (
    <section className="podcasts-page">
      <h1>Podcasts</h1>
      {search}
      <Notice error={overview.error} />
      {overview.isPending && <Loading />}
      {data &&
        !data.following.length &&
        !data.started.length &&
        !fresh?.length &&
        !saved.length &&
        (needle ? (
          <Empty title="No matching podcasts or episodes">
            Try another name or{" "}
            <Link to={"/discover?view=podcasts&q=" + encodeURIComponent(query)}>
              search Discover
            </Link>
            .
          </Empty>
        ) : (
          <Empty title="No podcasts yet">
            Choose Follow on a podcast to get its new episodes here.{" "}
            <Link to="/discover?view=podcasts">Find a podcast</Link>
          </Empty>
        ))}
      {!!data?.started.length && (
        <>
          <h2>Continue listening</h2>
          <PodcastEpisodes episodes={data.started} showPodcast />
        </>
      )}
      {onDevice}
      {!!data?.following.length && (
        <>
          <div className="podcast-heading">
            <h2>Following</h2>
            <Link to="/discover?view=podcasts">Find more</Link>
          </div>
          <div className="podcast-grid">
            {data.following.map((item) => (
              <Link
                className="podcast-card"
                key={item.id}
                to={`/podcasts/${item.id}`}
              >
                <PodcastArt url={item.artwork_url} />
                <strong>{item.title}</strong>
                <small className="muted">{item.author}</small>
              </Link>
            ))}
          </div>
        </>
      )}
      {!!fresh?.length && (
        <>
          <h2>New episodes</h2>
          <PodcastEpisodes episodes={fresh} showPodcast />
        </>
      )}
    </section>
  );
}
