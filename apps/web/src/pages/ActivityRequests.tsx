import { ContextLink } from "../components/NavigationContinuity";
import ContentSkeleton from "../components/ContentSkeleton";
import RetryCountdown from "../components/RetryCountdown";
import { Fragment, useContext, useEffect, useRef, useState } from "react";
import { ReviewGuide } from "../components/ReviewGuide";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
  ClipboardCheck,
  Download,
  ExternalLink,
  Headphones,
  Search,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import { Loading, Notice } from "../components";
import DownloadImportReview from "../components/DownloadImportReview";
import PreDownloadReview from "../components/PreDownloadReview";
import InfiniteScroll from "../components/InfiniteScroll";
import BookDialog from "../components/BookDialog";
import { useRequestBoard, type QueueGroup } from "../hooks/useRequestBoard";
import { randomUUID } from "../randomUUID";
import DownloadRepair from "./DownloadRepair";
import { downloadSettingsAction } from "./downloadSettingsAction";
import DownloadAttention from "./DownloadAttention";
import DownloadChoice from "./DownloadChoice";
import { requestCountLabel, type RequestFilter } from "./requestFilters";
import {
  automaticStatus,
  downloading,
  processingLabel,
  statusLabel,
} from "./requestStatus";
import MagazineRows, { magazineStatus } from "./MagazineDownloads";
import { useDownloadQueue, issueGroup } from "../hooks/useDownloadQueue";
import { plainSource } from "../magazineText";
import "./download-columns.css";

type Request = components["schemas"]["RequestView"];
type Target = components["schemas"]["TargetView"];

export type { RequestFilter };

const emptyCopy: Record<RequestFilter, string> = {
  all: "Nothing in progress. Search for a book to request it.",
  open: "Nothing in progress. Search for a book to request it.",
  attention: "Nothing needs you right now.",
  closed: "No declined or withdrawn requests.",
  pending: "No requests are waiting for approval.",
  downloading: "No downloads yet.",
  library: "No requests are in the library yet.",
  declined: "No declined requests.",
  withdrawn: "No withdrawn requests.",
  review: "No downloads need review.",
};

function mediumLabel(slot: string) {
  if (slot === "audio") return "Audiobook";
  if (slot === "either") return "Either";
  return "Ebook";
}

function targetNotes(label: string, target: Target) {
  const redundant = new Set([
    label,
    "Request declined",
    "Waiting for approval",
    "Acquisition pending; check download activity",
  ]);
  const parts = [
    target.message,
    target.attempt_message,
    target.repair_message,
    target.review_message,
    ...(target.transfer_notes ?? []),
  ].filter((part): part is string => !!part && !redundant.has(part));
  return [...new Set(parts.map(plainSource))];
}

type RowAction = {
  key: string;
  label: string;
  /** Fuller name for screen readers. */
  name?: string;
  icon: LucideIcon;
  href?: string;
  danger?: boolean;
  onSelect?: () => void;
};

function shortDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function expectedStatus(request: Request) {
  if (
    request.approval_status === "approved" ||
    request.approval_status === "declined"
  )
    return request.approval_status;
  return "pending" as const;
}

const clearColumns = { book: "", format: "", date: "", state: "" };
function queueLabel(key: string) {
  if (key === "active") return "All";
  if (key === "waiting") return "Queued";
  if (key === "review") return "Needs attention";
  return key[0].toUpperCase() + key.slice(1);
}

const groups = [
  "downloading",
  "searching",
  "importing",
  "waiting",
  "stalled",
  "review",
  "pending",
] as const;

function localDay(value?: string | null) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

function automaticWait(target: Target) {
  if (
    target.inspection_id ||
    target.review_asset_id ||
    target.can_claim ||
    target.can_repair
  )
    return false;
  return (
    target.retry_reason === "no_match" ||
    [target.review_message, target.message, target.attempt_message].some(
      (message) =>
        /^(No releases were found|No release qualified for automatic download|No eligible release found|No suitable copy|List acquisition is paused or its policy changed|Waiting for automatic list downloads)/i.test(
          message || "",
        ),
    )
  );
}

function rowState(request: Request, target: Target, admin: boolean) {
  if (request.can_decide || request.approval_status === "pending")
    return "Pending";
  if (automaticWait(target))
    return target.state === "paused" ? "Paused" : "Queued";
  const actionable =
    (admin &&
      (target.review_asset_id ||
        target.inspection_id ||
        (target.can_claim && target.attempt_id && target.review_revision) ||
        settingsAction(target) ||
        (target.can_recheck && target.attempt_id) ||
        (request.can_open_book &&
          (target.state === "wanted" ||
            /choose a release yourself/i.test(target.message || ""))))) ||
    (target.can_repair && target.attempt_id) ||
    (target.next_action === "search" &&
      request.can_open_book &&
      !settingsAction(target) &&
      !target.needs_review &&
      target.import_state !== "held");
  const blocked = actionable
    ? "Needs attention"
    : !admin &&
        (settingsAction(target) ||
          target.needs_review ||
          target.import_state === "held")
      ? "Pending"
      : target.state === "paused"
        ? "Paused"
        : "Queued";
  if (
    (target.attempt_state === "held" && target.client_state === "stalledDL") ||
    (target.attempt_state === "downloading" &&
      [
        "stalledDL",
        "pausedDL",
        "stoppedDL",
        "error",
        "missingFiles",
        "Paused",
      ].includes(target.client_state ?? ""))
  )
    return "Stalled";
  if (target.needs_review || target.import_state === "held") return blocked;
  const stage = processingLabel(target);
  if (target.attempt_state === "complete" && stage) return stage;
  if (target.selection_status === "waiting" || target.retry_at) return "Queued";
  if (
    target.state === "paused" ||
    target.selection_status === "held" ||
    target.selection_status === "failed"
  )
    return blocked;
  if (["queued", "preflight"].includes(target.attempt_state ?? ""))
    return "Queued";
  if (stage) return stage;
  if (downloading(target))
    return target.client_state === "stalledDL" ? "Stalled" : "Downloading";
  const automatic = automaticStatus(request, target);
  if (automatic) return automatic;
  if (target.state === "wanted" || target.state === "awaiting-inventory")
    return "Queued";
  return statusLabel(request, target);
}

