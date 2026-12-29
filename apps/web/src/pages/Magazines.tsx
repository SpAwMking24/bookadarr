import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  BookOpen,
  Download,
  RefreshCw,
  ArrowLeft,
  Plus,
  Check,
} from "lucide-react";
import { plainRequest } from "../api/readingApps";
import { coverImage } from "../coverImages";
import { Empty, Loading, Notice as Message } from "../components";
import { magazineText as safe } from "../magazineText";
import { FilterSearch } from "../components/SectionSearch";
import MagazineSearch, {
  CatalogueIssues,
  type Entry,
} from "../components/MagazineSearch";
import MagazineGuide from "../components/MagazineGuide";
import { areaLayout, useDisplayPreferences } from "../displayPreferences";
import "../magazines.css";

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
  checked_at?: string;
  error?: string;
};
const archive = (name: string) =>
  "/magazines/archive/" + encodeURIComponent(name);
const followUrl = (name: string) =>
  "/magazines/subscriptions/" + encodeURIComponent(name);
const sort = new Intl.Collator("en", { numeric: true });
function Cover({
  issue,
  name,
}: {
  issue?: { title?: string; label?: string; cover?: string };
  name: string;
}) {
  return (
    <span className="mag-cover">
      <span className="earth-issue" aria-hidden="true">
        <span>{name === "The Earth Observer" ? "NASA" : "MAGAZINE"}</span>
        <strong>{name}</strong>
        <span>{issue?.label || issue?.title}</span>
      </span>
      {issue?.cover && (
        <img
          key={issue.cover}
          loading="lazy"
          referrerPolicy="no-referrer"
          alt=""
          src={coverImage(issue.cover)}
          onError={(e) => (e.currentTarget.hidden = true)}
        />
      )}
    </span>
  );
}
function Notice({ error }: { error: Error | null }) {
  return error ? <Message error={new Error(safe(error.message))} /> : null;
}
function status(s: Subscription) {
  return s.error
    ? safe(s.error)
    : s.status
      ? safe(s.status)
      : s.checked_at
        ? "Following"
        : "Checking latest issue…";
}
export default function Magazines({ admin }: { admin: boolean }) {
  const cache = useQueryClient();
  const [query, setQuery] = useState("");
  const [catalogue, setCatalogue] = useState("");
  const [sources, setSources] = useState("");
  const [view, setView] = useState("Browse");
  const location = useLocation();
  const [publication, setPublication] = useState<string>(
    location.state?.publication || "",
  );
  const [genre, setGenre] = useState("");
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
    queryFn: () => plainRequest<string[]>("/magazines/discovery"),
    staleTime: 21600000,
    retry: false,
  });
  const sections = discovery.data ?? [];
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
    queries: publishers.map((name) => ({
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
    setCatalogue("");
    setSources("");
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
  const save = useMutation({
    mutationFn: (i: Issue) =>
      i.indexed && !sub(i.publication)
        ? plainRequest<void>(
            followUrl(i.publication) +
              "?mode=once&genre=Comics&issue=" +
              encodeURIComponent(i.id),
            { method: "PUT" },
          )
        : plainRequest<void>(
            i.indexed
              ? followUrl(i.publication) + "/issues/" + i.id
              : archive(i.publication) + "/" + i.id,
            { method: "POST" },
          ),
    onSuccess: () =>
      Promise.all(
        ["saved", "subscriptions"].map((key) =>
          cache.invalidateQueries({ queryKey: ["magazines", key] }),
        ),
      ),
  });
  // Fetches the latest issue without leaving the shelf.
  const grab = useMutation({
    mutationFn: ({
      name,
      category,
      location,
    }: {
      name: string;
      category: string;
      location: string;
    }) =>
      plainRequest<void>(
        followUrl(name) +
          "?" +
          new URLSearchParams({
            mode: "once",
            genre: category,
            country: location,
          }),
        { method: "PUT" },
      ),
    onSuccess: () =>
      Promise.all(
        ["saved", "subscriptions"].map((key) =>
          cache.invalidateQueries({ queryKey: ["magazines", key] }),
        ),
      ),
  });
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
  const previews =
    selected?.id && view === "Browse"
      ? [selected, ...(history.data ?? [])].filter(
          (x, i, a) =>
            a.findIndex(
              (y) => y.cover.split("/").pop() === x.cover.split("/").pop(),
            ) === i &&
            [publication, x.label]
              .join(" ")
              .toLowerCase()
              .includes(term.toLowerCase()),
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
  const matches = (s: string) => s.toLowerCase().includes(term.toLowerCase());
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
        label="Search magazines and issues"
        value={query}
        change={clear}
        submit={() => {
          if (term.length >= 2 && term.length <= 120) setCatalogue(term);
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
        <button
          className="icon-button"
          aria-label="Refresh magazines"
          disabled={loading}
          onClick={() => refresh()}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      {watching && (
        <p role="status" className="muted">
          {status(watching)}
        </p>
      )}
      <div className="mag-controls">
        <div role="group" aria-label="Issue filter">
          {["Browse", "Saved", "Missing"].map((v) => (
            <button
              key={v}
              aria-pressed={view === v}
              onClick={() => setView(v)}
            >
              {v}
            </button>
          ))}
        </div>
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
      <Notice error={save.error} />
      {admin && <Notice error={subscriptions.error} />}
      {guide === null && <Notice error={change.error} />}
      {term.length > 120 ? (
        <p role="alert">Use up to 120 characters.</p>
      ) : (
        term.length >= 2 && (
          <MagazineSearch
            admin={admin}
            term={term}
            catalogue={catalogue}
            sources={sources}
            setCatalogue={setCatalogue}
            setSources={setSources}
            follow={follow}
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
                    const issue =
                        view === "Browse" &&
                        !publishers.includes(name) &&
                        listings.has(name)
                          ? { ...listings.get(name)!, title: "" }
                          : (all[0] ?? { ...listings.get(name), title: "" }),
                      s = sub(name),
                      file = all.find((i) => saved.has(i.id)),
                      latest = all[0];
                    const busy =
                      (grab.isPending && grab.variables.name === name) ||
                      (save.isPending && save.variables.publication === name);
                    const failed =
                      grab.variables?.name === name
                        ? grab.error
                        : save.variables?.publication === name
                          ? save.error
                          : null;
                    return (
                      <article key={name}>
                        <button
                          className="mag-open"
                          aria-label={"View issues of " + name}
                          onClick={() => open(name)}
                        >
                          <Cover name={name} issue={issue} />
                          <span className="mag-name">
                            <strong>{name}</strong>
                            {issue && (
                              <span>
                                {issue.label && issue.label !== "Annual edition"
                                  ? issue.label
                                  : issue.title}
                              </span>
                            )}
                            {s && (
                              <span className="mag-watch">{status(s)}</span>
                            )}
                          </span>
                        </button>
                        {file ? (
                          <div className="mag-links">
                            <a
                              href={"/api/magazines/" + file.id + "/file"}
                              download={name + " " + file.title + ".pdf"}
                              aria-label={"Download " + name}
                            >
                              <Download size={15} />
                              Download
                            </a>
                          </div>
                        ) : (
                          admin &&
                          !s && (
                            <button
                              aria-label={"Download " + name}
                              disabled={
                                busy ||
                                grab.isPending ||
                                save.isPending ||
                                !shelf.data ||
                                !subscriptions.data
                              }
                              onClick={() => {
                                grab.reset();
                                save.reset();
                                if (latest) save.mutate(latest);
                                else
                                  grab.mutate({
                                    name,
                                    category: g,
                                    location:
                                      directory.data?.[name]?.country || "",
                                  });
                              }}
                            >
                              <Download size={15} />
                              {busy ? "Adding…" : "Download"}
                            </button>
                          )
                        )}
                        {failed && <Notice error={failed} />}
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
              <div className="mag-grid" {...grid}>
                {previews.map((i) => (
                  <article key={i.cover}>
                    <Cover name={publication} issue={i} />
                    <div className="mag-name">
                      <strong>{i.label || publication}</strong>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
          {external.length > 0 && (
            <section>
              <h2>
                Catalogue issues <small>{external.length}</small>
              </h2>
              <CatalogueIssues entries={external} />
            </section>
          )}
          {current.length > 0 && (
            <h2>
              Issue history <small>{current.length}</small>
            </h2>
          )}
          <div className="mag-grid" {...grid}>
            {current.map((i) => {
              const url = "/api/magazines/" + i.id + "/file";
              return (
                <article key={i.id} aria-label={publication + " " + i.title}>
                  <Cover name={publication} issue={i} />
                  <div className="mag-name">
                    <strong>{i.title}</strong>
                    {i.label && <span>{i.label}</span>}
                  </div>
                  {saved.has(i.id) ? (
                    <div className="mag-links">
                      <Link to={"/read/magazine/" + i.id}>
                        <BookOpen size={15} />
                        Read
                      </Link>
                      <a
                        href={url}
                        download={publication + " " + i.title + ".pdf"}
                        aria-label={"Download " + publication + " " + i.title}
                      >
                        <Download size={15} />
                      </a>
                    </div>
                  ) : admin ? (
                    <button
                      disabled={save.isPending || !shelf.data}
                      onClick={() => save.mutate(i)}
                    >
                      <Download size={15} />
                      {save.isPending && save.variables.id === i.id
                        ? "Adding…"
                        : "Add issue"}
                    </button>
                  ) : (
                    <span className="muted">Not saved</span>
                  )}
                </article>
              );
            })}
          </div>
          {older.length > 0 && (
            <section aria-label="Back issues">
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
                    {shown && <CatalogueIssues entries={rows} />}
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
        !sources &&
        (loading ? (
          <Loading label="Finding issues…" />
        ) : !watching || view !== "Browse" ? (
          <Empty title="No matching issues">Try another genre or filter.</Empty>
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
