import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useContext, useState } from "react";
import { ReviewGuide } from "./ReviewGuide";
import { Check, CircleAlert, LoaderCircle } from "lucide-react";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import { Loading, Notice } from "../components";
import ImportExecution from "./ImportExecution";
import DownloadMatchReview from "./DownloadMatchReview";
import { ContextLink } from "./NavigationContinuity";
import { transferSize } from "../pages/DownloadConstraints";
import BookCover from "./BookCover";
import DownloadPreview from "./DownloadPreview";
import { runningTime } from "./importComparison";

type Inspection = components["schemas"]["InspectionView"];

export default function DownloadImportReview({
  inspection,
  compact = false,
}: {
  inspection: Inspection;
  /** Shown inside a request row: the row already names the book, and finishing returns to the list. */
  compact?: boolean;
}) {
  const download = inspection.download!;
  const colon = download.title.indexOf(": ");
  const split = download.title.length > 80 && colon > 5 && colon < 90;
  const title = split ? download.title.slice(0, colon) : download.title;
  const subtitle = split ? download.title.slice(colon + 2) : null;
  const [preview, setPreview] = useState<number | null>(null);
  const [previewBlocked, setPreviewBlocked] = useState(false);
  const guide = useContext(ReviewGuide);
  const cache = useQueryClient();
  const plan = useQuery({
    queryKey: ["frozen-import-plan", inspection.plan_id],
    enabled: !!inspection.plan_id,
    queryFn: async () =>
      result(
        await api.GET("/api/organization/plans/{plan_id}", {
          params: { path: { plan_id: inspection.plan_id! } },
        }),
      ),
  });
  const retry = useMutation({
    mutationFn: async () =>
      result(
        await api.POST("/api/organization/inspections/{inspection_id}/retry", {
          params: { path: { inspection_id: inspection.id } },
        }),
      ),
    onSuccess: (value) => {
      cache.setQueryData(["inspection", inspection.id], value);
      cache.invalidateQueries({ queryKey: ["requests"] });
      cache.invalidateQueries({
        queryKey: ["download-review-context", inspection.id],
      });
    },
  });
  const done = download.state === "complete";
  const queue = useQuery({
    queryKey: ["requests", "next-review", inspection.id],
    enabled: done && !compact,
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/requests", {
          params: { query: { status: "review", limit: 20 } },
          signal,
        }),
      ),
  });
  const nextInspection = queue.data?.items
    .flatMap((request) => request.targets)
    .find(
      (target) =>
        target.inspection_id && target.inspection_id !== inspection.id,
    )?.inspection_id;
  const blocked = ["held", "review", "cancelled", "cancel-held"].includes(
    download.state,
  );
  const ignored = new Set(download.ignored_paths || []);
  // Downloads can hold several books; only the one matching the title and author is shown.
  const files = (inspection.snapshot?.files || []).filter(
    (file) => !ignored.has(file.path),
  );
  const media = files.filter((file) => file.medium);
  const duration =
    blocked &&
    inspection.plan_id &&
    media.every((file) => file.medium === "audio")
      ? runningTime(media.map((file) => file.technical?.duration))
      : null;
  const readable = media.filter((file) => file.state === "inspected");
  const needsDecision =
    (!inspection.plan_id || download.state === "cancelled") &&
    inspection.state === "ready" &&
    blocked;
  const fileLanguage = download.file_conflicts?.includes(
    "The files use a different language",
  );
  if (needsDecision && guide?.audioLanguage && download.medium === "audio") {
    return (
      <DownloadMatchReview
        key={inspection.snapshot?.revision}
        inspection={inspection}
        previewBlocked={false}
        retry={() => retry.mutate()}
        retrying={retry.isPending}
      />
    );
  }
  const previewIndex =
    preview ??
    (needsDecision && guide?.previewRequested && readable.length === 1
      ? inspection.snapshot!.files.indexOf(readable[0])
      : null);
  const selected =
    previewIndex === null ? null : inspection.snapshot?.files[previewIndex];
  return (
    <section
      className="download-review"
      data-compact={compact || undefined}
      aria-label="Download import"
    >
      {!compact && (
        <header className="download-review-book">
          <div className="download-review-cover">
            <BookCover
              title={title}
              cover={download.cover_url}
              medium={download.medium === "audio" ? "audio" : "ebook"}
            />
          </div>
          <div className="download-review-identity">
            <p className="eyebrow">
              {download.medium === "audio" ? "Audiobook" : "Ebook"}
            </p>
            <h2>
              <ContextLink to={`/books/${download.work_id}`}>
                {title}
              </ContextLink>
            </h2>
            {subtitle && <p className="download-review-subtitle">{subtitle}</p>}
            <p className="download-review-author">
              {download.authors.join(", ")}
            </p>
          </div>
        </header>
      )}
      <div className="download-review-status">
        <span
          className={`download-import-state ${done ? "is-complete" : blocked ? "is-held" : "is-active"}`}
        >
          {done ? (
            <Check size={16} />
          ) : blocked ? (
            <CircleAlert size={16} />
          ) : (
            <LoaderCircle size={16} className="spin" />
          )}
          {done
            ? "In library"
            : blocked
              ? "Needs attention"
              : "Adding to library"}
        </span>
        <span className="muted">
          Download complete
          {media.length
            ? ` · ${media.length} ${media.length === 1 ? "file" : media.every((file) => file.medium === "audio" && file.extension === "mp3") ? "MP3 tracks" : "files"}`
            : ""}
          {duration && ` · ${duration}`}
        </span>
        {needsDecision && readable.length === 1 && (
          <button
            className="primary"
            onClick={() =>
              setPreview(inspection.snapshot!.files.indexOf(readable[0]))
            }
          >
            {fileLanguage ? "View file" : "Preview file"}
          </button>
        )}
      </div>
      {needsDecision && readable.length === 1 && (
        <p style={{ overflowWrap: "anywhere" }}>
          <strong>Downloaded file: </strong>
          {readable[0].path}
          {typeof readable[0].identity?.size === "number" &&
            " · " + transferSize(readable[0].identity.size)}
        </p>
      )}
      {needsDecision ? (
        <DownloadMatchReview
          key={inspection.snapshot?.revision}
          inspection={inspection}
          previewBlocked={previewBlocked && readable.length === 1}
          retry={() => retry.mutate()}
          retrying={retry.isPending}
        />
      ) : plan.data ? (
        <ImportExecution plan={plan.data} compact />
      ) : !plan.isPending || !inspection.plan_id ? (
        <div className="download-attention" role="status">
          <h3>
            {inspection.state === "failed"
              ? "We couldn’t read this download"
              : "Adding your book to the library"}
          </h3>
          <p>
            {inspection.state === "failed"
              ? download.can_retry
                ? "Check that the download finished and its files are accessible, then try again."
                : "Check the completed downloads folder in Download clients."
              : "Your book is already selected. File checks and library preparation happen automatically."}
          </p>
          {download.can_retry && (
            <button
              className="primary"
              onClick={() => retry.mutate()}
              disabled={retry.isPending}
            >
              Check download again
            </button>
          )}
          {inspection.state === "failed" && !download.can_retry && (
            <ContextLink to="/settings#downloaders">
              Download clients
            </ContextLink>
          )}
          {inspection.state === "failed" && guide?.search && (
            <button onClick={guide.search}>Find another download</button>
          )}
        </div>
      ) : (
        <Loading />
      )}
      {done && !compact && (
        <div className="download-review-next">
          {nextInspection ? (
            <Link
              className="button primary"
              to={`/organization/inspections?inspection=${nextInspection}`}
            >
              Review next download →
            </Link>
          ) : (
            <Link to="/requests?status=review">Return to download review</Link>
          )}
          {queue.isFetching && <p role="status">Checking remaining reviews…</p>}
          <Notice error={queue.error} />
        </div>
      )}
      <Notice error={retry.error || plan.error} />
      {plan.isError && (
        <button disabled={plan.isFetching} onClick={() => void plan.refetch()}>
          Reload import details
        </button>
      )}
      {selected && (
        <DownloadPreview
          key={`${inspection.snapshot!.revision}:${previewIndex}`}
          url={`/api/organization/inspections/${inspection.id}/preview/${previewIndex}?revision=${inspection.snapshot!.revision}`}
          path={selected.path}
          audio={selected.medium === "audio"}
          onBlocked={setPreviewBlocked}
          close={() => {
            setPreview(null);
            guide?.previewClosed?.();
          }}
        />
      )}
      {(readable.length > 1 || files.some((file) => file.reason)) && (
        <ul className="download-file-list" aria-label="Downloaded files">
          {files
            .filter(
              (file) =>
                file.reason || (readable.length > 1 && readable.includes(file)),
            )
            .map((file) => (
              <li key={file.path}>
                <span>{file.path}</span>
                {readable.includes(file) && (
                  <button
                    onClick={() =>
                      setPreview(inspection.snapshot!.files.indexOf(file))
                    }
                  >
                    Preview
                  </button>
                )}
                <p className="muted">
                  {(
                    file.extension ||
                    file.path.split(".").pop() ||
                    "File"
                  ).toUpperCase()}{" "}
                  ·{" "}
                  {typeof file.identity?.size === "number"
                    ? transferSize(file.identity.size)
                    : "Size not available"}
                  {typeof file.technical?.duration === "number"
                    ? ` · ${Math.round(file.technical.duration / 60)} min`
                    : ""}
                  {typeof file.technical?.codec === "string"
                    ? ` · ${file.technical.codec}`
                    : ""}
                </p>
                {!!file.technical?.tags &&
                  typeof file.technical.tags === "object" &&
                  "track" in file.technical.tags && (
                    <p className="muted">
                      Track: {String(file.technical.tags.track)}
                    </p>
                  )}
                <small>
                  {file.medium ||
                  /\.(epub|pdf|cbz|m4b|m4a|mp3|flac|ogg|opus|aac|wav|wma)$/i.test(
                    file.path,
                  )
                    ? file.state === "inspected"
                      ? "Readable · completeness still requires verification"
                      : "Needs attention"
                    : "Extra file"}
                </small>
                {file.reason && (
                  <p className="download-file-reason">{file.reason}</p>
                )}
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