function ColumnChoice({
  name,
  value,
  choices,
  change,
}: {
  name: string;
  value: string;
  choices: string[];
  change: (value: string) => void;
}) {
  return (
    <select
      aria-label={"Filter by " + name}
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      <option value="" label="All" />
      {choices.map((choice) => (
        <option key={choice} value={choice} label={choice} />
      ))}
    </select>
  );
}

export default function ActivityRequests({
  canManage,
  admin = false,
  status,
  sort,
  q = "",
}: {
  canManage: boolean;
  admin?: boolean;
  status: RequestFilter;
  sort: "newest" | "title";
  q?: string;
}) {
  const cache = useQueryClient();
  const [selectedGroup, setGroup] = useState<QueueGroup>();
  // The row can leave Needs attention while its import is still running.
  const [audioReview, setAudioReview] = useState<{
    target: Target;
    title: string;
    reason: string;
  } | null>(null);
  const activeBoard = ["open", "attention", "downloading"].includes(status);
  const board = activeBoard ? "open" : status;
  const group =
    status === "attention"
      ? "review"
      : status === "downloading"
        ? "downloading"
        : status === "open"
          ? selectedGroup
          : undefined;
  const {
    issues,
    countFor: snapshotCount,
    preview,
  } = useDownloadQueue(!!admin, board);
  const {
    requests,
    visible: loaded,
    total,
    bounded,
  } = useRequestBoard(
    board,
    activeBoard ? "newest" : sort,
    activeBoard ? "" : q,
  );
  const books =
    activeBoard && sort === "title"
      ? [...loaded].sort((a, b) => a.work_title.localeCompare(b.work_title))
      : loaded;
  const searchWords = q.toLowerCase().trim().split(/\s+/);
  const [columns, setColumns] = useState(clearColumns);
  const filtered =
    (!!selectedGroup && status === "open") ||
    Object.values(columns).some(Boolean);
  const change = (key: keyof typeof columns, value: string) =>
    setColumns((old) => ({ ...old, [key]: value }));
  const words = columns.book.toLowerCase().trim().split(/\s+/);
  const matches = (name: string, date?: string | null) =>
    (!columns.date || localDay(date) === columns.date) &&
    words.every((word) => name.toLowerCase().includes(word));
  const states = new Set([
    "Queued",
    "Searching",
    "Downloading",
    "Stalled",
    "Inspecting",
    "Importing",
    "Pending",
  ]);
  if (columns.state) states.add(columns.state);
  function accepts(format: string, state: string) {
    states.add(state);
    return (
      (!columns.format || columns.format === format) &&
      (!columns.state || columns.state === state)
    );
  }
  const magazines = new Set(
    issues.filter(
      (item) =>
        (!group || issueGroup(item) === group) &&
        searchWords.every((word) =>
          (item.publication + " " + item.title).toLowerCase().includes(word),
        ) &&
        accepts(
          "Magazine",
          item.state === "downloading" ? "Downloading" : magazineStatus(item),
        ) &&
        matches(item.publication + " " + item.title, item.date),
    ),
  );
  const transfersOnly = group === "downloading" || status === "downloading";
  const attentionOnly = group === "review";
  const importsOnly = group === "importing";
  const counts = new Map<QueueGroup | "active", number>();
  const add = (key: QueueGroup | "active") =>
    counts.set(key, (counts.get(key) || 0) + 1);
  for (const item of issues) {
    add("active");
    add(issueGroup(item));
  }
  const cards = books.map((request) => {
    const active = request.targets.filter((t) => t.state !== "satisfied");
    const targets = active.length ? active : request.targets;
    const membership = new Set<QueueGroup>();
    const name = [request.work_title, ...(request.authors || [])]
      .join(" ")
      .toLowerCase();
    const show =
      matches(request.work_title, request.created_at) &&
      (!activeBoard || searchWords.every((word) => name.includes(word)));
    const shown = targets.filter((t) => {
      const state = rowState(request, t, admin);
      const bucket: QueueGroup =
        state === "Pending"
          ? "pending"
          : state === "Needs attention"
            ? "review"
            : state === "Stalled"
              ? "stalled"
              : t.attempt_state === "complete" && processingLabel(t)
                ? "importing"
                : t.attempt_state === "downloading"
                  ? "downloading"
                  : state === "Searching"
                    ? "searching"
                    : "waiting";
      membership.add(bucket);
      return (
        accepts(mediumLabel(t.slot), state) &&
        show &&
        (!group || bucket === group)
      );
    });
    if (targets.length) add("active");
    membership.forEach(add);
    return { request, targets, shown };
  });
  const countFor = (key: QueueGroup | "active") =>
    requests.data && !requests.hasNextPage
      ? counts.get(key) || 0
      : snapshotCount(key);
  const quick =
    requests.isPending &&
    status === "open" &&
    !q &&
    sort === "newest" &&
    !columns.state
      ? (preview ?? [])
          .filter(
            (item, index, items) =>
              (group
                ? item.group === group
                : items.findIndex((other) => other.id === item.id) === index) &&
              matches(item.title, item.created_at) &&
              (!columns.format ||
                mediumLabel(item.mode) === columns.format ||
                (item.mode === "both" &&
                  ["Ebook", "Audiobook"].includes(columns.format))),
          )
          .slice(0, 10)
      : [];
  const rows =
    cards.filter((card) => card.shown.length).length +
    magazines.size +
    quick.length;
  const refresh = async () => {
    await Promise.all(
      [
        "requests",
        "request-preview",
        "activity",
        "downloads",
        "list-monitor",
        "book-sources",
        "source-request",
        "quick-add",
      ].map((key) => cache.invalidateQueries({ queryKey: [key] })),
    );
  };
  const withdraw = useMutation({
    mutationFn: async ({
      intent,
      reason,
    }: {
      intent: string;
      reason: string;
    }) =>
      result(
        await api.DELETE("/api/requests/{intent_id}/reasons/{reason_id}", {
          params: { path: { intent_id: intent, reason_id: reason } },
        }),
      ),
    onSuccess: refresh,
  });
  const decide = useMutation({
    mutationFn: async ({
      id,
      status: decision,
      download,
      expected,
    }: {
      id: string;
      status: "approved" | "declined";
      download: boolean;
      expected: "pending" | "approved" | "declined";
    }) =>
      result(
        await api.POST("/api/requests/{intent_id}/decision", {
          params: {
            path: { intent_id: id },
            header: { "idempotency-key": randomUUID() },
          },
          body: { status: decision, download, expected_status: expected },
        }),
      ),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ["requests"] });
    },
  });
  const transfer = useMutation({
    mutationFn: async ({ id, cancel }: { id: string; cancel: boolean }) => {
      const params = { path: { attempt_id: id } };
      return result(
        cancel
          ? await api.DELETE("/api/acquisition/downloads/{attempt_id}", {
              params,
            })
          : await api.POST("/api/acquisition/downloads/{attempt_id}/recheck", {
              params,
            }),
      );
    },
    onSuccess: refresh,
  });
  return (
    <section className="requests-board" aria-label="Requests">
      {audioReview && admin && (
        <DownloadAttention
          active
          hideTrigger
          audioLanguage
          title={audioReview.title}
          reason={audioReview.reason}
          next=""
          onClose={() => {
            setAudioReview(null);
            void refresh();
          }}
          review={
            <RequestReview target={audioReview.target} onSettled={refresh} />
          }
        />
      )}
      {status === "open" && (countFor("active") > 0 || group) && (
        <div
          role="group"
          aria-label="Filter download queue"
          className="book-queue-summary"
        >
          {(["active", ...groups] as const).map((key) => {
            const value = countFor(key);
            const label = queueLabel(key);
            const pressed = (group ?? "active") === key;
            if (key === "review" && !value && !pressed) return null;
            return (
              <button
                type="button"
                key={key}
                data-group={key}
                aria-pressed={pressed}
                disabled={!value && !pressed && key !== "active"}
                onClick={() => {
                  setGroup(key === "active" || pressed ? undefined : key);
                  change("state", "");
                }}
              >
                {label} <strong>{value}</strong>
              </button>
            );
          })}
        </div>
      )}
      <Notice
        error={
          requests.error || withdraw.error || decide.error || transfer.error
        }
      />
      {requests.isPending && !rows && !group && <ContentSkeleton />}
      {requests.isPending && (group || rows > 0) && (
        <span role="status" className="muted">
          Updating download details…
        </span>
      )}
      {requests.error && (
        <button
          type="button"
          disabled={requests.isFetching}
          onClick={() => requests.refetch()}
        >
          Retry requests
        </button>
      )}
      {(requests.data || (requests.isPending && rows > 0)) && (
        <>
          <span className="requests-count sr-only" role="status" hidden={!rows}>
            {requestCountLabel(
              rows,
              total + magazines.size,
              bounded || filtered,
              requests.hasNextPage,
            )}
          </span>
          {filtered && (
            <div className="ledger-count-line">
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setColumns(clearColumns);
                  setGroup(undefined);
                }}
              >
                Clear filters
              </button>
            </div>
          )}
          {!rows && !requests.hasNextPage && (
            <p className="requests-empty">
              {filtered
                ? "No downloads match these filters."
                : emptyCopy[status]}
            </p>
          )}
          <div className="request-ledger-scroll" hidden={!rows && !filtered}>
            <table className="request-ledger">
              <caption className="sr-only">
                Book requests and download activity
              </caption>
              <thead>
                <tr>
                  <th scope="col">
                    Title
                    <input
                      aria-label="Filter by book"
                      type="search"
                      placeholder="Filter titles"
                      value={columns.book}
                      onChange={(e) => change("book", e.target.value)}
                    />
                  </th>
                  <th scope="col">
                    Format
                    <ColumnChoice
                      name="format"
                      value={columns.format}
                      choices={[
                        "Ebook",
                        "Audiobook",
                        ...(admin ? ["Magazine"] : []),
                        ...(columns.format === "Either" ||
                        books.some((b) =>
                          b.targets.some((t) => t.slot === "either"),
                        )
                          ? ["Either"]
                          : []),
                      ]}
                      change={(v) => change("format", v)}
                    />
                  </th>
                  <th scope="col">
                    Date added
                    <input
                      type="date"
                      aria-label="Filter by date added"
                      value={columns.date}
                      onChange={(e) => change("date", e.target.value)}
                    />
                  </th>
                  <th scope="col">
                    Status
                    <ColumnChoice
                      name="status"
                      value={columns.state}
                      choices={Array.from(states).sort()}
                      change={(v) => {
                        change("state", v);
                        setGroup(undefined);
                      }}
                    />
                  </th>
                </tr>
              </thead>
              {issues.length > 0 && (
                <MagazineRows
                  items={issues}
                  shown={magazines}
                  date={shortDate}
                />
              )}
              {quick.length > 0 && (
                <tbody aria-label="Matching downloads" aria-busy="true">
                  {quick.map((item) => (
                    <tr className="request-ledger-row" key={item.id}>
                      <td>
                        <div className="request-row-identity">
                          <h2>{item.title}</h2>
                        </div>
                      </td>
                      <td>
                        {(transfersOnly || attentionOnly || importsOnly) &&
                        item.mode === "both"
                          ? "…"
                          : item.mode === "both"
                            ? "Ebook & Audiobook"
                            : mediumLabel(item.mode)}
                      </td>
                      <td className="request-added">
                        {shortDate(item.created_at)}
                      </td>
                      <td>{queueLabel(item.group)}</td>
                    </tr>
                  ))}
                </tbody>
              )}
              {cards.map(({ request, targets, shown }) => (
                <RequestCard
                  onAudioReview={setAudioReview}
                  shown={shown}
                  targets={targets}
                  key={request.id}
                  request={request}
                  canManage={canManage}
                  admin={admin}
                  busy={
                    withdraw.isPending || decide.isPending || transfer.isPending
                  }
                  onWithdraw={(reason) =>
                    withdraw.mutate({ intent: request.id, reason })
                  }
                  onDecide={(decision, download) =>
                    decide.mutate({
                      id: request.id,
                      status: decision,
                      download,
                      expected: expectedStatus(request),
                    })
                  }
                  onTransfer={(id, cancel) => transfer.mutate({ id, cancel })}
                  refresh={refresh}
                />
              ))}
            </table>
          </div>
          {decide.data?.download_message && (
            <p className="notice" role="status">
              {decide.data.download_message}
            </p>
          )}
          {requests.data && (
            <InfiniteScroll query={requests} manual={activeBoard} />
          )}
        </>
      )}
    </section>
  );
}

