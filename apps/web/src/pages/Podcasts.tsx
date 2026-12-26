import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Empty, Loading, Notice } from "../components";
import { PodcastGrid, PodcastSearch } from "../components/PodcastDiscover";
import PodcastEpisodes, {
  PodcastArt,
  useSavedEpisodes,
} from "../components/PodcastEpisodes";
import { useOnline } from "../offline/useOnline";
import {
  podcastRequest,
  podcastsKey,
  type PodcastOverview,
  type PodcastResult,
} from "../api/podcasts";
import "../podcasts.css";

export default function Podcasts() {
  const [params] = useSearchParams();
  const query = params.get("q") || "";
  const overview = useQuery({
    queryKey: podcastsKey,
    refetchOnMount: "always",
    queryFn: () => podcastRequest<PodcastOverview>(),
  });
  const results = useQuery({
    queryKey: ["podcast-search", query],
    enabled: !!query,
    staleTime: 600_000,
    retry: false,
    queryFn: () =>
      podcastRequest<PodcastResult[]>(`/search?q=${encodeURIComponent(query)}`),
  });
  const data = overview.data;
  const online = useOnline();
  const saved = useSavedEpisodes();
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
        {onDevice || (
          <Empty title="No saved episodes">
            Save an episode while you are connected to play it offline.
          </Empty>
        )}
      </section>
    );
  return (
    <section className="podcasts-page">
      <h1>Podcasts</h1>
      <PodcastSearch key={query} query={query} />
      <Notice error={results.error} />
      {query ? (
        <>
          {results.isLoading && <Loading />}
          {results.data && !results.data.length && (
            <Empty title="No podcasts found">
              Try another name, or paste the podcast's feed address.
            </Empty>
          )}
          {results.data && <PodcastGrid items={results.data} />}
        </>
      ) : (
        <>
          <Notice error={overview.error} />
          {overview.isPending && <Loading />}
          {data && !data.following.length && !data.started.length && (
            <Empty title="No podcasts yet">
              Choose Follow on a podcast to get its new episodes here.{" "}
              <Link to="/discover?view=podcasts">Find a podcast</Link>
            </Empty>
          )}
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
        </>
      )}
    </section>
  );
}
