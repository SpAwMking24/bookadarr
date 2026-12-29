export function magazineText(text: string) {
  if (/search budget/i.test(text))
    return "Search paused temporarily. Bookadarr will retry automatically.";
  if (/prowlarr/i.test(text))
    return "Search unavailable. Check Settings → Download sources.";
  return /torrent|magnet|infohash/i.test(text)
    ? "Check your download settings and try again."
    : text;
}
