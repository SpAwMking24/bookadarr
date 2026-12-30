import { useEffect, useState, useRef } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { RefreshCw, ArrowLeft, Plus, Check } from "lucide-react";
import { plainRequest } from "../api/readingApps";
import { Empty, Loading, Notice as Message } from "../components";
import { magazineText as safe } from "../magazineText";
import { FilterSearch } from "../components/SectionSearch";
import MagazineAccess, { coverIssue } from "../components/MagazineAccess";
import MagazineSearch, {
  CatalogueIssues,
  type Entry,
} from "../components/MagazineSearch";
import MagazineGuide from "../components/MagazineGuide";
import { areaLayout, useDisplayPreferences } from "../displayPreferences";
import "../magazines.css";
import Cover from "../components/MagazineCover";
import { hasWords } from "../magazineResults";

type Listing = {
  name: string;
  id: string;
  label: string;
  cover: string;
  rank: number;
};
type Issue = {
  id: string;
  publication: string;
  title: string;
  label?: string;
  cover?: string;
  indexed?: boolean;
};
type Subscription = {
  publication: string;
  genre?: string;
  issues?: Issue[];
  mode?: string;
  status?: string;
  wanted?: string[];
  checked_at?: string;
  error?: string;
};
const archive = (name: string) =>
  "/magazines/archive/" + encodeURIComponent(name);
const followUrl = (name: string) =>
  "/magazines/subscriptions/" + encodeURIComponent(name);
