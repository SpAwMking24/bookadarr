import { useState } from "react";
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
import { Empty, Loading, Notice as Message } from "../components";
import { magazineText as safe } from "../magazineText";
import { FilterSearch } from "../components/SectionSearch";
import MagazineSearch from "../components/MagazineSearch";
import MagazineGuide from "../components/MagazineGuide";
import { areaLayout, useDisplayPreferences } from "../displayPreferences";
import "../magazines.css";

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
function Cover({ issue, name }: { issue?: Issue; name: string }) {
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
          src={issue.cover}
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
  const [publication, setPublication] = useState("");
  const [genre, setGenre] = useState("");
  const [country, setCountry] = useState("");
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
  const saved = new Map(shelf.data?.map((i) => [i.id, i]));
  const rows = new Map(saved);
  for (const i of [
    ...follows.flatMap((s) => s.issues ?? []),
    ...archives.flatMap((a) => a.data ?? []),
  ])
    rows.set(i.id, { ...i, cover: i.cover || saved.get(i.id)?.cover });
  const titles = Array.from(
    new Set([
      ...publishers,
      ...follows.map((s) => s.publication),
      ...[...rows.values()].map((i) => i.publication),
    ]),
  );
  const sub = (name: string) => follows.find((s) => s.publication === name);
  const group = (name: string) =>
    Object.keys(groups).find((k) => groups[k].includes(name)) ||
    sub(name)?.genre ||
    directory.data?.[name]?.genre ||
    "Other";
  const genres = Array.from(
    new Set([...Object.keys(groups), ...titles.map(group)]),
  );
  const available = (i: Issue) =>
    view === "Browse" || (view === "Saved") === saved.has(i.id);
  const matches = (s: string) => s.toLowerCase().includes(term.toLowerCase());
  const issues = (name: string) =>
    [...rows.values()]
      .filter((i) => i.publication === name)
      .sort((a, b) => sort.compare(b.title, a.title));
  const visible = titles
    .map((name) => ({ name, all: issues(name) }))
    .filter(
      ({ name, all }) =>
        (!genre || group(name) === genre) &&
        (!country || origin(name) === country) &&
        (all.some(
          (i) => available(i) && matches([name, i.title, i.label].join(" ")),
        ) ||
          (view === "Browse" && matches(name) && sub(name))),
    );
  const current = issues(publication).filter(
    (i) => available(i) && matches([publication, i.title, i.label].join(" ")),
  );
  const watching = sub(publication);
  const loading =
    shelf.isPending ||
    categories.isPending ||
    archives.some((a) => a.isPending);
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
          const books = visible.filter((t) => group(t.name) === g);
          return books.length ? (
            <section key={g} aria-label={g}>
              <h2>
                {g}
                <small>{books.length}</small>
              </h2>
              <div className="mag-grid mag-shelf" {...grid}>
                {books.map(({ name, all }) => {
                  const issue = all[0],
                    s = sub(name);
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
                          {s && <span className="mag-watch">{status(s)}</span>}
                        </span>
                      </button>
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null;
        })
      ) : (
        <>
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
                      <a href={url} target="_blank" rel="noreferrer">
                        <BookOpen size={15} />
                        Read
                      </a>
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
        </>
      )}
      {!(publication ? current : visible).length &&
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
          fixed={!!publication}
          genre={publishers.includes(guide) ? group(guide) : genre || "Other"}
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
