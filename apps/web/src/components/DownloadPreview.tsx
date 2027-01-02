import { useEffect, useRef, useState, type ReactNode } from "react";
import { Play } from "lucide-react";
import type { FoliateViewElement } from "foliate-js/view.js";
import BookDialog from "./BookDialog";

export default function DownloadPreview({
  url,
  path,
  audio,
  close,
  onBlocked,
  inlineActions,
}: {
  url: string;
  path: string;
  audio: boolean;
  close: () => void;
  onBlocked?: (blocked: boolean) => void;
  inlineActions?: ReactNode;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const reader = useRef<FoliateViewElement | null>(null);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pdf, setPdf] = useState("");
  const player = useRef<HTMLAudioElement>(null);
  const [started, setStarted] = useState(false);
  const [buffering, setBuffering] = useState(false);
  useEffect(() => {
    const element = player.current;
    return () => element?.pause();
  }, [ready, attempt]);
  useEffect(() => {
    if (!failure) return;
    const timer = window.setTimeout(
      () => {
        setFailure("");
        setReady(false);
        setStarted(false);
        setBuffering(false);
        setPdf("");
        setAttempt((value) => value + 1);
      },
      Math.min(30000, 2000 * 2 ** attempt),
    );
    return () => window.clearTimeout(timer);
  }, [failure, attempt]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl = "";
    async function open() {
      // Native media errors hide the status. Check one byte, not the whole
      // audiobook, before offering the player. Never start playback here.
      const response = await fetch(url, {
        signal,
        cache: "no-store",
        headers: audio ? { Range: "bytes=0-0" } : undefined,
      });
      if (signal.aborted) return;
      if (!response.ok) {
        if (response.status === 409 || response.status === 404) {
          setFailure(
            "The file isn’t available to check yet. Bookadarr will try again automatically.",
          );
          onBlocked?.(true);
          return;
        }
        throw new Error("Preview unavailable");
      }
      if (audio) {
        await response.body?.cancel();
        if (signal.aborted) return;
        if (
          response.status !== 206 ||
          !response.headers.get("content-type")?.startsWith("audio/")
        )
          throw new Error("Preview unavailable");
        setReady(true);
        onBlocked?.(false);
        return;
      }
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
      if (!signal.aborted) {
        setReady(true);
        onBlocked?.(false);
      }
    }
    void open().catch(() => {
      if (!signal.aborted) {
        setFailure(
          "The preview didn’t load. Bookadarr will try again automatically.",
        );
        onBlocked?.(true);
      }
    });
    return () => {
      controller.abort();
      reader.current?.close();
      reader.current = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, path, audio, attempt, onBlocked]);
  const content = (
    <>
      <p style={{ overflowWrap: "anywhere" }}>{path}</p>
      {!failure && !ready && (
        <p role="status">{audio ? "Loading audio…" : "Opening preview…"}</p>
      )}
      {failure ? (
        <p role="alert">{failure}</p>
      ) : audio ? (
        ready && (
          <>
            {inlineActions && !started && !buffering && (
              <button
                className="audio-review-play"
                onClick={() => {
                  const element = player.current;
                  if (!element) return;
                  setBuffering(true);
                  void element.play().catch(() => {
                    if (element === player.current)
                      setFailure("Audio unavailable. Retrying…");
                  });
                }}
              >
                <Play size={18} aria-hidden /> Play
              </button>
            )}
            {buffering && <p role="status">Loading audio…</p>}
            <audio
              ref={player}
              hidden={!!inlineActions && !started}
              controls
              preload="none"
              src={url}
              onWaiting={() => setBuffering(true)}
              onPause={() => setBuffering(false)}
              onPlaying={() => {
                setStarted(true);
                setBuffering(false);
              }}
              onError={() => {
                setFailure(
                  "The audio didn’t load. Bookadarr will check it again automatically.",
                );
                onBlocked?.(true);
              }}
            />
            {inlineActions}
          </>
        )
      ) : pdf ? (
        <iframe title="PDF preview" src={pdf} />
      ) : (
        <div ref={mount} />
      )}
      {!inlineActions && (
        <div className="actions">
          {ready && !audio && !pdf && !failure && (
            <>
              <button onClick={() => void reader.current?.prev()}>
                Previous page
              </button>
              <button onClick={() => void reader.current?.next()}>
                Next page
              </button>
            </>
          )}
          <button className={failure ? undefined : "primary"} onClick={close}>
            Back to review
          </button>
        </div>
      )}
    </>
  );
  if (inlineActions)
    return <div className="audio-review-player">{content}</div>;
  return (
    <BookDialog title="File preview" className="download-preview" close={close}>
      {content}
    </BookDialog>
  );
}
