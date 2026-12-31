import { useEffect, useRef, useState } from "react";
import type { FoliateViewElement } from "foliate-js/view.js";
import BookDialog from "./BookDialog";

export default function DownloadPreview({
  url,
  path,
  audio,
  close,
}: {
  url: string;
  path: string;
  audio: boolean;
  close: () => void;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const reader = useRef<FoliateViewElement | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pdf, setPdf] = useState("");
  useEffect(() => {
    if (audio) return;
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl = "";
    async function open() {
      const response = await fetch(url, { signal, cache: "no-store" });
      if (!response.ok) throw new Error("Preview unavailable");
      const blob = await response.blob();
      if (signal.aborted) return;
      if (blob.type === "application/pdf") {
        objectUrl = URL.createObjectURL(blob);
        setPdf(objectUrl);
      } else {
        await import("foliate-js/view.js");
        if (signal.aborted || !mount.current) return;
        const view = document.createElement(
          "foliate-view",
        ) as FoliateViewElement;
        view.addEventListener("external-link", (event) =>
          event.preventDefault(),
        );
        mount.current.replaceChildren(view);
        await view.open(new File([blob], path, { type: blob.type }));
        if (signal.aborted) {
          view.close();
          return;
        }
        reader.current = view;
        await view.init({ showTextStart: true });
      }
      if (!signal.aborted) setReady(true);
    }
    void open().catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      reader.current?.close();
      reader.current = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, path, audio]);
  return (
    <BookDialog title="File preview" className="download-preview" close={close}>
      <p>{path}</p>
      {failed ? (
        <p role="alert">
          Could not open this file. Check that it is still available and refresh
          the review.
        </p>
      ) : audio ? (
        <audio
          controls
          preload="none"
          src={url}
          onError={() => setFailed(true)}
        />
      ) : (
        <>
          {!ready && <p role="status">Opening preview…</p>}
          {pdf ? <iframe title="PDF preview" src={pdf} /> : <div ref={mount} />}
        </>
      )}
      <div className="actions">
        {ready && !pdf && !failed && (
          <>
            <button onClick={() => void reader.current?.prev()}>
              Previous page
            </button>
            <button onClick={() => void reader.current?.next()}>
              Next page
            </button>
          </>
        )}
        <button className="primary" onClick={close}>
          Back to review
        </button>
      </div>
    </BookDialog>
  );
}
