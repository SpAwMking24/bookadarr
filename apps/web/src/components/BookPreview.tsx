import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpenText } from "lucide-react";
import BookDialog from "./BookDialog";

type Volume = {
  id: string;
  volumeInfo?: { title?: string };
  accessInfo?: { viewability?: string; embeddable?: boolean };
};

const plain = (value: string) =>
  value
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

async function findPreview(title: string, author: string, isbns: string[]) {
  const queries = [
    ...isbns.slice(0, 2).map((isbn) => `isbn:${isbn}`),
    `intitle:"${title.split(":")[0]}"${author ? ` inauthor:"${author}"` : ""}`,
  ];
  for (const q of queries) {
    const response = await fetch(
      `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=8&printType=books&fields=items(id,volumeInfo/title,accessInfo(viewability,embeddable))`,
    );
    if (!response.ok) continue;
    const items: Volume[] =
      ((await response.json()) as { items?: Volume[] }).items || [];
    const wanted = plain(title.split(":")[0]);
    const match = items.find(
      (item) =>
        item.accessInfo?.embeddable &&
        ["PARTIAL", "ALL_PAGES"].includes(item.accessInfo.viewability || "") &&
        plain(item.volumeInfo?.title || "").startsWith(wanted),
    );
    if (match) return match.id;
  }
  return null;
}

/** Shows only when Google Books reports a sample for this book. */
export default function BookPreview({
  title,
  author,
  isbns = [],
}: {
  title: string;
  author?: string;
  isbns?: string[];
}) {
  const [open, setOpen] = useState(false);
  const lookup = useQuery({
    queryKey: ["google-preview", title, author, isbns.join(",")],
    queryFn: () => findPreview(title, author || "", isbns),
    staleTime: Infinity,
    retry: false,
  });
  if (!lookup.data) return null;
  return (
    <>
      <button
        type="button"
        className="nn-book-preview"
        onClick={() => setOpen(true)}
      >
        <BookOpenText size={15} aria-hidden="true" /> Read a sample
      </button>
      {open && (
        <BookDialog
          title={`Sample pages: ${title}`}
          close={() => setOpen(false)}
          className="book-preview-dialog"
        >
          <iframe
            className="book-preview-frame"
            title={`Sample pages of ${title}`}
            src={`https://books.google.com/books?id=${encodeURIComponent(lookup.data)}&pg=PP1&output=embed`}
            referrerPolicy="no-referrer"
          />
          <p className="muted">Sample pages provided by Google Books.</p>
        </BookDialog>
      )}
    </>
  );
}
