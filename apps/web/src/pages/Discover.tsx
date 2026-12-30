import { usePodcastAccess } from "../podcastAccess";
import { browseCache, refreshPending } from "../queryPolicies";
import { usePagedQuery } from "../hooks/usePagedQuery";
import InfiniteScroll from "../components/InfiniteScroll";
import { HardcoverCollections } from "./CommunityLists";
import { lazy, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, Search, Settings, Trophy } from "lucide-react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { ReturnLink } from "../components/NavigationContinuity";
import { languageName } from "../components/LanguageSelect";
import { api, result } from "../api/client";
import { Loading, Notice } from "../components";
import { chooseShelvesEvent } from "../components/LayoutMenu";
import CustomizeDiscover, {
  type DiscoverLayout,
} from "../components/CustomizeDiscover";
import { useDiscoverShelfSources } from "../hooks/useDiscoverShelfSources";
import FollowedLists, {
  PersonalListPage,
  PersonalRow,
} from "../components/FollowedLists";
import DiscoverHero from "../components/DiscoverHero";
import DiscoverHighlights from "../components/DiscoverHighlights";
import { ModuleResize, useModuleSizes } from "../components/ModuleResize";
import MixedShelf from "../components/MixedShelf";
import PageTabs from "../components/PageTabs";
import DiscoverSearch from "../components/DiscoverSearch";
import SectionSearch from "../components/SectionSearch";
import DeferredShelf from "../components/DeferredShelf";
import DiscoveryShelf from "../components/DiscoveryShelf";
import ShelfPagination from "../components/ShelfPagination";
import SeriesContinuation from "../components/SeriesContinuation";
import RecentLibrary from "../components/RecentLibrary";
import { useTrackStoryGraphToRead } from "../hooks/useTrackStoryGraphToRead";
import {
  collectionSource,
  CollectionBooks,
  CollectionRow,
  CollectionTile,
  genreLabel,
  useCollections,
} from "../components/DiscoveryCollections";
import PodcastDiscover from "../components/PodcastDiscover";
import {
  ModuleControls,
  Shortcuts,
  RankedShows,
  TopMagazines,
} from "../components/DiscoverModules";
import { coverImage } from "../coverImages";
import AuthorsBrowse from "../components/AuthorsBrowse";
import { UpcomingShelf } from "./ReleaseCalendar";

const Magazines = lazy(() => import("./Magazines"));
const views = [
  ["home", "For you"],
  ["browse", "Browse"],
  ["collections", "Lists & series"],
] as const;
const browseViews = [
  ["browse", "Books"],
  ["magazines", "Magazines"],
  ["podcasts", "Podcasts"],
] as const;
/** Pages reached from the "Lists & series" tab. */
const lists = [
  ["collections", "Collections"],
  ["awards", "Awards"],
  ["yours", "Your lists"],
  ["series", "Your series"],
] as const;
export default function Discover({
  canEdit = true,
  admin = false,
}: {
  canEdit?: boolean;
  admin?: boolean;
}) {
  const [params] = useSearchParams();
  const { collectionId } = useParams();
  const podcasts = usePodcastAccess();
  const view =
    !podcasts && params.get("view") === "podcasts"
      ? "home"
      : params.get("view") || "home";
  const personal = params.get("list");
  const shelf = params.get("shelf");
  if (view === "calendar")
    return <Navigate replace to={"/library?" + params.toString()} />;
  return (
    <div className="explore">
      <h1 className="sr-only">Discover</h1>
      {(collectionId || view !== "home") && (
        <DiscoverNavigation view={view} collectionId={collectionId} />
      )}
      {personal ? (
        <PersonalListPage key={personal} id={personal} canEdit={canEdit} />
      ) : shelf === "trending" || shelf === "new-releases" ? (
        <ProviderShelf key={shelf} shelf={shelf} canEdit={canEdit} full />
      ) : collectionId ? (
        <CollectionPage
          key={collectionId}
          id={collectionId}
          canEdit={canEdit}
        />
      ) : view === "home" ? (
        <Home canEdit={canEdit} />
      ) : view === "authors" ? (
        <AuthorsBrowse />
      ) : view === "browse" ? (
        <Browse />
      ) : view === "yours" ? (
        <YourLists canEdit={canEdit} />
      ) : view === "magazines" ? (
        <Magazines admin={admin} />
      ) : view === "podcasts" ? (
        <PodcastDiscover />
      ) : view === "series" ? (
        <SeriesContinuation canEdit={canEdit} />
      ) : (
        <CollectionIndex awards={view === "awards"} />
      )}
    </div>
  );
}