function RequestCover({
  title,
  url,
  workId,
  medium,
}: {
  title: string;
  url?: string | null;
  workId?: string;
  medium: "ebook" | "audio";
}) {
  const candidates = [
    url,
    workId
      ? `/api/catalog/works/${encodeURIComponent(workId)}/cover?medium=${medium}`
      : null,
  ].filter((candidate): candidate is string => !!candidate);
  const [candidate, setCandidate] = useState(0);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!failed || retry >= 2) return;
    const timer = window.setTimeout(
      () => {
        setRetry((value) => value + 1);
        setCandidate(0);
        setFailed(false);
      },
      1500 * (retry + 1),
    );
    return () => window.clearTimeout(timer);
  }, [failed, retry]);
  const selected = candidates[candidate];
  const src = selected?.startsWith("https://")
    ? `/api/catalog/cover-image?url=${encodeURIComponent(selected)}`
    : selected;
  return (
    <div className="request-cover" aria-hidden="true">
      {src && !failed ? (
        <img
          key={`${candidate}:${retry}`}
          src={
            retry && src?.startsWith("/api/")
              ? `${src}${src.includes("?") ? "&" : "?"}cover_retry=${retry}`
              : src || undefined
          }
          alt=""
          referrerPolicy="no-referrer"
          onError={() => {
            if (candidate + 1 < candidates.length) {
              setCandidate((value) => value + 1);
            } else setFailed(true);
          }}
        />
      ) : (
        <span>
          {title
            .split(/\s+/)
            .slice(0, 2)
            .map((word) => word[0])
            .join("")}
        </span>
      )}
    </div>
  );
}

