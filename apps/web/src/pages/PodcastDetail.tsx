import { useParams } from "react-router-dom";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { Loading, Notice } from "../components";
import PodcastEpisodes, {
  PodcastArt,
  useSavedEpisodes,
} from "../components/PodcastEpisodes";
import { useOnline } from "../offline/useOnline";
import { podcastRequest, podcastsKey, type PodcastPage } from "../api/podcasts";
import "../podcasts.css";

export default function PodcastDetail() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const pages = useInfiniteQuery({
    queryKey: [...podcastsKey, id],
    initialPageParam: 1,
    refetchOnMount: "always",
    queryFn: ({ pageParam }) =>
      podcastRequest<PodcastPage>(`/${id}?page=${pageParam}`),
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
  });
  const follow = useMutation({
    mutationFn: (on: boolean) =>
      podcastRequest(`/${id}/follow`, on ? "PUT" : "DELETE"),
    onSettled: () => client.invalidateQueries({ queryKey: podcastsKey }),
  });
  const show = pages.data?.pages[0];
  const online = useOnline();
  const saved = useSavedEpisodes(id);
  if (!online && saved.length)
    return (
      <article className="podcast-detail">
        <h1>{saved[0].podcast_title}</h1>
        <PodcastEpisodes episodes={saved} />
      </article>
    );
  if (!show) return pages.error ? <Notice error={pages.error} /> : <Loading />;
  const following = follow.isPending ? !!follow.variables : show.following;
  return (
    <article className="podcast-detail">
      <header className="podcast-header">
        <PodcastArt url={show.artwork_url} />
        <div>
          <h1>{show.title}</h1>
          {show.author && <p className="muted">{show.author}</p>}
          <button
            type="button"
            className={following ? undefined : "primary"}
            aria-pressed={following}
            disabled={follow.isPending}
            onClick={() => follow.mutate(!following)}
          >
            {following ? (
              <Check size={16} aria-hidden="true" />
            ) : (
              <Plus size={16} aria-hidden="true" />
            )}
            {following ? "Following" : "Follow"}
          </button>
        </div>
        {show.description && (
          <details className="podcast-about">
            <summary>{show.description}</summary>
            <p>{show.description}</p>
          </details>
        )}
      </header>
      <Notice error={follow.error} />
      {show.error && (
        <p className="notice">
          New episodes could not be checked. {show.error}.
        </p>
      )}
      <h2>Episodes</h2>
      <PodcastEpisodes
        episodes={pages.data!.pages.flatMap((page) => page.episodes)}
      />
      {pages.hasNextPage && (
        <button
          type="button"
          className="podcast-more"
          disabled={pages.isFetchingNextPage}
          onClick={() => pages.fetchNextPage()}
        >
          {pages.isFetchingNextPage ? "Loading…" : "Show more"}
        </button>
      )}
    </article>
  );
}
