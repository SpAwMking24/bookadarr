import { usePagedQuery } from "../hooks/usePagedQuery";
import InfiniteScroll from "../components/InfiniteScroll";
import {
  Check,
  CircleCheck,
  Clock3,
  Pause,
  RefreshCw,
  AlertCircle,
  Ellipsis,
} from "lucide-react";
import SettingHelp from "../components/SettingHelp";
import ConnectionStatus from "../components/ConnectionStatus";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import { Loading, Notice } from "../components";
import { randomUUID } from "../randomUUID";

const ReadingListDetails = lazy(() => import("./ReadingListDetails"));

type Subscription = components["schemas"]["ReadingSubscription"];
type Choice = { external_id: string; name: string; count: number | null };
type Provider = components["schemas"]["FollowReadingList"]["provider"];

function ReadingSection({
  label,
  title,
  status,
  help,
  className = "",
  children,
}: {
  label: string;
  title: string;
  status: ReactNode;
  help?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const location = useLocation();
  const [open, setOpen] = useState(location.pathname === "/onboarding");
  return (
    <section
      className={`reading-account ${className}`.trim()}
      aria-label={label}
    >
      <details
        className="reading-connection"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          <span className="reading-account-heading">
            <span>{title}</span>
            {help}
          </span>
          {typeof status === "string" ? (
            <ConnectionStatus status={status} />
          ) : (
            status
          )}
        </summary>
        <div className="reading-connection-body">{children}</div>
      </details>
    </section>
  );
}

export default function ReadingAccounts({
  onConfigureHardcover,
}: { onConfigureHardcover?: () => void } = {}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const inSettings = useLocation().pathname === "/settings";
  const selectedId = inSettings ? params.get("list") : null;
  const subscriptions = useQuery({
    queryKey: ["reading-subscriptions"],
    queryFn: async () =>
      result(await api.GET("/api/reading-accounts/subscriptions")),
    refetchInterval: (query) =>
      query.state.status === "error" ? false : 30000,
    retry: false,
  });
  return (
    <div className="reading-accounts">
      <div className="reading-overview">
        <p className="muted">
          Choose the shelves to keep in sync with your reading accounts.
        </p>
        {inSettings && (
          <Link to="/discover?view=yours">Browse your lists →</Link>
        )}
      </div>
      <Notice error={subscriptions.error} />
      {subscriptions.isPending && <Loading />}
      <HardcoverConnection
        onConfigure={onConfigureHardcover}
        subscriptions={subscriptions.data || []}
        ready={subscriptions.isSuccess}
      />
      <OpenLibraryConnection
        subscriptions={subscriptions.data || []}
        ready={subscriptions.isSuccess}
      />
      <RetiredConnections subscriptions={subscriptions.data || []} />
      {inSettings && subscriptions.isSuccess && (
        <LocalLists subscriptions={subscriptions.data} />
      )}
      {selectedId && (
        <Suspense fallback={<Loading />}>
          <ReadingListDetails
            listId={selectedId}
            tracked={
              !!subscriptions.data?.some((s) => s.list_id === selectedId)
            }
            close={() => navigate("/settings#reading", { replace: true })}
          />
        </Suspense>
      )}
    </div>
  );
}

const HARDCOVER_API = "https://hardcover.app/account/api";
const HARDCOVER_IMPORTS = "https://hardcover.app/account/imports";

function ImportGuide() {
  return (
    <details className="reading-guide">
      <summary>Bringing books from Goodreads or StoryGraph?</summary>
      <p className="muted">
        Goodreads no longer shares shelves with other apps, and StoryGraph has
        no sign-in for them. Both let you export your library, and Hardcover
        imports it in one go. Do this once and Bookadarr follows Hardcover from
        then on.
      </p>
      <ol className="reading-steps">
        <li>
          Export your library:{" "}
          <a
            href="https://www.goodreads.com/review/import"
            target="_blank"
            rel="noreferrer"
          >
            Goodreads export ↗
          </a>{" "}
          or{" "}
          <a
            href="https://app.thestorygraph.com/user-export"
            target="_blank"
            rel="noreferrer"
          >
            StoryGraph export ↗
          </a>
        </li>
        <li>
          Upload the file at{" "}
          <a href={HARDCOVER_IMPORTS} target="_blank" rel="noreferrer">
            Hardcover imports ↗
          </a>
        </li>
      </ol>
    </details>
  );
}

function HardcoverSetup({ onDone }: { onDone: () => void }) {
  const cache = useQueryClient();
  const [token, setToken] = useState("");
  const connect = useMutation({
    mutationFn: async () => {
      result(
        await api.PUT("/api/metadata/account", {
          body: { token: token.trim(), enabled: true },
        }),
      );
      return result(await api.POST("/api/metadata/account/test"));
    },
    onSuccess: (value) => {
      cache.setQueryData(["metadata-account"], value);
      void cache.invalidateQueries({ queryKey: ["reading-hardcover-lists"] });
      void cache.invalidateQueries({ queryKey: ["hardcover-shelves"] });
      setToken("");
      onDone();
    },
  });
  const failed =
    connect.data && connect.data.status !== "connected"
      ? connect.data.last_error ||
        "Hardcover did not accept that token. Copy it again and retry."
      : "";
  return (
    <form
      className="reading-setup"
      onSubmit={(event) => {
        event.preventDefault();
        if (token.trim()) connect.mutate();
      }}
    >
      <ol className="reading-steps">
        <li>
          <a href={HARDCOVER_API} target="_blank" rel="noreferrer">
            Open your Hardcover API page ↗
          </a>{" "}
          (sign in or create a free account) and copy the token.
        </li>
        <li>
          <label>
            Paste it here
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="Hardcover API token"
            />
          </label>
        </li>
      </ol>
      <Notice error={connect.error} />
      {failed && <p className="notice error">{failed}</p>}
      <div className="button-row">
        <button
          className="primary"
          type="submit"
          disabled={!token.trim() || connect.isPending}
        >
          {connect.isPending ? "Checking…" : "Connect Hardcover"}
        </button>
      </div>
      <ImportGuide />
    </form>
  );
}

function OpenLibraryConnection({
  subscriptions,
  ready,
}: {
  subscriptions: Subscription[];
  ready: boolean;
}) {
  const saved = subscriptions.filter(
    (entry) => entry.subscription.provider === "openlibrary",
  );
  const [name, setName] = useState(saved[0]?.account_id || "");
  const find = useMutation({
    mutationFn: async () =>
      result(
        await api.POST("/api/reading-accounts/openlibrary/check", {
          body: { username: name.trim() },
        }),
      ),
  });
  const shown = find.data;
  return (
    <ReadingSection
      label="Open Library connection"
      title="Open Library"
      help={
        <SettingHelp label="Open Library">
          Reads the public reading log on your Open Library profile. It needs
          only your username, with no sign-in.
        </SettingHelp>
      }
      status={saved.length ? "connected" : "not-configured"}
    >
      <form
        className="reading-setup"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) find.mutate();
        }}
      >
        <label>
          Open Library username
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="username or openlibrary.org/people/… link"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="muted">
          Your reading log must be public. In Open Library, open Settings and
          set the reading log to public.
        </p>
        <div className="button-row">
          <button
            className="primary"
            type="submit"
            disabled={!name.trim() || find.isPending}
          >
            {find.isPending ? "Looking…" : "Find my shelves"}
          </button>
        </div>
      </form>
      <Notice error={find.error} />
      {shown ? (
        <ShelfChoices
          provider="openlibrary"
          accountId={shown.username}
          choices={shown.shelves}
          subscriptions={subscriptions}
          ready={ready}
        />
      ) : (
        saved.map((entry) => <TrackedList key={entry.list_id} entry={entry} />)
      )}
    </ReadingSection>
  );
}