const sort = new Intl.Collator("en", { numeric: true });
function Notice({ error }: { error: Error | null }) {
  return error ? <Message error={new Error(safe(error.message))} /> : null;
}
function status(s: Subscription) {
  if (s.error === "This issue is no longer available.")
    return "Last search found no matching download.";
  return s.error
    ? safe(s.error)
    : s.status
      ? safe(s.status)
      : s.checked_at
        ? "Following"
        : "Checking latest issue…";
}
export default function Magazines({
  admin,
  library = false,
}: {
  admin: boolean;
  library?: boolean;
}) {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [query, setQuery] = useState("");
  const [catalogue, setCatalogue] = useState("");
  const [filter, setView] = useState("Browse");
  const view = library ? "Saved" : filter;
  const location = useLocation();
  const [publication, setPublication] = useState<string>(
    location.state?.publication || "",
  );
  const [params, setParams] = useSearchParams();
  const genre = library ? "" : params.get("genre") || "";
  function setGenre(value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set("genre", value);
    else next.delete("genre");
    setParams(next, { replace: true, state: location.state });
  }
  const [country, setCountry] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const directory = useQuery({
    queryKey: ["magazines", "classification"],
    queryFn: () =>
      plainRequest<Record<string, { country?: string; genre?: string }>>(
        "/magazines/classification",
      ),
  });
  const origin = (name: string) =>
    directory.data?.[name]?.country || "Unclassified";
  const [guide, setGuide] = useState<string | null>(null);
  const term = query.trim();
  // The search box asks every source once typing pauses.
  useEffect(() => {
    if (library || term.length < 2 || term.length > 120) return;
    const timer = setTimeout(() => setCatalogue(term), 700);
    return () => clearTimeout(timer);
  }, [term, library]);
  const prefs = useDisplayPreferences();
  const { layout, cover } = areaLayout(prefs, "magazines");
  const grid = {
    "data-size": layout,
    "data-style": cover === "default" ? prefs.coverStyle : cover,
  };
  const categories = useQuery({
    queryKey: ["magazines", "categories"],
    queryFn: () =>
      plainRequest<Record<string, string[]>>("/magazines/categories"),
    staleTime: 3600000,
  });
  const groups = categories.data ?? {};
  const publishers = Object.values(groups).flat();
  const discovery = useQuery({
    queryKey: ["magazines", "discovery"],
    enabled: !library,
    queryFn: () => plainRequest<string[]>("/magazines/discovery"),
    staleTime: 21600000,
    retry: false,
  });
  const sections = library ? [] : (discovery.data ?? []);
  const shelves = useQueries({
    queries: sections.map((g) => ({
      queryKey: ["magazines", "discovery", g],
      queryFn: () =>
        plainRequest<Listing[]>(
          "/magazines/discovery/" + encodeURIComponent(g),
        ),
      enabled: view === "Browse" && (!genre || genre === g || !!publication),
      staleTime: 21600000,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  });
  const feeds = sections.flatMap((g) =>
    ["google", "archive"].map((source) => ({ g, source })),
  );
  const additions = useQueries({
    queries: feeds.map(({ g, source }) => ({
      queryKey: ["magazines", "browse", source, g],
      queryFn: () =>
        plainRequest<(Entry & { name: string })[]>(
          "/magazines/search/browse/" + source + "/" + encodeURIComponent(g),
        ),
      enabled: view === "Browse" && (!genre || genre === g || !!publication),
      staleTime: 300000,
      retry: false,
      refetchOnWindowFocus: false,
    })),
  });
  const subscriptions = useQuery({
    queryKey: ["magazines", "subscriptions"],
    queryFn: () => plainRequest<Subscription[]>("/magazines/subscriptions"),
    enabled: admin,
    refetchInterval: (q) =>
      q.state.data?.some((s) => !s.checked_at) ? 5000 : 30000,
  });
  const follows = admin ? (subscriptions.data ?? []) : [];
  const shelf = useQuery({
    queryKey: ["magazines", "saved"],
    queryFn: () => plainRequest<Issue[]>("/magazines"),
    refetchOnMount: "always",
    refetchInterval: follows.some((s) => !s.checked_at)
      ? 5000
      : follows.length
        ? 30000
        : false,
  });
  // A one-off download removes its subscription when the file arrives.
  useEffect(() => {
    void cache.invalidateQueries({ queryKey: ["magazines", "saved"] });
  }, [cache, follows.length]);
  const archives = useQueries({
    queries: (library ? [] : publishers).map((name) => ({
      queryKey: ["magazines", "archive", name],
      queryFn: () => plainRequest<Issue[]>(archive(name)),
      staleTime: 3600000,
      retry: false,
    })),
  });
  function refresh() {
    return cache.invalidateQueries({ queryKey: ["magazines"] });
  }
  function clear(value = "") {
    setQuery(value);
    if (value.trim() !== term) setCatalogue("");
  }
  function open(name: string) {
    setPublication(name);
    clear();
    setView("Browse");
    window.scrollTo(0, 0);
  }
  const change = useMutation({
    mutationFn: ({
      name,
      mode,
      category,
      location,
    }: {
      name: string;
      mode?: string;
      category?: string;
      location?: string;
    }) =>
      plainRequest<void>(
        followUrl(name) +
          (mode
            ? "?" +
              new URLSearchParams({
                mode,
                genre: category || "Other",
                country: location || "",
              })
            : ""),
        { method: mode ? "PUT" : "DELETE" },
      ),
    onSuccess: async (_, v) => {
      await cache.invalidateQueries({
        queryKey: ["magazines", "subscriptions"],
      });
      setGuide(null);
      void cache.invalidateQueries({
        queryKey: ["magazines", "classification"],
      });
      if (v.mode) {
        setGenre("");
        setCountry("");
        open(
          v.name.toLowerCase() === "the beano"
            ? "Beano"
            : publishers.find(
                (p) => p.toLowerCase() === v.name.toLowerCase(),
              ) || v.name,
        );
      }
    },
  });
  // Fetches the latest issue without leaving the shelf.
  const saved = new Map(shelf.data?.map((i) => [i.id, i]));
  const rows = new Map(saved);
  for (const i of [
    ...follows.flatMap((s) => s.issues ?? []),
    ...archives.flatMap((a) => a.data ?? []),
  ])
    rows.set(i.id, { ...i, cover: i.cover || saved.get(i.id)?.cover });
  const local = Array.from(
    new Set([
      ...publishers,
      ...follows.map((s) => s.publication),
      ...[...rows.values()].map((i) => i.publication),
    ]),
  );
  const known = new Map(local.map((n) => [n.toLowerCase(), n]));
  const listings = new Map<string, Listing & { genre: string }>();
  sections.forEach((g, index) => {
    for (const row of shelves[index]?.data ?? []) {
      const key = row.name.toLowerCase();
      const name = known.get(key) ?? row.name;
      known.set(key, name);
      if (!listings.has(name)) listings.set(name, { ...row, genre: g });
    }
  });
  const extra = new Map<string, Map<string, Entry>>();
  const active = publication.toLowerCase();
  additions.forEach(({ data }, index) => {
    for (const entry of data ?? []) {
      const key = entry.name.toLowerCase();
      const name = known.get(key) ?? entry.name;
      known.set(key, name);
      if (!extra.has(key)) extra.set(key, new Map());
      extra.get(key)!.set(entry.url, entry);
      const existing = listings.get(name);
      if (
        !existing ||
        (!existing.id &&
          entry.cover &&
          (!existing.cover || entry.date > existing.label))
      ) {
        listings.set(name, {
          name,
          id: "",
          genre: existing?.genre ?? feeds[index].g,
          rank: 1500,
          label: entry.date,
          cover: entry.cover,
        });
      }
    }
  });
  const titles = Array.from(new Set([...local, ...listings.keys()]));
  const localNames = new Set(local);
  const selected = publishers.includes(publication)
    ? undefined
    : listings.get(known.get(active) ?? publication);
  const history = useQuery({
    queryKey: ["magazines", "history", selected?.genre, selected?.id],
    queryFn: () =>
      plainRequest<Pick<Listing, "cover" | "label">[]>(
        "/magazines/discovery/" +
          encodeURIComponent(selected!.genre) +
          "/" +
          selected!.id,
      ),
    enabled: !!selected?.id && view === "Browse",
    staleTime: 21600000,
    retry: false,
  });
  const matches = (s: string) => hasWords(s, term);
  const previews =
    selected?.id && view === "Browse"
      ? [selected, ...(history.data ?? [])].filter(
          (x, i, a) =>
            a.findIndex(
              (y) => y.cover.split("/").pop() === x.cover.split("/").pop(),
            ) === i && matches([publication, x.label].join(" ")),
        )
      : [];
  const sub = (name: string) => follows.find((s) => s.publication === name);
  const group = (name: string) =>
    Object.keys(groups).find((k) => groups[k].includes(name)) ||
    sub(name)?.genre ||
    directory.data?.[name]?.genre ||
    listings.get(name)?.genre ||
    "Other";
  const genres = Array.from(
    new Set([...Object.keys(groups), ...sections, ...titles.map(group)]),
  );
  // Search results name an issue, not a publication: match the longest known title
  // it starts with, then a genre named in it.
  const words = (s: string) =>
    " " + s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ") + " ";
  const genreOf = (title: string) => {
    const text = words(title);
    const name = titles
      .filter((n) => words(n).trim() && text.startsWith(words(n)))
      .sort((a, b) => b.length - a.length)[0];
    if (name && group(name) !== "Other") return group(name);
    return (
      genres.find((g) =>
        words(g)
          .split(" ")
          .some((w) => w.length > 3 && text.includes(" " + w + " ")),
      ) || "Other"
    );
  };
  const available = (i: Issue) =>
    view === "Browse" || (view === "Saved") === saved.has(i.id);
  const external =
    view === "Browse"
      ? Array.from(extra.get(active)?.values() ?? [])
          .filter((i) => matches([publication, i.title, i.date].join(" ")))
          .sort((a, b) => b.date.localeCompare(a.date))
      : [];
  const back = useQuery({
    queryKey: ["magazines", "back-issues", publication],
    queryFn: () =>
      plainRequest<(Entry & { year: number })[]>(
        "/magazines/search/issues/" + encodeURIComponent(publication),
      ),
    enabled: !!publication && view === "Browse",
    staleTime: 3600000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const older =
    view === "Browse" && publication
      ? (back.data ?? []).filter((i) =>
          matches([publication, i.title, i.date].join(" ")),
        )
      : [];
  const years = Array.from(new Set(older.map((i) => i.year)));
  // The archive icon lands on the back issues once they have loaded.
  const [jump, setJump] = useState(false);
  const backSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!jump || (!older.length && !back.isFetched)) return;
    backSection.current?.scrollIntoView({ block: "start" });
    setJump(false);
  }, [jump, older.length, back.isFetched]);
  const [openYears, setOpenYears] = useState<Record<string, boolean>>({});
  const byTitle = new Map<string, Issue[]>();
  for (const i of rows.values()) {
    if (!byTitle.has(i.publication)) byTitle.set(i.publication, []);
    byTitle.get(i.publication)!.push(i);
  }
  const issues = (name: string) =>
    (byTitle.get(name) ?? []).sort((a, b) => sort.compare(b.title, a.title));
  const visible = titles
    .map((name) => ({ name, all: issues(name) }))
    .filter(
      ({ name, all }) =>
        (!genre || group(name) === genre) &&
        (!country || origin(name) === country) &&
        (all.some(
          (i) => available(i) && matches([name, i.title, i.label].join(" ")),
        ) ||
          (view === "Browse" &&
            (matches(name) ||
              (!!term &&
                Array.from(extra.get(name.toLowerCase())?.values() ?? []).some(
                  (i) => matches(i.title + " " + i.date),
                ))) &&
            (sub(name) || listings.has(name)))),
    );
  const current = issues(publication).filter(
    (i) => available(i) && matches([publication, i.title, i.label].join(" ")),
  );
  const watching = sub(publication);
  const loading =
    shelf.isPending ||
    categories.isPending ||
    archives.some((a) => a.isPending) ||
    discovery.isFetching ||
    shelves.some((s) => s.isFetching) ||
    additions.some((s) => s.isFetching) ||
    back.isFetching;
  function follow(name: string) {
    change.reset();
    setGuide(name);
  }
  return (
    <section className="magazines">
      <FilterSearch
        label={
          library
            ? "Search saved magazines and issues"
            : "Search magazines and issues"
        }
        value={query}
        change={clear}
        submit={() => {
          if (!library && term.length >= 2 && term.length <= 120)
            setCatalogue(term);
        }}
      />
      <header>
        {publication && (
          <button
            className="icon-button"
            aria-label="Back to genres"
            onClick={() => open("")}
          >
            <ArrowLeft size={18} />
          </button>
        )}
        <h1>{publication || "Magazines"}</h1>
        {admin &&
          (watching ? (
            <button
              className="mag-add"
              disabled={change.isPending}
              aria-label={"Unfollow " + publication}
              onClick={() => change.mutate({ name: publication })}
            >
              <Check size={15} /> Following
            </button>
          ) : (
            <button
              className="primary mag-add"
              onClick={() => follow(publication || term)}
            >
              <Plus size={16} />
              {publication ? "Follow" : "Follow magazine"}
            </button>
          ))}
        {library && (
          <Link to="/discover?view=magazines" state={{ publication }}>
            Find more
          </Link>
        )}
        <button
          className="icon-button"
          aria-label="Refresh magazines"
          disabled={loading}
          onClick={() => refresh()}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      {watching && view !== "Saved" && (
        <p role="status" className="muted">
          {status(watching)}
        </p>
      )}
      <div className="mag-controls">
        {!library && (
          <div role="group" aria-label="Issue filter">
            {["Browse", "Saved", "Missing"].map((v) => (
              <button
                key={v}
                aria-pressed={view === v}
                onClick={() =>
                  v === "Saved"
                    ? navigate("/library?view=magazines", {
                        state: { publication },
                      })
                    : setView(v)
                }
              >
                {v}
              </button>
            ))}
          </div>
        )}
        {!publication && (
          <section className="mag-filters">
            <select
              aria-label="Genre"
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
            >
              <option value="">All genres</option>
              {genres.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <select
              aria-label="Country"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
            >
              <option value="">All countries</option>
              {Array.from(new Set(titles.map(origin)))
                .sort()
                .map((c) => (
                  <option key={c}>{c}</option>
                ))}
            </select>
          </section>
        )}
      </div>
      <Notice error={categories.error} />
      <Notice error={directory.error} />
      {view === "Browse" &&
        !publication &&
        (discovery.isError ||
          shelves.some(
            (s, i) => s.isError && (!genre || genre === sections[i]),
          )) && (
          <p className="muted">
            Some magazine listings are unavailable. Refresh to try again.
          </p>
        )}
      <Notice error={shelf.error} />
      {admin && <Notice error={subscriptions.error} />}
      {guide === null && <Notice error={change.error} />}
      {term.length > 120 ? (
        <p role="alert">Use up to 120 characters.</p>
      ) : (
        !library &&
        term.length >= 2 && (
          <MagazineSearch
            admin={admin}
            catalogue={catalogue}
            open={open}
            grid={grid}
            genres={genres}
            genre={publication ? "" : genre}
            genreOf={genreOf}
          />
        )
      )}
      {view !== "Saved" &&
        archives.map(
          (a, i) =>
            (!publication || publishers[i] === publication) &&
            (!genre || group(publishers[i]) === genre) && (
              <Notice key={publishers[i]} error={a.error} />
            ),
        )}
      {!publication ? (
        genres.map((g) => {
          const rank = (n: string) =>
            Math.min(
              listings.get(n)?.rank ?? 3000,
              localNames.has(n) ? 500 : 3000,
            );
          const books = visible
            .filter((t) => group(t.name) === g)
            .sort((a, b) => rank(a.name) - rank(b.name));
          const limited = view === "Browse" && books.length > 10;
          return books.length ? (
            <section key={g} aria-label={g}>
              <h2>
                {g}
                <small>{books.length}</small>
                {limited && (
                  <button
                    className="mag-show-all"
                    aria-expanded={!!expanded[g]}
                    aria-controls={"shelf-" + genres.indexOf(g)}
                    onClick={() =>
                      setExpanded((prev) => ({ ...prev, [g]: !prev[g] }))
                    }
                  >
                    {expanded[g] ? "Show less" : "View all"}
                  </button>
                )}
              </h2>
              <div
                id={"shelf-" + genres.indexOf(g)}
                className="mag-grid mag-shelf"
                {...grid}
              >
                {(limited && !expanded[g] ? books.slice(0, 10) : books).map(
                  ({ name, all }) => {
                    const file = all.find(
                      (i) =>
                        saved.has(i.id) &&
                        (!library ||
                          matches([name, i.title, i.label].join(" "))),
                    );
                    const issue =
                        view === "Saved" && file
                          ? file
                          : view === "Browse" &&
                              !publishers.includes(name) &&
                              listings.has(name)
                            ? { ...listings.get(name)!, title: "" }
                            : (all[0] ?? { ...listings.get(name), title: "" }),
                      s = sub(name),
                      latest = all[0];
                    return (
                      <article key={name}>
                        <MagazineAccess
                          publication={name}
                          title={file?.title ?? latest?.title ?? ""}
                          cover={
                            file?.cover ||
                            latest?.cover ||
                            (!latest && !file ? issue.cover : undefined)
                          }
                          label={name}
                          genre={g}
                          download={admin}
                          backIssues={
                            library
                              ? undefined
                              : () => {
                                  open(name);
                                  setJump(true);
                                }
                          }
                        />
                        <button
                          className="mag-open"
                          aria-label={"View issues of " + name}
                          onClick={() => open(name)}
                        >
                          <Cover
                            name={name}
                            issue={issue}
                            localOnly={library}
                          />
                          <span className="mag-name">
                            <strong>{name}</strong>
                            {issue && (
                              <span>
                                {issue.label && issue.label !== "Annual edition"
                                  ? issue.label
                                  : issue.title}
                              </span>
                            )}
                            {s && view !== "Saved" && !(file && s.error) && (
                              <span className="mag-watch">{status(s)}</span>
                            )}
                          </span>
                        </button>
                      </article>
                    );
                  },
                )}
              </div>
            </section>
          ) : null;
        })
      ) : (
        <>
          {previews.length > 0 && (
            <>
              <h2>
                Issue covers <small>{previews.length}</small>
              </h2>
              {admin && !watching && (
                <p className="muted">
                  Follow this title to check your sources for available issues.
                </p>
              )}
              <Notice error={history.error} />
              <div className="mag-grid mag-shelf" {...grid}>
                {previews.map((i) => {
                  const label = i.label || publication;
                  const file = coverIssue(i.label || "");
                  const face = (
                    <>
                      <Cover name={publication} issue={i} />
                      <span className="mag-name">
                        <strong>{label}</strong>
                      </span>
                    </>
                  );
                  return (
                    <article key={i.cover}>
                      {file ? (
                        <MagazineAccess
                          publication={publication}
                          title={file}
                          cover={i.cover}
                          label={publication + " " + label}
                          genre={group(publication)}
                          download={admin}
                        >
                          {face}
                        </MagazineAccess>
                      ) : (
                        // No date to match a download on: look for it instead.
                        <button
                          type="button"
                          className="mag-open"
                          aria-label={"Find " + publication + " " + label}
                          onClick={() => clear(publication + " " + label)}
                        >
                          {face}
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            </>
          )}
          {external.length > 0 && (
            <section>
              <h2>
                Catalogue issues <small>{external.length}</small>
              </h2>
              <CatalogueIssues
                entries={external}
                grid={grid}
                publication={publication}
                download={admin}
              />
            </section>
          )}
          {current.length > 0 && (
            <h2>
              Issue history <small>{current.length}</small>
            </h2>
          )}
          <div className="mag-grid mag-shelf" {...grid}>
            {current.map((i) => (
              <article key={i.id} aria-label={publication + " " + i.title}>
                <MagazineAccess
                  publication={publication}
                  title={i.title}
                  cover={i.cover}
                  label={publication + " " + i.title}
                  genre={group(publication)}
                  download={admin}
                >
                  <Cover name={publication} issue={i} localOnly={library} />
                  <span className="mag-name">
                    <strong>{i.title}</strong>
                    {i.label && <span>{i.label}</span>}
                  </span>
                </MagazineAccess>
              </article>
            ))}
          </div>
          {older.length > 0 && (
            <section aria-label="Back issues" ref={backSection}>
              <h2>
                Back issues <small>{older.length}</small>
              </h2>
              {years.map((year, index) => {
                const id = publication + year;
                const shown = openYears[id] ?? (index === 0 || !!term);
                const rows = older.filter((i) => i.year === year);
                return (
                  <details key={id} className="mag-year" open={shown}>
                    <summary
                      onClick={(e) => {
                        e.preventDefault();
                        setOpenYears((p) => ({ ...p, [id]: !shown }));
                      }}
                    >
                      {year || "Undated"} <small>{rows.length}</small>
                    </summary>
                    {shown && (
                      <CatalogueIssues
                        entries={rows}
                        grid={grid}
                        publication={publication}
                        download={admin}
                      />
                    )}
                  </details>
                );
              })}
            </section>
          )}
        </>
      )}
      {!(publication ? current : visible).length &&
        !previews.length &&
        !external.length &&
        !older.length &&
        !catalogue &&
        (loading ? (
          <Loading label="Finding issues…" />
        ) : !watching || view !== "Browse" ? (
          library && !shelf.data?.length && !shelf.error ? (
            <Empty title="No saved magazines">
              <Link to="/discover?view=magazines">
                Find magazines in Discover
              </Link>
            </Empty>
          ) : (
            <Empty title="No matching issues">
              Try another genre or filter.
            </Empty>
          )
        ) : null)}
      {admin && guide !== null && (
        <MagazineGuide
          initial={guide}
          fixed={!!publication && !selected}
          genres={sections}
          genre={titles.includes(guide) ? group(guide) : genre || "Other"}
          country={
            directory.data?.[guide]?.country ||
            (country === "Unclassified" ? "" : country)
          }
          busy={change.isPending}
          error={change.error ? safe(change.error.message) : undefined}
          close={() => {
            setGuide(null);
            change.reset();
          }}
          submit={(name, mode, category, location) =>
            change.mutate({ name, mode, category, location })
          }
        />
      )}
    </section>
  );
}