type TargetPlan = {
  choice?: "search";
  /** The single thing to do next, shown on the row. */
  primary?: RowAction;
  /** Everything else lives in the expanded row. */
  more: RowAction[];
  /** The expanded row can review these files without leaving the page. */
  reviewable: boolean;
};

function targetPlan(
  request: Request,
  target: Target,
  canManage: boolean,
  admin: boolean,
  onTransfer: (attemptId: string, cancel: boolean) => void,
  open: () => void,
): TargetPlan {
  const more: RowAction[] = [];
  if (
    target.state === "satisfied" ||
    automaticWait(target) ||
    rowState(request, target, admin) === "Pending"
  )
    return { more, reviewable: false };
  // The row already names the format; screen readers get it from the full label.
  const qualify = (label: string) =>
    request.targets.length > 1
      ? `${label} · ${mediumLabel(target.slot)}`
      : label;
  const reviewable =
    (target.needs_review || target.import_state === "held") &&
    admin &&
    ((target.can_claim && !!target.attempt_id && !!target.review_revision) ||
      !!target.inspection_id);
  const connection = target.can_repair || settingsAction(target);
  let primary: RowAction | undefined;
  let choice: TargetPlan["choice"];
  const languageMismatch = /different language/i.test(
    target.review_message || target.message || "",
  );
  if (admin && target.review_asset_id)
    primary = {
      key: "existing-" + target.slot,
      label: "Review existing copy",
      name: qualify("Review existing copy"),
      icon: ClipboardCheck,
      onSelect: open,
    };
  else if (reviewable)
    primary = {
      key: `review-${target.slot}`,
      label: languageMismatch ? "Check language" : "Review",
      name: qualify(languageMismatch ? "Check language" : "Review"),
      icon: ClipboardCheck,
      onSelect: open,
    };
  else if (
    admin &&
    request.can_open_book &&
    (target.needs_review || target.import_state === "held") &&
    !target.retry_at &&
    (target.state === "wanted" ||
      /choose a release yourself/i.test(target.message || "")) &&
    !connection
  ) {
    choice = "search";
    primary = {
      key: "replace-" + target.slot,
      label: "Find another download",
      name: qualify("Find another download"),
      icon: Search,
      onSelect: open,
    };
  } else if (
    !target.needs_review &&
    target.import_state !== "held" &&
    !connection &&
    request.can_open_book &&
    !(target.attempt_state === "held" && target.client_state === "stalledDL") &&
    !automaticStatus(request, target) &&
    rowState(request, target, admin) === "Needs attention" &&
    (target.next_action === "search" ||
      /choose a release yourself/i.test(target.message))
  ) {
    choice = "search";
    primary = {
      key: `search-${target.slot}`,
      label: "Manual selection",
      name: qualify("Manual selection"),
      icon: Search,
      onSelect: open,
    };
  }
  if (target.next_action === "selected-release" && target.source_artifact_id)
    more.push({
      key: `release-${target.slot}`,
      label: qualify("View release"),
      icon: ExternalLink,
      href: `/sources/artifacts/${target.source_artifact_id}`,
    });
  if (canManage && target.can_cancel && target.attempt_id)
    more.push({
      key: `cancel-${target.slot}`,
      label: target.shared_download
        ? "Cancel for every book"
        : qualify("Cancel download"),
      icon: X,
      danger: true,
      onSelect: () => onTransfer(target.attempt_id!, true),
    });
  return { primary, more, reviewable, choice };
}

