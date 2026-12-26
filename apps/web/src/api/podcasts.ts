import { positionSent, rememberPosition } from "../offline/positions";
import { episodeAsset } from "./reader";
import { plainRequest } from "./readingApps";

export type Podcast = {
  id: string;
  title: string;
  author: string | null;
  artwork_url: string | null;
};

export type Episode = {
  id: string;
  title: string;
  description: string | null;
  artwork_url: string | null;
  duration: number | null;
  published_at: string | null;
  podcast_id: string;
  podcast_title: string;
  seconds: number;
  fraction: number;
};

export type PodcastOverview = {
  following: Podcast[];
  started: Episode[];
  fresh: Episode[];
};

export type PodcastResult = Omit<Podcast, "id"> & { feed_url: string };

export type PodcastDiscovery = {
  categories: string[];
  suggested: { category: string; items: PodcastResult[] }[];
  popular: PodcastResult[];
};

export type PodcastPage = Podcast & {
  description: string | null;
  error: string | null;
  following: boolean;
  episodes: Episode[];
  more: boolean;
};

export const podcastsKey = ["podcasts"];

export const podcastRequest = <T = void>(
  path = "",
  method = "GET",
  body?: object,
) =>
  plainRequest<T>(`/podcasts${path}`, {
    method,
    body: body ? JSON.stringify(body) : undefined,
  });

export const isFinished = (episode: Episode) => episode.fraction >= 0.98;

export async function markEpisode(episode: Episode, finished: boolean) {
  const place = { seconds: 0, fraction: finished ? 1 : 0 };
  const asset = episodeAsset(episode.id);
  const at = rememberPosition(asset, { track: 0, chapter: null, ...place });
  try {
    await podcastRequest(`/episodes/${episode.id}/progress`, "PUT", place);
    if (at) positionSent(asset, at);
  } catch (error) {
    // A saved episode keeps the change and sends it later.
    if (!at || navigator.onLine) throw error;
  }
}
