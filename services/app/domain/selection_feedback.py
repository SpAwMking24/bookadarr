"""Readable summaries of bounded release selection, retaining candidate evidence."""

from collections import Counter

TRACK_ORDER = "Audio filenames do not establish one numbered track sequence"
TRACK_MESSAGE = "The file names don’t show whether all the tracks are there and in the right order."
NO_MATCH = "No suitable copy found yet."
OLD_MISSES = (
    "No release qualified for automatic download.",
    "No releases were found on this search page.",
    "No eligible release found within this page",
    NO_MATCH,
)


def no_match(operation):
    """A completed search with no safe choice, not a failed or pinned command."""
    payload = operation.payload
    command = payload.get("command") or {}
    return (
        operation.status == "held"
        and not command.get("result_id")
        and not command.get("chosen_by_user")
        and not payload.get("selection_id")
        and not payload.get("download_id")
        and (payload.get("no_match") or (operation.message or "").startswith(OLD_MISSES))
        and not any(
            marker in (operation.message or "").lower()
            for marker in ("download route", "access denied")
        )
        and not any(
            "download route" in reason.lower() or "access denied" in reason.lower()
            for item in payload.get("decisions", [])
            for reason in item.get("reasons", [])
        )
    )


def queued_message(message):
    reason = TRACK_MESSAGE if TRACK_ORDER in message or TRACK_MESSAGE in message else NO_MATCH
    return f"{reason} Bookadarr will keep looking automatically."


def rejection_reasons(payload):
    decisions = payload.get("decisions", [])
    inspected = [item for item in decisions if item.get("inspected")]
    counts = Counter(
        reason
        for item in inspected or decisions
        for reason in dict.fromkeys(item.get("reasons", []))
    )
    return [reason for reason, _ in counts.most_common(3)]


def no_release_message(payload):
    if not payload.get("decisions"):
        return NO_MATCH
    reasons = rejection_reasons(payload)
    if TRACK_ORDER in reasons:
        return TRACK_MESSAGE
    routes = [reason for reason in reasons if "download route" in reason.lower()]
    return "; ".join(routes) or NO_MATCH