function RetiredConnections({
  subscriptions,
}: {
  subscriptions: Subscription[];
}) {
  const old = subscriptions.filter((entry) =>
    ["goodreads", "storygraph"].includes(entry.subscription.provider),
  );
  if (!old.length) return null;
  return (
    <ReadingSection
      label="Older connections"
      title="Goodreads and StoryGraph"
      status="disabled"
      help={
        <SettingHelp label="Goodreads and StoryGraph">
          These lists keep their books but can no longer be updated. Import your
          library into Hardcover to keep them current.
        </SettingHelp>
      }
    >
      <p className="reading-connection-note muted">
        Goodreads and StoryGraph can no longer be read by Bookadarr. These lists
        keep the books they already have. To keep new books arriving, import
        your library into Hardcover and track its shelves instead.
      </p>
      {old.map((entry) => (
        <TrackedList key={entry.list_id} entry={entry} />
      ))}
    </ReadingSection>
  );
}

function HardcoverStatusShelves({
  subscriptions,
  ready,
}: {
  subscriptions: Subscription[];
  ready: boolean;
}) {
  const shelves = useQuery({
    queryKey: ["hardcover-shelves"],
    queryFn: async () =>
      result(await api.GET("/api/reading-accounts/hardcover-shelves")),
    retry: false,
    staleTime: 60000,
  });
  return (
    <>
      <Notice error={shelves.error} />
      {shelves.isPending && <Loading />}
      {shelves.data && (
        <ShelfChoices
          provider="hardcover_shelf"
          choices={shelves.data}
          subscriptions={subscriptions}
          ready={ready}
        />
      )}
    </>
  );
}

