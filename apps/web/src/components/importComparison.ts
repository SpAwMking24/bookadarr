export function occupiedFolder(message: string) {
  return /^Destination (?:exists and )?belongs to another item\.?$/i.test(
    message.trim(),
  );
}

// Never present a partial sum as the running time for an entire recording.
export function runningTime(durations: unknown[]) {
  if (!durations.length) return null;
  let total = 0;
  for (const seconds of durations) {
    if (
      typeof seconds !== "number" ||
      !Number.isFinite(seconds) ||
      seconds <= 0
    )
      return null;
    total += seconds;
  }
  const seconds = Math.round(total);
  return [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}
