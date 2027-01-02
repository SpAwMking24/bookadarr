import { useState, useRef, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, CircleAlert } from "lucide-react";
import BookDialog from "../components/BookDialog";
import { ReviewGuide } from "../components/ReviewGuide";
import { plainSource } from "../magazineText";
import { occupiedFolder } from "../components/importComparison";

export default function DownloadAttention({
  title,
  reason,
  next,
  children,
  review,
  existingCopy,
  audioLanguage = false,
  choice,
  hideTrigger,
  trigger,
  alternative,
  active,
  onOpen,
  onClose,
}: {
  title: string;
  reason: string;
  next: string;
  children?: (close: () => void) => ReactNode;
  review?: ReactNode;
  existingCopy?: boolean;
  audioLanguage?: boolean;
  choice?: "search";
  hideTrigger?: boolean;
  trigger?: { label: string; name?: string; busy: boolean };
  alternative?: ReactNode;
  active?: boolean;
  onOpen?: () => void;
  onClose?: () => void;
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = active ?? localOpen;
  const [previewRequested, setPreviewRequested] = useState(false);
  const [step, setStep] = useState(0);
  const [alternate, setAlternate] = useState(false);
  const switchReview = (mode: boolean) => {
    setAlternate(mode);
    setStep(1);
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const close = () => {
    setLocalOpen(false);
    onClose?.();
    setStep(0);
    setPreviewRequested(false);
    setAlternate(false);
  };
  useEffect(() => {
    if (open) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.closest("dialog")?.scrollTo(0, 0);
    }
  }, [open, step, alternate]);
  const action = open && !review ? children?.(close) : null;
  const steps = audioLanguage
    ? ["Issue", "Check language"]
    : review
      ? ["Issue", choice || alternate ? "Select" : "Review", "Confirm"]
      : action
        ? ["Issue", "Next action"]
        : ["Issue"];
  const message = plainSource(reason).replace(
    /\b(prowlarr|qbittorrent|soulseek)\b/gi,
    "the download service",
  );
  const occupied = !!review && !choice && occupiedFolder(message);
  const language = !!review && /different language/i.test(message) && !choice;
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
            {(step === 0 || (!action && !review)) && (
              <>
                <h3>
                  {existingCopy
                    ? "Is this book already in your library?"
                    : choice
                      ? "Choose a copy"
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
                      ? "Compare the existing copy with the download. If the existing copy is correct, confirm its library match instead of retrying the import."
                      : choice || existingCopy
                        ? next
                        : review
                          ? audioLanguage
                            ? "Listen to the recording. Confirm to import it, or decline to search for another copy."
                            : language
                              ? "View the file contents and check the language. If it’s correct, confirm it before importing."
                              : "Check the downloaded files against this book. You’ll see the available options before deciding."
                          : next}
                  </p>
                </div>
                <div className="guide-actions">
                  <button onClick={close}>Close</button>
                  {(review || action) && (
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
                  )}
                </div>
              </>
            )}
            {step > 0 &&
              !!(review || action) &&
              (review ? (
                <ReviewGuide.Provider
                  value={{
                    confirming: step === 2,
                    audioLanguage,
                    finish: close,
                    previewRequested:
                      previewRequested && step === 1 && !alternate,
                    previewClosed: () => setPreviewRequested(false),
                    advance: () => setStep(2),
                    back: () => setStep(1),
                    search: alternative ? () => switchReview(true) : undefined,
                  }}
                >
                  {alternate && alternative ? alternative : review}
                  {step === 1 && !audioLanguage && (
                    <div className="guide-actions">
                      {alternate ? (
                        <button onClick={() => switchReview(false)}>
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
                    {action}
                  </div>
                </>
              ))}
          </BookDialog>,
          document.body,
        )}
    </>
  );
}
