import SectionSearch from "../components/SectionSearch";
import { useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Podcast, Search, X } from "lucide-react";
import { Empty, Loading, Notice } from "../components";
import { PodcastArt } from "./PodcastEpisodes";
import ShelfPagination from "./ShelfPagination";
import ShelfViewAll from "./ShelfViewAll";
import {
  podcastRequest,
  type PodcastDiscovery,
  type PodcastResult,
} from "../api/podcasts";
import "../podcasts.css";

const isAddress = (value: string) =>
  /^(https?|feed):\/\//i.test(value) || /^\S+\.\S+\/\S*$/.test(value);

/** Opening a podcast reads its feed first, so cards wait for that. */
export function useOpenPodcast() {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (feed_url: string) =>
      podcastRequest<{ id: string }>("", "POST", { feed_url }),
    onSuccess: ({ id }) => navigate(`/podcasts/${id}`),
  });
}

/** Search by name, or open a pasted feed address. Results show on Podcasts. */
export function PodcastSearch({ query = "" }: { query?: string }) {
  const navigate = useNavigate();
  const [text, setText] = useState(query);
  const open = useOpenPodcast();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (isAddress(value)) open.mutate(value);
    else
      navigate(
        value
          ? `/discover?view=podcasts&q=${encodeURIComponent(value)}`
          : "/discover?view=podcasts",
      );
  };
  return (
    <>
      <SectionSearch>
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
                navigate("/discover?view=podcasts");
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
          <button disabled={!text.trim() || open.isPending}>
            {open.isPending ? "Opening…" : "Search"}
          </button>
        </form>
      </SectionSearch>
      <Notice error={open.error} />
    </>
  );
}

export function PodcastCard({
  item,
  open,
}: {
  item: PodcastResult;
  open: ReturnType<typeof useOpenPodcast>;
}) {
  return (
    <button
      type="button"
      className="podcast-card"
      disabled={open.isPending}
      aria-busy={open.isPending && open.variables === item.feed_url}
      onClick={() => open.mutate(item.feed_url)}
    >
      <span className="show-art">
        <PodcastArt url={item.artwork_url} />
        <Podcast className="result-medium" aria-hidden="true" />
      </span>
      <strong>{item.title}</strong>
      <small className="muted">{item.author}</small>
    </button>
  );
}

export function PodcastGrid({
  items,
  bookGrid = false,
}: {
  items: PodcastResult[];
  bookGrid?: boolean;
}) {
  const open = useOpenPodcast();
  return (
    <>
      <Notice error={open.error} />
      <div className={bookGrid ? "explore-books" : "podcast-grid"}>
        {items.map((item) => (
          <PodcastCard key={item.feed_url} item={item} open={open} />
        ))}
      </div>
    </>
  );
}

function PodcastRow({
  title,
  items,
  viewAll,
}: {
  title: ReactNode;
  items: PodcastResult[];
  viewAll?: string;
}) {
  const open = useOpenPodcast();
  return (
    <section className="discovery-section">
      <div className="section-heading discovery-heading">
        <h2>{title}</h2>
        <ShelfPagination
          page={1}
          hasMore={false}
          busy={false}
          onPage={() => {}}
          label="podcasts"
        />
      </div>
      <Notice error={open.error} />
      <ul className="discovery-shelf podcast-shelf">
        {items.map((item) => (
          <li key={item.feed_url}>
            <PodcastCard item={item} open={open} />
          </li>
        ))}
        {viewAll && <ShelfViewAll to={viewAll} />}
      </ul>
    </section>
  );
}

export function useDiscovery(category = "", enabled = true) {
  return useQuery({
    queryKey: ["podcast-discover", category],
    enabled,
    staleTime: 600_000,
    retry: false,
    queryFn: () =>
      podcastRequest<PodcastDiscovery>(
        `/discover?category=${encodeURIComponent(category)}`,
      ),
  });
}

/** One row on the Discover home page. It stays out of the way when offline. */
export function PodcastShelf() {
  const { data } = useDiscovery();
  const pick = data?.suggested[0];
  const items = pick?.items || data?.popular || [];
  if (!items.length) return null;
  return (
    <PodcastRow
      title={pick ? "Podcasts for you" : "Popular podcasts"}
      items={items.slice(0, 20)}
      viewAll="/discover?view=podcasts"
    />
  );
}

/** The Podcasts tab in Discover. */
export default function PodcastDiscover() {
  const [params] = useSearchParams();
  const query = params.get("q") || "";
  return query ? <PodcastResults query={query} /> : <PodcastCategories />;
}

function PodcastResults({ query }: { query: string }) {
  const results = useQuery({
    queryKey: ["podcast-search", query],
    enabled: !!query,
    staleTime: 600_000,
    retry: false,
    queryFn: () =>
      podcastRequest<PodcastResult[]>(`/search?q=${encodeURIComponent(query)}`),
  });
  return (
    <div className="podcasts-page">
      <PodcastSearch key={query} query={query} />
      <Notice error={results.error} />
      {results.isLoading && <Loading />}
      {results.data && !results.data.length && (
        <Empty title="No podcasts found">
          Try another name, or paste the podcast's feed address.
        </Empty>
      )}
      {results.data && <PodcastGrid items={results.data} />}
    </div>
  );
}

function PodcastCategories() {
  const [params, setParams] = useSearchParams();
  const category = params.get("category") || "";
  const home = useDiscovery();
  const chosen = useDiscovery(category);
  const { data } = chosen;
  const categories = home.data?.categories || data?.categories || [];
  return (
    <div className="podcasts-page">
      <PodcastSearch />
      {categories.length > 0 && (
        <div
          className="podcast-categories"
          role="group"
          aria-label="Podcast categories"
        >
          {["", ...categories].map((name) => (
            <button
              type="button"
              key={name}
              aria-pressed={category === name}
              onClick={() =>
                setParams(
                  name
                    ? { view: "podcasts", category: name }
                    : { view: "podcasts" },
                )
              }
            >
              {name || "Popular"}
            </button>
          ))}
        </div>
      )}
      <Notice error={chosen.error} />
      {chosen.isPending && <Loading />}
      {data?.suggested.map((pick) => (
        <PodcastRow
          key={pick.category}
          title={`Because you follow ${pick.category}`}
          items={pick.items}
        />
      ))}
      {data && (
        <>
          <h2>{category || "Popular podcasts"}</h2>
          <PodcastGrid items={data.popular} />
        </>
      )}
    </div>
  );
}