function HardcoverConnection({
  subscriptions,
  ready,
}: {
  subscriptions: Subscription[];
  ready: boolean;
  onConfigure?: () => void;
}) {
  const account = useQuery({
    queryKey: ["metadata-account"],
    queryFn: async () => result(await api.GET("/api/metadata/account")),
  });
  const connected = !!account.data?.enabled;
  return (
    <ReadingSection
      label="Hardcover connection"
      title="Hardcover"
      help={
        <SettingHelp label="Hardcover">
          Hardcover is the recommended way to bring in shelves from Goodreads or
          StoryGraph. Track your Want to Read, Reading and Read shelves, or any
          of your lists.
        </SettingHelp>
      }
      status={
        account.isPending
          ? "checking"
          : account.isError
            ? "unavailable"
            : account.data?.configured && !account.data.enabled
              ? "disabled"
              : account.data?.status || "not-configured"
      }
    >
      <Notice error={account.error} />
      {account.isPending && <Loading />}
      {account.data && !connected && (
        <HardcoverSetup onDone={() => void account.refetch()} />
      )}
      {connected && (
        <>
          <p className="reading-connection-note muted">
            Choose the shelves to keep in sync. New books are added to a list of
            the same name.
          </p>
          <HardcoverStatusShelves subscriptions={subscriptions} ready={ready} />
          <details className="reading-guide">
            <summary>Your Hardcover lists</summary>
            <HardcoverShelves subscriptions={subscriptions} ready={ready} />
          </details>
          <ImportGuide />
        </>
      )}
      {!connected &&
        subscriptions
          .filter((entry) => entry.subscription.provider === "hardcover")
          .map((entry) => <TrackedList key={entry.list_id} entry={entry} />)}
    </ReadingSection>
  );
}

