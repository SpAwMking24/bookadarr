import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, result } from "../api/client";
import type { components } from "../api/schema";

type Run = components["schemas"]["RunView"];

function completed(run?: Run) {
  return (
    !!run?.entries.length &&
    run.entries.every((entry) => ["confirmed", "skipped"].includes(entry.state))
  );
}

export default function AudioImportProgress({
  run,
  declined,
  declining,
  finish,
}: {
  run?: Run;
  declined: boolean;
  declining: boolean;
  finish: () => void;
}) {
  const cache = useQueryClient();
  const close = useRef(finish);
  close.current = finish;
  const status = useQuery({
    queryKey: ["audio-review-run", run?.id],
    enabled: !!run && !completed(run),
    initialData: run,
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/organization/imports/{run_id}", {
          params: { path: { run_id: run!.id } },
          signal,
        }),
      ),
    refetchInterval: (query) =>
      completed(query.state.data) ||
      query.state.data?.entries.some((entry) =>
        ["held", "cancelled", "cancel-held", "rejected"].includes(entry.state),
      )
        ? false
        : 1500,
  });
  const done = completed(status.data);
  useEffect(() => {
    if (!done && !declined) return;
    if (done) {
      void cache.invalidateQueries({ queryKey: ["requests"] });
      void cache.invalidateQueries({
        queryKey: ["inspection"],
        refetchType: "none",
      });
    }
    const timeout = window.setTimeout(() => close.current(), 1800);
    return () => window.clearTimeout(timeout);
  }, [done, declined, cache]);
  if (declining || declined)
    return (
      <p role="status">
        {declined
          ? "Queued to search for another audiobook."
          : "Queuing another search…"}
      </p>
    );
  const entry = status.data?.entries.find(
    (item) => !["confirmed", "skipped"].includes(item.state),
  );
  if (
    entry &&
    !["queued", "publishing", "awaiting-library"].includes(entry.state)
  )
    return (
      <p role="alert">
        {entry.message || "Import paused. Check Downloads for details."}
      </p>
    );
  // Use the worker's measured progress. Never label the copy complete before
  // the library has acknowledged the import.
  const measured = entry?.message.match(
    /^(?:Importing|Converting|Verifying|Preparing import) (\d{1,3})%$/,
  );
  const percent = done
    ? 100
    : measured
      ? Math.min(99, Number(measured[1]))
      : !entry || entry.state === "queued"
        ? 0
        : undefined;
  return (
    <div className="audio-review-progress" role="status">
      <strong>
        {done ? "Imported" : "Importing"}
        {percent != null ? ` · ${percent}%` : "…"}
      </strong>
      <progress max={100} value={percent} aria-label="Audiobook import" />
      {status.isError && <p>Waiting for an update…</p>}
    </div>
  );
}