function DiscoverNavigation({
  view = "home",
  collectionId,
}: {
  view?: string;
  collectionId?: string;
}) {
  const inLists = !!collectionId || lists.some(([key]) => key === view);
  const browsing = !inLists && browseViews.some(([key]) => key === view);
  const podcasts = usePodcastAccess();
  return (
    <>
      <PageTabs
        label="Discover navigation"
        tabs={views.map(([key, label]) => ({
          to: key === "home" ? "/discover" : `/discover?view=${key}`,
          label,
          current:
            key === "collections"
              ? inLists
              : key === "browse"
                ? browsing
                : view === key && !inLists,
        }))}
      />
      {browsing && (
        <nav className="sub-tabs" aria-label="Browse formats">
          {browseViews
            .filter(([key]) => podcasts || key !== "podcasts")
            .map(([key, label]) => (
              <Link
                key={key}
                to={"/discover?view=" + key}
                aria-current={view === key ? "page" : undefined}
              >
                {label}
              </Link>
            ))}
        </nav>
      )}
      {inLists && (
        <nav className="sub-tabs" aria-label="Lists and series">
          {lists.map(([key, label]) => (
            <Link
              key={key}
              to={`/discover?view=${key}`}
              aria-current={!collectionId && view === key ? "page" : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>
      )}
    </>
  );
}

const presetLabels = {
  mixed: "Mixed",
  ebook: "Books only",
  audio: "Audiobooks only",
  magazine: "Magazines only",
  podcast: "Podcasts only",
  custom: "Custom",
};
type Preset = keyof typeof presetLabels;
const presetKey = "bookadarr:discover-preset:v1";
function Home({ canEdit }: { canEdit: boolean }) {
  const podcasts = usePodcastAccess();
  const [choice, choose] = useState<Preset>(() => {
    try {
      const key = localStorage.getItem(presetKey);
      if (key && Object.hasOwn(presetLabels, key)) return key as Preset;
    } catch {
      /* use account layout */
    }
    return "custom";
  });
  const preset = choice === "podcast" && !podcasts ? "custom" : choice;
  return (
    <DiscoverBoard
      key={preset}
      canEdit={canEdit}
      preset={preset}
      select={(value) => {
        choose(value);
        try {
          localStorage.setItem(presetKey, value);
        } catch {
          /* session only */
        }
      }}
    />
  );
}
function DiscoverBoard({
  canEdit,
  preset,
  select,
}: {
  canEdit: boolean;
  preset: Preset;
  select: (key: Preset) => void;
}) {
  const custom = preset === "custom";
  const localKey = presetKey + ":" + preset;
  const [local, setLocal] = useState<DiscoverLayout>(() => {
    try {
      const data = JSON.parse(localStorage.getItem(localKey) || "null");
      if (
        Array.isArray(data?.order) &&
        Array.isArray(data?.hidden) &&
        [...data.order, ...data.hidden].every((v) => typeof v === "string")
      )
        return data;
    } catch {
      /* use the preset defaults */
    }
    return { order: [], hidden: [] };
  });
  const { sizes, resize } = useModuleSizes(custom ? "Custom" : preset);
  const podcasts = usePodcastAccess();
  const cache = useQueryClient();
  const account = useQuery({
    queryKey: ["metadata-account"],
    queryFn: async () => result(await api.GET("/api/metadata/account")),
  });
  const home = useQuery({
    queryKey: ["discovery-collections", "home"],
    queryFn: async ({ signal }) => {
      const value = result(await api.GET("/api/discovery/home", { signal }));
      cache.setQueryData(["discovery-layout"], value.layout);
      return value;
    },
    staleTime: 300_000,
  });
  const index = { ...home, data: home.data?.index };
  const publicLists = { ...home, data: home.data?.public_lists };
  const saved = { ...home, data: home.data?.saved };
  const layout = useQuery<DiscoverLayout>({
    queryKey: ["discovery-layout"],
    enabled: false,
  });
  const [customizing, setCustomizing] = useState(false);
  const preferences = custom ? layout.data : local;
  const hidden = [...new Set(preferences?.hidden || [])];
  const sources = useDiscoverShelfSources(
    customizing,
    preferences?.order || [],
    home.data?.selected,
  );
  if (hidden.includes("personal"))
    for (const list of sources.lists.data || []) {
      const id = "personal:" + list.id;
      if (!hidden.includes(id)) hidden.push(id);
    }
  const save = useMutation({
    mutationFn: async (draft: DiscoverLayout) => {
      for (const c of sources.collections.data || []) {
        if (
          canEdit &&
          draft.order.includes(c.id) &&
          !rows.some((r) => r.id === c.id)
        ) {
          result(
            await api.PUT("/api/discovery/collections/{collection_id}/follow", {
              params: { path: { collection_id: c.id } },
              body: { pinned: true, tracking: c.tracking },
            }),
          );
        }
      }
      return result(await api.PUT("/api/discovery/layout", { body: draft }));
    },
    onSuccess: (value) => {
      cache.setQueryData(["discovery-layout"], value);
      void cache.invalidateQueries({ queryKey: ["discovery-collections"] });
      void cache.invalidateQueries({
        queryKey: ["discover-shelf-collections"],
      });
      setCustomizing(false);
    },
  });
  const resetSave = save.reset;
  function persist(next: DiscoverLayout) {
    if (custom) {
      save.mutate(next);
      return;
    }
    setLocal(next);
    try {
      localStorage.setItem(localKey, JSON.stringify(next));
    } catch {
      /* session only */
    }
  }
  useEffect(() => {
    const open = () => {
      resetSave();
      setCustomizing(true);
    };
    window.addEventListener(chooseShelvesEvent, open);
    return () => window.removeEventListener(chooseShelvesEvent, open);
  }, [resetSave]);
  const award = index.data?.items.find((c) => c.category === "Fiction");
  const fantasy = index.data?.items.find((c) => c.category === "Fantasy");
  const rows: { id: string; title: string; content: React.ReactNode }[] = [];
  rows.push(
    { id: "genres", title: "Genres", content: <DiscoverHighlights /> },
    {
      id: "shortcuts",
      title: "Lists & series",
      content: (
        <Shortcuts
          books={(publicLists.data?.items[0]?.covers || []).map((c) =>
            coverImage(c),
          )}
          awards={(award?.covers || []).map((c) => coverImage(c))}
        />
      ),
    },
  );
  if (account.data?.enabled)
    rows.push({
      id: "trending",
      title: "Trending books",
      content: <ProviderShelf canEdit={canEdit} shelf="trending" />,
    });
  if (podcasts)
    rows.push({ id: "podcasts", title: "Podcasts", content: <RankedShows /> });
  rows.push({
    id: "top-magazines",
    title: "Top magazines",
    content: <TopMagazines />,
  });
  rows.push({
    id: "mix",
    title: "Your mix",
    content: <MixedShelf hidden={hidden} />,
  });
  if (account.data?.enabled)
    rows.push({
      id: "featured-books",
      title: "Featured books",
      content: <DiscoverHero />,
    });
  rows.push({
    id: "featured-authors",
    title: "Authors",
    content: <DiscoverHighlights authorsOnly />,
  });
  if (award && !saved.data?.items.some((c) => c.id === award.id && !c.pinned))
    rows.push({
      id: award.id,
      title: `${award.year} Fiction nominees`,
      content: <CollectionRow canEdit={canEdit} collection={award} />,
    });
  for (const list of sources.lists.data || [])
    rows.push({
      id: `personal:${list.id}`,
      title: list.name,
      content: (
        <PersonalRow
          list={list}
          manage={false}
          canEdit={canEdit && list.editable}
        />
      ),
    });
  for (const c of saved.data?.items.filter((c) => c.pinned) || [])
    if (!rows.some((r) => r.id === c.id))
      rows.push({
        id: c.id,
        title:
          c.kind === "award"
            ? `${c.year} ${c.category || c.title} nominees`
            : c.title,
        content: <CollectionRow canEdit={canEdit} collection={c} />,
      });
  if (
    fantasy &&
    !saved.data?.items.some((c) => c.id === fantasy.id && !c.pinned) &&
    !rows.some((r) => r.id === fantasy.id)
  )
    rows.push({
      id: fantasy.id,
      title: `${fantasy.year} Fantasy nominees`,
      content: <CollectionRow canEdit={canEdit} collection={fantasy} />,
    });
  for (const genre of ["science-fiction", "mystery"]) {
    const collection = publicLists.data?.items.find((c) =>
      c.genres.includes(genre),
    );
    if (
      collection &&
      !rows.some((r) => r.id === collection.id) &&
      !saved.data?.items.some((c) => c.id === collection.id && !c.pinned)
    )
      rows.push({
        id: collection.id,
        title: collection.title,
        content: <CollectionRow canEdit={canEdit} collection={collection} />,
      });
  }
  rows.push({
    id: "library",
    title: "Recent library additions",
    content: <RecentLibrary hideEmpty />,
  });
  if (account.data?.enabled)
    rows.push({
      id: "new-releases",
      title: "New releases",
      content: <ProviderShelf canEdit={canEdit} shelf="new-releases" />,
    });
  if (account.data?.enabled)
    rows.push({
      id: "upcoming",
      title: "Upcoming releases",
      content: <UpcomingShelf canEdit={canEdit} />,
    });
  for (const c of sources.collections.data || []) {
    if (layout.data?.order?.includes(c.id) && !rows.some((r) => r.id === c.id))
      rows.push({
        id: c.id,
        title:
          c.kind === "award"
            ? `${c.year} ${c.category || c.title} nominees`
            : c.title,
        content: <CollectionRow canEdit={canEdit} collection={c} />,
      });
  }
  if (!custom && preset !== "mixed") {
    const allowed = {
      ebook: [
        "genres",
        "shortcuts",
        "trending",
        "library",
        "featured-authors",
        "new-releases",
      ],
      audio: ["library"],
      magazine: ["genres", "top-magazines"],
      podcast: ["genres", "podcasts"],
    }[preset];
    const filtered = rows.filter((r) => allowed.includes(r.id));
    rows.splice(0, rows.length, ...filtered);
    for (const row of rows) {
      if (row.id === "genres" && preset !== "audio")
        row.content = <DiscoverHighlights format={preset} />;
      if (row.id === "library" && (preset === "ebook" || preset === "audio")) {
        row.title = preset === "audio" ? "Recent audiobooks" : "Recent ebooks";
        row.content = <RecentLibrary format={preset} />;
      }
      if (
        preset === "ebook" &&
        (row.id === "trending" || row.id === "new-releases")
      )
        row.content = (
          <ProviderShelf shelf={row.id} medium="ebook" canEdit={canEdit} />
        );
    }
    if ((preset === "audio" || preset === "ebook") && account.data?.enabled)
      rows.push({
        id: "series-gaps",
        title: "Missing from your series",
        content: <SeriesContinuation canEdit={canEdit} format={preset} />,
      });
  }
  const order = (preferences?.order || []).flatMap((id) =>
    id === "personal"
      ? (sources.lists.data || []).map((l) => `personal:${l.id}`)
      : [id],
  );
  if (
    custom &&
    order.length &&
    !order.some((id) => ["genres", "shortcuts", "top-magazines"].includes(id))
  ) {
    order.unshift("genres", "shortcuts");
    order.splice(
      Math.max(2, order.indexOf("podcasts") + 1, order.indexOf("trending") + 1),
      0,
      "top-magazines",
    );
  }
  if (
    custom &&
    order.length &&
    !order.some((id) =>
      ["mix", "featured-books", "featured-authors"].includes(id),
    )
  ) {
    const start =
      Math.max(
        ...["genres", "shortcuts", "trending", "podcasts", "top-magazines"].map(
          (id) => order.indexOf(id),
        ),
      ) + 1;
    order.splice(
      start,
      0,
      "mix",
      ...(account.data?.enabled ? ["featured-books"] : []),
      "featured-authors",
    );
  }
  const options = [
    ...rows.map((r) => ({
      id: r.id,
      title: r.title,
      source: r.id.startsWith("personal:")
        ? "Your lists"
        : sources.collections.data?.some((c) => c.id === r.id)
          ? sources.collections.data.find((c) => c.id === r.id)?.kind ===
            "listopia"
            ? "Community lists"
            : "Master lists"
          : "Discover",
    })),
    ...(sources.collections.data || [])
      .filter((c) => !rows.some((r) => r.id === c.id))
      .map((c) => ({
        id: c.id,
        title:
          c.kind === "award"
            ? `${c.year} ${c.category || c.title} nominees`
            : c.title,
        source: c.kind === "listopia" ? "Community lists" : "Master lists",
      })),
  ];
  rows.sort((a, b) => {
    const ai = order.indexOf(a.id),
      bi = order.indexOf(b.id);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
  const visible = rows.filter((r) => !hidden.includes(r.id));
  const initialShelves = new Set(
    visible
      .filter(
        (row) =>
          ![
            "genres",
            "shortcuts",
            "podcasts",
            "top-magazines",
            "mix",
            "featured-books",
            "featured-authors",
          ].includes(row.id),
      )
      .slice(0, 6)
      .map((row) => row.id),
  );
  function toggle(id: string) {
    if (save.isPending) return;
    const previous = hidden.filter((key) => key !== "personal");
    persist({
      order: preferences?.order || [],
      hidden: previous.includes(id)
        ? previous.filter((key) => key !== id)
        : [...previous, id],
    });
  }
  // Let an automatic neighbour use the space left by a resized box.
  const spans: number[] = [];
  const widthOf = (id: string) =>
    sizes[id]?.width ??
    (["genres", "shortcuts", "podcasts", "top-magazines"].includes(id)
      ? undefined
      : 6);
  let remaining = 6;
  visible.forEach(({ id }, i) => {
    const fixed = widthOf(id);
    const next = widthOf(visible[i + 1]?.id);
    const span =
      fixed ?? (remaining < 6 ? remaining : next === 6 ? 6 : 6 - (next ?? 3));
    if (span > remaining) remaining = 6;
    spans.push(span);
    remaining -= span;
    if (remaining < 2) remaining = 6;
  });
  function move(from: number, to: number) {
    if (save.isPending || from === to || !visible[from] || !visible[to]) return;
    const updated = visible.map((r) => r.id);
    updated.splice(to, 0, ...updated.splice(from, 1));
    let pos = 0;
    persist({
      hidden,
      order: [
        ...rows.map((r) => (hidden.includes(r.id) ? r.id : updated[pos++])),
        ...order.filter((id) => !rows.some((r) => r.id === id)),
      ],
    });
  }
  return (
    <>
      <DiscoverNavigation />
      <Notice
        error={
          index.error ||
          saved.error ||
          layout.error ||
          account.error ||
          sources.lists.error ||
          sources.collections.error
        }
      />
      <DiscoverSearch />
      <SectionSearch slotId="discover-sections">
        <div
          className="preset-options"
          data-custom={custom}
          role="group"
          aria-label="Discover presets"
        >
          {(Object.keys(presetLabels) as Preset[])
            .filter((key) => key !== "podcast" || podcasts)
            .map((key) => (
              <button
                key={key}
                type="button"
                disabled={save.isPending}
                aria-pressed={preset === key}
                onClick={() => select(key)}
              >
                {presetLabels[key]}
              </button>
            ))}
        </div>
        {!layout.isPending &&
          rows.map((row) => (
            <label key={row.id}>
              <span>{row.title}</span>
              <input
                type="checkbox"
                role="switch"
                disabled={save.isPending}
                checked={!hidden.includes(row.id)}
                onChange={() => toggle(row.id)}
              />
            </label>
          ))}
      </SectionSearch>
      {!customizing && <Notice error={save.error} />}
      {customizing &&
        (sources.collections.isFetching || sources.lists.isFetching) && (
          <p role="status">Loading available shelves…</p>
        )}
      {(index.isPending || (!index.error && layout.isPending)) && <Loading />}
      {!layout.isPending && (
        <div className="discover-board">
          {visible.map((row, index) => {
            const size = sizes[row.id];
            return (
              <div
                key={row.id}
                data-shelf={row.id}
                style={
                  {
                    "--span": spans[index],
                    "--box-height": size?.height
                      ? size.height + "px"
                      : undefined,
                  } as React.CSSProperties
                }
                className="discover-module"
                data-card-layout={size?.layout || "Default"}
                data-fixed-height={!!size?.height}
                onDragOver={(e) => {
                  if (
                    e.dataTransfer.types.includes(
                      "application/bookadarr-module",
                    )
                  )
                    e.preventDefault();
                }}
                onDrop={(e) => {
                  const source = e.dataTransfer.getData(
                    "application/bookadarr-module",
                  );
                  if (source) move(Number(source), index);
                }}
              >
                <ModuleControls
                  title={row.title}
                  index={index}
                  count={visible.length}
                  busy={save.isPending}
                  move={(to) => move(index, to)}
                />
                <div className="module-body" data-title={row.title}>
                  <DeferredShelf
                    title={row.title}
                    immediate={
                      index < 8 ||
                      initialShelves.has(row.id) ||
                      row.id === "library"
                    }
                  >
                    {row.content}
                  </DeferredShelf>
                </div>
                <ModuleResize
                  title={row.title}
                  busy={save.isPending}
                  hide={() => toggle(row.id)}
                  size={size}
                  resize={(value, commit) => resize(row.id, value, commit)}
                />
              </div>
            );
          })}
        </div>
      )}
      {rows.length > 0 && rows.every((r) => hidden.includes(r.id)) && (
        <p className="explore-empty">
          Your home is clear. Use the view button at the top to choose shelves,
          or add a collection.
        </p>
      )}
      {(custom || preset === "mixed" || preset === "ebook") && (
        <Link className="back-link" to="/discover?view=yours">
          Browse all your lists →
        </Link>
      )}
      {customizing &&
        home.isSuccess &&
        !layout.isPending &&
        sources.collections.isSuccess &&
        sources.lists.isSuccess &&
        !sources.collections.isPlaceholderData &&
        !sources.lists.isPlaceholderData && (
          <CustomizeDiscover
            shelves={options}
            initial={{
              order: rows.map((r) => r.id),
              hidden: hidden.filter((id) => id !== "personal"),
            }}
            close={() => setCustomizing(false)}
            save={(draft) => save.mutate(draft)}
            busy={save.isPending}
            error={save.error}
          />
        )}
    </>
  );
}

function CollectionIndex({ awards }: { awards: boolean }) {
  const [params, setParams] = useSearchParams();
  const year = params.get("year") ? Number(params.get("year")) : undefined;
  const category = params.get("category") || "";
  const genre = params.get("genre") || "";
  const q = params.get("q") || "";
  const source = params.get("source") || "all";
  const audience = params.get("audience") || "";
  const language = params.get("language") || "";
  const query = usePagedQuery({
    queryKey: [
      "discovery-collections",
      { awards, year, category, genre, q, source, audience, language },
    ],
    queryFn: async (page, signal) =>
      result(
        await api.GET("/api/discovery/collections", {
          params: {
            query: {
              kind: awards ? "award" : "collections",
              provider:
                source === "all" || source === "hardcover" ? "" : source,
              audience,
              language,
              year,
              category,
              genre,
              q,
              page,
            },
          },
          signal,
        }),
      ),
    next: (last, pages) =>
      pages.reduce((n, p) => n + p.items.length, 0) < last.total
        ? pages.length + 1
        : undefined,
  });
  function change(key: string, value: string) {
    setParams((p) => {
      const next = new URLSearchParams(p);
      value ? next.set(key, value) : next.delete(key);
      next.delete("page");
      return next;
    });
  }
  return (
    <>
      <div className="explore-view-heading">
        <div>
          <h2>
            {awards
              ? "Stories worth celebrating"
              : "Collections worth exploring"}
          </h2>
          <p>
            {awards
              ? "Award winners, finalists, and honors from the organizations that chose them."
              : "Bestsellers, recording releases, and reader-curated lists in one place."}
          </p>
        </div>
      </div>
      <div className="explore-filters">
        {awards ? (
          <>
            <label>
              Year
              <select
                value={year || ""}
                onChange={(e) => change("year", e.target.value)}
              >
                <option value="">All years</option>
                {query.data?.years.map((y) => (
                  <option key={y}>{y}</option>
                ))}
              </select>
            </label>
            <label>
              Category
              <select
                value={category}
                onChange={(e) => change("category", e.target.value)}
              >
                <option value="">All categories</option>
                {query.data?.categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <Link
              className="back-link"
              to={`/discover?${new URLSearchParams({ ...Object.fromEntries(params), view: "browse", winners: "1" })}`}
            >
              Browse winners <Trophy size={14} />
            </Link>
          </>
        ) : (
          <label>
            Genre
            <select
              value={genre}
              onChange={(e) => change("genre", e.target.value)}
            >
              <option value="">All genres</option>
              {query.data?.genres.map((g) => (
                <option key={g} value={g}>
                  {genreLabel(g)}
                </option>
              ))}
            </select>
          </label>
        )}
        {
          <label>
            Source
            <select
              aria-label="Source"
              value={source}
              onChange={(e) => change("source", e.target.value)}
            >
              <option value="all">All sources</option>
              {(query.data?.providers || ["goodreads"]).map((provider) => (
                <option key={provider} value={provider}>
                  {collectionSource(provider)}
                </option>
              ))}
              {!awards && <option value="hardcover">Hardcover</option>}
            </select>
          </label>
        }
        <label>
          Audience
          <select
            value={audience}
            onChange={(e) => change("audience", e.target.value)}
          >
            <option value="">All audiences</option>
            {(query.data?.audiences || [])
              .filter((a) => a !== "all")
              .map((a) => (
                <option key={a} value={a}>
                  {genreLabel(a)}
                </option>
              ))}
          </select>
        </label>
        <label>
          Language
          <select
            value={language}
            onChange={(e) => change("language", e.target.value)}
          >
            <option value="">All languages</option>
            {query.data?.languages?.map((l) => (
              <option key={l} value={l}>
                {languageName(l)}
              </option>
            ))}
          </select>
        </label>
        <SectionSearch>
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              change("q", String(new FormData(e.currentTarget).get("q") || ""));
            }}
          >
            <Search size={18} aria-hidden />
            <input
              name="q"
              aria-label="Search collections"
              placeholder="Search collections"
              defaultValue={q}
              key={q}
            />
            <button aria-label="Search collections">Search</button>
          </form>
        </SectionSearch>
        {(year ||
          category ||
          genre ||
          q ||
          source !== "all" ||
          audience ||
          language) && (
          <button
            onClick={() =>
              setParams({ view: awards ? "awards" : "collections" })
            }
          >
            Clear filters
          </button>
        )}
      </div>
      {(awards || source !== "hardcover") && (
        <>
          <Notice error={query.error} />
          {query.isPending && <Loading />}
          {query.data && (
            <>
              <div className="explore-collections">
                {query.data.items.map((c) => (
                  <CollectionTile collection={c} key={c.id} />
                ))}
              </div>
              {!query.data.items.length && (
                <p className="explore-empty">
                  No collections match. Try another filter.
                </p>
              )}
              <InfiniteScroll query={query} />
              {awards && query.data.archive_gaps.length > 0 && (
                <p className="explore-footnote">
                  Archive coverage is incomplete for{" "}
                  {query.data.archive_gaps.join(", ")}. Only verified results
                  are shown.
                </p>
              )}
            </>
          )}{" "}
        </>
      )}
      {!awards && (source === "all" || source === "hardcover") && (
        <HardcoverCollections
          term={[q, genreLabel(genre)].filter(Boolean).join(" ")}
        />
      )}
    </>
  );
}

function Browse() {
  const [params, setParams] = useSearchParams();
  const index = useCollections();
  const year = params.get("year") ? Number(params.get("year")) : undefined;
  const category = params.get("category") || "";
  const genre = params.get("genre") || "";
  const winners = params.get("winners") === "1";
  const owned = params.get("owned") === "1";
  const q = params.get("q") || "";
  const source = params.get("source") || "all";
  const audience = params.get("audience") || "";
  const language = params.get("language") || "";
  const query = usePagedQuery({
    queryKey: [
      "discovery-browse",
      { year, category, genre, winners, owned, q, source, audience, language },
    ],
    queryFn: async (page, signal) =>
      result(
        await api.GET("/api/discovery/browse", {
          params: {
            query: {
              page,
              year,
              category,
              genre,
              winners,
              owned,
              q,
              provider: source === "all" ? "" : source,
              audience,
              language,
            },
          },
          signal,
        }),
      ),
    next: (last, pages) => (last.has_more ? pages.length + 1 : undefined),
    staleTime: 60_000,
  });
  function change(key: string, value: string) {
    setParams((p) => {
      const n = new URLSearchParams(p);
      value ? n.set(key, value) : n.delete(key);
      n.delete("page");
      return n;
    });
  }
  return (
    <>
      <div className="explore-view-heading">
        <div>
          <h2>
            {winners ? "The winners' shelf" : "Find something worth reading"}
          </h2>
          <p>Explore the books in our discovery collections.</p>
        </div>
      </div>
      <div className="explore-filters">
        <label>
          Genre
          <select
            value={genre}
            onChange={(e) => change("genre", e.target.value)}
          >
            <option value="">All genres</option>
            {index.data?.genres.map((g) => (
              <option key={g} value={g}>
                {genreLabel(g)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Award year
          <select
            value={year || ""}
            onChange={(e) => change("year", e.target.value)}
          >
            <option value="">Any year</option>
            {index.data?.years.map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
        </label>
        <button
          aria-pressed={winners}
          onClick={() => change("winners", winners ? "" : "1")}
        >
          <Trophy size={15} /> Winners
        </button>
        <button
          aria-pressed={owned}
          onClick={() => change("owned", owned ? "" : "1")}
        >
          <Check size={15} /> In library
        </button>
      </div>
      {category && (
        <button onClick={() => change("category", "")}>{category} ×</button>
      )}
      <div className="button-row">
        {source !== "all" && (
          <button onClick={() => change("source", "")}>
            {collectionSource(source)} ×
          </button>
        )}
        {audience && (
          <button onClick={() => change("audience", "")}>
            {genreLabel(audience)} ×
          </button>
        )}
        {language && (
          <button onClick={() => change("language", "")}>
            {languageName(language)} ×
          </button>
        )}
      </div>
      <Notice error={query.error} />
      {query.isPending && <Loading />}
      {query.data && (
        <>
          <p className="explore-result-count">
            {query.data.total.toLocaleString()} books
          </p>
          <CollectionBooks items={query.data.items} />
          {!query.data.items.length && (
            <p className="explore-empty">No books match these filters.</p>
          )}
          <InfiniteScroll query={query} />
        </>
      )}
    </>
  );
}

function CollectionPage({ id }: { id: string; canEdit?: boolean }) {
  const [params] = useSearchParams();
  const winners = params.get("winners") === "1";
  const preview = useQuery({
    queryKey: ["discovery-collection", id, "snapshot", winners],
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/discovery/collections/{collection_id}", {
          params: { path: { collection_id: id }, query: { winners } },
          signal,
        }),
      ),
    staleTime: 300_000,
    refetchInterval: refreshPending,
  });
  const fullQuery = usePagedQuery({
    queryKey: ["discovery-collection", id, winners],
    queryFn: async (page, signal) =>
      result(
        await api.GET("/api/discovery/collections/{collection_id}", {
          params: {
            path: { collection_id: id },
            query: { page, winners, full: true },
          },
          signal,
        }),
      ),
    next: (last, pages) => (last.has_more ? pages.length + 1 : undefined),
    staleTime: 60_000,
    refetchInterval: refreshPending,
  });
  const query = {
    ...fullQuery,
    data: fullQuery.data ?? preview.data,
    error: fullQuery.error || (!fullQuery.data ? preview.error : null),
    isPending: fullQuery.isPending && !preview.data,
  };
  const c = query.data?.collection;
  const items = [
    ...new Map(
      (query.data?.items || []).map((book) => [book.external_id, book]),
    ).values(),
  ];
  return (
    <>
      <ReturnLink
        fallback={`/discover?view=${c?.kind === "award" ? "awards" : "collections"}`}
        label={c?.kind === "award" ? "Awards" : "Collections"}
      />
      <Notice error={query.error} />
      {query.isPending && <Loading />}
      {fullQuery.error && !fullQuery.data && (
        <button disabled={query.isFetching} onClick={() => query.refetch()}>
          Retry collection
        </button>
      )}
      {c && query.data && (
        <>
          <header className="explore-detail-heading">
            <div>
              <h2>{c.title}</h2>
              {c.description && (
                <p className="curation-description">{c.description}</p>
              )}
              {c.edition_date && (
                <p className="curation-note">List edition: {c.edition_date}</p>
              )}
            </div>
          </header>
          {c.warning && <p className="notice">{c.warning}</p>}
          {c.coverage === "partial" && (
            <p className="curation-note">
              A selection from this source; this is not a complete archive.
            </p>
          )}
          <CollectionBooks items={items} />
          {!items.length && (
            <p className="explore-empty">
              {winners
                ? "No winner is recorded for this selection yet. Choose All selections to see the nominees."
                : "No books are available in this collection yet."}
            </p>
          )}
          <InfiniteScroll query={query} />
          <p className="explore-footnote">
            {c.kind === "listopia"
              ? "Books load from Goodreads as you scroll."
              : `Verified ${new Date(c.updated_at).toLocaleDateString()} · ${c.refresh_mode === "app-update" ? "Official award facts are updated with Bookadarr releases." : "Collections refresh daily while followed."}`}
          </p>
        </>
      )}
    </>
  );
}

function YourLists({ canEdit }: { canEdit: boolean }) {
  const saved = useCollections({ saved: true, limit: 100 });
  const toRead = useTrackStoryGraphToRead(canEdit);
  return (
    <>
      <div className="explore-view-heading">
        <div>
          <h2>Your reading, your shelves</h2>
          <p>Connected shelves and collections you have saved.</p>
        </div>
        <Link
          className="list-settings-link"
          to="/settings#reading"
          aria-label="Reading accounts"
          title="Reading accounts settings"
        >
          <Settings size={20} aria-hidden="true" />
        </Link>
      </div>
      <FollowedLists home={false} canEdit={canEdit} />
      <Notice error={saved.error || toRead.error} />
      {saved.isPending && <Loading />}
      {!!saved.data?.items.length && (
        <>
          <h2 className="explore-subheading">Saved collections</h2>
          <div className="explore-collections">
            {saved.data.items.map((c) => (
              <CollectionTile key={c.id} collection={c} />
            ))}
          </div>
        </>
      )}
    </>
  );
}

function ProviderShelf({
  shelf,
  full = false,
  medium,
}: {
  medium?: "ebook";
  shelf: "trending" | "new-releases";
  canEdit: boolean;
  full?: boolean;
}) {
  const query = usePagedQuery({
    queryKey: ["discovery", shelf, full],
    ...browseCache,
    refetchInterval: refreshPending,
    queryFn: async (page, signal) =>
      result(
        await api.GET("/api/discovery/hardcover/{shelf}", {
          signal,
          params: { path: { shelf }, query: { page } },
        }),
      ),
    staleTime: 300_000,
    retry: false,
    next: (last, pages) =>
      last.has_more &&
      pages.length < 25 &&
      (full || pages.reduce((n, p) => n + (p.items?.length || 0), 0) < 100)
        ? pages.length + 1
        : undefined,
  });
  return (
    <section
      className="discovery-section"
      aria-label={
        shelf === "trending" ? "Trending books" : "Recently published books"
      }
    >
      <Notice error={query.error} />
      {query.isPending && <Loading />}
      {query.data && (
        <DiscoveryShelf
          shelf={{
            ...query.data,
            title: shelf === "trending" ? "Trending books" : query.data.title,
            items: full ? query.data.items : query.data.items?.slice(0, 100),
          }}
          grid={full}
          medium={medium}
          viewAll={
            !full && !query.hasNextPage
              ? `/discover?view=browse&shelf=${shelf}`
              : undefined
          }
          controls={
            <div className="button-row">
              {!full && (
                <ShelfPagination
                  page={1}
                  hasMore={query.hasNextPage}
                  busy={query.isFetching}
                  onPage={() => {}}
                  infinite={{
                    fetchNextPage: query.fetchNextPage,
                    isFetchNextPageError: query.isFetchNextPageError,
                    count: query.data?.items?.length || 0,
                  }}
                  label="shelf"
                  max={25}
                />
              )}
            </div>
          }
        />
      )}
      {!full && query.data && (
        <Link
          className="discover-more"
          to={`/discover?view=browse&shelf=${shelf}`}
        >
          View all <ArrowRight size={16} aria-hidden="true" />
        </Link>
      )}
      {full && <InfiniteScroll query={query} />}
      {(query.error || query.data?.status === "unavailable") && (
        <button disabled={query.isFetching} onClick={() => query.refetch()}>
          Retry shelf
        </button>
      )}
    </section>
  );
}
