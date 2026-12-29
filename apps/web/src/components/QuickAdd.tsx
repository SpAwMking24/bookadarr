import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Download, Headphones } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { api, result, type Auth } from "../api/client";
import { canStartDownload } from "../permissions";
import { Notice } from "../components";
import { randomUUID } from "../randomUUID";
import { setPendingDownload } from "../hooks/useDownloadProgress";
import BookPreview, { AudioSample, SampleBook } from "./BookPreview";
import QuickAddStatus from "./QuickAddStatus";
import { automaticStatus, statusLabel } from "../pages/requestStatus";

type Mode = "both" | "ebook" | "audio" | undefined;
const MISSING_MEDIA = "Choose media to request or set a default";

function PreferencePrompt({ cover = false }: { cover?: boolean }) {
  const hint = useId();
  return (
    <div className={cover ? "cover-quick-preference" : "quick-add-preference"}>
      <p id={hint}>Preference not set</p>
      <Link
        className={cover ? "cover-quick-set" : "button-link"}
        to="/settings#preferences"
        aria-describedby={hint}
      >
        Set here
      </Link>
    </div>
  );
}
export default function QuickAdd({
  workId,
  title,
  resolveWork,
  coverFormats,
  coverMedium = "any",
  owned,
  actionLabel = "Quick add",
}: {
  /** Formats already in the library are not offered again. */
  owned?: { ebook: boolean; audio: boolean };
  coverFormats?: { ebook: boolean; audio: boolean };
  coverMedium?: "any" | "ebook" | "audio";
  workId?: string;
  title?: string;
  resolveWork?: () => Promise<string>;
  actionLabel?: string;
}) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { data: session } = useQuery<Auth | null>({
    queryKey: ["session"],
    enabled: false,
  });
  const grants = session?.user.permissions;
  const role = session?.user.role;
  const ebookDownload = canStartDownload(grants, role, "ebook");
  const audioDownload = canStartDownload(grants, role, "audio");
  const eitherDownload = canStartDownload(grants, role);
  const [engaged, setEngaged] = useState(!coverFormats);
  const menu = useRef<HTMLDetailsElement>(null);
  const stopWatching = useRef<(() => void) | null>(null);
  const bind = useCallback((node: HTMLDivElement | null) => {
    stopWatching.current?.();
    stopWatching.current = null;
    const parent = node?.closest(".book-link") || node?.closest(".book-cover");
    if (!parent) return;
    const enter = () => setEngaged(true);
    parent.addEventListener("mouseenter", enter);
    parent.addEventListener("focusin", enter);
    stopWatching.current = () => {
      parent.removeEventListener("mouseenter", enter);
      parent.removeEventListener("focusin", enter);
    };
  }, []);
  useEffect(() => () => stopWatching.current?.(), []);
  const [resolvedId, setResolvedId] = useState(workId);
  const id = workId || resolvedId;
  // List and manual requests need not have a Quick Add receipt. Query the
  // work family directly, not just the first page of the Downloads board.
  const queue = useQuery({
    queryKey: ["requests", "book", id],
    enabled: !!id && !coverFormats && !(owned?.ebook && owned.audio),
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/requests", {
          signal,
          params: {
            query: { work_id: id!, active_only: true, status: "open" },
          },
        }),
      ).items,
    staleTime: 2000,
    retry: false,
    refetchInterval: (q) => (q.state.data?.length ? 5000 : 30000),
  });
  const previousQueue = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!queue.data || !id) return;
    if (previousQueue.current === id && !queue.data.length) {
      void cache.invalidateQueries({ queryKey: ["work", id] });
      void cache.invalidateQueries({ queryKey: ["provider-book"] });
    }
    previousQueue.current = queue.data.length ? id : undefined;
  }, [cache, id, queue.data]);
  const command = useRef({ mode: undefined as Mode, key: randomUUID() });
  // Nothing to download when both formats are already in the library.
  const bothOwned = !!(coverFormats?.ebook && coverFormats?.audio);
  const defaults = useQuery({
    queryKey: ["quick-add-defaults"],
    queryFn: async () =>
      result(
        await api.GET("/api/acquisition/preferences/{scope}", {
          params: { path: { scope: "personal" } },
        }),
      ),
    enabled: engaged && !bothOwned,
    staleTime: coverFormats ? 60_000 : 0,
  });
  const status = useQuery({
    queryKey: ["quick-add", id],
    enabled: !!id && engaged && !bothOwned,
    queryFn: async () =>
      result(
        await api.GET("/api/requests/quick-add/latest/{work_id}", {
          params: { path: { work_id: id! } },
        }),
      ),
    refetchInterval: (query) => {
      const receipt = query.state.data;
      if (!receipt) return false;
      if (["queued", "running"].includes(receipt.status)) return 1500;
      // A completed Quick Add has only queued the download. Keep checking until
      // inventory confirms the requested files and the API retires the banner.
      return receipt.status === "completed" && receipt.request_id
        ? 5000
        : false;
    },
  });
  const add = useMutation({
    mutationFn: async (mode: Mode) => {
      if (command.current.mode !== mode)
        command.current = { mode, key: randomUUID() };
      const work = id || (await resolveWork!());
      setResolvedId(work);
      const receipt = result(
        await api.POST("/api/requests/quick-add", {
          params: { header: { "idempotency-key": command.current.key } },
          body: { work_id: work, specification: mode ? { mode } : {} },
        }),
      );
      await cache.cancelQueries({ queryKey: ["quick-add", work] });
      cache.setQueryData(["quick-add", work], receipt);
      return receipt;
    },
    onSuccess: () => {
      command.current.key = randomUUID();
      for (const name of [
        "requests",
        "activity",
        "downloads",
        "download-progress",
        "work",
        "works",
        "library-books",
        "work-ebook",
        "work-audio",
        "provider-book",
        "discovery",
      ])
        void cache.invalidateQueries({ queryKey: [name] });
    },
  });
  const busy =
    add.isPending ||
    !!(status.data && ["queued", "running"].includes(status.data.status));
  const pendingOverlay =
    busy ||
    (status.data?.status === "completed" &&
      !status.data.message.startsWith("Already available"));
  useEffect(() => {
    setPendingDownload(pendingOverlay, id, title);
    return () => setPendingDownload(false, id, title);
  }, [pendingOverlay, id, title]);
  useEffect(() => {
    if (status.data && !["queued", "running"].includes(status.data.status)) {
      for (const name of [
        "requests",
        "activity",
        "downloads",
        "download-progress",
        "book-sources",
        "work",
        "works",
        "library-books",
        "work-ebook",
        "work-audio",
        "provider-book",
        "discovery",
      ])
        void cache.invalidateQueries({ queryKey: [name] });
    }
  }, [cache, status.data?.id, status.data?.status]);
  const preference = defaults.data?.effective.desired_media;
  const preferenceUnset = defaults.isSuccess && preference == null;
  const [needsPreference, setNeedsPreference] = useState(false);
  const preferenceError = add.error?.message === MISSING_MEDIA;
  const missingPreference =
    (needsPreference || preferenceError) &&
    (preferenceUnset || !defaults.isSuccess);
  const feedbackError = add.isPending
    ? null
    : (preferenceError ? null : add.error) || status.error || null;
  const starting = add.isPending
    ? add.variables === "audio"
      ? "Starting audiobook request…"
      : add.variables === "ebook"
        ? "Starting ebook request…"
        : add.variables === "both"
          ? "Starting ebook and audiobook request…"
          : "Starting your request…"
    : undefined;
  const coverStatus = starting
    ? "Starting…"
    : feedbackError
      ? "Retry needed"
      : status.data?.status === "completed"
        ? status.data.message.startsWith("Already available")
          ? "Available"
          : "Queued"
        : status.data?.status === "held"
          ? "Needs review"
          : status.data?.status === "failed"
            ? "Failed"
            : status.data?.status === "cancelled"
              ? "Cancelled"
              : "Searching…";
  const coverNeedsReview =
    !!status.data && ["held", "failed"].includes(status.data.status);
  const label =
    preference === "audio"
      ? "Audiobook"
      : preference === "ebook"
        ? "Ebook"
        : preference === "both"
          ? "Ebook + audiobook"
          : preference === "either"
            ? "Either format"
            : "Saved preferences";
  function openOwned(event: {
    preventDefault(): void;
    stopPropagation(): void;
  }) {
    event.preventDefault();
    event.stopPropagation();
    if (id) navigate(`/books/${id}`);
  }
  function choose(mode: Mode) {
    if (menu.current) menu.current.open = false;
    setEngaged(true);
    if (
      mode == null &&
      (preferenceUnset || (!defaults.isSuccess && preferenceError))
    ) {
      setNeedsPreference(true);
      return;
    }
    setNeedsPreference(false);
    add.mutate(mode);
  }
  const pageSample = useContext(SampleBook);
  const sample = coverFormats ? null : pageSample;
  const claimSamples = sample?.claim;
  const canRequest = ebookDownload || audioDownload;
  useEffect(() => {
    if (!claimSamples || !canRequest) return;
    claimSamples(true);
    return () => claimSamples(false);
  }, [claimSamples, canRequest]);
  if (!canRequest) return null;
  if (coverFormats)
    return (
      <div
        ref={bind}
        className={`cover-quick-add ${starting || missingPreference || feedbackError || (engaged && status.data && !bothOwned) ? "has-feedback" : ""}`}
        onMouseEnter={() => setEngaged(true)}
        onFocus={() => setEngaged(true)}
      >
        {coverMedium === "any" && (
          <button
            type="button"
            aria-label="Quick add from cover"
            className="primary"
            disabled={busy || !eitherDownload}
            onClick={() => choose(undefined)}
            title={
              !eitherDownload
                ? "Choose a format you can download"
                : preferenceUnset
                  ? "Quick add preference not set"
                  : `${actionLabel} · ${label}. Uses your saved format priorities.`
            }
          >
            <Download size={16} aria-hidden="true" />
            {busy ? "Adding…" : actionLabel}
          </button>
        )}
        <div className="cover-quick-formats">
          {coverMedium !== "audio" && (
            <button
              type="button"
              className={coverFormats.ebook ? "is-owned" : undefined}
              disabled={!coverFormats.ebook && (busy || !ebookDownload)}
              aria-label={
                coverFormats.ebook
                  ? "Ebook in library, open book"
                  : "Quick download ebook"
              }
              onClick={(event) =>
                coverFormats.ebook ? openOwned(event) : choose("ebook")
              }
            >
              <BookOpen size={18} aria-hidden="true" />
            </button>
          )}
          {coverMedium !== "ebook" && (
            <button
              type="button"
              className={coverFormats.audio ? "is-owned" : undefined}
              disabled={!coverFormats.audio && (busy || !audioDownload)}
              aria-label={
                coverFormats.audio
                  ? "Audiobook in library, open book"
                  : "Quick download audiobook"
              }
              onClick={(event) =>
                coverFormats.audio ? openOwned(event) : choose("audio")
              }
            >
              <Headphones size={18} aria-hidden="true" />
            </button>
          )}
        </div>
        {missingPreference && <PreferencePrompt cover />}
        {(starting ||
          feedbackError ||
          (engaged && status.data && !bothOwned)) &&
          !missingPreference && (
            <span
              className="cover-quick-status"
              role={feedbackError ? "alert" : "status"}
              title={feedbackError?.message || starting || status.data?.message}
            >
              {starting || feedbackError ? (
                coverStatus
              ) : (
                <Link
                  to={
                    id && coverNeedsReview
                      ? `/books/${id}?tab=sources`
                      : status.data?.request_id
                        ? `/requests#request-${status.data.request_id}`
                        : "/requests"
                  }
                  aria-label={`${coverStatus} — ${coverNeedsReview && id ? "Review sources" : "View downloads"}`}
                >
                  {coverStatus}
                </Link>
              )}
            </span>
          )}
      </div>
    );
  if (id && queue.isError && !queue.data && !(owned?.ebook && owned.audio))
    return (
      <button type="button" onClick={() => void queue.refetch()}>
        Retry download status
      </button>
    );
  const active: Partial<
    Record<"ebook" | "audio", { label: string; request: string }>
  > = {};
  for (const request of queue.data ?? []) {
    if (
      request.approval_status === "declined" ||
      !request.reasons?.some((r) => r.active)
    )
      continue;
    for (const target of request.targets) {
      const slot = target.slot;
      if (
        (slot !== "ebook" && slot !== "audio") ||
        active[slot] ||
        target.state === "cancelled"
      )
        continue;
      const statusText =
        automaticStatus(request, target) ?? statusLabel(request, target);
      if (["Withdrawn", "Declined"].includes(statusText)) continue;
      const label =
        target.client_state === "stalledDL" && statusText === "Downloading"
          ? "Stalled"
          : statusText === "Downloading" && typeof target.progress === "number"
            ? `Downloading ${Math.min(99, Math.max(0, Math.floor(target.progress * 100)))}%`
            : statusText.split(".")[0];
      active[slot] = { label, request: request.id };
    }
  }
  const checking = !!id && queue.isLoading;
  const formats: ["ebook" | "audio" | "both", string, boolean][] = [
    ["ebook", "Add ebook", ebookDownload && !owned?.ebook],
    ["audio", "Add audiobook", audioDownload && !owned?.audio],
    [
      "both",
      "Add both",
      ebookDownload &&
        audioDownload &&
        !owned?.ebook &&
        !owned?.audio &&
        !active.ebook &&
        !active.audio &&
        !checking,
    ],
  ];
  return (
    <div className="quick-add" ref={bind}>
      <div
        className="quick-add-formats"
        role="group"
        aria-label={
          actionLabel === "Quick add" ? "Add to library" : actionLabel
        }
      >
        {formats.map(([mode, name, allowed]) => {
          const current = mode !== "both" ? active[mode] : undefined;
          const medium = mode === "audio" ? "Audiobook" : "Ebook";
          return (
            <span className="nn-split" key={mode}>
              {allowed && (
                <button
                  type="button"
                  className={mode === "both" ? undefined : "primary"}
                  disabled={!current && (busy || checking)}
                  onClick={() =>
                    current
                      ? navigate(`/requests#request-${current.request}`)
                      : choose(mode)
                  }
                  title={
                    current
                      ? "View in Downloads"
                      : checking
                        ? undefined
                        : `${name}. Finds the best match, downloads it and adds it to your library.`
                  }
                >
                  {mode === "ebook" ? (
                    <BookOpen size={16} aria-hidden="true" />
                  ) : mode === "audio" ? (
                    <Headphones size={16} aria-hidden="true" />
                  ) : (
                    <Download size={16} aria-hidden="true" />
                  )}
                  {current
                    ? `${medium} · ${current.label}`
                    : checking
                      ? `${medium}…`
                      : busy && add.variables === mode
                        ? "Adding…"
                        : name}
                </button>
              )}
              {sample && mode === "ebook" && !owned?.ebook && (
                <BookPreview
                  title={sample.title}
                  author={sample.author}
                  isbns={sample.isbns}
                />
              )}
              {sample && mode === "audio" && !owned?.audio && (
                <AudioSample title={sample.title} author={sample.author} />
              )}
            </span>
          );
        })}
      </div>
      {missingPreference ? (
        <PreferencePrompt />
      ) : (
        <>
          <Notice error={feedbackError} />
          {add.error && !add.isPending && (
            <Link to="/settings#preferences">Download preferences</Link>
          )}
        </>
      )}
      {!starting &&
        status.data &&
        ["held", "failed", "cancelled"].includes(status.data.status) &&
        !missingPreference && (
          <QuickAddStatus receipt={status.data} workId={id} />
        )}
    </div>
  );
}
