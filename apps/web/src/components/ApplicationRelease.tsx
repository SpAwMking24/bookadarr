import { useEffect, useState } from "react";
import {
  CircleCheck,
  CircleAlert,
  ArrowUpCircle,
  Loader2,
  Clock,
} from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, result } from "../api/client";
import { plainRequest } from "../api/readingApps";
import type { components } from "../api/schema";
import BookDialog from "./BookDialog";
import {
  releaseDate,
  releaseIsNewer,
  releaseNoteBlocks,
  versionLabel,
  type Inline,
  type NoteBlock,
} from "./releaseNotes";

type Release = components["schemas"]["ApplicationRelease"];
type ReleaseNote = components["schemas"]["ApplicationReleaseNote"];

function renderInlines(items: Inline[]) {
  return items.map((item, index) => {
    if (item.type === "text") return item.value;
    if (item.type === "code") return <code key={index}>{item.value}</code>;
    if (item.type === "strong")
      return <strong key={index}>{item.value}</strong>;
    return (
      <a key={index} href={item.href} target="_blank" rel="noreferrer">
        {item.text}
      </a>
    );
  });
}

function NoteBlockView({ block }: { block: NoteBlock }) {
  if (block.type === "heading") {
    const Tag = block.level === 1 ? "h3" : block.level === 2 ? "h4" : "h5";
    return <Tag>{renderInlines(block.inlines)}</Tag>;
  }
  if (block.type === "list")
    return (
      <ul>
        {block.items.map((item, index) => (
          <li key={index}>{renderInlines(item)}</li>
        ))}
      </ul>
    );
  if (block.type === "code")
    return (
      <pre>
        <code>{block.value}</code>
      </pre>
    );
  return <p>{renderInlines(block.inlines)}</p>;
}

function ReleaseNotes({ source }: { source: string }) {
  const blocks = releaseNoteBlocks(source);
  if (!blocks.length)
    return <p className="muted">No notes for this release.</p>;
  return (
    <div className="release-notes">
      {blocks.map((block, index) => (
        <NoteBlockView key={index} block={block} />
      ))}
    </div>
  );
}

function ReleaseEntry({
  release,
  installed,
  primary = false,
}: {
  release: ReleaseNote;
  installed: string;
  primary?: boolean;
}) {
  const published = releaseDate(release.published_at);
  const Title = primary ? "h2" : "h3";
  return (
    <article className="release-note">
      <Title>{release.name}</Title>
      <p className="release-note-meta">
        <span>{versionLabel(release.version)}</span>
        {published && <span>{published}</span>}
        {release.prerelease && <span>Pre-release</span>}
        {releaseIsNewer(installed, release.version) && (
          <span className="available-tag">Available</span>
        )}
      </p>
      <ReleaseNotes source={release.notes} />
      <a href={release.url} target="_blank" rel="noreferrer">
        View on GitHub
      </a>
    </article>
  );
}

function historyMessage(
  status: string,
  installed: string,
  latest: string | null,
  updateAvailable: boolean,
) {
  if (status === "unconfigured")
    return "Release tracking is not configured, so notes from GitHub are unavailable.";
  if (status === "no-release")
    return "No GitHub releases have been published yet.";
  if (status === "unavailable")
    return "Release notes could not be loaded from GitHub.";
  if (updateAvailable && latest) return `${releaseLabel(latest)} is available.`;
  if (!/^v?\d+\.\d+\.\d+(?:\+[\w.-]+)?$/.test(installed))
    return "This build is not a published version. The notes below are from GitHub.";
  return "This installation is up to date.";
}

