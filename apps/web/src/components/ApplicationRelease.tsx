import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, result } from "../api/client";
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
    refetchInterval: (q) =>
      q.state.data?.install_status === "pending" ? 8000 : 60 * 60 * 1000,
    retry: false,
  });
}

export function Updates({ admin }: { admin: boolean }) {
  const client = useQueryClient();
  const { data, isError, isFetching, refetch } = useRelease();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [notes, setNotes] = useState(false);
  const save = (next: Release) =>
    client.setQueryData(["application-release"], next);
  const check = useMutation({
    mutationFn: async () => result(await api.POST("/api/application/check")),
    onSuccess: save,
  });
  const install = useMutation({
    mutationFn: async (target: string) =>
      result(await api.POST("/api/application/update", { body: { target } })),
    onSuccess: save,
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
  return (
    <div className="software-updates">
      <div>
        <small className="muted">Installed</small>
        <h3>{releaseLabel(data.installed_version)}</h3>
        <small className="muted">{numbered ? "Main builds" : "Releases"}</small>
      </div>
      <div role="status" aria-live="polite">
        <strong>
          {pending
            ? "Update requested. Waiting for Bookadarr to restart…"
            : isError || check.isError
              ? "Update check unavailable"
              : target
                ? releaseLabel(target) + " is available"
                : footerStatus(data)}
        </strong>
        {data.checked_at && (
          <p className="muted">
            Last check: {new Date(data.checked_at * 1000).toLocaleString()}
          </p>
        )}
        <p className="muted">
          Checks automatically every hour while Bookadarr is open. Updates are
          never installed automatically.
        </p>
        {data.install_status === "failed" && (
          <p role="alert">
            The host could not complete the update. Check the server log before
            trying again.
          </p>
        )}
        {install.isError && <p role="alert">{install.error.message}</p>}
      </div>
      <div className="update-actions">
        <button
          disabled={
            pending || isFetching || check.isPending || install.isPending
          }
          onClick={() => {
            setConfirm(null);
            check.mutate();
          }}
        >
          {check.isPending ? "Checking…" : "Check now"}
        </button>
        <button className="secondary" onClick={() => setNotes(true)}>
          Release notes
        </button>
        {target && data.release_url && (
          <a href={data.release_url} target="_blank" rel="noreferrer">
            View {releaseLabel(target)}
          </a>
        )}
      </div>
      {admin && !pending && !data.updater_ready && numbered && (
        <p className="muted">
          In-app installation requires the{" "}
          <a
            href="https://github.com/SpAwMking24/bookadarr/blob/main/docs/updates.md"
            target="_blank"
            rel="noreferrer"
          >
            host updater
          </a>
          . You can still check for updates here.
        </p>
      )}
      {target && !pending && !admin && (
        <p>Ask a server administrator to install this update.</p>
      )}
      {target && admin && !numbered && (
        <p>Install this release using your server’s container manager.</p>
      )}
      {target &&
        admin &&
        data.updater_ready &&
        !pending &&
        !check.isError &&
        !isError &&
        (confirm === target ? (
          <div>
            <p>
              Install {target}? Bookadarr will restart and interrupt active
              sessions.
            </p>
            <div className="update-actions">
              <button
                disabled={install.isPending}
                onClick={() => {
                  setConfirm(null);
                  install.mutate(target);
                }}
              >
                Install and restart
              </button>
              <button className="secondary" onClick={() => setConfirm(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            disabled={install.isPending || check.isPending}
            onClick={() => setConfirm(target)}
          >
            Install {target}
          </button>
        ))}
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
  const [open, setOpen] = useState(false);
  const { data, isError } = useRelease();
  if (!data?.installed_version)
    return (
      <footer className="application-release">
        <small>{isError ? "Version unavailable" : "Checking version…"}</small>
      </footer>
    );
  const label = releaseLabel(data.installed_version);
  if (data.installed_version.includes("-dev."))
    return (
      <footer
        className="application-release"
        role="group"
        aria-label="Application version"
      >
        <Link
          to="/settings#updates"
          className="installed-version"
          title={label + " · Check for updates"}
        >
          <span className="full-build">{label}</span>
          <span className="short-build">{label.split(" · ").pop()}</span>
        </Link>
        {data.update_available ? (
          <Link className="release-update" to="/settings#updates">
            <span className="full-build">{data.latest_version} available</span>
            <span className="short-build">Update</span>
          </Link>
        ) : (
          <small>{footerStatus(data)}</small>
        )}
      </footer>
    );
  return (
    <footer
      className="application-release"
      role="group"
      aria-label="Application version"
    >
      <button
        type="button"
        className="installed-version text-button"
        aria-haspopup="dialog"
        title="Show release notes"
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      {data.update_available ? (
        <button
          type="button"
          className="release-update text-button"
          aria-haspopup="dialog"
          title={`Version ${data.latest_version} is available`}
          onClick={() => setOpen(true)}
        >
          Update
        </button>
      ) : (
        <small>{footerStatus(data)}</small>
      )}
      {open && (
        <ReleaseHistory
          installed={data.installed_version}
          latest={data.latest_version}
          status={data.status}
          updateAvailable={data.update_available}
          close={() => setOpen(false)}
        />
      )}
    </footer>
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
