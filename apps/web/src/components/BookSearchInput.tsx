import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  Search,
  Star,
  UserRound,
} from "lucide-react";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import { bookArt, coverImage } from "../coverImages";
import BookDialog from "./BookDialog";
import { bookDescription } from "../bookDescription";
import QuickAdd from "./QuickAdd";
import "./book-search.css";

type Book = components["schemas"]["BookData"];
type Work = components["schemas"]["WorkView"];
type Match = { book: Book; work?: Work };
type Choice = Match | { author: string } | { all: true };

function Cover({ book, work, preview = false }: Match & { preview?: boolean }) {
  const [failed, setFailed] = useState<string[]>([]);
  const url = [
    book.cover_url,
    work?.cover_url,
    preview
      ? bookArt(
          book.title,
          book.authors?.[0] || work?.authors?.[0],
          book.language,
        )
      : null,
  ].find((u) => u && !failed.includes(u));
  return (
    <span className="bs-cover">
      {url ? (
        <img
          src={coverImage(url)}
          alt=""
          onError={() => setFailed((old) => [...old, url])}
        />
      ) : (
        <BookOpen size={20} aria-hidden />
      )}
    </span>
  );
}

function Rating({ rating }: { rating?: number | null }) {
  return rating ? (
    <span className="bs-rating">
      <Star size={13} fill="currentColor" aria-hidden />
      {rating.toFixed(1)} / 5
    </span>
  ) : null;
}

