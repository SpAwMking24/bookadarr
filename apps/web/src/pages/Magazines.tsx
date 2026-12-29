import { useState } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { BookOpen, Download, Newspaper, RefreshCw } from "lucide-react";
import { plainRequest } from "../api/readingApps";
import { Empty, Loading, Notice } from "../components";
import { FilterSearch } from "../components/SectionSearch";
import MagazineSearch from "../components/MagazineSearch";
import { areaLayout, useDisplayPreferences } from "../displayPreferences";
import "../magazines.css";

type Issue = {
  id: string;
  publication: string;
  title: string;
  cover?: string;
  label?: string;
};
type Subscription = {
  source?: string;
  status?: string;
  publication: string;
  checked_at: string | null;
  next_check: string;
  error: string | null;
};
const root = "/magazines";
const archive = (name: string) =>
  "/magazines/archive/" + encodeURIComponent(name);

export default function Magazines({ admin }: { admin: boolean }) {
  const cache = useQueryClient();
  const [query, setQuery] = useState("");
  const [catalogue, setCatalogue] = useState("");
  const [sources, setSources] = useState("");
  const term = query.trim();
  const [view, setView] = useState("Browse");
  const [publication, setPublication] = useState("");
  const [category, setCategory] = useState("");
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [downloader, setDownloader] = useState("");
  const clients = useQuery({
    queryKey: ["magazines", "clients"],
    enabled: admin && adding,
    queryFn: () =>
      plainRequest<
        { id: string; name: string; kind: string; enabled: boolean }[]
      >("/downloaders"),
  });
  const qbits =
    clients.data?.filter((c) => c.enabled && c.kind === "qbittorrent") ?? [];
  const selected = qbits.find((c) => c.id === downloader)?.id ?? qbits[0]?.id;
  const categories = useQuery({
    queryKey: ["magazines", "categories"],
    queryFn: () =>
      plainRequest<Record<string, string[]>>("/magazines/categories"),
    staleTime: 3600000,
  });
  const groups = categories.data ?? {};
  const publishers = category
    ? (groups[category] ?? [])
    : Object.values(groups).flat();
  const prefs = useDisplayPreferences();
  const { layout, cover } = areaLayout(prefs, "magazines");
  const subscriptions = useQuery({
    queryKey: ["magazines", "subscriptions"],
    queryFn: () => plainRequest<Subscription[]>("/magazines/subscriptions"),
    enabled: admin,
    refetchInterval: (query) =>
      query.state.data?.some((s) => !s.checked_at) ? 5000 : 60000,
  });
  const changeSubscription = useMutation({
    mutationFn: ({
      name,
      remove,
      client,
    }: {
      name: string;
      remove: boolean;
      client?: string;
    }) =>
      plainRequest<void>(
        "/magazines/subscriptions/" +
          encodeURIComponent(name) +
          (client ? "?downloader=" + encodeURIComponent(client) : ""),
        { method: remove ? "DELETE" : "PUT" },
      ),
    onSuccess: (_, variables) => {
      if (variables.client) {
        setAdding(false);
        setTitle("");
        setCategory("");
        setPublication("");
        setView("Browse");
        setQuery("");
        setSources("");
        setCatalogue("");
      }
      return cache.invalidateQueries({
        queryKey: ["magazines", "subscriptions"],
      });
    },
  });
  const shelf = useQuery({
    queryKey: ["magazines", "saved"],
    queryFn: () => plainRequest<Issue[]>(root),
    refetchOnMount: "always",
    refetchInterval: subscriptions.data?.some((s) => !s.checked_at)
      ? 5000
      : subscriptions.data?.length
        ? 60000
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
  const save = useMutation({
    mutationFn: (issue: Issue) =>
      plainRequest<void>(archive(issue.publication) + "/" + issue.id, {
        method: "POST",
      }),
    onSuccess: () =>
      cache.invalidateQueries({ queryKey: ["magazines", "saved"] }),
  });
  const saved = new Set(shelf.data?.map((i) => i.id));
  const rows = new Map<string, Issue>();
  for (const issue of [
    ...archives.flatMap((result) => result.data ?? []),
    ...(shelf.data ?? []),
  ])
    if (
      (!category || publishers.includes(issue.publication)) &&
      !rows.has(issue.id)
    )
      rows.set(issue.id, issue);
  const watched = admin
    ? (subscriptions.data ?? []).filter(
        (s) =>
          (!category || publishers.includes(s.publication)) &&
          (!publication || publication === s.publication) &&
          s.publication.toLowerCase().includes(term.toLowerCase()),
      )
    : [];
  const titles = Array.from(
    new Set([
      ...(!category && admin
        ? (subscriptions.data
            ?.filter((s) => s.source === "prowlarr")
            .map((s) => s.publication) ?? [])
        : []),
      ...publishers,
      ...[...rows.values()].map((i) => i.publication),
    ]),
  );
  const matches = [...rows.values()].filter(
    (i) =>
      (!publication || publication === i.publication) &&
      (view === "Browse" || (view === "Saved") === saved.has(i.id)) &&
      [i.title, i.label, i.publication]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const busy =
    shelf.isFetching ||
    categories.isFetching ||
    archives.some((a) => a.isFetching);
  const loading =
    shelf.isPending ||
    (view !== "Saved" &&
      (categories.isPending || archives.some((a) => a.isPending)));
  return (
    <section className="magazines">
      <FilterSearch
        label="Search magazines and issues"
        value={query}
        change={(value) => {
          setQuery(value);
          setCatalogue("");
          setSources("");
        }}
        submit={() => {
          if (term.length >= 2 && term.length <= 120) setCatalogue(term);
        }}
      />
      <header>
        <h1>Magazines</h1>
        <button
          className="icon-button"
          aria-label="Refresh magazines"
          disabled={busy}
          onClick={() => cache.invalidateQueries({ queryKey: ["magazines"] })}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      <div className="mag-controls">
        <div role="group" aria-label="Issue filter">
          {["Browse", "Saved", "Missing"].map((tab) => (
            <button
              key={tab}
              aria-pressed={view === tab}
              onClick={() => setView(tab)}
            >
              {tab}
            </button>
          ))}
        </div>
        <section className="mag-filters">
          <select
            aria-label="Category"
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              setPublication("");
            }}
          >
            <option value="">All categories</option>
            {Object.keys(groups).map((group) => (
              <option key={group}>{group}</option>
            ))}
          </select>
          <select
            aria-label="Publication"
            value={publication}
            onChange={(e) => setPublication(e.target.value)}
          >
            <option value="">All publications</option>
            {titles.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </section>
      </div>
      <Notice error={categories.error} />
      <Notice error={shelf.error} />
      {admin && (
        <>
          <Notice error={subscriptions.error} />
          <Notice error={changeSubscription.error} />
          <button
            className="mag-add"
            aria-expanded={adding}
            onClick={() => {
              setAdding(!adding);
              setTitle(term);
              changeSubscription.reset();
            }}
          >
            {adding ? "Cancel" : "Subscribe via Prowlarr"}
          </button>
          {adding && (
            <form
              className="mag-torrent"
              onSubmit={(e) => {
                e.preventDefault();
                if (selected && title.trim().length >= 2)
                  changeSubscription.mutate({
                    name: title.trim(),
                    remove: false,
                    client: selected,
                  });
              }}
            >
              <input
                aria-label="Magazine title"
                placeholder="Magazine title, without issue date"
                value={title}
                required
                minLength={2}
                maxLength={100}
                onChange={(e) => setTitle(e.target.value)}
              />
              <Notice error={clients.error} />
              {qbits.length ? (
                <>
                  <select
                    aria-label="qBittorrent client"
                    value={selected}
                    onChange={(e) => setDownloader(e.target.value)}
                  >
                    {qbits.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="primary"
                    disabled={
                      changeSubscription.isPending || title.trim().length < 2
                    }
                  >
                    Subscribe
                  </button>
                  <small className="muted">
                    Download the latest matching PDF and future issues to the
                    shared shelf. Use only sources you’re authorised to download
                    from.
                  </small>
                </>
              ) : (
                !clients.isPending && (
                  <small>Enable qBittorrent in Settings → Downloaders.</small>
                )
              )}
            </form>
          )}
        </>
      )}
      {term.length > 120 ? (
        <p role="alert">Use up to 120 characters to search other sources.</p>
      ) : (
        term.length >= 2 && (
          <MagazineSearch
            admin={admin}
            term={term}
            catalogue={catalogue}
            sources={sources}
            setCatalogue={setCatalogue}
            setSources={setSources}
          />
        )
      )}
      <Notice error={save.error} />
      {view !== "Saved" && (
        <>
          {archives.map((result, index) => (
            <Notice key={publishers[index]} error={result.error} />
          ))}
        </>
      )}
      {admin && view === "Saved" && (
        <p className="muted">
          Shared with all signed-in readers. Add your own PDFs under{" "}
          <code>/data/magazines/shared/Publication/</code> and refresh.
        </p>
      )}
      {loading && !matches.length ? (
        <Loading label="Finding issues…" />
      ) : !matches.length &&
        !catalogue &&
        !sources &&
        !(view === "Browse" && watched.length) ? (
        <Empty
          title={
            view === "Saved" && !saved.size
              ? "No saved magazines"
              : "No matching issues"
          }
        >
          {view === "Saved" && !saved.size
            ? admin
              ? "Save an issue from Browse to start the collection."
              : "Ask an administrator to save an issue."
            : "Try another publication or filter."}
        </Empty>
      ) : null}
      {titles.map((name) => {
        const issues = matches.filter((i) => i.publication === name);
        const sub = admin
          ? subscriptions.data?.find((s) => s.publication === name)
          : undefined;
        if (
          !issues.length &&
          !(sub && view === "Browse" && watched.includes(sub))
        )
          return null;
        const changing =
          changeSubscription.isPending &&
          changeSubscription.variables.name === name;
        const all = [...rows.values()].filter((i) => i.publication === name);
        const compact = !publication && !term && issues.length > 4;
        return (
          <section key={name}>
            <div className="mag-publication">
              <h2>
                {name}{" "}
                {all.length > 0 && (
                  <small>
                    {all.filter((i) => saved.has(i.id)).length} of {all.length}{" "}
                    saved
                  </small>
                )}
              </h2>
              {admin &&
                (publishers.includes(name) || sub) &&
                subscriptions.data && (
                  <button
                    type="button"
                    className={sub ? "" : "primary"}
                    disabled={changeSubscription.isPending}
                    aria-label={
                      (sub ? "Unsubscribe from " : "Subscribe to ") + name
                    }
                    title={
                      sub
                        ? "Stop automatic downloads and keep saved issues"
                        : "Save the latest issue and automatically download new issues"
                    }
                    onClick={() =>
                      changeSubscription.mutate({ name, remove: !!sub })
                    }
                  >
                    {changing ? "Updating…" : sub ? "Unsubscribe" : "Subscribe"}
                  </button>
                )}
            </div>
            {sub && (
              <p role="status" className="mag-sub-status muted">
                {sub.source === "prowlarr" && "Prowlarr · qBittorrent · "}
                {sub.error
                  ? sub.error + " Retrying automatically."
                  : sub.status
                    ? sub.status
                    : sub.checked_at
                      ? "Auto-download on · Last checked " +
                        new Date(sub.checked_at).toLocaleString()
                      : "Auto-download on · Checking latest issue…"}
              </p>
            )}
            <div
              className="mag-grid"
              data-size={layout}
              data-style={cover === "default" ? prefs.coverStyle : cover}
            >
              {(compact ? issues.slice(0, 4) : issues).map((issue) => {
                const pending =
                  save.isPending && save.variables.id === issue.id;
                const url = "/api/magazines/" + issue.id + "/file";
                return (
                  <article key={issue.id} aria-label={name + " " + issue.title}>
                    <div className="mag-cover">
                      {name === "The Earth Observer" ? (
                        <div className="earth-issue" aria-hidden="true">
                          <span>NASA</span>
                          <strong>The Earth Observer</strong>
                          <span>{issue.label ?? issue.title}</span>
                        </div>
                      ) : (
                        <Newspaper size={32} />
                      )}
                      {issue.cover && (
                        <img
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          src={issue.cover}
                          onError={(e) => (e.currentTarget.hidden = true)}
                        />
                      )}
                    </div>
                    <div className="mag-name">
                      <strong>{issue.title}</strong>
                      <span>{issue.label ?? "PDF"}</span>
                    </div>
                    {saved.has(issue.id) ? (
                      <div className="mag-links">
                        <a href={url} target="_blank" rel="noreferrer">
                          <BookOpen size={15} />
                          Read
                        </a>
                        <a
                          href={url}
                          download={name + " " + issue.title + ".pdf"}
                          aria-label={"Download " + name + " " + issue.title}
                        >
                          <Download size={15} />
                        </a>
                      </div>
                    ) : admin ? (
                      <button
                        disabled={save.isPending || !shelf.data}
                        onClick={() => save.mutate(issue)}
                      >
                        <Download size={15} />
                        {pending ? "Saving…" : "Save issue"}
                      </button>
                    ) : (
                      <span className="muted">Not saved</span>
                    )}
                  </article>
                );
              })}
            </div>
            {compact && (
              <button
                className="mag-show-all"
                aria-label={"Show all " + issues.length + " issues of " + name}
                onClick={() => {
                  setPublication(name);
                  window.scrollTo(0, 0);
                }}
              >
                Show all {issues.length} issues
              </button>
            )}
          </section>
        );
      })}
    </section>
  );
}
