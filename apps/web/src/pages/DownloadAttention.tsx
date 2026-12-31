import { useState, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import BookDialog from "../components/BookDialog";
import { plainSource } from "../magazineText";

export default function DownloadAttention({
  title,
  reason,
  next,
  children,
}: {
  title: string;
  reason: string;
  next: string;
  children?: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        className="attention-trigger"
        aria-haspopup="dialog"
        aria-label={`Needs attention: ${title}`}
        onClick={() => setOpen(true)}
      >
        <CircleAlert size={14} aria-hidden /> Needs attention
      </button>
      {open && (
        <BookDialog
          title="Needs attention"
          className="confirmation-dialog download-attention"
          close={close}
        >
          <p className="confirmation-title">{title}</p>
          <p>
            <strong>What happened</strong>
            <br />
            {plainSource(reason).replace(
              /\b(prowlarr|qbittorrent)\b/gi,
              "the download service",
            )}
          </p>
          <p>
            <strong>What to do</strong>
            <br />
            {next}
          </p>
          <div className="actions">
            <button type="button" onClick={close}>
              Close
            </button>
            {children?.(close)}
          </div>
        </BookDialog>
      )}
    </>
  );
}
