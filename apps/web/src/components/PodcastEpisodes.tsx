import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, CloudCheck, CloudDownload, Pause, Play } from "lucide-react";
import { episodeAsset } from "../api/reader";
import {
  isFinished,
  markEpisode,
  podcastsKey,
  type Episode,
} from "../api/podcasts";
import {
  formatBytes,
  offlineSupported,
  removeOffline,
  saveOffline,
  useOfflineBooks,
  useOfflineProgress,
} from "../offline/offlineStore";
import { useLocalPositions } from "../offline/positions";
import { useOnline } from "../offline/useOnline";
import { useAudioPlayer } from "./AudioPlayerContext";

function length(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function day(value: string) {
  const date = new Date(value);
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === new Date().getFullYear()
      ? {}
      : { year: "numeric" }),
  });
}

export function PodcastArt({
  url,
  className = "podcast-art",
}: {
  url: string | null;
  className?: string;
}) {
  return url ? (
    <img
      className={className}
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  ) : (
    <span className={className} aria-hidden="true" />
  );
}

/** Episodes kept on this device, with the place reached here. */
export function useSavedEpisodes(podcastId?: string): Episode[] {
  const positions = useLocalPositions();
  return useOfflineBooks().flatMap(({ assetId, episode }) => {
    if (!episode || (podcastId && episode.podcast_id !== podcastId)) return [];
    const place = positions[assetId];
    return [
      place
        ? { ...episode, seconds: place.seconds, fraction: place.fraction }
        : episode,
    ];
  });
}

/** Keeps one episode on this device, or removes it. */
function SaveEpisode({ episode }: { episode: Episode }) {
  const asset = episodeAsset(episode.id);
  const saved = useOfflineBooks().find((item) => item.assetId === asset);
  const active = useOfflineProgress()[asset];
  const online = useOnline();
  const [error, setError] = useState("");
  if (!offlineSupported() || (!online && !saved)) return null;
  const percent = active?.total
    ? Math.min(99, Math.round((active.done / active.total) * 100))
    : null;
  const label = active
    ? `Saving ${episode.title}`
    : `${saved ? "Remove from this device" : "Save offline"}: ${episode.title}`;
  return (
    <>
      <button
        type="button"
        className="podcast-save"
        aria-pressed={!!saved}
        aria-label={label}
        title={
          saved
            ? `On this device (${formatBytes(saved.bytes)}). Select to remove.`
            : "Save offline"
        }
        disabled={!!active}
        onClick={() => {
          setError("");
          void (
            saved
              ? removeOffline(asset)
              : saveOffline("podcast", asset, null, undefined, episode)
          ).catch((reason: unknown) =>
            setError(
              reason instanceof Error && reason.name === "QuotaExceededError"
                ? "This device is out of space."
                : "Could not save this episode. Try again.",
            ),
          );
        }}
      >
        {active ? (
          percent === null ? (
            "…"
          ) : (
            `${percent}%`
          )
        ) : saved ? (
          <CloudCheck size={17} aria-hidden="true" />
        ) : (
          <CloudDownload size={17} aria-hidden="true" />
        )}
      </button>
      {error && (
        <small role="alert" className="muted">
          {error}
        </small>
      )}
    </>
  );
}

/** Episodes with one play button each. Positions are saved to the account. */
export default function PodcastEpisodes({
  episodes,
  showPodcast = false,
}: {
  episodes: Episode[];
  showPodcast?: boolean;
}) {
  const player = useAudioPlayer();
  const client = useQueryClient();
  const mark = useMutation({
    networkMode: "always",
    mutationFn: ({ episode, done }: { episode: Episode; done: boolean }) =>
      markEpisode(episode, done),
    onSettled: () => client.invalidateQueries({ queryKey: podcastsKey }),
  });
  return (
    <ul className="podcast-episodes">
      {episodes.map((episode) => {
        const open = player.book?.asset_id === episodeAsset(episode.id);
        const playing = open && player.playing;
        const done = open ? player.finished : isFinished(episode);
        const seconds = open ? player.time : episode.seconds;
        const total = (open && player.duration) || episode.duration || 0;
        const started = !done && seconds > 5;
        return (
          <li key={episode.id} data-done={done || undefined}>
            {showPodcast && (
              <Link
                to={`/podcasts/${episode.podcast_id}`}
                aria-label={episode.podcast_title}
              >
                <PodcastArt url={episode.artwork_url} />
              </Link>
            )}
            <div className="podcast-episode-text">
              <small className="muted">
                {[
                  showPodcast ? episode.podcast_title : null,
                  episode.published_at ? day(episode.published_at) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
              <strong>{episode.title}</strong>
              {episode.description && (
                <details>
                  <summary>{episode.description}</summary>
                  <p>{episode.description}</p>
                </details>
              )}
              {started && total > 0 && (
                <span className="podcast-progress" aria-hidden="true">
                  <i
                    style={{
                      width: `${Math.min(100, (seconds / total) * 100)}%`,
                    }}
                  />
                </span>
              )}
            </div>
            <div className="podcast-episode-actions">
              <button
                type="button"
                className="primary"
                aria-label={`${playing ? "Pause" : "Play"} ${episode.title}`}
                onClick={() =>
                  open
                    ? player.toggle()
                    : void player.openBook(episodeAsset(episode.id), {
                        openSheet: false,
                      })
                }
              >
                {playing ? (
                  <Pause size={16} aria-hidden="true" />
                ) : (
                  <Play size={16} aria-hidden="true" />
                )}
                {playing
                  ? "Pause"
                  : started && total > seconds
                    ? `${length(total - seconds)} left`
                    : total
                      ? length(total)
                      : "Play"}
              </button>
              <button
                type="button"
                className="podcast-done"
                aria-pressed={done}
                disabled={mark.isPending}
                aria-label={`${done ? "Mark as not played" : "Mark as played"}: ${episode.title}`}
                title={done ? "Mark as not played" : "Mark as played"}
                onClick={() =>
                  open
                    ? player.toggleFinished()
                    : mark.mutate({ episode, done: !done })
                }
              >
                <Check size={16} aria-hidden="true" />
              </button>
              <SaveEpisode episode={episode} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
