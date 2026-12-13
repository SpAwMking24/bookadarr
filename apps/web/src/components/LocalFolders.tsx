import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { getCsrf } from "../api/client";

type Result = {
  libraries: { name: string; path: string }[];
  destinations_moved: number;
  verifications_started: number;
  disabled_connections: string[];
};

/** Switch the library to Bookadarr's own folders, so no library server is needed. */
export default function LocalFolders({ active }: { active: boolean }) {
  const cache = useQueryClient();
  const [done, setDone] = useState<Result | null>(null);
  const run = useMutation({
    mutationFn: async () => {
      const csrf = getCsrf();
      const response = await fetch("/api/integrations/local-folders", {
        method: "POST",
        credentials: "same-origin",
        headers: csrf ? { "X-CSRF-Token": csrf } : {},
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(
          typeof body.detail === "string"
            ? body.detail
            : "Could not switch to Bookadarr folders",
        );
      return body as Result;
    },
    onSuccess: (value) => {
      setDone(value);
      cache.invalidateQueries();
    },
  });
  return (
    <section className="panel local-folders" aria-label="Bookadarr folders">
      <div className="section-heading">
        <h2>
          <FolderOpen size={18} aria-hidden="true" /> Bookadarr folders
        </h2>
      </div>
      <p className="muted">
        {active
          ? "Bookadarr reads and imports straight into your library folders. No library server is needed."
          : "Use your library folders directly, without Audiobookshelf or Grimmory. Files are not moved."}
      </p>
      {done && (
        <p className="notice" role="status">
          Using {done.libraries.map((l) => l.path).join(", ")}.{" "}
          {done.verifications_started
            ? "Checking the download folders now. "
            : ""}
          {done.disabled_connections.length
            ? `Turned off ${done.disabled_connections.join(", ")}.`
            : ""}
        </p>
      )}
      {run.error && (
        <p className="notice error" role="alert">
          {(run.error as Error).message}
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          className={active ? undefined : "primary"}
          disabled={run.isPending}
          onClick={() => run.mutate()}
        >
          {run.isPending && (
            <LoaderCircle className="spin" size={16} aria-hidden="true" />
          )}
          {active ? "Refresh folders" : "Use Bookadarr folders"}
        </button>
      </div>
    </section>
  );
}