function HardcoverShelves({
  subscriptions,
  ready,
}: {
  subscriptions: Subscription[];
  ready: boolean;
}) {
  const cache = useQueryClient();
  const [mode, setMode] = useState<"owned" | "followed">("owned");
  const lists = usePagedQuery({
    queryKey: ["reading-hardcover-lists", mode],
    queryFn: async (cursor, signal) => {
      const value = result(
        await api.GET("/api/metadata/hardcover-lists", {
          params: { query: { mode, cursor } },
          signal,
        }),
      );
      void cache.invalidateQueries({ queryKey: ["metadata-account"] });
      return value;
    },
    retry: false,
    staleTime: 60000,
    initial: 0,
    next: (last) => last.next_cursor ?? undefined,
  });
  return (
    <>
      <label className="reading-list-filter">
        Show Hardcover lists
        <select
          value={mode}
          onChange={(event) => {
            setMode(event.target.value as typeof mode);
          }}
        >
          <option value="owned">My lists</option>
          <option value="followed">Lists I follow</option>
        </select>
      </label>
      <Notice error={lists.error} />
      {lists.isPending && <Loading />}
      {!lists.isPending && (
        <ShelfChoices
          actions={
            <div className="reading-refresh-actions">
              <button
                disabled={lists.isFetching}
                onClick={() => lists.refetch()}
              >
                {lists.isFetching ? (
                  "Checking lists…"
                ) : (
                  <>
                    <RefreshCw size={14} aria-hidden="true" /> Refresh lists
                  </>
                )}
              </button>
            </div>
          }
          key={mode}
          provider="hardcover"
          choices={lists.data?.items || []}
          subscriptions={subscriptions}
          ready={ready}
        />
      )}{" "}
      <InfiniteScroll query={lists} />
    </>
  );
}

function ShelfChoices({
  provider,
  choices,
  subscriptions,
  ready,
  initial,
  accountId,
  actions,
}: {
  provider: Provider;
  choices: Choice[];
  subscriptions: Subscription[];
  ready: boolean;
  initial?: string;
  accountId?: string;
  actions?: ReactNode;
}) {
  const cache = useQueryClient();
  const [selected, setSelected] = useState<string[]>(initial ? [initial] : []);
  const [message, setMessage] = useState("");
  const followed = new Set(
    subscriptions
      .filter(
        (s) =>
          s.subscription.provider === provider &&
          (!accountId || s.account_id === accountId),
      )
      .map((s) => s.external_id),
  );
  const available = choices.filter(
    (choice) => !followed.has(choice.external_id),
  );
  const pending = available.filter((choice) =>
    selected.includes(choice.external_id),
  );
  const follow = useMutation({
    mutationFn: async () => {
      setMessage("");
      let connected = 0;
      for (const choice of pending) {
        result(
          await api.POST("/api/reading-accounts/follow", {
            body: {
              provider,
              external_id: choice.external_id,
              interval_minutes: 60,
            },
          }),
        );
        connected++;
        setMessage(
          `${connected} ${connected === 1 ? "list connected" : "lists connected"}. First update queued; then checked every hour.`,
        );
      }
    },
    onSettled: async () => {
      await Promise.all([
        Promise.all(
          ["reading-subscriptions", "list-subscription"].map((key) =>
            cache.invalidateQueries({ queryKey: [key] }),
          ),
        ),
        cache.invalidateQueries({ queryKey: ["lists"] }),
        cache.invalidateQueries({ queryKey: ["discovery", "followed-lists"] }),
      ]);
    },
  });
  return (
    <div className="editor">
      <Notice error={follow.error} />
      {choices.length === 0 ? (
        <p>No lists found here.</p>
      ) : (
        <fieldset
          className="reading-choices"
          disabled={!ready || follow.isPending}
        >
          <legend>Choose lists to track</legend>
          {choices.map((choice) => {
            const tracked = subscriptions.find(
              (entry) =>
                entry.subscription.provider === provider &&
                entry.external_id === choice.external_id &&
                (!accountId || entry.account_id === accountId),
            );
            return tracked ? (
              <TrackedList
                key={choice.external_id}
                entry={tracked}
                count={choice.count}
              />
            ) : (
              <label className="reading-choice" key={choice.external_id}>
                <input
                  type="checkbox"
                  checked={selected.includes(choice.external_id)}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? [...selected, choice.external_id]
                        : selected.filter((id) => id !== choice.external_id),
                    )
                  }
                />
                <span className="reading-list-name">{choice.name}</span>
                {choice.count != null && (
                  <span className="reading-count">
                    {choice.count} {choice.count === 1 ? "book" : "books"}
                  </span>
                )}
              </label>
            );
          })}
        </fieldset>
      )}
      {subscriptions
        .filter(
          (entry) =>
            entry.subscription.provider === provider &&
            (!choices.some(
              (choice) => choice.external_id === entry.external_id,
            ) ||
              (!!accountId && entry.account_id !== accountId)),
        )
        .map((entry) => (
          <TrackedList key={entry.list_id} entry={entry} />
        ))}
      <div className="reading-list-footer">
        {available.length > 0 && (
          <div className="button-row">
            <button
              disabled={!ready || follow.isPending}
              onClick={() =>
                setSelected(
                  pending.length === available.length
                    ? []
                    : available.map((c) => c.external_id),
                )
              }
            >
              {pending.length === available.length
                ? "Deselect all"
                : "Select all"}
            </button>
            <button
              className="primary"
              disabled={!ready || !pending.length || follow.isPending}
              onClick={() => follow.mutate()}
            >
              {follow.isPending ? "Connecting lists…" : "Track selected lists"}
            </button>
          </div>
        )}
        <div className="reading-refresh-actions">{actions}</div>
      </div>
      {message && (
        <p role="status" className="success">
          {message}
        </p>
      )}
    </div>
  );
}

