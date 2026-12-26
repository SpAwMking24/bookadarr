import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
import { Empty, Loading, Notice } from "../components";
import PodcastEpisodes, { PodcastArt } from "../components/PodcastEpisodes";
import {
  podcastRequest,
  podcastsKey,
  type PodcastOverview,
  type PodcastResult,
} from "../api/podcasts";
import "../podcasts.css";

const isAddress = (value: string) =>
  /^(https?|feed):\/\//i.test(value) || /^\S+\.\S+\/\S*$/.test(value);

export default function Podcasts() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") || "";
  const [text, setText] = useState(query);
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
  const open = useMutation({
    mutationFn: (feed_url: string) =>
      podcastRequest<{ id: string }>("", "POST", { feed_url }),
    onSuccess: ({ id }) => navigate(`/podcasts/${id}`),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (isAddress(value)) open.mutate(value);
    else setParams(value ? { q: value } : {});
  };
  const data = overview.data;
  return (
    <section className="podcasts-page">
      <h1>Podcasts</h1>
      <form className="podcast-search" role="search" onSubmit={submit}>
        <Search size={18} aria-hidden="true" />
        <input
          type="text"
          value={text}
          maxLength={2000}
          onChange={(event) => setText(event.target.value)}
          placeholder="Podcast name or feed address"
          aria-label="Podcast name or feed address"
          autoComplete="off"
          enterKeyHint="search"
        />
        {query && (
          <button
            type="button"
            className="icon-button"
            aria-label="Clear search"
            onClick={() => {
              setText("");
              setParams({});
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
        <button disabled={!text.trim() || open.isPending}>
          {open.isPending ? "Opening…" : "Search"}
        </button>
      </form>
      <Notice error={open.error || results.error} />
      {query ? (
        <>
          {results.isLoading && <Loading />}
          {results.data && !results.data.length && (
            <Empty title="No podcasts found">
              Try another name, or paste the podcast's feed address.
            </Empty>
          )}
          <div className="podcast-grid">
            {results.data?.map((item) => (
              <button
                type="button"
                className="podcast-card"
                key={item.feed_url}
                disabled={open.isPending}
                aria-busy={open.isPending && open.variables === item.feed_url}
                onClick={() => open.mutate(item.feed_url)}
              >
                <PodcastArt url={item.artwork_url} />
                <strong>{item.title}</strong>
                <small className="muted">{item.author}</small>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <Notice error={overview.error} />
          {overview.isPending && <Loading />}
          {data && !data.following.length && !data.started.length && (
            <Empty title="No podcasts yet">
              Search for a podcast, then choose Follow to get its new episodes
              here.
            </Empty>
          )}
          {!!data?.started.length && (
            <>
              <h2>Continue listening</h2>
              <PodcastEpisodes episodes={data.started} showPodcast />
            </>
          )}
          {!!data?.following.length && (
            <>
              <h2>Following</h2>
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
          {!!data?.fresh.length && (
            <>
              <h2>New episodes</h2>
              <PodcastEpisodes episodes={data.fresh} showPodcast />
            </>
          )}
        </>
      )}
    </section>
  );
}