function settingsAction(target: Target) {
  return downloadSettingsAction(
    [target.message, target.review_message, target.attempt_message].join(" "),
  );
}

function blocker(
  target: Target,
  plan: TargetPlan,
): {
  reason: string;
  next: string;
  settings?: string;
  label?: string;
  recheck?: boolean;
} | null {
  const reason =
    target.review_message ||
    (target.state === "paused" ? target.message : target.attempt_message) ||
    target.message ||
    "Bookadarr could not continue this download.";
  if (target.review_asset_id)
    return {
      reason: target.message,
      next: "Check the existing file. If it’s the complete book, confirm it instead of downloading another copy.",
    };
  if (plan.reviewable)
    return {
      reason: reason.replace(
        /^File title “(.+)” does not match the requested book\.?$/,
        "Bookadarr couldn’t match the file title “$1” to this book.",
      ),
      next: "Preview the files before deciding whether to import this copy.",
    };
  if (target.can_repair && target.attempt_id)
    return {
      reason: target.repair_message || reason,
      next: "Review the updated connections and confirm they point to the original transfer.",
    };
  const settings = settingsAction(target);
  if (settings) return { reason, ...settings };
  if (plan.choice)
    return {
      reason:
        /Audio filenames do not establish one numbered track sequence/i.test(
          reason,
        )
          ? "The file names don’t show whether all the tracks are there and in the right order."
          : /No catalog edition|couldn’t verify a single matching edition|different language/i.test(
                reason,
              )
            ? "There’s no verified file to preview for this download."
            : reason,
      next: "Choose a copy to review. Nothing downloads until you confirm.",
    };
  if (target.can_recheck && target.attempt_id)
    return {
      reason,
      next: "Check the existing transfer again without starting another download.",
      recheck: true,
    };
  return null;
}

function ActionButton({
  action,
  busy,
  primary = false,
}: {
  action: RowAction;
  busy: boolean;
  primary?: boolean;
}) {
  const Icon = action.icon;
  if (action.href)
    return (
      <ContextLink
        className={primary ? "control-action primary" : "control-action"}
        to={action.href}
        aria-label={action.name}
      >
        <Icon size={14} aria-hidden />
        {action.label}
      </ContextLink>
    );
  return (
    <button
      type="button"
      disabled={busy}
      className={primary ? "primary" : undefined}
      aria-label={action.name}
      data-danger={action.danger || undefined}
      onClick={action.onSelect}
    >
      <Icon size={14} aria-hidden />
      {action.label}
    </button>
  );
}

