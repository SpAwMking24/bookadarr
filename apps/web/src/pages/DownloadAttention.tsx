import { useState, useRef, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, CircleAlert } from "lucide-react";
import BookDialog from "../components/BookDialog";
import { ReviewGuide } from "../components/ReviewGuide";
import { plainSource } from "../magazineText";

export default function DownloadAttention({
  title,
  reason,
  next,
  children,
  review,
  choice,
  hideTrigger,
  trigger,
  alternatives,
  active,
  onOpen,
  onClose,
}: {
  title: string;
  reason: string;
  next: string;
  children?: (close: () => void) => ReactNode;
  review?: ReactNode;
  choice?: "details" | "search";
  hideTrigger?: boolean;
  trigger?: { label: string; name?: string; busy: boolean };
  alternatives?: { search: ReactNode; details?: ReactNode };
  active?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = active ?? localOpen;
  const [previewRequested, setPreviewRequested] = useState(false);
  const [step, setStep] = useState(0);
  const [alternate, setAlternate] = useState<"search" | "details" | null>(null);
  const switchReview = (mode: typeof alternate) => {
    setAlternate(mode);
    setStep(1);
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const close = () => {
    setLocalOpen(false);
    onClose?.();
    setStep(0);
    setPreviewRequested(false);
    setAlternate(null);
  };
  useEffect(() => {
    if (open) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.closest("dialog")?.scrollTo(0, 0);
    }
  }, [open, step, alternate]);
  const steps = review
    ? ["Issue", choice === "search" ? "Select" : "Review", "Confirm"]
    : ["Issue", "Next action"];
  const message = plainSource(reason).replace(
    /\b(prowlarr|qbittorrent|soulseek)\b/gi,
    "the download service",
  );
  const occupied = message === "Destination exists and belongs to another item";
  const language = /different language/i.test(message) && !choice;
  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          className="attention-trigger"
          aria-haspopup="dialog"
          aria-label={
            trigger
              ? trigger.name || trigger.label
              : `Needs attention: ${title}`
          }
          aria-description={trigger ? `Needs attention: ${title}` : undefined}
          disabled={trigger?.busy}
          onClick={() => (onOpen ? onOpen() : setLocalOpen(true))}
        >
          <CircleAlert size={15} aria-hidden />{" "}
          {trigger?.label || "Review issue"}
        </button>
      )}
      {open &&
        createPortal(
          <BookDialog
            title="Needs attention"
            className="attention-guide"
            close={close}
          >
            <h2 ref={heading} tabIndex={-1}>
              {title}
            </h2>
            <ol className="guide-progress" aria-label="Resolution steps">
              {steps.map((label, i) => (
                <li
                  key={label}
                  aria-current={i === step ? "step" : undefined}
                  className={i < step ? "passed" : ""}
                >
                  <span>
                    {i < step ? (
                      <Check size={14} aria-label="Completed" />
                    ) : (
                      i + 1
                    )}
                  </span>
                  {label}
                </li>
              ))}
            </ol>
            <div aria-live="polite" className="guide-counter">
              Step {step + 1} of {steps.length}
            </div>
            {step === 0 && (
              <>
                <h3>
                  {choice
                    ? choice === "details"
                      ? "Review book details"
                      : "Choose a copy"
                    : language
                      ? "Check the file language"
                      : review
                        ? "This download needs your review"
                        : "What stopped the download?"}
                </h3>
                <p className="guide-message">
                  {occupied
                    ? "The library folder already exists. Bookadarr paused the import so it won’t overwrite any files."
                    : message}
                </p>
                <div className="guide-next">
                  <strong>What to do next</strong>
                  <p>
                    {occupied
                      ? "Compare the existing library files with the new download. The downloaded tracks are not a list of duplicates."
                      : choice
                        ? next
                        : review
                          ? language
                            ? "View the file contents and check the language. If it’s correct, confirm it before importing."
                            : "Check the downloaded files against this book. You’ll see the available options before deciding."
                          : next}
                  </p>
                </div>
                <div className="guide-actions">
                  <button onClick={close}>Close</button>
                  <button
                    className="primary"
                    onClick={() => {
                      setPreviewRequested(language && !!review);
                      setStep(1);
                    }}
                  >
                    {language && review
                      ? "View file"
                      : choice || !review
                        ? "Continue"
                        : "Review"}
                  </button>
                </div>
              </>
            )}
            {step > 0 &&
              (review ? (
                <ReviewGuide.Provider
                  value={{
                    confirming: step === 2,
                    previewRequested:
                      previewRequested && step === 1 && !alternate,
                    previewClosed: () => setPreviewRequested(false),
                    advance: () => setStep(2),
                    back: () => setStep(1),
                    search: alternatives
                      ? () => switchReview("search")
                      : undefined,
                    details: alternatives?.details
                      ? () => switchReview("details")
                      : undefined,
                  }}
                >
                  {alternate && alternatives ? alternatives[alternate] : review}
                  {step === 1 && (
                    <div className="guide-actions">
                      {alternate ? (
                        <button onClick={() => switchReview(null)}>
                          Back to file review
                        </button>
                      ) : (
                        <button onClick={() => setStep(0)}>
                          Back to issue
                        </button>
                      )}
                      <button onClick={close}>Close</button>
                    </div>
                  )}
                </ReviewGuide.Provider>
              ) : (
                <>
                  <h3>Next action</h3>
                  <p className="guide-message">{next}</p>
                  <div className="guide-actions">
                    <button onClick={() => setStep(0)}>Back</button>
                    {children?.(close)}
                  </div>
                </>
              ))}
          </BookDialog>,
          document.body,
        )}
    </>
  );
}
