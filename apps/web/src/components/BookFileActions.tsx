import { useState } from "react";
import { Download, Loader2, Send } from "lucide-react";
import {
  followJob,
  readingAppsRequest,
  useReadingApps,
  type BookJob,
} from "../api/readingApps";

const FORMATS = ["epub", "azw3", "mobi", "pdf"];

/** Take an owned ebook elsewhere: another format, or straight to a Kindle. */
export default function BookFileActions({
  assetId,
  format,
}: {
  assetId: string;
  format: string;
}) {
  const settings = useReadingApps().data;
  const [busy, setBusy] = useState<"convert" | "kindle" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  if (!settings) return null;
  const original = FORMATS.includes(format);
  const choices = FORMATS.filter(
    (item) =>
      item === format ||
      (settings.convert_available && format !== "cbz" && format !== "cbr"),
  );
  const run = async (kind: "convert" | "kindle", target?: string) => {
    setBusy(kind);
    setMessage(null);
    try {
      const job = await followJob(
        await readingAppsRequest<BookJob>(
          `/assets/${assetId}/${kind}`,
          "POST",
          target ? { format: target } : undefined,
        ),
        (text) => setMessage({ ok: true, text: `${text}…` }),
      );
      if (kind === "convert") {
        const link = document.createElement("a");
        link.href = `/api/reading-apps/jobs/${job.id}/file`;
        link.download = "";
        document.body.appendChild(link);
        link.click();
        link.remove();
        setMessage(null);
      } else setMessage({ ok: true, text: job.message });
    } catch (error) {
      setMessage({
        ok: false,
        text: error instanceof Error ? error.message : "Something went wrong",
      });
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {choices.length > 0 && (
        <span className="nn-pill-btn nn-pill-select">
          {busy === "convert" ? (
            <Loader2 size={16} className="spin" aria-hidden="true" />
          ) : (
            <Download size={16} aria-hidden="true" />
          )}
          <span aria-hidden="true">Download as</span>
          <select
            aria-label="Download this ebook as"
            value=""
            disabled={!!busy}
            onChange={(event) => void run("convert", event.target.value)}
          >
            <option value="" disabled>
              Choose a format
            </option>
            {choices.map((item) => (
              <option key={item} value={item}>
                {item.toUpperCase()}
                {original && item === format ? " (original)" : ""}
              </option>
            ))}
          </select>
        </span>
      )}
      {settings.mail_ready && settings.kindle_email && (
        <button
          type="button"
          className="nn-pill-btn"
          disabled={!!busy}
          onClick={() => void run("kindle")}
        >
          {busy === "kindle" ? (
            <Loader2 size={16} className="spin" aria-hidden="true" />
          ) : (
            <Send size={16} aria-hidden="true" />
          )}
          Send to Kindle
        </button>
      )}
      {message && (
        <span
          role={message.ok ? "status" : "alert"}
          className={`nn-file-message ${message.ok ? "muted" : "error"}`}
        >
          {message.text}
        </span>
      )}
    </>
  );
}
