import { createContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { BookOpenText, Pause, Play, X } from "lucide-react";

/** The book on this page, so its request buttons can carry the matching sample. */
export const SampleBook = createContext<{
  title: string;
  author?: string;
  isbns?: string[];
  /** Tells the page the samples are already shown beside the buttons. */
  claim: (claimed: boolean) => void;
} | null>(null);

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
        aria-label="Read a sample"
        title="Read a sample"
        onClick={() => setOpen(true)}
      >
        <BookOpenText size={15} aria-hidden="true" /> Sample
      </button>
      {open && (
        <SampleReader
          title={title}
          author={author}
          volume={lookup.data}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Full-screen sample with Bookadarr's own header, like the ebook reader. */
export function SampleReader({
  title,
  author,
  volume,
  close,
}: {
  title: string;
  author?: string;
  volume: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  return createPortal(
    <dialog
      ref={dialog}
      className="sample-reader"
      aria-label={`Sample of ${title}`}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <button type="button" aria-label="Close sample" onClick={close}>
          <X size={20} aria-hidden="true" />
        </button>
        <span>
          <strong>{title}</strong>
          <small>{author ? `${author} · Sample` : "Sample"}</small>
        </span>
      </header>
      <iframe
        title={`Sample pages of ${title}`}
        src={`https://books.google.com/books?id=${encodeURIComponent(volume)}&pg=PP1&output=embed`}
        referrerPolicy="no-referrer"
      />
    </dialog>,
    document.body,
  );
}

/** Shows only when an audiobook sample exists. Plays without leaving the page. */
export function AudioSample({
  title,
  author,
}: {
  title: string;
  author?: string;
}) {
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const lookup = useQuery({
    queryKey: ["audio-sample", title, author],
    enabled: !!author,
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const params = new URLSearchParams({ title, author: author || "" });
      const response = await fetch(`/api/metadata/audio-sample?${params}`, {
        credentials: "same-origin",
      });
      if (!response.ok) return null;
      return (await response.json()) as {
        url: string | null;
        link: string | null;
      };
    },
  });
  if (!lookup.data?.url || failed) return null;
  return (
    <>
      <button
        type="button"
        className="nn-book-preview"
        aria-label={playing ? "Pause sample" : "Listen to a sample"}
        title={playing ? "Pause sample" : "Listen to a sample"}
        aria-pressed={playing}
        onClick={() => {
          const audio = player.current;
          if (!audio) return;
          if (audio.paused) audio.play().catch(() => setFailed(true));
          else audio.pause();
        }}
      >
        {playing ? (
          <Pause size={15} aria-hidden="true" />
        ) : (
          <Play size={15} aria-hidden="true" />
        )}{" "}
        {playing ? "Pause" : "Sample"}
      </button>
      <audio
        ref={player}
        src={lookup.data.url}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setFailed(true)}
      />
      {playing && lookup.data.link && (
        <a
          className="nn-sample-credit"
          href={lookup.data.link}
          target="_blank"
          rel="noreferrer"
        >
          Apple Books
        </a>
      )}
    </>
  );
}
