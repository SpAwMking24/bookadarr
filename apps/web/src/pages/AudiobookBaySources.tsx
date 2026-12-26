import { DeleteSourceConnection } from "../components/DeleteConfiguration";
import SettingHelp from "../components/SettingHelp";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import { Notice } from "../components";
import ConnectionTestStatus, {
  SavedSecretIndicator,
} from "../components/ConnectionTestStatus";

type Connection = components["schemas"]["ABBConnectionView"];

export function AudiobookBayConnectionForm({ value }: { value: Connection }) {
  const cache = useQueryClient();
  const [url, setUrl] = useState(value.base_url);
  const [proxy, setProxy] = useState(value.proxy_url || "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [clear, setClear] = useState(false);
  const [enabled, setEnabled] = useState(value.enabled || !value.configured);
  const [downloader, setDownloader] = useState(
    value.metadata_downloader_id || "",
  );
  const clients = useQuery({
    queryKey: ["downloaders"],
    queryFn: async () => result(await api.GET("/api/downloaders")),
  });
  const refresh = () =>
    cache.invalidateQueries({ queryKey: ["abb-connection"] });
  const save = useMutation({
    mutationFn: async () =>
      result(
        await api.PUT("/api/sources/audiobookbay/connection", {
          body: {
            base_url: url,
            proxy_url: proxy || null,
            proxy_username: username || null,
            proxy_password: password || null,
            clear_proxy_credentials: clear,
            metadata_downloader_id: downloader || null,
            enabled,
            expected_generation: value.generation,
          },
        }),
      ),
    onSuccess: (connection) => {
      setUsername("");
      setPassword("");
      cache.setQueryData(["abb-connection"], connection);
      refresh();
    },
  });
  const test = useMutation({
    mutationFn: async () =>
      result(await api.POST("/api/sources/audiobookbay/connection/test")),
    onSuccess: (connection) =>
      cache.setQueryData(["abb-connection"], connection),
    onSettled: refresh,
  });
  return (
    <form
      className="panel editor"
      aria-label="AudiobookBay connection settings"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <label>
        Site origin
        <input
          type="url"
          required
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://your-supported-host"
          maxLength={2000}
        />
      </label>
      <div>
        <label htmlFor="abb-metadata-downloader">
          <span className="setting-subheading">
            Metadata downloader
            <SettingHelp label="connection options">
              Torrent inspection requires qBittorrent with metadata APIs (5.2+).
              Automatic requests use their selected downloader.{" "}
              <Link to="/settings#downloaders">Manage downloaders</Link>
            </SettingHelp>
          </span>
        </label>
        <select
          id="abb-metadata-downloader"
          value={downloader}
          onChange={(event) => setDownloader(event.target.value)}
        >
          <option value="">Browsing only — no default resolver</option>
          {clients.data
            ?.filter(
              (client) => client.enabled && client.kind === "qbittorrent",
            )
            .map((client) => (
              <option key={client.id} value={client.id}>
                {client.name}
              </option>
            ))}
        </select>
      </div>

      <details>
        <summary>Proxy routing</summary>
        <label>
          <span className="setting-subheading">
            HTTP proxy URL (optional)
            <SettingHelp label="connection options">
              {value.has_proxy_credentials
                ? "Credentials saved; blank fields preserve them on the same proxy."
                : "No proxy credentials saved."}{" "}
              When configured, all site requests use this proxy. qBittorrent's
              network route is configured separately.
            </SettingHelp>
          </span>
          <input
            type="url"
            value={proxy}
            onChange={(event) => setProxy(event.target.value)}
            maxLength={2000}
          />
        </label>
        <label>
          Proxy username
          <input
            autoComplete="off"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            maxLength={300}
          />
        </label>
        <label>
          <span className="credential-label">
            <span>Proxy password</span>
            <SavedSecretIndicator saved={value.has_proxy_credentials} />
          </span>
          <input
            aria-label="Proxy password"
            type="password"
            autoComplete="new-password"
            placeholder={
              value.has_proxy_credentials &&
              !clear &&
              proxy === (value.proxy_url || "")
                ? "••••••••"
                : undefined
            }
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            maxLength={1000}
          />
        </label>

        <label className="check-label">
          <input
            type="checkbox"
            checked={clear}
            onChange={(event) => setClear(event.target.checked)}
          />
          Clear saved proxy credentials
        </label>
      </details>
      <label className="check-label">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        Enable AudiobookBay
      </label>
      <div className="connection-action-bar">
        <div className="button-row">
          <button
            className="primary"
            disabled={save.isPending || test.isPending}
          >
            {save.isPending ? "Saving…" : "Save connection"}
          </button>
          <button
            type="button"
            disabled={save.isPending || test.isPending || !value.enabled}
            onClick={() => test.mutate()}
          >
            {test.isPending ? "Testing…" : "Test connection"}
          </button>
          {value.configured && (
            <DeleteSourceConnection
              source="audiobookbay"
              name="AudiobookBay"
              generation={value.generation}
              disabled={save.isPending || test.isPending}
            />
          )}
        </div>
        <ConnectionTestStatus
          configured={value.configured}
          status={value.status}
          lastSuccessAt={value.last_success_at}
          isPending={test.isPending}
          error={test.error}
        />
      </div>
      <Notice error={save.error || test.error || clients.error} />
      {value.last_error && !test.error && (
        <p className="notice">{value.last_error}</p>
      )}
    </form>
  );
}
