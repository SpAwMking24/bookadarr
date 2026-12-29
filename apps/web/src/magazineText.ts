/** Messages never name the service a download came from. */
export function plainSource(text: string) {
  return text
    .replace(/^(soulseek|slskd)\b/i, "The download source")
    .replace(/\b(soulseek|slskd)\b/gi, "the download source");
}

export function magazineText(text: string) {
  if (/search budget/i.test(text))
    return "Search paused temporarily. Bookadarr will retry automatically.";
  if (/prowlarr/i.test(text))
    return "Search unavailable. Check Settings → Download sources.";
  return /torrent|magnet|infohash/i.test(text)
    ? "Check your download settings and try again."
    : plainSource(text);
}
