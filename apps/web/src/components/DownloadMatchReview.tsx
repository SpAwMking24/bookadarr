import { useContext, useEffect, useRef, useState } from "react";
import { ReviewGuide } from "./ReviewGuide";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, result } from "../api/client";
import type { components } from "../api/schema";
import { Loading, Notice } from "../components";
import { Link } from "react-router-dom";
import { randomUUID } from "../randomUUID";
import DownloadPreview from "./DownloadPreview";
import AudioImportProgress from "./AudioImportProgress";

type Inspection = components["schemas"]["InspectionView"];
type Plan = components["schemas"]["FrozenPlanView"];

function languageName(code?: string | null) {
  if (!code || code.toLowerCase() === "root") return "Unknown";
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code;
  } catch {
    return code;
  }
}

/** A saved download needs a decision about its files, not another catalog workflow. */
export default function DownloadMatchReview({
  inspection,
  previewBlocked,
  retry,
  retrying,
}: {
  inspection: Inspection;
  previewBlocked: boolean;
  retry: () => void;
  retrying: boolean;
}) {
  const download = inspection.download!;
  const guide = useContext(ReviewGuide);
  const replacement = guide ? (
    guide.search && (
      <button onClick={guide.search}>Find another download</button>
    )
  ) : (
    <Link to={`/books/${download.work_id}?tab=sources`}>
      Find another download
    </Link>
  );
  const cache = useQueryClient();
  const [destinationId, setDestinationId] = useState("");
  const [complete, setComplete] = useState(false);
  const [reviewingFiles, setReviewingFiles] = useState(false);
  const [edition, setEdition] = useState("");
  const [picked, setPicked] = useState("");
  const prepared = useRef<{
    plan: Plan;
    destination: { id: string; revision: string };
    key: string;
  } | null>(null);
  const context = useQuery({
    refetchOnWindowFocus: !guide?.audioLanguage,
    refetchOnReconnect: !guide?.audioLanguage,
    retry: (attempt, error) =>
      attempt < 1 && error instanceof ApiError && error.status === 409,
    queryKey: [
      "download-review-context",
      inspection.id,
      inspection.snapshot?.revision,
    ],
    queryFn: async () => {
      const [grouping, settings, destinations] = await Promise.all([
        api
          .GET("/api/organization/inspections/{inspection_id}/grouping", {
            params: { path: { inspection_id: inspection.id } },
          })
          .then(result),
        api.GET("/api/organization/settings").then(result),
        api.GET("/api/organization/destinations").then(result),
      ]);
      const matches = result(
        await api.GET("/api/organization/inspections/{inspection_id}/matches", {
          params: {
            path: { inspection_id: inspection.id },
            query: { grouping_revision: grouping.revision, limit: 10 },
          },
        }),
      );
      return { grouping, settings, destinations, matches };
    },
  });
  const data = context.data;
  const group =
    data?.grouping.content.groups.length === 1
      ? data.grouping.content.groups[0]
      : undefined;
  const match = data?.matches.items.find(
    (item) => item.group_key === group?.key,
  );
  const candidates =
    match?.candidates.filter((item) => item.work_id === download.work_id) || [];
  const identified = candidates.filter((item) => item.identifier_match);
  const candidate =
    candidates.find((item) => item.version_id === edition) ||
    candidates.find((item) => item.version_id === match?.selected_version_id) ||
    (identified.length === 1 ? identified[0] : undefined);
  const issues = [
    ...(download.file_conflicts || []),
    ...(match?.evidence.issues || []),
  ];
  const conflicts =
    candidate?.conflicts.filter(
      (reason) =>
        !(
          reason === "Embedded title is missing or differs" &&
          !match?.evidence.titles?.length
        ) &&
        !(
          reason === "Embedded authors are missing or differ" &&
          !match?.evidence.authors?.length
        ),
    ) || [];
  const language = match?.evidence.languages?.[0];
  const languageOnly =
    !!language &&
    match?.evidence.languages?.length === 1 &&
    issues.length === 1 &&
    issues[0] === "The files use a different language" &&
    conflicts.every((reason) => reason === "Language differs") &&
    !inspection.snapshot?.files.some(
      (file) => file.state === "held" && file.medium,
    );
  const blocked =
    !group ||
    group.medium !== download.medium ||
    !match ||
    match.truncated ||
    (identified.length > 1 && !edition) ||
    (!languageOnly && (conflicts.length > 0 || issues.length > 0)) ||
    match.candidates.some(
      (item) => item.identifier_match && item.work_id !== download.work_id,
    );
  // Several catalogue editions fit these files and nothing else is wrong: let the user choose.
  const choosing =
    blocked &&
    !!group &&
    group.medium === download.medium &&
    !!match &&
    !match.truncated &&
    identified.length > 1 &&
    !edition &&
    conflicts.length === 0 &&
    issues.length === 0 &&
    !match.candidates.some(
      (item) => item.identifier_match && item.work_id !== download.work_id,
    );
  const unreadable =
    inspection.snapshot?.files.filter(
      (file) =>
        file.state === "held" &&
        (file.medium ||
          /\.(epub|pdf|cbz|m4b|m4a|mp3|flac|ogg|opus|aac|wav|wma)$/i.test(
            file.path,
          )),
    ) || [];
  // Several file groups: let the importer drop other books and duplicate copies
  // itself, once per download, instead of asking for a manual choice.
  const multipleGroups =
    (unreadable.length > 0 ||
      (data?.grouping.content.groups.length || 0) > 1) &&
    download.can_retry;
  // The "Continue automatically" prompt never waits for a click: re-check once
  // unless the user genuinely has to choose between catalogue editions.
  const autoContinue =
    !guide &&
    (multipleGroups || download.can_retry) &&
    !choosing &&
    !download.file_conflicts?.length;
  useEffect(() => {
    // At most once per download for the whole browser session, so a failing
    // re-check can never loop.
    const key = `bookadarr-auto-retry:${download.attempt_id ?? inspection.id}`;
    if (!autoContinue || retrying || sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
    retry();
  }, [autoContinue, retrying, download.attempt_id, inspection.id, retry]);
  const reason = unreadable.length
    ? unreadable[0].reason ||
      "The downloaded book could not be read. Check its files and try again."
    : data?.grouping.content.groups.length === 0
      ? "No supported book files were found in this download."
      : !group
        ? "These files may contain several books. Choose a download containing only the requested book."
        : identified.length > 1
          ? "The files point to more than one catalog edition. We need a clearer release to avoid importing the wrong edition."
          : download.file_conflicts?.length
            ? download.file_conflicts[0]
            : issues.length
              ? "Some files could not be verified or contain conflicting information."
              : "The downloaded files do not agree with the book you requested.";
  const destinations =
    data?.destinations.filter(
      (item) =>
        item.medium === download.medium &&
        item.enabled &&
        item.publication_available,
    ) || [];
  const saved = destinations.filter(
    (item) =>
      item.backend_path === download.destination ||
      item.local_path === download.destination,
  );
  const needsDestination =
    destinations.length > 1 && !download.destination_id && saved.length !== 1;
  const destination =
    destinations.find((item) => item.id === destinationId) ||
    (download.destination_id
      ? destinations.find((item) => item.id === download.destination_id)
      : saved.length === 1
        ? saved[0]
        : destinations.length === 1
          ? destinations[0]
          : undefined);
  const [recovering, setRecovering] = useState(false);
  const inlineAudio =
    guide?.audioLanguage &&
    download.medium === "audio" &&
    languageOnly &&
    !blocked;
  const audioIndex =
    inlineAudio && group
      ? (inspection.snapshot?.files.findIndex(
          (file) =>
            file.state === "inspected" &&
            file.medium === "audio" &&
            !download.ignored_paths?.includes(file.path) &&
            group.files.some(
              (item) => item.role === "media" && item.path === file.path,
            ),
        ) ?? -1)
      : -1;
  useEffect(() => {
    if (!inlineAudio || audioIndex >= 0) return;
    const timer = window.setInterval(() => {
      void cache.invalidateQueries({ queryKey: ["inspection", inspection.id] });
      void cache.invalidateQueries({
        queryKey: ["download-review-context", inspection.id],
      });
    }, 10000);
    return () => window.clearInterval(timer);
  }, [inlineAudio, audioIndex, inspection.id, cache]);
  const decline = useMutation({
    mutationFn: async () =>
      result(
        await api.POST(
          "/api/organization/inspections/{inspection_id}/decline-audio",
          {
            params: { path: { inspection_id: inspection.id } },
            body: {
              attempt_id: download.attempt_id,
              inspection_revision: inspection.snapshot!.revision,
              grouping_revision: data!.grouping.revision,
              reviewed_language: language!,
            },
          },
        ),
      ),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["requests"] });
    },
  });
  const activeReview = useRef(false);
  useEffect(() => {
    activeReview.current = true;
    return () => {
      activeReview.current = false;
    };
  }, []);
  // Edition and plan writes reuse their frozen revisions. Import dispatch
  // must also reuse its original idempotency key if the response was lost.
  async function sendStep<T>(send: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await send();
        setRecovering(false);
        return response;
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          ![502, 504].includes(error.status)
        ) {
          setRecovering(false);
          throw error;
        }
        if (attempt >= 2) {
          setRecovering(false);
          throw new ApiError(
            "Bookadarr couldn’t confirm the import. Try again here when the server is available. You don’t need another download.",
            error.status,
          );
        }
        setRecovering(true);
        await new Promise((resolve) =>
          setTimeout(resolve, attempt ? 3000 : 1000),
        );
        if (!activeReview.current) throw error;
      }
    }
  }
  const confirm = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!prepared.current) {
        if (
          !data ||
          !group ||
          !destination ||
          blocked ||
          (!inlineAudio && !complete)
        )
          throw new Error("Refresh the review before importing.");
        const version =
          (!languageOnly && candidate?.version_id) ||
          (
            await sendStep(async () =>
              result(
                await api.POST(
                  "/api/organization/inspections/{inspection_id}/editions",
                  {
                    params: { path: { inspection_id: inspection.id } },
                    body: {
                      work_id: download.work_id,
                      ...(languageOnly ? { reviewed_language: language } : {}),
                      group_key: group.key,
                      grouping_revision: data.grouping.revision,
                    },
                  },
                ),
              ),
            )
          ).version_id;
        const plan = await sendStep(async () =>
          result(
            await api.POST(
              "/api/organization/inspections/{inspection_id}/plans",
              {
                params: { path: { inspection_id: inspection.id } },
                body: {
                  inspection_revision: inspection.snapshot!.revision,
                  grouping_revision: data.grouping.revision,
                  profile_revision: data.settings.revision,
                  include_covers: true,
                  destinations: { [download.medium]: destination.id },
                  selections: [
                    {
                      group_key: group.key,
                      work_id: download.work_id,
                      version_id: version,
                      full_content: true,
                      ...(languageOnly ? { reviewed_language: language } : {}),
                      contents_confirmed: false,
                      ...(!languageOnly && match?.status === "matched"
                        ? { match_revision: match.revision }
                        : {}),
                    },
                  ],
                },
              },
            ),
          ),
        );
        prepared.current = {
          plan,
          destination: { id: destination.id, revision: destination.revision },
          key: randomUUID(),
        };
      }
      const frozen = prepared.current;
      return sendStep(async () =>
        result(
          await api.POST("/api/organization/plans/{plan_id}/imports", {
            params: {
              path: { plan_id: frozen.plan.id },
              header: { "idempotency-key": frozen.key },
            },
            body: {
              plan_revision: frozen.plan.revision,
              destinations: { [download.medium]: frozen.destination },
            },
          }),
        ),
      );
    },
    onSuccess: async () => {
      if (inlineAudio) {
        void cache.invalidateQueries({ queryKey: ["requests"] });
        return;
      }
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["inspection", inspection.id] }),
        cache.invalidateQueries({ queryKey: ["requests"] }),
      ]);
    },
  });
  if (guide?.audioLanguage && context.isPending)
    return <p role="status">Loading audio…</p>;
  if (inlineAudio && inspection.snapshot && group) {
    if (
      confirm.isPending ||
      confirm.isSuccess ||
      decline.isPending ||
      decline.isSuccess
    )
      return (
        <AudioImportProgress
          run={confirm.data}
          declined={decline.isSuccess}
          declining={decline.isPending}
          finish={guide.finish!}
        />
      );
    const snapshot = inspection.snapshot;
    const index = audioIndex;
    if (index < 0)
      return (
        <p role="status">Waiting for audio. Bookadarr will check again.</p>
      );
    return (
      <section
        className="audio-language-review"
        aria-label="Check audio language"
      >
        <h3>Is this the language you want?</h3>
        <p className="muted">
          File: {languageName(language)} · Catalogue:{" "}
          {languageName(download.catalog_language)}
        </p>
        <DownloadPreview
          key={index}
          audio
          url={`/api/organization/inspections/${inspection.id}/preview/${index}?revision=${snapshot.revision}`}
          path={snapshot.files[index].path}
          close={guide.finish!}
          inlineActions={
            <>
              {needsDestination && (
                <label>
                  Library folder
                  <select
                    value={destinationId}
                    onChange={(event) => setDestinationId(event.target.value)}
                  >
                    <option value="">Choose a library folder</option>
                    {destinations.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.backend_path}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!needsDestination && !destination && (
                <p>
                  Check the audiobook folder in{" "}
                  <Link to="/settings#naming">Library settings</Link>.
                </p>
              )}
              <div className="audio-review-actions">
                <button
                  className="primary"
                  disabled={!destination}
                  onClick={() => confirm.mutate()}
                >
                  {prepared.current ? "Retry import" : "Confirm"}
                </button>
                {!prepared.current && (
                  <button onClick={() => decline.mutate()}>Decline</button>
                )}
              </div>
            </>
          }
        />
        <Notice error={confirm.error || decline.error} />
      </section>
    );
  }
  return (
    <section className="download-attention" aria-label="Download next step">
      {context.isPending ? (
        <Loading />
      ) : data ? (
        previewBlocked && languageOnly ? (
          <p role="status">
            The file isn’t available to check yet. Nothing has been imported.
          </p>
        ) : choosing ? (
          <>
            <h3>Which edition is this?</h3>
            <p>
              These files fit more than one catalogue edition. Pick the one you
              want this download filed under.
            </p>
            {!!match?.evidence.titles?.length && (
              <p className="download-file-title">
                <span>Title found in the files</span>
                <strong>{match.evidence.titles.join(" · ")}</strong>
              </p>
            )}
            <table className="edition-compare">
              <thead>
                <tr>
                  <th aria-label="Choose" />
                  <th>Edition</th>
                  <th>Narrator</th>
                  <th>Year</th>
                  <th>Language</th>
                </tr>
              </thead>
              <tbody>
                {identified.map((item) => (
                  <tr
                    key={item.version_id}
                    data-selected={picked === item.version_id}
                  >
                    <td>
                      <input
                        type="radio"
                        name="edition"
                        aria-label={`Use ${item.version_title || item.title}`}
                        checked={picked === item.version_id}
                        onChange={() => setPicked(item.version_id)}
                      />
                    </td>
                    <td>
                      {item.version_title || item.title}
                      <small>{(item.reasons ?? []).join(" · ")}</small>
                    </td>
                    <td>{(item.narrators ?? []).join(", ") || "—"}</td>
                    <td>{item.year ?? "—"}</td>
                    <td>{item.language || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="actions">
              <button
                className="primary"
                disabled={!picked}
                onClick={() => setEdition(picked)}
              >
                Use selected edition
              </button>
              {replacement}
            </div>
          </>
        ) : blocked ? (
          <>
            <h3>This download needs a closer look</h3>
            <p>{reason}</p>
            {!!match?.evidence.titles?.length && (
              <p className="download-file-title">
                <span>Title found in the files</span>
                <strong>{match.evidence.titles.join(" · ")}</strong>
              </p>
            )}
            <div className="actions">
              {!!unreadable.length && download.can_retry && (
                <button className="primary" disabled={retrying} onClick={retry}>
                  {retrying ? "Checking files…" : "Check files again"}
                </button>
              )}
              {!unreadable.length &&
                !group &&
                (data?.grouping.content.groups.length || 0) > 1 &&
                download.can_retry && (
                  <button
                    className="primary"
                    disabled={retrying}
                    onClick={retry}
                  >
                    {retrying ? "Checking download…" : "Continue automatically"}
                  </button>
                )}
              {replacement}
              {!guide && (
                <Link to={`/books/${download.work_id}?tab=manage`}>
                  Review book metadata
                </Link>
              )}
            </div>
          </>
        ) : download.can_retry && !reviewingFiles && !languageOnly ? (
          <>
            <h3>Finish checking the download</h3>
            <p role="status">
              {download.message ||
                "Check the completed files again and add them to your library."}
            </p>
            <div className="actions">
              <button className="primary" disabled={retrying} onClick={retry}>
                {retrying ? "Checking download…" : "Continue automatically"}
              </button>
              <button onClick={() => setReviewingFiles(true)}>
                Confirm completeness myself
              </button>
            </div>
          </>
        ) : (
          <>
            {guide?.confirming ? (
              <>
                <h3>Confirm import</h3>
                <p>
                  {languageOnly
                    ? `The file is tagged ${languageName(language)}. Confirm only if this is the language you want.`
                    : "Confirm that the file contains the complete book before adding it to your library."}
                </p>
              </>
            ) : (
              <>
                <h3>
                  {languageOnly
                    ? "Is the file in the right language?"
                    : "Do these files contain the whole book?"}
                </h3>
                <p>
                  {languageOnly
                    ? "Check the contents, not just the language tag. If the language is wrong, you can find another download."
                    : "Automatic checks could not tell whether every chapter is here. Preview the download, then confirm."}
                </p>
                <dl className="import-evidence">
                  {languageOnly && (
                    <div>
                      <dt>Language</dt>
                      <dd>
                        File: {languageName(language)} · Catalogue:{" "}
                        {languageName(download.catalog_language)}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Edition</dt>
                    <dd>
                      {candidate && !languageOnly
                        ? candidate.version_title || candidate.title
                        : "Taken from the files"}
                    </dd>
                  </div>
                </dl>
              </>
            )}
            {guide && !guide.confirming ? (
              <div className="actions">
                <button className="primary" onClick={guide.advance}>
                  {languageOnly
                    ? "The language is correct"
                    : "Continue to confirmation"}
                </button>
                {replacement}
              </div>
            ) : (
              <>
                <label className="download-complete-check">
                  <input
                    type="checkbox"
                    checked={complete}
                    disabled={confirm.isPending || !!prepared.current}
                    onChange={(event) => setComplete(event.target.checked)}
                  />
                  <span>
                    {languageOnly
                      ? "I’ve checked the file. The language is correct and the book is complete."
                      : "These files contain the complete book"}
                  </span>
                </label>
                {needsDestination && (
                  <label className="download-destination">
                    Library folder
                    <select
                      value={destinationId}
                      onChange={(event) => setDestinationId(event.target.value)}
                    >
                      <option value="">Choose a library folder</option>
                      {destinations.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.backend_path}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {(!destinations.length ||
                  (download.destination_id && !destination)) && (
                  <p>
                    Connect a library folder in{" "}
                    <Link to="/settings#naming">Library settings</Link> to
                    continue.
                  </p>
                )}
                <div className="actions">
                  {guide && (
                    <button
                      disabled={confirm.isPending || !!prepared.current}
                      onClick={() => {
                        setComplete(false);
                        guide.back();
                      }}
                    >
                      Back to review
                    </button>
                  )}
                  <button
                    className="primary"
                    disabled={!destination || !complete || confirm.isPending}
                    onClick={() => confirm.mutate()}
                  >
                    {confirm.isPending && recovering
                      ? "Reconnecting…"
                      : confirm.isPending
                        ? "Adding to library…"
                        : prepared.current ||
                            (confirm.error instanceof ApiError &&
                              [502, 504].includes(confirm.error.status))
                          ? "Retry import"
                          : languageOnly
                            ? "Confirm and import"
                            : "Add to library"}
                  </button>
                  {replacement}
                </div>
              </>
            )}
          </>
        )
      ) : null}
      <Notice error={context.error || confirm.error} />
      {context.isError && (
        <button
          disabled={context.isFetching}
          onClick={() => void context.refetch()}
        >
          {context.isFetching ? "Refreshing…" : "Refresh review"}
        </button>
      )}
    </section>
  );
}
