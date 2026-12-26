import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Notice } from "../components";
import {
  readingAppsKey,
  readingAppsRequest,
  useReadingApps,
} from "../api/readingApps";

/** Opt in to replacing owned formats with the first one in the reader's order. */
export default function UpgradeSettings() {
  const state = useReadingApps();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (value: { ebooks: boolean; audio: boolean }) =>
      readingAppsRequest("/upgrades", "PUT", value),
    onSettled: () => client.invalidateQueries({ queryKey: readingAppsKey }),
  });
  if (!state.data) return <Notice error={state.error} />;
  const value = save.isPending
    ? save.variables
    : { ebooks: state.data.upgrade_ebooks, audio: state.data.upgrade_audio };
  return (
    <section className="settings-block upgrade-settings">
      <div className="setting-subheading">
        <h3>Upgrade books you own</h3>
      </div>
      <p className="muted">
        Looks for your first choice of format, a couple of books an hour, and
        downloads it automatically. The old copy is kept.
      </p>
      <label className="check-label">
        <input
          type="checkbox"
          checked={value.ebooks}
          disabled={save.isPending}
          onChange={(event) =>
            save.mutate({ ...value, ebooks: event.target.checked })
          }
        />
        Upgrade ebooks
      </label>
      <label className="check-label">
        <input
          type="checkbox"
          checked={value.audio}
          disabled={save.isPending}
          onChange={(event) =>
            save.mutate({ ...value, audio: event.target.checked })
          }
        />
        Upgrade audiobooks
      </label>
      <Notice error={save.error} />
    </section>
  );
}
