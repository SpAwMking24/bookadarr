import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpenText } from "lucide-react";
import BookDialog from "./BookDialog";

async function findPreview(title: string, author: string, isbns: string[]) {
  const params = new URLSearchParams({ title, author });
  if (isbns.length) params.set("isbns", isbns.slice(0, 4).join(","));
  const response = await fetch(`/api/metadata/google-preview?${params}`, {
    credentials: "same-origin",
  });
  if (!response.ok) return null;
  return ((await response.json()) as { volume_id: string | null }).volume_id;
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