function TrackedList({
  entry,
  count,
}: {
  entry: Subscription;
  count?: number | null;
}) {
  const cache = useQueryClient();
  const [message, setMessage] = useState("");
  const sub = entry.subscription;
  const save = useMutation({
    mutationFn: async ({
      enabled,
      interval,
    }: {
      enabled: boolean;
      interval: number;
    }) =>
      result(
        await api.PUT("/api/lists/{list_id}/subscription", {
          params: { path: { list_id: entry.list_id } },
          body: {
            enabled,
            interval_minutes: interval,
            expected_generation: sub.generation,
          },
        }),
      ),
    onSuccess: () => setMessage("Tracking settings saved."),
    onSettled: () =>
      Promise.all(
        ["reading-subscriptions", "list-subscription"].map((key) =>
          cache.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });
  const refresh = useMutation({
    mutationFn: async () =>
      result(
        await api.POST("/api/lists/{list_id}/subscription/sync", {
          params: {
            path: { list_id: entry.list_id },
            header: { "idempotency-key": randomUUID() },
          },
        }),
      ),
    onSuccess: () => {
      setMessage(
        "Update queued. Your books will appear in the list when it finishes.",
      );
      cache.invalidateQueries({ queryKey: ["reading-subscriptions"] });
    },
  });
  const busy = save.isPending || refresh.isPending;
  return (
    <article
      className="reading-tracked"
      aria-label={`${entry.name} monitoring`}
    >
      <div className="reading-list-row">
        <Check
          className="reading-connected-icon"
          size={16}
          aria-hidden="true"
        />
        <Link className="reading-list-name" to={`/lists/${entry.list_id}`}>
          {entry.name}
        </Link>
        <span className="reading-count">
          {count ?? sub.observed_count}{" "}
          {(count ?? sub.observed_count) === 1 ? "book" : "books"}
        </span>
        <span
          className={`reading-status ${!sub.enabled ? "is-paused" : sub.state === "failed" ? "is-error" : ""}`}
        >
          {!sub.enabled ? (
            <Pause size={13} aria-hidden="true" />
          ) : sub.state === "failed" ? (
            <AlertCircle size={13} aria-hidden="true" />
          ) : ["queued", "running"].includes(sub.state) ? (
            <Clock3 size={13} aria-hidden="true" />
          ) : (
            <CircleCheck size={13} aria-hidden="true" />
          )}
          {!sub.enabled
            ? "Paused"
            : {
                idle: "Tracking",
                queued: "Update queued",
                running: "Updating",
                failed: "Needs attention",
              }[sub.state] || "Tracking"}
        </span>
        <div className="reading-row-actions">
          <select
            className="reading-interval"
            aria-label={`Check ${entry.name} for new books`}
            value={sub.interval_minutes}
            disabled={busy || !sub.enabled}
            onChange={(e) =>
              save.mutate({
                enabled: sub.enabled,
                interval: Number(e.target.value),
              })
            }
          >
            {![30, 60, 360, 1440].includes(sub.interval_minutes) && (
              <option value={sub.interval_minutes}>
                Every {sub.interval_minutes} min
              </option>
            )}
            <option value={30}>Every 30 min</option>
            <option value={60}>Hourly</option>
            <option value={360}>Every 6 hours</option>
            <option value={1440}>Daily</option>
          </select>
          <button
            type="button"
            className="reading-icon-button"
            aria-label={`Check for updates to ${entry.name}`}
            title="Check for updates"
            disabled={
              !sub.enabled || busy || ["queued", "running"].includes(sub.state)
            }
            onClick={() => refresh.mutate()}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="reading-icon-button"
            aria-label={`${sub.enabled ? "Pause" : "Resume"} tracking ${entry.name}`}
            title={sub.enabled ? "Pause tracking" : "Resume tracking"}
            disabled={busy}
            onClick={() =>
              save.mutate({
                enabled: !sub.enabled,
                interval: sub.interval_minutes,
              })
            }
          >
            {sub.enabled ? (
              <Pause size={15} aria-hidden="true" />
            ) : (
              <Check size={15} aria-hidden="true" />
            )}
          </button>
          <Link
            className="reading-more"
            aria-label={`Edit ${entry.name}`}
            title="List details"
            to={`/settings?list=${entry.list_id}#reading`}
          >
            <Ellipsis size={18} />
          </Link>
        </div>
      </div>
      {sub.state === "failed" && <p className="notice error">{sub.message}</p>}
      <Notice error={save.error || refresh.error} />
      {message && (
        <p role="status" className="muted">
          {message}
        </p>
      )}
    </article>
  );
}

function LocalLists({ subscriptions }: { subscriptions: Subscription[] }) {
  const lists = usePagedQuery({
    queryKey: ["lists", "reading-settings"],
    queryFn: async (offset, signal) =>
      result(
        await api.GET("/api/lists/page", {
          params: { query: { editable: true, offset, limit: 25 } },
          signal,
        }),
      ),
    initial: 0,
    next: (last, pages) => {
      const count = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && count < last.total ? count : undefined;
    },
  });
  const local =
    lists.data?.items.filter(
      (list) => !subscriptions.some((entry) => entry.list_id === list.id),
    ) || [];
  if (lists.isPending) return <Loading />;
  if (lists.error) return <Notice error={lists.error} />;
  if (!local.length && (lists.data?.total || 0) <= 25) return null;
  const count = local.length;
  return (
    <ReadingSection
      className="reading-local"
      label="Local lists"
      title="Local lists"
      status={
        <span className="connection-state">
          {count === 1 ? "1 list" : `${count} lists`}
        </span>
      }
    >
      <p className="muted">Lists you keep in this app.</p>
      {local.map((list) => (
        <div className="reading-list-row" key={list.id}>
          <Link to="/discover?view=yours" className="reading-list-name">
            {list.name}
          </Link>
          <span className="reading-count">{list.count} books</span>
          <Link
            className="reading-more"
            to={`/settings?list=${list.id}#reading`}
            title="List details"
            aria-label={`Edit ${list.name}`}
          >
            <Ellipsis size={18} />
          </Link>
        </div>
      ))}
      {!local.length && (
        <p className="muted">
          These lists are already shown with their reading accounts.
        </p>
      )}
      <InfiniteScroll query={lists} />
    </ReadingSection>
  );
}
