import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  List,
  Maximize2,
  Minimize2,
  Type,
  X,
} from "lucide-react";
import { Link, useLocation, useParams } from "react-router-dom";
import type {
  FoliateRelocateDetail,
  FoliateTocItem,
  FoliateViewElement,
} from "foliate-js/view.js";
import {
  fetchReaderBook,
  fetchReaderFile,
  saveReadingProgress,
} from "../api/reader";
import { Loading } from "../components";
import {
  magazineBook,
  magazineInfo,
  magazinePage,
} from "../api/magazineReader";
import { swipePages } from "../api/magazineSwipe";
import type { ReaderBook } from "../api/reader";
import "../reader.css";

import {
  isTheme,
  palettes as THEME_PALETTE,
  paletteStyle,
  ThemePicker,
  type Theme as ReaderTheme,
} from "../themes";
import { readTheme } from "../displayPreferences";
type ReaderFont = "publisher" | "serif" | "sans";
type ReaderFlow = "paginated" | "scrolled";

interface ReaderPrefs {
  theme: ReaderTheme;
  fontSize: number;
  font: ReaderFont;
  flow: ReaderFlow;
  curl: boolean;
}

const PREFS_KEY = "bookadarr:ebook-reader-prefs:v1";

const FONT_STACK: Record<ReaderFont, string | null> = {
  publisher: null,
  serif: 'Georgia, "Iowan Old Style", "Palatino Linotype", serif',
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
};

function loadPrefs(): ReaderPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReaderPrefs>;
      return {
        theme: isTheme(parsed.theme) ? parsed.theme : readTheme(),
        fontSize:
          typeof parsed.fontSize === "number" &&
          parsed.fontSize >= 80 &&
          parsed.fontSize <= 180
            ? parsed.fontSize
            : 105,
        font:
          parsed.font === "serif" ||
          parsed.font === "sans" ||
          parsed.font === "publisher"
            ? parsed.font
            : "publisher",
        flow:
          parsed.flow === "scrolled" || parsed.flow === "paginated"
            ? parsed.flow
            : "paginated",
        curl: parsed.curl === true,
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    theme: readTheme(),
    fontSize: 105,
    font: "publisher",
    flow: "paginated",
    curl: false,
  };
}

