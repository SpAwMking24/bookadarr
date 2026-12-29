import { issueFile } from "./components/MagazineAccess";

const tokens = (text: string) =>
  text
    .toLowerCase()
    .replace(/\.(pdf|epub|cbz|cbr)$/, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Every typed word must be in the title; numbers have to match exactly. */
export function hasWords(title: string, query: string) {
  const found = tokens(title);
  return tokens(query).every((word) =>
    found.some((t) => (/^\d+$/.test(word) ? t === word : t.includes(word))),
  );
}

const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const monthName =
  /\b(jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|january|february|march|april|august|september|october|november|december)\b\.?[\s,-]*((?:19|20)\d\d)\b/i;

// The publication is what comes before the issue number or date.
const publicationOf = (title: string) =>
  title
    .split(
      /[,:(#|[]|\s[–—-]\s|\b(?:issue|vol(?:ume)?|no\.|(?:19|20)\d\d|january|february|march|april|may|june|july|august|september|october|november|december)\b/i,
    )[0]
    .replace(/[\s\d.-]+$/, "")
    .trim() || title;

type Found = {
  title: string;
  date?: string;
  cover?: string;
  url?: string;
  archive?: string | null;
};

export type Card = {
  key: string;
  name: string;
  label: string;
  file: string;
  cover: string;
  identifier?: string;
  number: number;
  date: string;
};

function card(row: Found): Card {
  const title = row.title
    .replace(/\.(pdf|epub|cbz|cbr)$/i, "")
    .replace(/[_.]+(?!\s)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const name = publicationOf(title);
  const number = Number(
    title.match(/(?:\bissue|\bno\b\.?|#)\s*#?\s*(\d{1,6})\b/i)?.[1] ?? 0,
  );
  const named = title.match(monthName);
  const date = /^\d{4}-\d\d/.test(row.date ?? "")
    ? row.date!
    : named
      ? named[2] +
        "-" +
        String(months.indexOf(named[1].slice(0, 3).toLowerCase()) + 1).padStart(
          2,
          "0",
        )
      : (row.date?.match(/^\d{4}/)?.[0] ??
        title.match(/\b(?:19|20)\d\d\b/)?.[0] ??
        "");
  const month =
    date.length > 4
      ? new Date(date.slice(0, 7) + "-15").toLocaleDateString("en-GB", {
          month: "short",
          year: "numeric",
        })
      : "";
  const rest = title.slice(name.length).replace(/^[\s,:|–—-]+/, "");
  const identifier =
    row.archive ??
    row.url?.match(/^https:\/\/archive\.org\/details\/([^/?#]+)$/)?.[1];
  const issue = number
    ? "n" + number
    : month
      ? date.slice(0, 7)
      : // "Name 2024" and "Name" dated 2024 are the same annual.
        [...tokens(title).filter((t) => t !== date), date].join(" ");
  return {
    key: tokens(name).join(" ") + "|" + issue,
    name,
    label:
      [number ? "Issue " + number : "", month].filter(Boolean).join(" · ") ||
      rest ||
      date,
    file: issueFile({ title, date }),
    cover: row.cover ?? "",
    identifier,
    number,
    date,
  };
}

/** One card per issue: sources fill in each other's covers and downloads. */
export function searchCards(
  query: string,
  catalogue: Found[],
  releases: Found[],
) {
  const cards = new Map<string, Card>();
  for (const next of [...catalogue, ...releases].map(card)) {
    const old = cards.get(next.key);
    if (!old) cards.set(next.key, next);
    else {
      old.cover ||= next.cover;
      old.identifier ??= next.identifier;
    }
  }
  const wanted = tokens(query).join(" ");
  const exact = (c: Card) => (tokens(c.name).join(" ") === wanted ? 0 : 1);
  return Array.from(cards.values()).sort(
    (a, b) =>
      exact(a) - exact(b) ||
      a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
      b.number - a.number ||
      b.date.localeCompare(a.date),
  );
}
