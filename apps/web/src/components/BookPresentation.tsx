import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { Link } from "react-router-dom";
import { Heart, Pencil } from "lucide-react";
import type { Work } from "../api/client";
import type { components } from "../api/schema";
import BookCover from "./BookCover";
import { bookDescription } from "../bookDescription";
import BookPreview, { AudioSample, SampleBook } from "./BookPreview";

type ReaderDetails = components["schemas"]["ReaderDetails"];

/** Shrinks the text of a single-line element until it fits its width. */
function useFitLine<T extends HTMLElement>(deps: unknown[], min = 10) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.fontSize = "";
      let size = parseFloat(getComputedStyle(el).fontSize);
      let guard = 60;
      while (el.scrollWidth > el.clientWidth + 1 && size > min && guard-- > 0) {
        size -= 0.5;
        el.style.fontSize = `${size}px`;
      }
    };
    fit();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    if (observer && el.parentElement) observer.observe(el.parentElement);
    window.addEventListener("resize", fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

function ClampedSynopsis({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [text, open]);
  return (
    <div className="nn-synopsis-wrap" data-open={open ? "true" : undefined}>
      <p ref={ref} className="nn-book-synopsis">
        {text}
      </p>
      {(clipped || open) && (
        <button
          type="button"
          className="nn-synopsis-more"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Less" : "… more"}
        </button>
      )}
    </div>
  );
}

export function releaseIsAhead(
  releaseDate?: string | null,
  year?: number | null,
) {
  const today = new Date().toISOString().slice(0, 10);
  const dated =
    releaseDate && releaseDate.length >= 10 ? releaseDate.slice(0, 10) : null;
  if (dated) return dated > today;
  return typeof year === "number" && year > Number(today.slice(0, 4));
}

export function BookHero({
  title,
  providerBook,
  authors,
  work,
  cover,
  series,
  details,
  description,
  onAddToList,
  favourite = false,
  onEditMetadata,
  editingMetadata = false,
  headingRef,
  authorFollow,
  isbns,
  children,
}: {
  providerBook?: { provider: string; external_id: string };
  title: string;
  authors: string[];
  work?: Work | null;
  cover?: string | null;
  caption?: string;
  eyebrow?: string;
  series?: ReactNode;
  details?: ReaderDetails;
  description?: string | null;
  onAddToList?: () => void;
  favourite?: boolean;
  onEditMetadata?: () => void;
  editingMetadata?: boolean;
  year?: number | null;
  language?: string | null;
  editions?: number;
  editionsMore?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  /** Follow control shown beside the author name. */
  authorFollow?: ReactNode;
  /** ISBNs used to look up a Google Books sample. */
  isbns?: string[];
  children: ReactNode;
}) {
  const longTitle = title.length > 90;
  const colon = title.indexOf(": ");
  const splitTitle = longTitle && colon > 5 && colon < 90;
  const headline = splitTitle ? title.slice(0, colon) : title;
  const subtitle = splitTitle ? title.slice(colon + 2) : null;
  const blurb = bookDescription(description || work?.description);
  const coverWrap = useRef<HTMLDivElement>(null);
  const fitTitle = useFitLine<HTMLHeadingElement>([headline], 9);
  const fitSeries = useFitLine<HTMLDivElement>([series], 8);
  const fitAuthor = useFitLine<HTMLDivElement>([authors.join("|")], 8);
  const [backdrop, setBackdrop] = useState<string>();
  const [samplesShown, setSamplesShown] = useState(false);
  const isbnKey = (isbns || []).join(",");
  const sample = useMemo(
    () => ({
      title,
      author: authors[0],
      isbns: isbnKey ? isbnKey.split(",") : [],
      claim: setSamplesShown,
    }),
    [title, authors[0], isbnKey],
  );
  useEffect(() => {
    const node = coverWrap.current;
    if (!node) return;
    const sync = () => {
      const img = node.querySelector("img");
      const src = img?.complete && img.naturalWidth ? img.currentSrc : "";
      setBackdrop(src || undefined);
    };
    sync();
    node.addEventListener("load", sync, true);
    return () => node.removeEventListener("load", sync, true);
  }, [title, cover, work?.id]);
  return (
    <>
      {backdrop && (
        <div
          className="book-backdrop"
          aria-hidden="true"
          style={{ backgroundImage: `url("${backdrop.replace(/"/g, "%22")}")` }}
        />
      )}
      <header className="reader-hero book-detail-hero nn-book-card">
        <span className="nn-hero-glow" aria-hidden="true">
          {backdrop && (
            <i
              style={{
                backgroundImage: `url("${backdrop.replace(/"/g, "%22")}")`,
              }}
            />
          )}
        </span>
        <div className="reader-cover-wrap" ref={coverWrap}>
          <BookCover
            detail
            actions={false}
            title={title}
            author={authors?.[0]}
            providerBook={providerBook}
            cover={cover}
            work={work}
            rating={details?.rating}
          />
        </div>
        <div className="reader-hero-copy">
          {series && (
            <div className="nn-fit-line nn-fit-series" ref={fitSeries}>
              {series}
            </div>
          )}
          <div className="nn-book-title-row">
            <h1
              ref={(node) => {
                (fitTitle as { current: HTMLHeadingElement | null }).current =
                  node;
                if (typeof headingRef === "function") headingRef(node);
                else if (headingRef)
                  (
                    headingRef as { current: HTMLHeadingElement | null }
                  ).current = node;
              }}
              tabIndex={-1}
              className={
                longTitle && !splitTitle ? "reader-title-long" : undefined
              }
              title={title}
              aria-label={title}
            >
              {headline}
            </h1>
            {onAddToList && (
              <button
                type="button"
                className={`nn-book-heart${favourite ? " is-active" : ""}`}
                onClick={onAddToList}
                aria-pressed={favourite}
                aria-label={
                  favourite ? "Remove from favourites" : "Add to favourites"
                }
                title={
                  favourite ? "Remove from favourites" : "Add to favourites"
                }
              >
                <Heart size={18} aria-hidden="true" />
              </button>
            )}
            {onEditMetadata && (
              <button
                type="button"
                className={`nn-book-icon-btn${editingMetadata ? " is-active" : ""}`}
                onClick={onEditMetadata}
                aria-pressed={editingMetadata}
                aria-label={
                  editingMetadata ? "Close metadata editor" : "Edit metadata"
                }
                title={
                  editingMetadata ? "Close metadata editor" : "Edit metadata"
                }
              >
                <Pencil size={16} aria-hidden="true" />
              </button>
            )}
          </div>
          {subtitle && <p className="reader-subtitle">{subtitle}</p>}
          <div
            className="author-line nn-book-author nn-fit-line"
            ref={fitAuthor}
          >
            {authors.length
              ? authors.map((name, index) => (
                  <span key={`${name}:${index}`}>
                    {index > 0 ? ", " : ""}
                    <Link
                      to={
                        details?.authors?.find(
                          (author) =>
                            author.name.toLocaleLowerCase() ===
                            name.toLocaleLowerCase(),
                        )
                          ? `/authors/hardcover/${details.authors.find((author) => author.name.toLocaleLowerCase() === name.toLocaleLowerCase())!.external_id}`
                          : `/search?q=${encodeURIComponent(name)}`
                      }
                    >
                      {name}
                    </Link>
                  </span>
                ))
              : "Author unknown"}
            {authorFollow}
          </div>
          {work?.availability.audio &&
          work.availability.primary_audio_narrators?.length ? (
            <p className="narrator-line">
              Narrated by {work.availability.primary_audio_narrators.join(", ")}
            </p>
          ) : null}
          {blurb && (
            <>
              <ClampedSynopsis text={blurb} />
            </>
          )}
          <SampleBook.Provider value={sample}>{children}</SampleBook.Provider>
          {!samplesShown && (
            <div className="nn-samples">
              <span className="nn-split">
                <BookPreview title={title} author={authors[0]} isbns={isbns} />
              </span>
              <span className="nn-split">
                <AudioSample title={title} author={authors[0]} />
              </span>
            </div>
          )}
        </div>
      </header>
    </>
  );
}
