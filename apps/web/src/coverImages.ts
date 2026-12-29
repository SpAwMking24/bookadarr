export function bookArt(
  title: string,
  author?: string | null,
  language?: string | null,
) {
  if (
    !title.trim() ||
    !author?.trim() ||
    title.length > 600 ||
    author.length > 300
  )
    return "";
  const params = new URLSearchParams({
    title: title.trim(),
    author: author.trim(),
  });
  if (language && language.length <= 20) params.set("language", language);
  return "/api/catalog/book-art?" + params;
}

/** Small, durable variants for cards; detail and export callers retain the original. */
export function coverImage(url: string, size: 320 | 640 | 1200 = 320) {
  return url.startsWith("https://")
    ? `/api/catalog/cover-image?size=${size}&url=${encodeURIComponent(url)}`
    : url;
}
export function coverImageSet(url: string) {
  return url.startsWith("https://")
    ? `${coverImage(url, 320)} 1x, ${coverImage(url, 640)} 2x`
    : undefined;
}