function buildBookCss(prefs: ReaderPrefs): string {
  const palette = THEME_PALETTE[prefs.theme];
  const fontFamily = FONT_STACK[prefs.font];
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
      color-scheme: ${palette.scheme};
      background: ${palette.bg} !important;
      color: ${palette.fg} !important;
      font-size: ${prefs.fontSize}% !important;
      ${fontFamily ? `font-family: ${fontFamily} !important;` : ""}
    }
    body {
      background: ${palette.bg} !important;
      color: ${palette.fg} !important;
      line-height: 1.65;
      ${fontFamily ? `font-family: ${fontFamily} !important;` : ""}
    }
    a, a:link, a:visited {
      color: ${palette.link} !important;
    }
    p, li, blockquote, dd, dt {
      color: inherit;
    }
    ${
      prefs.theme === "kindle"
        ? `
      h1, h2, h3, h4, h5, h6 {
        font-family: ${FONT_STACK.serif} !important;
        color: ${palette.fg} !important;
      }
      a { text-decoration: underline; }
    `
        : ""
    }
  `;
}

function flattenToc(
  items: FoliateTocItem[] | undefined,
  depth = 0,
): Array<{ label: string; href: string; depth: number }> {
  if (!items?.length) return [];
  const out: Array<{ label: string; href: string; depth: number }> = [];
  for (const item of items) {
    out.push({
      label: item.label?.trim() || "Untitled section",
      href: item.href,
      depth,
    });
    if (item.subitems?.length) {
      out.push(...flattenToc(item.subitems, depth + 1));
    }
  }
  return out;
}

interface CurlBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface CurlPreview {
  html: string;
  /** Set when the revealed page is a different document (magazines). */
  nextHtml?: string;
  /** Visible page window inside the reader stage. */
  win: { left: number; width: number };
  /** The page being turned, in stage coordinates. */
  here: CurlBox;
  /** The page revealed underneath, or null at a chapter boundary. */
  next: CurlBox | null;
}

function CurlPage({
  html,
  win,
  box,
}: {
  html: string;
  win: { left: number; width: number };
  box: CurlBox;
}) {
  return (
    <div
      className="ebook-reader-curl-window"
      style={{ left: win.left, width: win.width }}
    >
      <iframe
        title="Page preview"
        tabIndex={-1}
        sandbox="allow-same-origin"
        srcDoc={html}
        style={{
          left: box.left - win.left,
          top: box.top,
          width: box.width,
          height: box.height,
        }}
      />
    </div>
  );
}

interface CurlState {
  dir: 1 | -1;
  p: number;
  fading: boolean;
}

/**
 * Optional paper page turn. A drag that starts in the outer edge of the page
 * peels a flap towards the reader; releasing past a third of the width (or with
 * a quick flick) completes the turn. The page underneath is not previewed.
 */
function PageCurlEdges({
  active,
  palette,
  next,
  prev,
  getPreview,
}: {
  active: boolean;
  palette: { bg: string; fg: string };
  next: () => void;
  prev: () => void;
  getPreview: (dir: 1 | -1, origin: DOMRect) => CurlPreview | null;
}) {
  const [curl, setCurl] = useState<CurlState | null>(null);
  const [preview, setPreview] = useState<CurlPreview | null>(null);
  const drag = useRef<{
    dir: 1 | -1;
    startX: number;
    width: number;
    lastX: number;
    lastT: number;
    speed: number;
    moved: boolean;
  } | null>(null);
  const frame = useRef(0);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  if (!active) return null;

  const tween = (dir: 1 | -1, from: number, to: number, done: () => void) => {
    cancelAnimationFrame(frame.current);
    const started = performance.now();
    const duration = 100 + 220 * Math.abs(to - from);
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setCurl({ dir, p: from + (to - from) * eased, fading: false });
      if (t < 1) frame.current = requestAnimationFrame(step);
      else done();
    };
    frame.current = requestAnimationFrame(step);
  };

  const finish = (dir: 1 | -1, p: number, commit: boolean) => {
    const end = () => {
      setCurl(null);
      setPreview(null);
    };
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (!commit) {
      if (reduced) return end();
      return tween(dir, p, 0, end);
    }
    const turn = () => (dir === 1 ? next() : prev());
    if (reduced) {
      turn();
      return end();
    }
    tween(dir, p, 1, () => {
      turn();
      setCurl({ dir, p: 1, fading: true });
      window.setTimeout(end, 240);
    });
  };

  const down = (dir: 1 | -1) => (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    const box = event.currentTarget.parentElement!.getBoundingClientRect();
    cancelAnimationFrame(frame.current);
    event.currentTarget.setPointerCapture(event.pointerId);
    setPreview(getPreview(dir, box));
    drag.current = {
      dir,
      startX: event.clientX,
      width: box.width,
      lastX: event.clientX,
      lastT: performance.now(),
      speed: 0,
      moved: false,
    };
  };

  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const travelled = (d.startX - event.clientX) * d.dir;
    if (!d.moved && Math.abs(travelled) < 8) return;
    d.moved = true;
    const now = performance.now();
    const dt = Math.max(1, now - d.lastT);
    d.speed = (((d.lastX - event.clientX) * d.dir) / dt) * 0.6 + d.speed * 0.4;
    d.lastX = event.clientX;
    d.lastT = now;
    const p = Math.min(1, Math.max(0, travelled / (d.width * 0.85)));
    setCurl({ dir: d.dir, p, fading: false });
  };

  const up = (event: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      // A tap on the edge still turns the page.
      setPreview(null);
      return d.dir === 1 ? next() : prev();
    }
    const p = Math.min(
      1,
      Math.max(0, ((d.startX - event.clientX) * d.dir) / (d.width * 0.85)),
    );
    finish(d.dir, p, p > 0.3 || d.speed > 0.6);
  };

  const cancel = () => {
    const d = drag.current;
    drag.current = null;
    if (d && curl) finish(d.dir, curl.p, false);
  };

  const handlers = {
    onPointerMove: move,
    onPointerUp: up,
    onPointerCancel: cancel,
  };
  const width = 100;
  const p = curl?.p ?? 0;
  const flap = p * (width / 2);
  const fold = width - flap;
  const finger = width - p * width;
  // Real (unmirrored) positions of the fold and finger, in percent.
  const foldReal = curl?.dir === -1 ? 100 - fold : fold;
  const fingerReal = curl?.dir === -1 ? 100 - finger : finger;

  return (
    <>
      <div
        className="ebook-reader-curl-edge next"
        aria-hidden="true"
        onPointerDown={down(1)}
        {...handlers}
      />
      <div
        className="ebook-reader-curl-edge prev"
        aria-hidden="true"
        onPointerDown={down(-1)}
        {...handlers}
      />
      {curl && preview && preview.next && (
        <div
          className="ebook-reader-curl-preview"
          aria-hidden="true"
          data-fading={curl.fading}
          style={{
            background: palette.bg,
            clipPath:
              curl.dir === 1
                ? `inset(0 0 0 ${fold}%)`
                : `inset(0 ${fold}% 0 0)`,
          }}
        >
          <CurlPage
            html={preview.nextHtml ?? preview.html}
            win={preview.win}
            box={preview.next}
          />
        </div>
      )}
      {curl && preview && (
        <div
          className="ebook-reader-curl-ghost"
          aria-hidden="true"
          data-fading={curl.fading}
          style={{
            clipPath: `inset(0 ${100 - Math.max(foldReal, fingerReal)}% 0 ${Math.min(foldReal, fingerReal)}%)`,
          }}
        >
          <div
            style={{
              transformOrigin: `${foldReal}% 50%`,
              transform: "scaleX(-1)",
            }}
          >
            <CurlPage
              html={preview.html}
              win={preview.win}
              box={preview.here}
            />
          </div>
        </div>
      )}
      {curl && (
        <div
          className="ebook-reader-curl"
          aria-hidden="true"
          data-fading={curl.fading}
          style={{ transform: `scaleX(${curl.dir})` }}
        >
          <div
            className="ebook-reader-curl-under"
            style={{
              left: `${fold}%`,
              background: preview ? "transparent" : palette.bg,
            }}
          />
          <div
            className="ebook-reader-curl-flap"
            style={{
              left: `${finger}%`,
              width: `${flap}%`,
              background: `linear-gradient(to right, color-mix(in srgb, ${palette.bg} 80%, #000) 0%, ${palette.bg} 55%, color-mix(in srgb, ${palette.bg} 88%, #fff) 100%)`,
            }}
          />
        </div>
      )}
    </>
  );
}