/** Review a finished download in place: accept it into the library, or reject it and search again. */
function RequestReview({
  target,
  onSettled,
}: {
  target: Target;
  onSettled: () => Promise<unknown>;
}) {
  const claimKey = useRef(randomUUID());
  const guide = useContext(ReviewGuide);
  const [inspectionId, setInspectionId] = useState(target.inspection_id || "");
  const claim = useMutation({
    mutationFn: async () =>
      result(
        await api.POST("/api/acquisition/reviews/{attempt_id}/claim", {
          params: {
            path: { attempt_id: target.attempt_id! },
            header: { "idempotency-key": claimKey.current },
          },
          body: { revision: target.review_revision! },
        }),
      ),
    onSuccess: (review) => {
      if (review.inspection_id) setInspectionId(review.inspection_id);
    },
    onSettled,
  });
  const claimed = useRef(false);
  useEffect(() => {
    if (
      inspectionId ||
      claimed.current ||
      !target.can_claim ||
      !target.attempt_id ||
      !target.review_revision
    )
      return;
    claimed.current = true;
    claim.mutate();
  }, [
    inspectionId,
    target.can_claim,
    target.attempt_id,
    target.review_revision,
  ]);
  const inspection = useQuery({
    queryKey: ["inspection", inspectionId],
    enabled: !!inspectionId,
    refetchOnWindowFocus: !guide?.audioLanguage,
    refetchOnReconnect: !guide?.audioLanguage,
    queryFn: async () =>
      result(
        await api.GET("/api/organization/inspections/{inspection_id}", {
          params: { path: { inspection_id: inspectionId } },
        }),
      ),
    refetchInterval: (query) =>
      query.state.data &&
      (["queued", "running"].includes(query.state.data.state) ||
        (query.state.data.download &&
          !["complete", "cancelled", "held"].includes(
            query.state.data.download.state,
          )))
        ? 2000
        : false,
  });
  return (
    <div className="request-review" aria-label="Review download">
      <Notice error={claim.error || inspection.error} />
      {claim.isError && (
        <button disabled={claim.isPending} onClick={() => claim.mutate()}>
          Retry file check
        </button>
      )}
      {(inspection.isError ||
        (inspection.data && !inspection.data.download)) && (
        <>
          {!inspection.isError && (
            <p>
              This file review has changed. Reload it to see the latest check.
            </p>
          )}
          <button
            disabled={inspection.isFetching}
            onClick={() => {
              void inspection.refetch();
              void onSettled();
            }}
          >
            Reload file review
          </button>
        </>
      )}
      {(claim.isPending || (inspectionId && inspection.isPending)) &&
        (guide?.audioLanguage ? (
          <p role="status">Loading audio…</p>
        ) : (
          <Loading />
        ))}
      {claim.isSuccess && !inspectionId && (
        <p role="status">Bookadarr is checking these files again.</p>
      )}
      {inspection.data?.download && (
        <DownloadImportReview inspection={inspection.data} compact />
      )}
    </div>
  );
}