function Preview({ match, close }: { match: Match; close: () => void }) {
  const { provider, external_id } = match.book;
  const path = { provider, external_id };
  const detail = useQuery({
    queryKey: ["provider-book", provider, external_id],
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/metadata/books/{provider}/{external_id}", {
          params: { path },
          signal,
        }),
      ),
    staleTime: 60000,
    retry: false,
  });
  const book = detail.data?.book || match.book;
  const work = detail.data?.work || match.work;
  const series = book.series?.[0] || match.book.series?.[0];
  const audio = book.editions?.find(
    (e) => e.medium === "audio" && (e.runtime_minutes || e.narrators?.length),
  );
  const minutes = audio?.runtime_minutes;
  const description = bookDescription(
    book.description || work?.description || match.book.description,
  );
  const year =
    book.publication_year ||
    match.book.publication_year ||
    work?.publication_year;
  const owned = work?.availability;
  const href =
    work && provider !== "audible"
      ? "/books/" + work.id
      : "/discover/books/" + provider + "/" + encodeURIComponent(external_id);
  return (
    <BookDialog title="Book preview" className="bs-dialog" close={close}>
      <div className="bs-lead">
        <Cover
          preview
          book={{ ...book, cover_url: book.cover_url || match.book.cover_url }}
          work={work}
        />
        <div>
          {series && (
            <div className="bs-series">
              {series.name}
              {series.position && " #" + series.position}
            </div>
          )}
          <h2>{book.title}</h2>
          <div>
            {(book.authors?.length ? book.authors : match.book.authors)?.join(
              ", ",
            )}
          </div>
          <div className="bs-facts">
            {year && <span>{year}</span>}
            <Rating rating={book.rating ?? match.book.rating} />
          </div>
          {owned?.owned && (
            <div className="bs-owned">
              <Check size={14} aria-hidden />
              In library
              {owned.ebook || owned.audio
                ? ": " +
                  [owned.ebook && "ebook", owned.audio && "audiobook"]
                    .filter(Boolean)
                    .join(" + ")
                : ""}
            </div>
          )}
        </div>
      </div>
      {description ? (
        <p className="bs-description">{description}</p>
      ) : detail.isPending ? (
        <p role="status">Loading details…</p>
      ) : null}
      {audio && (
        <p className="bs-audio">
          {[
            audio.narrators?.length &&
              "Narrated by " + audio.narrators.join(", "),
            minutes &&
              [
                Math.floor(minutes / 60) ? Math.floor(minutes / 60) + "h" : "",
                minutes % 60 ? (minutes % 60) + "m" : "",
              ]
                .filter(Boolean)
                .join(" "),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      <div className="bs-actions">
        {!detail.isPending &&
          !detail.isError &&
          (work || provider !== "audible") &&
          !(owned?.ebook && owned.audio) && (
            <QuickAdd
              workId={work?.id}
              title={book.title}
              owned={owned && { ebook: !!owned.ebook, audio: !!owned.audio }}
              resolveWork={async () =>
                result(
                  await api.POST(
                    "/api/metadata/books/{provider}/{external_id}/import",
                    { params: { path } },
                  ),
                ).id
              }
            />
          )}
        <Link to={href} onClick={close}>
          Full details <ArrowUpRight size={16} aria-hidden />
        </Link>
      </div>
    </BookDialog>
  );
}

type Props = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange"
> & {
  value: string;
  onValue: (s: string) => void;
  provider?: Book["provider"] | "automatic";
};

export default function BookSearchInput({
  value,
  onValue,
  provider = "automatic",
  ...props
}: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Match | null>(null);
  const [term, setTerm] = useState("");
  const [box, setBox] = useState<React.CSSProperties>({});
  const q = value.trim();
  const location = useLocation();
  useEffect(() => {
    setOpen(false);
    setPreview(null);
  }, [location.key]);
  useEffect(() => {
    setActive(-1);
    if (!open || q.length < 2) {
      setTerm("");
      return;
    }
    const timer = setTimeout(() => setTerm(q), 230);
    return () => clearTimeout(timer);
  }, [q, open]);
  const matches = useQuery({
    queryKey: ["book-suggestions", term, provider],
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/metadata/search", {
          signal,
          params: { query: { q: term, provider, page: 1 } },
        }),
      ),
    enabled: open && term === q && term.length >= 2,
    staleTime: 60000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const data = term === q ? matches.data : undefined;
  const choices: Choice[] = [];
  const seen = new Set<string>();
  for (const book of data?.items || []) {
    const work = data?.known_works?.[book.external_id];
    const key = work?.id || book.provider + ":" + book.external_id;
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push({ book, work: work || undefined });
    if (choices.length === 5) break;
  }
  const author = data?.items
    ?.flatMap((b) => b.authors || [])
    .find((name) => name.toLowerCase().includes(q.toLowerCase()));
  if (author) choices.unshift({ author });
  if (choices.length) choices.push({ all: true });
  const show = open && choices.length > 0;
  useLayoutEffect(() => {
    if (!show) return;
    function position() {
      const el = input.current!;
      const rect = (
        el.closest(".discover-search form, form.search") || el
      ).getBoundingClientRect();
      const bottom =
        (window.visualViewport?.height ?? window.innerHeight) +
        (window.visualViewport?.offsetTop ?? 0);
      const width = Math.min(
        window.innerWidth - 24,
        Math.max(370, Math.min(rect.width, 620)),
      );
      const left = Math.max(
        12,
        Math.min(rect.left, window.innerWidth - width - 12),
      );
      const above = bottom - rect.bottom < 180 && rect.top > bottom / 2;
      setBox({
        width,
        left,
        top: above ? undefined : rect.bottom + 6,
        bottom: above ? window.innerHeight - rect.top + 6 : undefined,
        maxHeight: Math.min(
          506,
          Math.max(90, above ? rect.top - 20 : bottom - rect.bottom - 20),
        ),
      });
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    window.visualViewport?.addEventListener("resize", position);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      window.visualViewport?.removeEventListener("resize", position);
    };
  }, [show]);
  useEffect(() => {
    if (show && active >= 0)
      document
        .getElementById(id + active)
        ?.scrollIntoView({ block: "nearest" });
  }, [active, show, id]);
  function pick(choice: Choice) {
    setOpen(false);
    if ("book" in choice) {
      setPreview(choice);
      return;
    }
    if ("author" in choice) onValue(choice.author);
    const form = input.current?.form;
    setTimeout(() => form?.requestSubmit(), 0);
  }
  return (
    <div className="suggest-wrap bs-input">
      <input
        {...props}
        ref={input}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-expanded={show}
        aria-autocomplete="list"
        aria-controls={show ? id : undefined}
        aria-activedescendant={show && active >= 0 ? id + active : undefined}
        onChange={(e) => {
          onValue(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => {
          if (!preview) setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            setOpen(false);
            setActive(-1);
            return;
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            if (show)
              setActive((i) =>
                e.key === "ArrowDown"
                  ? (i + 1) % choices.length
                  : i <= 0
                    ? choices.length - 1
                    : i - 1,
              );
          } else if (e.key === "Enter") {
            if (show && choices[active]) {
              e.preventDefault();
              pick(choices[active]);
            } else setOpen(false);
          }
        }}
      />
      {show &&
        createPortal(
          <ul
            id={id}
            className="bs-menu"
            role="listbox"
            aria-label="Book suggestions"
            style={box}
            onMouseDown={(e) => e.preventDefault()}
          >
            {choices.map((choice, i) => (
              <li
                id={id + i}
                key={i}
                role="option"
                aria-selected={active === i}
                onClick={() => pick(choice)}
              >
                {"book" in choice ? (
                  <>
                    <Cover {...choice} />
                    <span className="bs-copy">
                      <strong>{choice.book.title}</strong>
                      <span>
                        {[
                          choice.book.authors?.join(", "),
                          choice.book.publication_year,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    {choice.work?.availability?.owned ? (
                      <span className="bs-owned">
                        <Check size={13} aria-hidden />
                        In library
                      </span>
                    ) : (
                      <Rating rating={choice.book.rating} />
                    )}
                    <ChevronRight size={16} aria-hidden />
                  </>
                ) : "author" in choice ? (
                  <>
                    <UserRound size={16} aria-hidden />
                    <strong>{choice.author}</strong>
                    <span>Author</span>
                  </>
                ) : (
                  <>
                    <Search size={16} aria-hidden />
                    See all results
                  </>
                )}
              </li>
            ))}
          </ul>,
          document.body,
        )}
      {preview &&
        createPortal(
          <Preview
            match={preview}
            close={() => {
              setPreview(null);
              setOpen(false);
            }}
          />,
          document.body,
        )}
    </div>
  );
}
