import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  CheckCircle2,
  FolderOpen,
  Headphones,
  Newspaper,
  Podcast,
  LoaderCircle,
} from "lucide-react";
import { useState } from "react";
import { api, getCsrf, result } from "../api/client";
import { Loading, Notice } from "../components";
import {
  selectLibraryDestination,
  useLibraryFolderSettings,
  useMediaFolders,
} from "../pages/libraryFolderSettings";
import BookDialog from "./BookDialog";
import MountedFolderBrowser from "./MountedFolderBrowser";

type Medium = "ebook" | "audio" | "magazine" | "podcast";
type Result = {
  libraries: { name: string; path: string }[];
  verifications_started: number;
  disabled_connections: string[];
};

const fields = [
  { medium: "ebook", label: "Ebooks folder", Icon: BookOpen, name: "ebooks" },
  {
    medium: "audio",
    label: "Audiobooks folder",
    Icon: Headphones,
    name: "audiobooks",
  },
  {
    medium: "magazine",
    label: "Magazines folder",
    Icon: Newspaper,
    name: "magazines",
  },
  {
    medium: "podcast",
    label: "Podcasts folder",
    Icon: Podcast,
    name: "podcasts",
  },
] as const;

async function saveFolders(body: Partial<Record<Medium, string>>) {
  const csrf = getCsrf();
  const response = await fetch("/api/integrations/library-folders", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(csrf ? { "X-CSRF-Token": csrf } : {}),
    },
    body: JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      typeof value.detail === "string"
        ? value.detail
        : "Could not save the library folders",
    );
  return value as Result;
}

/** Choose where ebooks and audiobooks live. No library server is needed. */
export default function LibraryFolderForm() {
  const cache = useQueryClient();
  const saved = useLibraryFolderSettings();
  const media = useMediaFolders();
  const [draft, setDraft] = useState<Partial<Record<Medium, string>>>({});
  const [browsing, setBrowsing] = useState<Medium | null>(null);
  const volumes = useQuery({
    queryKey: ["library-folder-suggestions"],
    queryFn: async () => {
      const top = result(
        await api.GET("/api/organization/library-folders/browse"),
      ).directories;
      const root = top.includes("/data") ? "/data" : top[0];
      if (!root) return { root: "", folders: [] as string[] };
      return {
        root,
        folders: result(
          await api.GET("/api/organization/library-folders/browse", {
            params: { query: { path: root } },
          }),
        ).directories,
      };
    },
  });
  const current = (medium: Medium) => {
    if (medium === "magazine" || medium === "podcast")
      return media.data?.[medium] || "";
    const destination = selectLibraryDestination(
      saved.data?.destinations || [],
      saved.data?.defaults.effective?.[`${medium}_destination_id`],
      medium,
    );
    return destination?.local_path || destination?.backend_path || "";
  };
  const suggested = (medium: Medium) => {
    if (medium === "magazine" || medium === "podcast") return "";
    if (!volumes.data?.root) return "";
    const pattern =
      medium === "audio"
        ? /^(?:audio|audio[ _-]?books?)$/i
        : /^(?:e[ _-]?)?books?$/i;
    return (
      volumes.data.folders.find((path) =>
        pattern.test(path.split("/").pop() || ""),
      ) ||
      `${volumes.data.root}/${medium === "audio" ? "audiobooks" : "ebooks"}`
    );
  };
  const anySaved = !!(current("ebook") || current("audio"));
  const value = (medium: Medium) =>
    draft[medium] ?? (current(medium) || (anySaved ? "" : suggested(medium)));
  const save = useMutation({
    mutationFn: () => {
      const body: Partial<Record<Medium, string>> = {};
      for (const { medium } of fields) {
        const path = value(medium).trim();
        if (medium === "magazine" || medium === "podcast") {
          if (path !== current(medium) || (unchanged && path))
            body[medium] = path;
        } else if (path && (unchanged || path !== current(medium)))
          body[medium] = path;
      }
      return saveFolders(body);
    },
    onSuccess: async () => {
      setDraft({});
      await cache.invalidateQueries();
    },
  });
  if (saved.isPending || volumes.isPending || media.isPending)
    return <Loading />;
  const unchanged = fields.every(
    ({ medium }) => value(medium).trim() === current(medium),
  );
  return (
    <form
      className="library-folder-form"
      aria-label="Library folders"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Notice
        error={saved.error || media.error || volumes.error || save.error}
      />
      {!volumes.data?.root && !volumes.error && (
        <p className="notice">
          No shared folder found. Add your books folder under{" "}
          <code>volumes</code> in the compose file, then restart Bookadarr.
        </p>
      )}
      {fields.map(({ medium, label, Icon, name }) => (
        <div className="library-folder-field" key={medium}>
          <label htmlFor={`folder-${medium}`}>
            <Icon size={18} aria-hidden="true" /> {label}
            {current(medium) && current(medium) === value(medium).trim() && (
              <span className="success">
                <CheckCircle2 size={14} aria-hidden="true" /> Saved
              </span>
            )}
          </label>
          <span>
            <input
              id={`folder-${medium}`}
              value={value(medium)}
              placeholder={
                medium === "magazine"
                  ? "/data/magazines/shared"
                  : `/data/${name}`
              }
              spellCheck={false}
              autoCapitalize="none"
              maxLength={1024}
              pattern="/.+"
              title="Start with a slash, for example /data/ebooks"
              onChange={(event) =>
                setDraft({ ...draft, [medium]: event.target.value })
              }
            />
            <button
              type="button"
              aria-label={`Browse ${name} folder`}
              onClick={() => setBrowsing(medium)}
            >
              <FolderOpen size={17} aria-hidden="true" /> Browse
            </button>
          </span>
        </div>
      ))}
      <p className="muted">
        Missing folders are created on save. Existing files stay where they are.
        Leave Podcasts blank for device-only offline saves. A folder also keeps
        a server copy of supported episodes.
      </p>
      {save.data && unchanged && (
        <p className="notice success" role="status">
          Folders saved.
          {save.data.disabled_connections.length
            ? ` Turned off ${save.data.disabled_connections.join(", ")}.`
            : ""}
        </p>
      )}
      <div className="button-row">
        <button
          type="submit"
          className={unchanged ? undefined : "primary"}
          disabled={
            save.isPending ||
            !!media.error ||
            !!saved.error ||
            !fields.some(
              ({ medium }) =>
                value(medium).trim() ||
                ((medium === "magazine" || medium === "podcast") &&
                  current(medium)),
            )
          }
        >
          {save.isPending && (
            <LoaderCircle className="spin" size={16} aria-hidden="true" />
          )}
          {unchanged ? "Check folders again" : "Save folders"}
        </button>
      </div>
      {browsing && (
        <BookDialog
          title={`Choose your ${fields.find((f) => f.medium === browsing)?.name} folder`}
          close={() => setBrowsing(null)}
          className="download-folder-dialog"
        >
          <MountedFolderBrowser
            purpose="library"
            cancel={() => setBrowsing(null)}
            select={(path) => {
              setDraft({ ...draft, [browsing]: path });
              setBrowsing(null);
            }}
          />
        </BookDialog>
      )}
    </form>
  );
}
