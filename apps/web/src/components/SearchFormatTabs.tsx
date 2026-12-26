

type SearchFormat = "ebook" | "audiobook";

/** One search covers ebooks and audiobooks, so the saved format no longer changes the URL. */
export function searchUrl(q: string, _format?: SearchFormat) {
  return "/search?q=" + encodeURIComponent(q.trim());
}