export default function EbookReader({
  magazineUser,
}: {
  magazineUser?: string;
}) {
  const { assetId = "" } = useParams();
  const magazine = magazineUser !== undefined;
  const positionKey = magazine
    ? "magazine-page:" + magazineUser + ":" + assetId
    : "";
  const [zoom, setZoom] = useState("fit-page");
  const cache = useQueryClient();
  const [prefs, setPrefs] = useState<ReaderPrefs>(loadPrefs);
  const [tocOpen, setTocOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [bookReady, setBookReady] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [toc, setToc] = useState<
    Array<{ label: string; href: string; depth: number }>
  >([]);
  const [fraction, setFraction] = useState(0);
  const [chapter, setChapter] = useState<string | null>(null);
  const [activeHref, setActiveHref] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateViewElement | null>(null);
  const latestPosRef = useRef<{
    cfi: string | null;
    fraction: number;
    chapter: string | null;
  } | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const pageRef = useRef(1);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const book = useQuery<ReaderBook & { pages?: number }>({
    queryKey: magazine
      ? ["magazine-reader", positionKey]
      : ["reader-book", assetId],
    enabled: !!assetId,
    queryFn: ({ signal }) =>
      magazine
        ? magazineInfo(assetId, positionKey)
        : fetchReaderBook(assetId, signal),
    staleTime: magazine ? Infinity : 60_000,
    gcTime: magazine ? 0 : undefined,
    retry: magazine ? false : undefined,
  });

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore
    }
  }, [prefs]);

  const applyAppearance = useCallback(
    (view: FoliateViewElement | null, nextPrefs: ReaderPrefs) => {
      if (!view?.renderer) return;
      view.renderer.setAttribute("flow", nextPrefs.flow);
      view.renderer.setAttribute("max-inline-size", "720px");
      view.renderer.setAttribute("gap", "5%");
      view.renderer.setStyles?.(buildBookCss(nextPrefs));
    },
    [],
  );

  useEffect(() => {
    if (bookReady) applyAppearance(viewRef.current, prefs);
  }, [bookReady, prefs, applyAppearance]);

  useEffect(() => {
    if (magazine && bookReady)
      viewRef.current?.renderer.setAttribute("zoom", zoom);
  }, [bookReady, magazine, zoom]);

  const flushProgress = useCallback(
    (keepalive = false) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const latest = latestPosRef.current;
      if (!latest || !assetId) return;
      void saveReadingProgress(assetId, latest, keepalive).then(() => {
        if (!keepalive) {
          void cache.invalidateQueries({ queryKey: ["continue-reading"] });
        }
      });
    },
    [assetId, cache],
  );

  useEffect(() => {
    const onHide = () => flushProgress(true);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      flushProgress(true);
    };
  }, [flushProgress]);

  useEffect(() => {
    if (!book.data || !mountRef.current) return;
    let cancelled = false;
    const controller = new AbortController();
    const mount = mountRef.current;
    const pages = book.data.pages;
    const fixed = pages ? magazineBook(assetId, pages) : null;

    setBookReady(false);
    setRenderError(null);
    setToc([]);
    if (book.data.progress) {
      setFraction(book.data.progress.fraction);
      setChapter(book.data.progress.chapter);
    }

    async function load() {
      try {
        await import("foliate-js/view.js");
        const file =
          fixed ??
          (await fetchReaderFile(
            book.data!.asset_id,
            book.data!.filename,
            controller.signal,
          ));
        if (cancelled) return;

        mount.innerHTML = "";
        const view = document.createElement(
          "foliate-view",
        ) as FoliateViewElement;
        mount.appendChild(view);
        viewRef.current = view;

        // The fixed-page renderer has no swipe of its own.
        const turn = (dir: 1 | -1) => {
          const page = pageRef.current + dir;
          if (!pages || page < 1 || page > pages) return null;
          return dir === 1 ? view.next() : view.prev();
        };
        if (pages) swipePages(view, view, turn);

        const onRelocate = (event: Event) => {
          const detail = (event as CustomEvent<FoliateRelocateDetail>).detail;
          if (!detail || fixed) return;
          const nextFraction = Number.isFinite(detail.fraction)
            ? Math.min(1, Math.max(0, detail.fraction))
            : 0;
          const nextChapter = detail.tocItem?.label?.trim() || null;
          setFraction(nextFraction);
          setChapter(nextChapter);
          setActiveHref(detail.tocItem?.href || null);
          latestPosRef.current = {
            cfi: detail.cfi || null,
            fraction: nextFraction,
            chapter: nextChapter,
          };
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current);
          }
          saveTimerRef.current = window.setTimeout(() => {
            saveTimerRef.current = null;
            flushProgress(false);
          }, 1500);
        };

        const onLoad = (event: Event) => {
          const detail = (
            event as CustomEvent<{ doc?: Document; index: number }>
          ).detail;
          const doc = detail?.doc;
          if (!doc || cancelled) return;
          if (pages) {
            if (!doc.images[0]?.naturalWidth) {
              setRenderError(
                "Could not load this page. Try again or download the PDF.",
              );
              return;
            }
            setRenderError(null);
            pageRef.current = detail.index + 1;
            swipePages(doc.documentElement, view, turn);
            // Have the neighbouring pages ready for the page turn.
            for (const near of [detail.index, detail.index + 2]) {
              if (near >= 1 && near <= pages)
                new Image().src = magazinePage(assetId, near);
            }
            setChapter("Page " + (detail.index + 1) + " of " + pages);
            setActiveHref("page-" + (detail.index + 1));
            setFraction(pages === 1 ? 1 : detail.index / (pages - 1));
            try {
              localStorage.setItem(
                positionKey,
                JSON.stringify({ page: detail.index + 1 }),
              );
            } catch {
              /* Storage is optional. */
            }
          }
          doc.addEventListener("keydown", (keyEvent) => {
            if (keyEvent.key === "ArrowRight" || keyEvent.key === "PageDown") {
              keyEvent.preventDefault();
              void view.next();
            } else if (
              keyEvent.key === "ArrowLeft" ||
              keyEvent.key === "PageUp"
            ) {
              keyEvent.preventDefault();
              void view.prev();
            } else if (keyEvent.key === "Escape") {
              setTocOpen(false);
              setPrefsOpen(false);
            }
          });
        };

        view.addEventListener("relocate", onRelocate);
        view.addEventListener("load", onLoad);

        await view.open(file);
        if (cancelled) {
          view.close();
          return;
        }
        applyAppearance(view, prefsRef.current);
        setToc(flattenToc(view.book?.toc));

        const savedCfi = book.data?.progress?.cfi || undefined;
        await view.init({
          lastLocation: savedCfi,
          showTextStart: !savedCfi,
        });
        if (!cancelled) setBookReady(true);
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        setRenderError(
          err instanceof Error ? err.message : "Could not open this ebook.",
        );
      }
    }

    void load();
    return () => {
      cancelled = true;
      controller.abort();
      if (viewRef.current) {
        try {
          viewRef.current.close();
        } catch {
          // ignore
        }
        viewRef.current = null;
      }
      mount.innerHTML = "";
      fixed?.destroy();
    };
  }, [book.data, applyAppearance, flushProgress, assetId, positionKey]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        void viewRef.current?.next();
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        void viewRef.current?.prev();
      } else if (event.key === "Escape") {
        setTocOpen(false);
        setPrefsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await containerRef.current.requestFullscreen();
    }
  };

  const fromLibrary = useLocation().state?.fromLibrary;
  const backHref = magazine
    ? fromLibrary
      ? "/library?view=magazines"
      : "/discover?view=magazines"
    : book.data?.work_id
      ? `/books/${book.data.work_id}`
      : "/library";
  const pct = Math.round(fraction * 100);

  return (
    <div
      ref={containerRef}
      className="ebook-reader"
      data-theme={prefs.theme}
      style={paletteStyle(prefs.theme)}
      role="application"
      aria-label={magazine ? "Magazine reader" : "Ebook reader"}
    >
      <header className="ebook-reader-topbar">
        <div className="ebook-reader-brand">
          <Link
            to={backHref}
            state={
              magazine ? { publication: book.data?.authors[0] } : undefined
            }
            className="ebook-reader-icon-btn"
            aria-label={magazine ? "Back to magazines" : "Back to book"}
          >
            <ArrowLeft size={18} aria-hidden="true" />
            <span>Back</span>
          </Link>
          <div className="ebook-reader-titles">
            <strong>
              {book.data?.title ||
                (magazine ? "Loading issue…" : "Loading book…")}
            </strong>
            <span>
              {chapter ||
                (book.data?.authors.length
                  ? book.data.authors.join(", ")
                  : book.data?.format.toUpperCase() || "")}
            </span>
          </div>
        </div>
        <div className="ebook-reader-controls">
          <button
            type="button"
            className="ebook-reader-icon-btn"
            aria-label="Table of contents"
            aria-expanded={tocOpen}
            onClick={() => {
              setTocOpen((open) => !open);
              setPrefsOpen(false);
            }}
          >
            <List size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ebook-reader-icon-btn"
            aria-label="Appearance settings"
            aria-expanded={prefsOpen}
            onClick={() => {
              setPrefsOpen((open) => !open);
              setTocOpen(false);
            }}
          >
            <Type size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ebook-reader-icon-btn"
            aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? (
              <Minimize2 size={18} aria-hidden="true" />
            ) : (
              <Maximize2 size={18} aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <main className="ebook-reader-stage">
        {(magazine || prefs.flow === "paginated") && bookReady && (
          <button
            type="button"
            className="ebook-reader-nav-edge prev"
            aria-label="Previous page"
            onClick={() => void viewRef.current?.prev()}
          >
            <ChevronLeft size={26} aria-hidden="true" />
          </button>
        )}

        <div ref={mountRef} className="ebook-reader-canvas" />

        {(magazine || prefs.flow === "paginated") && bookReady && (
          <button
            type="button"
            className="ebook-reader-nav-edge next"
            aria-label="Next page"
            onClick={() => void viewRef.current?.next()}
          >
            <ChevronRight size={26} aria-hidden="true" />
          </button>
        )}

        <PageCurlEdges
          active={
            prefs.curl && (magazine || prefs.flow === "paginated") && bookReady
          }
          palette={THEME_PALETTE[prefs.theme]}
          next={() => void viewRef.current?.next()}
          prev={() => void viewRef.current?.prev()}
          getPreview={(dir, origin) => {
            // Copy the current chapter and shift it one page, so the turn
            // reveals the real next page. At a chapter end there is no copy.
            const renderer = viewRef.current?.renderer;
            const pages = book.data?.pages;
            if (pages) {
              const frame =
                renderer?.getContents?.()[0]?.doc?.defaultView?.frameElement;
              if (!frame) return null;
              const box = frame.getBoundingClientRect();
              const here = {
                left: box.left - origin.left,
                top: box.top - origin.top,
                width: box.width,
                height: box.height,
              };
              const near = pageRef.current + dir;
              const sheet = (page: number) =>
                `<!doctype html><body style="margin:0"><img alt="" src="${magazinePage(assetId, page)}" style="display:block;width:100%;height:100%;object-fit:contain">`;
              return {
                html: sheet(pageRef.current),
                nextHtml: near >= 1 && near <= pages ? sheet(near) : undefined,
                win: { left: 0, width: origin.width },
                here,
                next: near >= 1 && near <= pages ? here : null,
              };
            }
            const doc = renderer?.getContents?.()[0]?.doc;
            const frame = doc?.defaultView?.frameElement;
            const { size, start, viewSize } = renderer ?? {};
            if (!doc || !frame || !size || start === undefined || !viewSize)
              return null;
            const box = frame.getBoundingClientRect();
            const here = {
              left: box.left - origin.left,
              top: box.top - origin.top,
              width: box.width,
              height: box.height,
            };
            const more = dir === 1 ? viewSize - (start + size) > 2 : start > 0;
            return {
              html: `<!doctype html>${doc.documentElement.outerHTML}`,
              // The page is centred in the stage and clips its neighbours.
              win: { left: (origin.width - size) / 2, width: size },
              here,
              next: more ? { ...here, left: here.left - dir * size } : null,
            };
          }}
        />

        {(book.isPending || (!bookReady && !renderError && !book.error)) && (
          <div className="ebook-reader-state" role="status">
            <Loading />
            <p>{magazine ? "Opening issue…" : "Opening ebook…"}</p>
          </div>
        )}

        {(book.error || renderError) && (
          <div className="ebook-reader-state" role="alert">
            <p>
              {renderError ||
                (book.error instanceof Error
                  ? book.error.message
                  : "Could not load this ebook.")}
            </p>
            <Link to={backHref} className="button-link">
              {magazine ? "Return to magazines" : "Return to library"}
            </Link>
          </div>
        )}

        {(tocOpen || prefsOpen) && (
          <div
            className="ebook-reader-backdrop"
            onClick={() => {
              setTocOpen(false);
              setPrefsOpen(false);
            }}
          />
        )}

        {tocOpen && (
          <aside className="ebook-reader-drawer" aria-label="Table of contents">
            <div className="ebook-reader-drawer-head">
              <h2>Contents</h2>
              <button
                type="button"
                className="ebook-reader-icon-btn"
                aria-label="Close contents"
                onClick={() => setTocOpen(false)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            {toc.length ? (
              <ul className="ebook-reader-toc">
                {toc.map((item, idx) => (
                  <li key={`${item.href}-${idx}`}>
                    <button
                      type="button"
                      data-active={activeHref === item.href}
                      style={{ paddingLeft: `${1 + item.depth * 0.9}rem` }}
                      onClick={() => {
                        void viewRef.current?.goTo(item.href);
                        setTocOpen(false);
                      }}
                    >
                      {item.label}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ebook-reader-state">No table of contents found.</p>
            )}
          </aside>
        )}

        {prefsOpen && (
          <section
            className="ebook-reader-popover"
            aria-label="Reading appearance"
          >
            <div className="ebook-reader-setting">
              <span className="ebook-reader-setting-label">Theme</span>
              <ThemePicker
                value={prefs.theme}
                onChange={(theme) => setPrefs((p) => ({ ...p, theme }))}
              />
            </div>

            {magazine ? (
              <div className="ebook-reader-setting">
                <span className="ebook-reader-setting-label">Page size</span>
                <div className="ebook-reader-segmented">
                  {["fit-page", "fit-width"].map((z) => (
                    <button
                      key={z}
                      type="button"
                      aria-pressed={zoom === z}
                      onClick={() => setZoom(z)}
                    >
                      {z === "fit-page" ? "Fit page" : "Fit width"}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div className="ebook-reader-setting">
                  <span className="ebook-reader-setting-label">Text size</span>
                  <div className="ebook-reader-size-row">
                    <button
                      type="button"
                      aria-label="Decrease text size"
                      disabled={prefs.fontSize <= 80}
                      onClick={() =>
                        setPrefs((p) => ({
                          ...p,
                          fontSize: Math.max(80, p.fontSize - 10),
                        }))
                      }
                    >
                      A−
                    </button>
                    <span>{prefs.fontSize}%</span>
                    <button
                      type="button"
                      aria-label="Increase text size"
                      disabled={prefs.fontSize >= 180}
                      onClick={() =>
                        setPrefs((p) => ({
                          ...p,
                          fontSize: Math.min(180, p.fontSize + 10),
                        }))
                      }
                    >
                      A+
                    </button>
                  </div>
                </div>

                <div className="ebook-reader-setting">
                  <span className="ebook-reader-setting-label">Font</span>
                  <div className="ebook-reader-segmented">
                    {(
                      [
                        ["publisher", "Book"],
                        ["serif", "Serif"],
                        ["sans", "Sans"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={prefs.font === value}
                        onClick={() => setPrefs((p) => ({ ...p, font: value }))}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ebook-reader-setting">
                  <span className="ebook-reader-setting-label">Layout</span>
                  <div className="ebook-reader-segmented">
                    {(
                      [
                        ["paginated", "Pages"],
                        ["scrolled", "Scroll"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={prefs.flow === value}
                        onClick={() => setPrefs((p) => ({ ...p, flow: value }))}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            <div className="ebook-reader-setting">
              <span className="ebook-reader-setting-label">Page turn</span>
              <div className="ebook-reader-segmented">
                {(
                  [
                    [false, "Slide"],
                    [true, "Paper curl"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={prefs.curl === value}
                    disabled={!magazine && prefs.flow !== "paginated"}
                    onClick={() => setPrefs((p) => ({ ...p, curl: value }))}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </section>
        )}
      </main>

      <footer className="ebook-reader-bottombar">
        <button
          type="button"
          className="ebook-reader-icon-btn"
          aria-label="Previous"
          disabled={!bookReady}
          onClick={() => void viewRef.current?.prev()}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <div className="ebook-reader-scrubber">
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(fraction * 1000)}
            disabled={!bookReady}
            aria-label="Reading progress"
            onChange={(event) => {
              const next = Number(event.target.value) / 1000;
              setFraction(next);
              if (book.data?.pages)
                void viewRef.current?.goTo(
                  Math.round(next * (book.data.pages - 1)),
                );
              else void viewRef.current?.goToFraction(next);
            }}
          />
          <span className="ebook-reader-pct">{pct}%</span>
        </div>
        <button
          type="button"
          className="ebook-reader-icon-btn"
          aria-label="Next"
          disabled={!bookReady}
          onClick={() => void viewRef.current?.next()}
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </footer>
    </div>
  );
}