/** "Not this book": block the release and search for a replacement with the same requirements. */
function RequestCard({
  onAudioReview,
  request,
  targets,
  shown,
  canManage,
  admin,
  busy,
  onWithdraw,
  onDecide,
  onTransfer,
  refresh,
}: {
  onAudioReview: (review: {
    target: Target;
    title: string;
    reason: string;
  }) => void;
  request: Request;
  targets: Target[];
  shown: Target[];
  canManage: boolean;
  admin: boolean;
  busy: boolean;
  onWithdraw: (reasonId: string) => void;
  onDecide: (status: "approved" | "declined", download: boolean) => void;
  onTransfer: (attemptId: string, cancel: boolean) => void;
  refresh: () => Promise<unknown>;
}) {
  const when = shortDate(request.created_at);
  const byline = request.authors?.length
    ? request.authors.join(", ")
    : request.description;
  const [withdrawReason, setWithdrawReason] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [guided, setGuided] = useState<string | null>(null);
  const withdrawals: RowAction[] =
    request.can_withdraw &&
    request.targets.some((target) => target.state !== "satisfied")
      ? request.reasons
          .filter((item) => item.active)
          .map((reason) => ({
            key: `withdraw-${reason.id}`,
            label: `Withdraw ${reason.label.toLowerCase()}`,
            icon: Undo2,
            onSelect: () => setWithdrawReason(reason.id),
          }))
      : [];
  const cancelReason =
    withdrawals.length > 0
      ? (
          request.reasons.find(
            (item) => item.active && item.kind === "manual",
          ) ?? request.reasons.find((item) => item.active)
        )?.id
      : undefined;
  return (
    <tbody
      hidden={!shown.length}
      id={`request-${request.id}`}
      aria-label={`${request.work_title} request`}
    >
      {targets.map((target) => {
        const index = shown.indexOf(target);
        const isExpanded = expanded === target.slot;
        const openReview = () => {
          if (
            target.slot === "audio" &&
            plan.reviewable &&
            !target.review_asset_id &&
            attention &&
            /different language/i.test(attention.reason)
          ) {
            onAudioReview({
              target,
              title: request.work_title + " · Audiobook",
              reason: attention.reason,
            });
          } else setGuided(target.slot);
        };
        const plan = targetPlan(
          request,
          target,
          canManage,
          admin,
          onTransfer,
          openReview,
        );
        const more = [
          ...plan.more,
          ...(index === 0
            ? withdrawals.filter(
                (item) => item.key !== `withdraw-${cancelReason}`,
              )
            : []),
        ];
        const detailsId = `request-details-${request.id}-${target.slot}`;
        const progress =
          typeof target.progress === "number"
            ? Math.max(0, Math.min(1, target.progress))
            : null;
        const label = statusLabel(request, target);
        const state = rowState(request, target, admin);
        const attention =
          state === "Needs attention" || (plan.choice && guided === target.slot)
            ? blocker(target, plan)
            : null;
        const choice =
          !attention?.settings && !target.can_repair ? plan.choice : undefined;
        const search = (
          <DownloadChoice
            workId={request.work_id}
            requestId={request.id}
            slot={target.slot === "audio" ? "audio" : "ebook"}
          />
        );
        const inFlight =
          target.state !== "satisfied" &&
          !plan.primary &&
          !request.can_decide &&
          state !== "Queued" &&
          state !== "Needs attention" &&
          downloading(target);
        const stage = processingLabel(target);
        const stalled = !stage && state === "Stalled";
        const transferLabel = stage || (stalled ? "Stalled" : "Downloading");
        // Incomplete torrents can be a few pieces short even at 99.99%.
        const percent =
          progress !== null && progress >= 0.995
            ? Math.min(99.99, Math.round(progress * 10000) / 100)
            : Math.round((progress ?? 0) * 100);
        const transferring =
          inFlight &&
          !stage &&
          progress !== null &&
          progress < 1 &&
          (progress > 0 || !!target.download_speed);
        const barValue =
          stage && target.processing_percent != null
            ? target.processing_percent / 100
            : transferring
              ? progress
              : null;
        const notes = targetNotes(label, target);
        const remaining =
          transferring && !stalled && target.eta_seconds != null
            ? transferTime(target.eta_seconds)
            : "—";
        // Requests nobody can act on here still say why.
        return (
          <Fragment key={target.slot}>
            <tr
              hidden={index < 0}
              className="request-ledger-row"
              data-state={state}
              data-expanded={isExpanded || undefined}
            >
              <td>
                <div
                  className="request-book-cell"
                  data-continuation={index > 0 || undefined}
                >
                  <RequestCover
                    key={`${request.work_id}:${request.can_open_book}:${request.cover_url}`}
                    title={request.work_title}
                    url={request.cover_url}
                    workId={request.can_open_book ? request.work_id : undefined}
                    medium={target.slot === "audio" ? "audio" : "ebook"}
                  />
                  <div className="request-row-identity">
                    <h2>
                      {state === "Needs attention" ? (
                        <button
                          className="guide-book-title"
                          onClick={openReview}
                        >
                          {request.work_title}
                        </button>
                      ) : request.can_open_book ? (
                        <ContextLink to={`/books/${request.work_id}`}>
                          {request.work_title}
                        </ContextLink>
                      ) : (
                        request.work_title
                      )}
                    </h2>
                    {byline && <p className="request-row-meta">{byline}</p>}
                  </div>
                </div>
              </td>
              <td>
                <span className="request-medium">
                  {target.slot === "audio" ? (
                    <Headphones size={14} aria-hidden />
                  ) : (
                    <BookOpen size={14} aria-hidden />
                  )}
                  {mediumLabel(target.slot)}
                </span>
              </td>
              <td className="request-added">{when}</td>
              <td>
                <div className="request-state-line">
                  {inFlight ? (
                    <button
                      type="button"
                      className="request-transfer"
                      title={["View request details", ...notes].join(". ")}
                      aria-label={`${transferLabel}${barValue != null ? " " + (stage ? target.processing_percent : percent) + "%" : ""}${remaining !== "—" ? ", " + remaining + " left" : ""}: ${request.work_title} ${mediumLabel(target.slot).toLowerCase()} request details`}
                      aria-expanded={isExpanded}
                      aria-controls={detailsId}
                      onClick={() =>
                        setExpanded(isExpanded ? null : target.slot)
                      }
                    >
                      {barValue != null && (
                        <progress
                          max={1}
                          value={barValue}
                          aria-label={`${request.work_title} ${mediumLabel(target.slot).toLowerCase()} ${stage || "download"} progress`}
                        />
                      )}
                      <span>
                        {stage
                          ? label
                          : transferring
                            ? `${stalled ? "Stalled" : "Downloading"} · ${percent}%`
                            : transferLabel}
                        {remaining !== "—" && ` · ETA ${remaining}`}
                      </span>
                    </button>
                  ) : attention ? (
                    <DownloadAttention
                      existingCopy={!!target.review_asset_id}
                      hideTrigger={state !== "Needs attention"}
                      trigger={
                        plan.primary && (!plan.choice || choice)
                          ? {
                              label: plan.primary.label,
                              name: plan.primary.name,
                              busy,
                            }
                          : undefined
                      }
                      choice={choice}
                      alternative={
                        plan.reviewable && request.can_open_book
                          ? search
                          : undefined
                      }
                      title={`${request.work_title} · ${mediumLabel(target.slot)}`}
                      reason={attention.reason}
                      next={attention.next}
                      key={target.attempt_id || target.slot}
                      active={guided === target.slot}
                      onOpen={openReview}
                      onClose={() => setGuided(null)}
                      review={
                        admin && target.review_asset_id ? (
                          <PreDownloadReview
                            key={target.review_asset_id}
                            request={request}
                            assetId={target.review_asset_id}
                            onDone={() => {
                              setGuided(null);
                              void refresh();
                            }}
                          />
                        ) : plan.reviewable ? (
                          <RequestReview target={target} onSettled={refresh} />
                        ) : choice ? (
                          search
                        ) : undefined
                      }
                    >
                      {(close) =>
                        target.can_repair && target.attempt_id ? (
                          <DownloadRepair attemptId={target.attempt_id} />
                        ) : attention.recheck && target.attempt_id ? (
                          <button
                            className="primary"
                            disabled={busy}
                            onClick={() => {
                              onTransfer(target.attempt_id!, false);
                              close();
                            }}
                          >
                            Check transfer again
                          </button>
                        ) : attention.settings && admin ? (
                          <ContextLink
                            className="control-action primary"
                            to={attention.settings}
                          >
                            {attention.label}
                          </ContextLink>
                        ) : null
                      }
                    </DownloadAttention>
                  ) : (
                    !request.can_decide &&
                    state && (
                      <span
                        className="muted"
                        title={plainSource(target.message || "") || undefined}
                      >
                        <span>{state}</span>
                        {state === "Pending" &&
                          !request.can_decide &&
                          request.approval_status === "approved" && (
                            <small style={{ display: "block" }}>
                              Waiting for an administrator
                            </small>
                          )}
                        {state === "Queued" && target.retry_at && (
                          <RetryCountdown
                            at={target.retry_at}
                            reason={target.retry_reason}
                          />
                        )}
                        {state === "Queued" &&
                          !target.retry_at &&
                          !target.attempt_id &&
                          automaticStatus(request, target) && (
                            <small style={{ display: "block" }}>
                              Waiting for a search slot
                            </small>
                          )}
                      </span>
                    )
                  )}
                  <div className="request-row-tools">
                    {index === 0 && request.can_decide ? (
                      <>
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={() =>
                            onDecide("approved", request.can_start_download)
                          }
                        >
                          <Check size={14} aria-hidden />
                          {request.can_start_download
                            ? "Approve and download"
                            : "Approve"}
                        </button>
                        <button
                          disabled={busy}
                          data-danger
                          onClick={() => onDecide("declined", false)}
                        >
                          <X size={14} aria-hidden />
                          Decline
                        </button>
                      </>
                    ) : index === 0 && request.can_start_download ? (
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => onDecide("approved", true)}
                      >
                        <Download size={14} aria-hidden />
                        Download
                      </button>
                    ) : (
                      state !== "Needs attention" &&
                      plan.primary &&
                      (!plan.choice || choice) && (
                        <div>
                          <ActionButton
                            action={plan.primary}
                            busy={busy}
                            primary
                          />
                        </div>
                      )
                    )}
                  </div>
                  {cancelReason && target.state !== "satisfied" && (
                    <button
                      type="button"
                      className="request-cancel"
                      aria-label="Cancel request"
                      title="Cancel request"
                      data-danger
                      disabled={busy}
                      onClick={() => setWithdrawReason(cancelReason)}
                    >
                      <X size={12} aria-hidden />
                    </button>
                  )}
                </div>
              </td>
            </tr>
            {isExpanded && (
              <tr
                hidden={index < 0}
                id={detailsId}
                className="request-detail-row"
              >
                <td colSpan={4}>
                  <div className="request-detail-content">
                    {plan.reviewable && (
                      <RequestReview target={target} onSettled={refresh} />
                    )}
                    {!plan.reviewable && (
                      <div className="request-detail-summary">
                        {notes.map((note) => (
                          <p className="request-target-note" key={note}>
                            {note}
                          </p>
                        ))}
                        {!!target.shared_books?.length && (
                          <p className="request-target-note">
                            Shared with {target.shared_books.join(", ")}
                          </p>
                        )}
                        {target.can_repair && target.attempt_id && (
                          <DownloadRepair attemptId={target.attempt_id} />
                        )}
                      </div>
                    )}
                    {!!more.length && (
                      <div className="actions" aria-label="Request actions">
                        {more.map((action) => (
                          <ActionButton
                            key={action.key}
                            action={action}
                            busy={busy}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </td>
              </tr>
            )}
          </Fragment>
        );
      })}
      {withdrawReason && (
        <tr>
          <td colSpan={4} className="request-dialog-cell">
            <BookDialog
              className="confirmation-dialog"
              title="Cancel request"
              close={() => setWithdrawReason(null)}
            >
              <p className="confirmation-title">{request.work_title}</p>
              <p className="muted">
                Stop requesting the{" "}
                {request.targets
                  .filter((target) => target.state !== "satisfied")
                  .map((target) => mediumLabel(target.slot).toLowerCase())
                  .join(" and ")}
                ? This won’t remove books from your library or stop downloads
                needed by other requests.
              </p>
              <div className="actions">
                <button onClick={() => setWithdrawReason(null)}>
                  Keep request
                </button>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => {
                    onWithdraw(withdrawReason);
                    setWithdrawReason(null);
                  }}
                >
                  Yes, cancel request
                </button>
              </div>
            </BookDialog>
          </td>
        </tr>
      )}
    </tbody>
  );
}

function transferTime(value?: number | null) {
  if (value == null || value >= 8640000) return "—";
  if (value < 60) return "< 1m";
  if (value < 3600) return `${Math.ceil(value / 60)}m`;
  return `${Math.floor(value / 3600)}h ${Math.ceil((value % 3600) / 60)}m`;
}
