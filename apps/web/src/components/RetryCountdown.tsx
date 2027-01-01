import { useEffect, useState } from "react";

const reasons: Record<string, string> = {
  rate_limit: "Rate limited",
  timeout: "Timed out",
  unavailable: "Source unavailable",
  queue: "Waiting for a search slot",
  no_match: "No suitable copy yet",
  expired: "Refreshing search results",
  partial: "Waiting for remaining sources",
};

export default function RetryCountdown({
  at,
  reason,
}: {
  at: string;
  reason?: string | null;
}) {
  const [now, setNow] = useState(Date.now);
  const deadline = Date.parse(at);
  const active = deadline > now;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, at]);
  if (!Number.isFinite(deadline)) return null;
  const left = Math.max(0, Math.ceil((deadline - now) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const clock =
    (left >= 3600 ? Math.floor(left / 3600) + ":" : "") +
    pad(Math.floor(left / 60) % 60) +
    ":" +
    pad(left % 60);
  return (
    <small
      style={{
        display: "block",
        fontVariantNumeric: "tabular-nums",
        lineHeight: 1.4,
      }}
    >
      {reason && reasons[reason] ? reasons[reason] + " · " : ""}
      <time dateTime={at} title={new Date(deadline).toLocaleString()}>
        {reason === "no_match" || reason === "expired"
          ? active
            ? `Next automatic search in ${clock}`
            : "Automatic search queued"
          : active
            ? `Retry in ${clock}`
            : "Retry due now"}
      </time>
    </small>
  );
}
