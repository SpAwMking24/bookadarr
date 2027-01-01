export const liveDownloadStates = new Set([
  "queued",
  "preflight",
  "submitting",
  "uncertain",
  "downloading",
  "held",
]);

type StatusRequest = {
  approval_status: string;
  reasons: { active: boolean }[];
};

type StatusTarget = {
  state: string;
  message?: string | null;
  attempt_message?: string | null;
  attempt_state?: string | null;
  client_state?: string | null;
  selection_status?: string | null;
  retry_at?: string | null;
  retry_reason?: string | null;
  next_action?: string | null;
  needs_review?: boolean;
  import_state?: string | null;
  processing_stage?: string | null;
  processing_percent?: number | null;
  progress?: number | null;
};

export function processingLabel(target: StatusTarget) {
  if (
    target.state === "satisfied" ||
    target.state === "awaiting-inventory" ||
    target.state === "paused" ||
    target.needs_review ||
    target.import_state === "held"
  )
    return null;
  if (target.processing_stage) return target.processing_stage;
  if (target.import_state === "inspecting") return "Inspecting";
  if (target.import_state === "queued") return "Import queued";
  if (target.import_state === "importing") return "Importing";
  if (target.attempt_state === "complete") return "Awaiting import";
  if (target.progress === 1 && target.attempt_state === "downloading")
    return "Finalising";
  return null;
}

/** A release is with the download client, or its files are being added to the library. */
export function downloading(target: StatusTarget) {
  return (
    (target.attempt_state === "held" && target.client_state === "stalledDL") ||
    ["queued", "preflight", "submitting", "downloading", "complete"].includes(
      target.attempt_state || "",
    ) ||
    (!target.attempt_state && target.next_action === "downloads")
  );
}

/** The server is still choosing a release by itself, so nobody needs to pick one. */
export function automaticStatus(request: StatusRequest, target: StatusTarget) {
  if (
    target.state !== "wanted" ||
    request.approval_status !== "approved" ||
    downloading(target)
  )
    return undefined;
  if (target.retry_at) return "Queued";
  if (["running", "searching"].includes(target.selection_status || ""))
    return "Searching";
  if (
    ["scheduled", "queued", "waiting"].includes(target.selection_status || "")
  )
    return "Queued";
  return undefined;
}

export function statusLabel(request: StatusRequest, target: StatusTarget) {
  if (!request.reasons.some((reason) => reason.active)) return "Withdrawn";
  if (
    request.approval_status === "declined" ||
    target.message === "Request declined"
  )
    return "Declined";
  if (
    request.approval_status === "pending" ||
    target.message === "Waiting for approval"
  )
    return "Pending";
  if (target.state === "satisfied") return "In library";
  if (
    target.state === "paused" &&
    target.selection_status === "waiting" &&
    !target.retry_at
  )
    return "Paused";
  if (target.retry_reason === "no_match" && !target.needs_review)
    return "Queued";
  // A rejected release is replaced automatically; only an exhausted search needs a person.
  if (
    !/^Tried \d+ other releases/.test(target.message || "") &&
    /Inspected release rejected|Release blocklisted|finding a replacement/i.test(
      `${target.attempt_message || ""}\n${target.message || ""}`.replace(
        /^\s+/,
        "",
      ),
    )
  )
    return "Queued. Searching for a release automatically.";
  if (target.needs_review || target.import_state === "held")
    return "Needs review";
  const stage = processingLabel(target);
  if (stage)
    return target.processing_percent == null
      ? stage
      : `${stage} ${target.processing_percent}%`;
  if (["uncertain", "held"].includes(target.attempt_state || ""))
    return "Queued. Searching for a release automatically.";
  if (["queued", "preflight"].includes(target.attempt_state || ""))
    return "Queued";
  if (target.attempt_state && liveDownloadStates.has(target.attempt_state))
    return "Downloading";
  if (target.state === "awaiting-inventory") return "Check inventory";
  if (target.state === "paused") return "Paused";
  if (
    target.next_action === "downloads" &&
    target.attempt_state !== "cancelled"
  )
    return "Queued";
  if (target.selection_status === "searching") return "Searching sources";
  if (target.selection_status === "waiting") return "Waiting for source";
  if (target.selection_status === "scheduled") return "Request queued";
  if (target.selection_status === "held") return "Source needs review";
  if (target.selection_status === "failed") return "Download not started";
  if (["queued", "running"].includes(target.selection_status || ""))
    return "Preparing download";
  if (target.state === "wanted") return "Wanted";
  if (target.state === "cancelled") return "Withdrawn";
  return target.state;
}
