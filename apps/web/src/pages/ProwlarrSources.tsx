import { DeleteSourceConnection } from "../components/DeleteConfiguration";
import SettingHelp from "../components/SettingHelp";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import { Notice } from "../components";
import ConnectionTestStatus, {
  SavedSecretIndicator,
} from "../components/ConnectionTestStatus";

type Connection = components["schemas"]["ProwlarrConnectionView"];

export function ProwlarrConnectionForm({
  connection,
  onSaved,
}: {
  connection: Connection;
  onSaved: () => void;
}) {
  const cache = useQueryClient();
  const [url, setUrl] = useState(connection.base_url);
  const [key, setKey] = useState("");
  const [enabled, setEnabled] = useState(
    connection.enabled || !connection.configured,
  );
  const [excluded, setExcluded] = useState(
    connection.excluded_indexers.join(", "),
  );
  const save = useMutation({
    mutationFn: async () => {
      const ids = excluded
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map(Number);
      if (ids.some((id) => !Number.isSafeInteger(id) || id < 1))
        throw new Error("Enter comma-separated positive indexer IDs");
      return result(
        await api.PUT("/api/sources/prowlarr/connection", {
          body: {
            base_url: url,
            api_key: key || undefined,
            enabled,
            excluded_indexers: ids,
            expected_generation: connection.generation,
          },
        }),
      );
    },
    onSuccess: (value) => {
      setKey("");
      cache.setQueryData(["prowlarr-connection"], value);
      onSaved();
    },
  });
  const test = useMutation({
    mutationFn: async () =>
      result(await api.POST("/api/sources/prowlarr/connection/test")),
    onSuccess: (value) => {
      cache.setQueryData(["prowlarr-connection"], value);
      onSaved();
    },
  });
  return (
    <form
      className="panel editor"
      aria-label="Prowlarr connection settings"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <label>
        Server URL
        <input
          type="url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="http://prowlarr:9696"
          required
        />
      </label>
      <label>
        <span className="credential-label">
          <span>API key</span>
          <SavedSecretIndicator saved={connection.has_api_key} />
        </span>
        <input
          aria-label="API key"
          type="password"
          autoComplete="new-password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder={connection.has_api_key ? "••••••••" : "Prowlarr API key"}
          required={!connection.has_api_key}
        />
      </label>
      <label className="check-label">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        Enable Prowlarr
      </label>
      <details>
        <summary>Advanced</summary>
        <label>
          <span className="setting-subheading">
            Excluded indexer IDs
            <SettingHelp label="connection options">
              Native MAM automatically excludes the corresponding Prowlarr
              indexer while connected. Tracker proxies are configured in
              Prowlarr.
            </SettingHelp>
          </span>
          <input
            value={excluded}
            onChange={(event) => setExcluded(event.target.value)}
          />
        </label>
      </details>
      <div className="connection-action-bar">
        <div className="button-row">
          <button disabled={save.isPending || test.isPending}>
            {save.isPending ? "Saving…" : "Save connection"}
          </button>
          <button
            type="button"
            disabled={
              !connection.configured ||
              !connection.enabled ||
              save.isPending ||
              test.isPending
            }
            onClick={() => test.mutate()}
          >
            {test.isPending ? "Testing…" : "Test connection"}
          </button>
          {connection.configured && (
            <DeleteSourceConnection
              source="prowlarr"
              name="Prowlarr"
              generation={connection.generation}
              disabled={save.isPending || test.isPending}
            />
          )}
        </div>
        <ConnectionTestStatus
          configured={connection.configured}
          status={connection.status}
          lastSuccessAt={connection.last_success_at}
          isPending={test.isPending}
          error={test.error}
        />
      </div>
      <Notice error={save.error || test.error} />
      {connection.last_error && !test.error && (
        <p className="notice error">{connection.last_error}</p>
      )}
    </form>
  );
}