function ReleaseHistory({
  installed,
  latest,
  status,
  updateAvailable,
  close,
}: {
  installed: string;
  latest: string | null;
  status: string;
  updateAvailable: boolean;
  close: () => void;
}) {
  const notes = useQuery({
    queryKey: ["application-releases"],
    queryFn: async () => result(await api.GET("/api/application/releases")),
    enabled: status !== "unconfigured",
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const releases = notes.data?.status === "checked" ? notes.data.releases : [];
  const featured =
    releases.find((release) => !release.prerelease) ?? releases[0];
  const earlier = featured
    ? releases.filter((release) => release !== featured)
    : [];
  const message = historyMessage(
    notes.isError ? "unavailable" : notes.data?.status || status,
    installed,
    latest,
    updateAvailable,
  );
  return (
    <BookDialog
      title="Release notes"
      close={close}
      className="application-release-dialog"
    >
      <div className="application-release-history">
        <p className="muted">Installed {versionLabel(installed)}</p>
        {notes.isLoading ? (
          <p>Loading release notes…</p>
        ) : (
          <>
            {message && <p>{message}</p>}
            {featured && (
              <ReleaseEntry release={featured} installed={installed} primary />
            )}
            {earlier.length > 0 && (
              <section className="earlier-releases">
                <h2>Earlier releases</h2>
                {earlier.map((release) => (
                  <ReleaseEntry
                    key={release.version}
                    release={release}
                    installed={installed}
                  />
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </BookDialog>
  );
}

function releaseLabel(value: string) {
  if (value.startsWith("Build ")) return value;
  const build = /^(\d+\.\d+\.\d+)-dev\.(\d+)\+/.exec(value);
  return build ? `v${build[1]} · Build ${build[2]}` : versionLabel(value);
}

function useRelease() {
  return useQuery({
    queryKey: ["application-release"],
    queryFn: async () => result(await api.GET("/api/application/release")),
    staleTime: 60 * 60 * 1000,
    refetchInterval: (q) => {
      const release = q.state.data;
      if (release?.install_status === "pending") return 8000;
      if (q.state.status === "error") return 120000;
      if (release?.retry_at)
        return Math.max(5000, release.retry_at * 1000 - Date.now() + 1000);
      return 60 * 60 * 1000;
    },
    retry: false,
  });
}

function ConnectUpdater({ verify }: { verify: () => Promise<boolean> }) {
  const [state, setState] = useState("");
  return (
    <details className="connect-updater">
      <summary>Connect TrueNAS for in-app updates</summary>
      <p>
        One-time setup for an administrator. If the updater was connected
        before, check its scheduled job instead of adding another.
      </p>
      <ol>
        <li>
          Back up your database and configuration. Use the amd64 TrueNAS app{" "}
          <code>ix-bookadarr-bookadarr-1</code> on the{" "}
          <code>ghcr.io/spawmking24/bookadarr:main</code> image. Disable other
          automatic updates for this container.
        </li>
        <li>
          <a href="/assets/bookadarr-update.sh" download>
            Download the updater
          </a>{" "}
          and review it. On TrueNAS, save it outside all app mounts in a private
          root-owned folder such as <code>/root/bookadarr-update.sh</code> with
          root ownership and mode 0700. The host needs Bash, Docker, flock and a
          reviewed local <code>nickfedor/watchtower</code> image.
        </li>
        <li>
          In TrueNAS, open System Settings → Advanced → Cron Jobs. Schedule the
          following as root every minute, then run it once:
          <br />
          <code>/bin/bash /root/bookadarr-update.sh</code>
        </li>
      </ol>
      <button
        disabled={state === "Checking…"}
        onClick={async () => {
          setState("Checking…");
          try {
            if (!(await verify()))
              setState(
                "Not connected yet. Check the job above and try again in a minute.",
              );
          } catch {
            setState("Could not reach Bookadarr. Try again.");
          }
        }}
      >
        Check connection
      </button>
      <p role="status">{state}</p>
    </details>
  );
}

type UpdateEvent = { at: number; message: string; stage?: string };

function UpdateLog({
  pending,
  offline,
  version,
}: {
  pending: boolean;
  offline: boolean;
  version: string;
}) {
  const log = useQuery({
    queryKey: ["docker-update-log", version, pending],
    queryFn: async () => {
      const events = await plainRequest<UpdateEvent[]>(
        "/application/update-log",
      );
      return Array.isArray(events) ? events : [];
    },
    retry: false,
    refetchInterval: (query) => {
      const last = query.state.data?.at(-1)?.stage;
      return pending || last === "checking" || last === "restarting"
        ? 2500
        : false;
    },
  });
  const events = log.data ?? [];
  if (!pending && !events.length) return null;
  return (
    <section className="docker-update-log" aria-label="Docker update log">
      <strong>Docker update log</strong>
      <div role="log" aria-live="polite">
        {events.map(({ at, message, stage }, index) => (
          <div key={index} data-stage={stage}>
            <time dateTime={new Date(at * 1000).toISOString()}>
              {new Date(at * 1000).toLocaleTimeString()}
            </time>
            <span>{message}</span>
          </div>
        ))}
        {offline || log.isError ? (
          <p>Waiting to reconnect to Bookadarr…</p>
        ) : (
          !events.length && <p>Waiting for the host updater…</p>
        )}
      </div>
    </section>
  );
}

export function Updates({ admin }: { admin: boolean }) {
  const client = useQueryClient();
  const { data, isError, isFetching, refetch, dataUpdatedAt } = useRelease();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [notes, setNotes] = useState(false);
  const [requested, setRequested] = useState<string | null>(null);
  const [completed] = useState(() =>
    sessionStorage.getItem("bookadarr:updated"),
  );
  useEffect(() => {
    sessionStorage.removeItem("bookadarr:updated");
  }, []);
  useEffect(() => {
    if (!data || !requested || data.install_status === "pending") return;
    const installed = /[-]dev\.(\d+)(?:\+|$)/.exec(data.installed_version);
    if (installed && "Build " + installed[1] === requested) {
      sessionStorage.setItem("bookadarr:updated", data.installed_version);
      window.location.reload();
    }
  }, [data, requested]);
  const save = (next: Release) =>
    client.setQueryData(["application-release"], next);
  const check = useMutation({
    mutationFn: async (_previous: number | null) => {
      // Keep the busy state perceptible even for an immediate cached reply.
      const visible = new Promise((resolve) => window.setTimeout(resolve, 700));
      try {
        return await result(
          await api.POST("/api/application/check", {
            signal: AbortSignal.timeout(15000),
          }),
        );
      } finally {
        await visible;
      }
    },
    retry: false,
    onSuccess: save,
  });
  const install = useMutation({
    mutationFn: async (target: string) =>
      result(await api.POST("/api/application/update", { body: { target } })),
    onSuccess: (next, target) => {
      setRequested(target);
      save(next);
    },
  });
  if (!data)
    return isError ? (
      <button onClick={() => void refetch()}>Retry version check</button>
    ) : (
      <p>Checking version…</p>
    );
  const pending = data.install_status === "pending";
  const target = data.update_available && data.latest_version;
  const numbered = data.installed_version.includes("-dev.");
  const busy = check.isPending || check.isPaused;
  const limited = data.status === "rate-limited";
  const failed =
    isError ||
    (check.isError && check.submittedAt >= dataUpdatedAt) ||
    limited ||
    data.status === "unavailable";
  const installTarget =
    admin && numbered && data.updater_ready && !failed && !busy && !pending
      ? target
      : null;
  const recent =
    check.isSuccess &&
    data.checked_at != null &&
    check.variables != null &&
    Math.abs(data.checked_at - check.variables) <= 1;
  const feedback = !pending && !check.isIdle;
  const StatusIcon = busy
    ? Loader2
    : failed
      ? CircleAlert
      : target
        ? ArrowUpCircle
        : recent || data.status !== "checked"
          ? Clock
          : CircleCheck;
  const statusText = pending
    ? isError
      ? "Restarting Bookadarr. Reconnecting…"
      : "Update requested. Waiting for Bookadarr to restart…"
    : check.isPaused
      ? "Waiting for a connection…"
      : busy
        ? "Checking for updates…"
        : limited
          ? "GitHub has temporarily paused update checks"
          : failed
            ? "Couldn’t check for updates"
            : target
              ? releaseLabel(target) + " is available"
              : check.isSuccess &&
                  data.status === "checked" &&
                  footerStatus(data) === "Up to date"
                ? "You’re up to date"
                : footerStatus(data);
  return (
    <div className="software-updates">
      <div>
        <small className="muted">Installed</small>
        <h3>{releaseLabel(data.installed_version)}</h3>
        {numbered && admin && !pending && data.updater_ready && (
          <small className="muted">Connected · Ready for in-app updates</small>
        )}
        {completed === data.installed_version && (
          <p role="status">Update complete. Bookadarr is back online.</p>
        )}
      </div>
      <div className="update-summary">
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="update-result"
          data-feedback={feedback}
          data-failed={!busy && failed}
        >
          {feedback && (
            <StatusIcon
              aria-hidden="true"
              className={busy ? "check-spinner" : ""}
              size={21}
            />
          )}
          <div>
            <strong>{statusText}</strong>
            {!pending && !busy && failed && data.retry_at ? (
              <p>
                Bookadarr will check again at{" "}
                {new Date(data.retry_at * 1000).toLocaleTimeString()} while the
                site is open. No action needed.
              </p>
            ) : (
              feedback &&
              !busy && (
                <p>
                  {failed
                    ? "Bookadarr couldn’t get the latest version. Try again shortly."
                    : recent
                      ? "Showing the latest result. Bookadarr checks at most once every 30 seconds."
                      : data.status === "checked"
                        ? "Check complete."
                        : "No update information is available."}
                </p>
              )
            )}
          </div>
        </div>
        {admin && numbered && (
          <UpdateLog
            pending={pending}
            offline={isError}
            version={data.installed_version}
          />
        )}
        {!!data.checked_at && !busy && (
          <p className="muted">
            Last check: {new Date(data.checked_at * 1000).toLocaleString()}
          </p>
        )}
        <p className="muted">
          {pending
            ? "Keep this page open. It will refresh when the new build is running."
            : "Checks hourly while open. Installation needs administrator approval."}
        </p>
        {requested &&
          !pending &&
          data.install_status === "idle" &&
          !data.installed_version.includes(
            "-dev." + requested.split(" ")[1] + "+",
          ) && (
            <p role="alert">
              The requested build was not confirmed. Check the installed version
              before trying again.
            </p>
          )}
        {data.install_status === "failed" && (
          <p role="alert">
            The host could not complete the update. Check the server log before
            trying again.
          </p>
        )}
        {install.isError && <p role="alert">{install.error.message}</p>}
      </div>
      {!pending && !(installTarget && confirm === installTarget) && (
        <div className="update-actions">
          <button
            className={installTarget ? "primary" : undefined}
            disabled={limited || isFetching || busy || install.isPending}
            onClick={() => {
              if (installTarget) {
                setConfirm(installTarget);
                return;
              }
              setConfirm(null);
              check.mutate(data.checked_at ?? null);
            }}
          >
            {install.isPending
              ? "Requesting update…"
              : installTarget
                ? `Install ${installTarget}`
                : busy
                  ? "Checking…"
                  : limited
                    ? "Retry scheduled"
                    : failed
                      ? "Try again"
                      : "Check now"}
          </button>
          <button className="secondary" onClick={() => setNotes(true)}>
            Release notes
          </button>
        </div>
      )}
      {admin && !pending && !data.updater_ready && numbered && (
        <ConnectUpdater
          verify={async () =>
            !!(await refetch({ throwOnError: true })).data?.updater_ready
          }
        />
      )}
      {target && !pending && !admin && (
        <p>Ask a server administrator to install this update.</p>
      )}
      {target && admin && !numbered && (
        <p>Install this release using your server’s container manager.</p>
      )}
      {installTarget && confirm === installTarget && (
        <div>
          <p>
            Install {installTarget}? Bookadarr will restart and interrupt active
            sessions.
          </p>
          <div className="update-actions">
            <button
              disabled={install.isPending}
              onClick={() => {
                setConfirm(null);
                install.mutate(installTarget);
              }}
            >
              Install and restart
            </button>
            <button className="secondary" onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {notes && (
        <ReleaseHistory
          installed={data.installed_version}
          latest={data.latest_version}
          status={data.status}
          updateAvailable={data.update_available}
          close={() => setNotes(false)}
        />
      )}
    </div>
  );
}

export function ApplicationRelease() {
  const { data } = useRelease();
  if (!data?.installed_version) return null;
  const build = /^v?(\d+\.\d+\.\d+)-dev\.(\d+)(?:\+.*)?$/.exec(
    data.installed_version,
  );
  const version = build ? "v" + build[1] : versionLabel(data.installed_version);
  const label = build ? version + " · " + build[2] : version;
  const title =
    label +
    " · " +
    (data.update_available
      ? (data.latest_version || "Update") + " available · "
      : "") +
    "Open Updates";
  return (
    <Link
      className="release-chip"
      data-available={!!data.update_available}
      to="/settings#updates"
      title={title}
      aria-label={title}
    >
      <span>{version}</span>
      {build && <span className="release-number">{build[2]}</span>}
      {data.update_available && (
        <span className="release-arrow" aria-hidden="true">
          ↑
        </span>
      )}
    </Link>
  );
}

function footerStatus(data: Release) {
  if (data.status === "checked")
    return /^v?\d+\.\d+\.\d+(?:-dev\.\d+)?(?:\+[\w.-]+)?$/.test(
      data.installed_version,
    )
      ? "Up to date"
      : "Unreleased build";
  if (data.status === "unconfigured") return "Release tracking not configured";
  if (data.status === "no-release") return "No releases yet";
  return "Update check unavailable";
}
