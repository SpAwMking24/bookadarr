import type { ReaderBook, ReadingProgress } from "./reader";
import { plainRequest } from "./readingApps";

export async function magazineInfo(
  id: string,
  key: string,
): Promise<ReaderBook & { pages: number }> {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid issue.");
  const info = await plainRequest<{
    title: string;
    publication: string;
    pages: number;
  }>(`/magazines/${id}/reader`);
  let progress: ReadingProgress | null = null;
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      saved?.page >= 1 &&
      saved.page <= info.pages &&
      Number.isInteger(saved.page)
    ) {
      progress = {
        cfi: "page-" + saved.page,
        chapter: "Page " + saved.page,
        fraction: (saved.page - 1) / Math.max(1, info.pages - 1),
        updated_at: "",
      };
    }
  } catch {
    /* Storage is optional. */
  }
  return {
    asset_id: id,
    work_id: null,
    title: info.publication + " · " + info.title,
    authors: [info.publication],
    format: "pdf",
    filename: info.title + ".pdf",
    cover_url: null,
    size: null,
    progress,
    pages: info.pages,
  };
}

// Use Foliate's fixed-layout book interface. Only the open page needs a full image.
export function magazineBook(id: string, pages: number) {
  const urls = new Map<number, string>();
  const sections = Array.from({ length: pages }, (_, i) => ({
    id: "page-" + (i + 1),
    size: 1,
    load: () => {
      const existing = urls.get(i);
      if (existing) return existing;
      const src = new URL(
        `/api/magazines/${encodeURIComponent(id)}/pages/${i + 1}`,
        window.location.origin,
      );
      const html = `<!doctype html><body style="margin:0"><img style="display:block" alt="Page ${i + 1}" src="${src.href}">`;
      const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      urls.set(i, url);
      return url;
    },
  }));
  return {
    sections,
    rendition: { layout: "pre-paginated", spread: "none" },
    toc: sections.map((s, i) => ({ href: s.id, label: "Page " + (i + 1) })),
    resolveHref: (href: string) => ({
      index: sections.findIndex((s) => s.id === href),
    }),
    splitTOCHref: (href: string) => [href, null],
    getTOCFragment: (doc: Document) => doc.documentElement,
    destroy: () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}
