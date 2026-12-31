import InfiniteScroll from "../components/InfiniteScroll";
import SourceReleaseDownload from "../components/SourceReleaseDownload";
import { Info, LoaderCircle, Search as SearchIcon } from "lucide-react";
import SourceReleaseDetails, {
  ReleaseTags,
} from "../components/SourceReleaseDetails";
import { transferSize } from "./DownloadConstraints";
import { useContext, useEffect, useRef, useState } from "react";
import { ReviewGuide } from "../components/ReviewGuide";
import { plainSource } from "../magazineText";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearchParams } from "react-router-dom";
import { api, result, type Auth } from "../api/client";
import { canStartDownload } from "../permissions";
import type { components } from "../api/schema";
import { Notice } from "../components";
import { randomUUID } from "../randomUUID";

function useCanDownloadRelease() {
  const { data: session } = useQuery<Auth | null>({
    queryKey: ["session"],
    enabled: false,
  });
  return (medium?: string | null) =>
    canStartDownload(
      session?.user.permissions,
      session?.user.role,
      medium === "ebook" || medium === "audio" ? medium : undefined,
    );
}

type Work = components["schemas"]["WorkView"];
type Search = components["schemas"]["BookSearchView"];

// Download links and seeder counts go out of date, so results are renewed after this.
const RESULT_LIFETIME = 25 * 60_000;

function renewalTime(data: Search) {
  const observed = data.sources
    .map((source) => Date.parse(source.observed_at || ""))
    .filter(Number.isFinite);
  const expiry = Date.parse(data.expires_at);
  return data.status === "completed" && observed.length
    ? Math.min(expiry, Math.max(...observed) + RESULT_LIFETIME)
    : expiry;
}

export default function BookSources({
  work,
  canAcquire,
  guided,
}: {
  work: Pick<Work, "id">;
  guided?: { requestId: string; slot: "ebook" | "audio" };
  canAcquire: boolean;
}) {
  const guide = useContext(ReviewGuide);
  const confirming = guided && guide?.confirming;
  const cache = useQueryClient();
  const canDownload = useCanDownloadRelease();
  const [params] = useSearchParams();
  // Let the API choose the same short-title default used by Quick Add.
  const [q, setQ] = useState("");
  const requestedMedium =
    guided?.slot ??
    (params.get("request") &&
    ["ebook", "audio"].includes(params.get("slot") || "")
      ? params.get("slot")!
      : null);
  const [medium, setMedium] = useState(requestedMedium || "all");

  const initial = useRef(false);
  const key = useRef(randomUUID());
  const requestId = guided?.requestId ?? params.get("request");
  const queryKey = ["book-sources", work.id, requestId, requestedMedium];
  const request = useQuery({
    queryKey: ["source-request", requestId],
    enabled: !!requestId,
    queryFn: async () =>
      result(
        await api.GET("/api/requests/{intent_id}", {
          params: { path: { intent_id: requestId! } },
        }),
      ),
  });
  const profiles = useQuery({
    queryKey: ["release-profiles"],
    queryFn: async () => result(await api.GET("/api/acquisition/profiles")),
  });
  const search = useQuery({
    queryKey,
    queryFn: async () =>
      result(
        await api.GET("/api/catalog/works/{work_id}/source-searches/latest", {
          params: {
            path: { work_id: work.id },
            query: { request_id: requestId || undefined },
          },
        }),
      ),
    refetchInterval: (query) =>
      query.state.data?.status !== "completed"
        ? 1500
        : query.state.data.items.some(
              (item) =>
                item.download &&
                [
                  "preparing",
                  "queued",
                  "downloading",
                  "downloaded",
                  "needs-review",
                ].includes(item.download.state),
            )
          ? 3000
          : false,
  });
  const chosen =
    profiles.data?.find(
      (p) =>
        (p.id || "") ===
        (request.data?.release_policy
          ? request.data.release_policy.id || ""
          : (search.data?.profile.id ?? "")),
    ) || profiles.data?.[0];
  const begin = useMutation({
    mutationFn: async (offset: number) =>
      result(
        await api.POST("/api/catalog/works/{work_id}/source-searches", {
          params: {
            path: { work_id: work.id },
            header: { "idempotency-key": key.current },
          },
          body: {
            q: q || undefined,
            request_id: requestId,
            medium,
            offset,
            profile_id: chosen?.id,
            profile_generation: chosen?.generation,
            profile_effective_revision: chosen?.effective_revision,
          },
        }),
      ),
    onSuccess: async (value) => {
      key.current = randomUUID();
      // A poll still in flight would put the previous search back and stop polling.
      await cache.cancelQueries({ queryKey });
      setQ(value.query);
      cache.setQueryData(queryKey, value);
    },
  });
  useEffect(() => {
    if (
      search.isSuccess &&
      search.data &&
      (!requestId || search.data.request_id === requestId) &&
      (!requestedMedium || search.data.medium === requestedMedium) &&
      !initial.current
    ) {
      initial.current = true;
      setQ(search.data.query);
      setMedium(search.data.medium);
    }
    if (
      search.isSuccess &&
      (search.data === null ||
        (!!requestId && search.data?.request_id !== requestId) ||
        (!!requestedMedium && search.data?.medium !== requestedMedium)) &&
      (!requestId || request.isSuccess) &&
      profiles.isSuccess &&
      !initial.current
    ) {
      initial.current = true;
      begin.mutate(0);
    }
  }, [
    search.isSuccess,
    search.data,
    profiles.isSuccess,
    requestId,
    requestedMedium,
    request.isSuccess,
    begin,
  ]);
  const data =
    (!requestId || search.data?.request_id === requestId) &&
    (!guided || search.data?.medium === guided.slot)
      ? search.data
      : null;
  const busy = begin.isPending || (data && data.status !== "completed");
  const ready =
    !!profiles.data && (!requestId || request.isSuccess) && !!q.trim();
  const renewed = useRef<string | null>(null);
  useEffect(() => {
    if (
      confirming ||
      !data ||
      !ready ||
      begin.isPending ||
      renewed.current === data.id
    )
      return;
    const renew = () => {
      // One attempt per search, and none while the page is in the background.
      if (
        document.hidden ||
        renewed.current === data.id ||
        Date.now() < renewalTime(data)
      )
        return;
      renewed.current = data.id;
      key.current = randomUUID();
      begin.mutate(0);
    };
    renew();
    const timer = window.setInterval(renew, 15_000);
    document.addEventListener("visibilitychange", renew);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [data, ready, begin.isPending, begin.mutate, confirming]);
  // The release list sits below the book details, out of sight on a phone.
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!guided) section.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <section
      ref={section}
      className="book-sources"
      aria-label="Book download sources"
    >
      <Notice
        error={search.error || profiles.error || request.error || begin.error}
      />
      {!confirming && (
        <form
          className="source-search-toolbar compact-source-search"
          onSubmit={(event) => {
            event.preventDefault();
            key.current = randomUUID();
            begin.mutate(0);
          }}
        >
          <label>
            <span className="sr-only">Release medium</span>
            <select
              disabled={!!guided}
              value={medium}
              onChange={(event) => setMedium(event.target.value)}
            >
              <option value="all">Ebook and audiobook</option>
              <option value="ebook">Ebook</option>
              <option value="audio">Audiobook</option>
            </select>
          </label>
          <button
            aria-label="Refresh source results"
            className="primary"
            disabled={
              !!busy ||
              !profiles.data ||
              (!!requestId && !request.isSuccess) ||
              (!guided && !q.trim())
            }
          >
            <SearchIcon size={16} /> Search
          </button>
        </form>
      )}
      {(begin.isPending || (!data && search.isPending)) && (
        <p className="source-searching" role="status">
          <LoaderCircle
            size={16}
            className="source-download-spinner"
            aria-hidden
          />
          {data ? "Refreshing results…" : "Starting search…"}
        </p>
      )}
      {data && (
        <Results
          guidedSlot={guided?.slot}
          key={data.id}
          data={data}
          canAcquire={canAcquire}
          canDownload={canDownload}
          refreshing={
            !!busy || !profiles.data || (!!requestId && !request.isSuccess)
          }
          onRefresh={() => {
            key.current = randomUUID();
            begin.mutate(0);
          }}
        />
      )}
      {!confirming && data?.sources.some((source) => source.has_more) && (
        <button
          disabled={!!busy || data.offset >= 10000}
          onClick={() => {
            key.current = randomUUID();
            begin.mutate(data.offset + 50);
          }}
        >
          Next source page
        </button>
      )}
    </section>
  );
}

function Results({
  guidedSlot,
  data,
  canAcquire,
  canDownload,
  refreshing,
  onRefresh,
}: {
  guidedSlot?: "ebook" | "audio";
  data: Search;
  canAcquire: boolean;
  canDownload: (medium?: string | null) => boolean;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  const guide = useContext(ReviewGuide);
  const [selected, select] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const currentParams = useRef(params);
  const [view, setView] = useState(params);
  useEffect(() => {
    currentParams.current = params;
    setView(params);
  }, [params]);
  const updateView = (values: Record<string, string | null>) => {
    const next = new URLSearchParams(currentParams.current);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    currentParams.current = next;
    setView(next);
    setParams(next, {
      replace: true,
      preventScrollReset: true,
      state: location.state,
    });
  };
  const reviewContext = (item: Search["items"][number]) => {
    if (item.release.source === "slskd") return undefined;
    const context = new URLSearchParams({
      work: data.work_id,
      search: data.id,
    });
    if (data.request_id) context.set("request", data.request_id);
    const slot = params.get("slot") || item.release.medium;
    if (slot) context.set("slot", slot);
    if (data.profile.id) context.set("profile", data.profile.id);
    context.set("profile_generation", String(data.profile.generation));
    if (data.profile.effective_revision)
      context.set(
        "profile_effective_revision",
        data.profile.effective_revision,
      );
    return context.toString();
  };
  useEffect(() => {
    const next = Math.min(
      ...[data.expires_at, ...data.items.map((item) => item.expires_at)]
        .map(Date.parse)
        .filter((expiry) => expiry > now),
    );
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(0, next - Date.now()) + 1, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [data, now]);
  const unavailableReason = (item: Search["items"][number]) =>
    data.stale_identity
      ? "Book details changed"
      : Date.parse(item.expires_at) <= now
        ? "Search result expired"
        : !item.current_connection
          ? "Source settings changed"
          : null;
  const expired = Date.parse(data.expires_at) <= now;
  const totalSources = data.sources.length;
  const completedSources = data.sources.filter(
    (source) => source.state === "completed" || source.state === "failed",
  ).length;
  const progress = totalSources
    ? data.status === "completed"
      ? 100
      : Math.round((completedSources / totalSources) * 100)
    : 0;
  const searchingNow = data.sources.some(
    (source) => source.state === "running",
  );
  const needsRefresh =
    expired || data.items.some((item) => unavailableReason(item));
  const pageIndex = Math.max(
    0,
    Math.min(10000, Number(view.get("releasePage")) || 0),
  );
  const setPageIndex = (value: number | ((n: number) => number)) =>
    updateView({
      releasePage: String(
        typeof value === "function" ? value(pageIndex) : value,
      ),
    });
  const detailId = view.get("release");
  const setDetailId = (value: string | null) => updateView({ release: value });
  const detailIndex = data.items.findIndex((item) => item.id === detailId);
  const detailItem = data.items[detailIndex];
  const squash = (value: string) =>
    value
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const wanted = ` ${squash(data.query || "")} `;
  const namesBook = (item: Search["items"][number]) =>
    wanted.trim().length < 2 ||
    [item.release.title, item.release.raw_title].some(
      (value) => !!value && ` ${squash(value)} `.includes(wanted),
    );
  const available = data.items
    .map((item, rank) => ({ item, rank }))
    .filter(
      ({ item }) =>
        (!guidedSlot || item.release.medium === guidedSlot) &&
        !unavailableReason(item) &&
        !item.assessment.blocked.length,
    );
  const named = available.filter(
    ({ item }) => namesBook(item) || item.download,
  );
  // When nothing names the book, plausible matches are better than an empty list.
  const filtered = named.length
    ? named
    : available.filter(({ item }) => item.assessment.identity !== "unmatched");
  const visibleCount = (pageIndex + 1) * 50;
  if (guidedSlot && guide) {
    const format = guidedSlot === "audio" ? "Audiobook" : "Ebook";
    const rows = guide.confirming
      ? filtered.filter(({ item }) => item.id === selected)
      : filtered;
    return (
      <>
        <h3>{guide.confirming ? "Confirm download" : "Choose a release"}</h3>
        {data.status !== "completed" ? (
          <p role="status">Searching for {format.toLowerCase()} releases…</p>
        ) : !rows.length || expired ? (
          <p role="status">
            {guide.confirming
              ? "This release is no longer available. Go back and search again."
              : "No available matches. Search again to refresh the results."}
          </p>
        ) : !canDownload(guidedSlot) ? (
          <p>Ask an administrator to download this format.</p>
        ) : (
          rows.map(({ item }) => (
            <div className="guide-release" key={item.id}>
              <div>
                <strong>{plainSource(item.release.title)}</strong>
                <small>
                  {[
                    format,
                    item.release.formats?.join(", ").toUpperCase(),
                    item.release.size_bytes == null
                      ? null
                      : transferSize(item.release.size_bytes),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </div>
              {guide.confirming ? (
                <SourceReleaseDownload
                  showLabel
                  searchId={data.id}
                  resultId={item.id}
                  title={item.release.title}
                  source={item.release.source}
                  download={item.download}
                  possibleCollection={item.possible_collection}
                  disabled={refreshing || !canAcquire}
                />
              ) : (
                <button
                  disabled={
                    refreshing ||
                    !canAcquire ||
                    !!item.download?.prevent_download
                  }
                  onClick={() => {
                    select(item.id);
                    guide.advance();
                  }}
                >
                  {item.download?.prevent_download
                    ? "Already selected"
                    : "Select"}
                </button>
              )}
            </div>
          ))
        )}
        {guide.confirming && (
          <div className="guide-actions">
            <button onClick={guide.back}>Back to results</button>
          </div>
        )}
      </>
    );
  }
  // The top result in preferred order that is clearly this book and ready to download.
  const best =
    data.status === "completed" && canAcquire
      ? data.items.find(
          (item) =>
            item.assessment.identity !== "unmatched" &&
            !item.assessment.blocked.length &&
            !unavailableReason(item) &&
            !item.possible_collection &&
            canDownload(item.release.medium),
        )
      : undefined;
  const showAll = !best || view.get("releaseAll") === "1";
  return (
    <>
      {totalSources > 0 && (
        <section className="source-progress" aria-label="Search progress">
          <div className="source-progress-heading">
            <strong className="source-searching" role="status">
              {data.status !== "completed" && (
                <LoaderCircle
                  size={16}
                  className="source-download-spinner"
                  aria-hidden
                />
              )}
              {data.status === "completed"
                ? "Search complete"
                : searchingNow || completedSources
                  ? "Searching…"
                  : "Waiting to start…"}
            </strong>
            <span>{progress}%</span>
          </div>
          <progress value={progress} max={100} aria-label="Search completion" />
          <p>
            {filtered.length} {filtered.length === 1 ? "result" : "results"}{" "}
            found
          </p>
        </section>
      )}
      {!data.items.length &&
        data.sources
          .filter((source) => source.state === "failed")
          .map((source) => (
            <p className="notice error" key={source.key}>
              {source.name}: {source.message}
            </p>
          ))}
      {!data.sources.length && (
        <p className="notice">
          Connect a download source in Settings to find releases.
        </p>
      )}
      {data.status === "completed" &&
        !!data.sources.length &&
        !data.items.length &&
        !expired && (
          <div className="source-refresh-notice" role="status">
            <div>
              <strong>No releases found</strong>
            </div>
            <button disabled={refreshing} onClick={onRefresh}>
              {refreshing ? "Searching…" : "Retry"}
            </button>
          </div>
        )}
      {data.stale_identity && (
        <p className="notice error">
          The catalog identity or series evidence changed. Refresh the search
          before inspecting a result.
        </p>
      )}
      {needsRefresh && !data.stale_identity && (
        <div className="source-refresh-notice" role="status">
          <div>
            <strong>
              {expired
                ? "Search results expired"
                : "Some results need refreshing"}
            </strong>
            <p>
              {expired
                ? "Results refresh by themselves every 25 minutes while this page is open."
                : "A result expired or its source settings changed. Refresh to get current download links."}
            </p>
          </div>
          <button disabled={refreshing} onClick={onRefresh}>
            {refreshing ? "Refreshing…" : "Refresh results"}
          </button>
        </div>
      )}
      {best && (
        <section className="panel source-best" aria-label="Best match">
          <div className="source-best-heading">
            <p className="eyebrow">Best match</p>
            {best.assessment.identity === "possible" && (
              <span className="source-best-check">Check the details</span>
            )}
          </div>
          <h3>{best.release.title}</h3>
          <p className="source-best-meta">
            {[
              best.release.authors?.join(", "),
              best.release.narrators?.length
                ? `Narrated by ${best.release.narrators.join(", ")}`
                : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="source-best-facts muted">
            {[
              best.release.medium === "audio"
                ? "Audiobook"
                : best.release.medium === "ebook"
                  ? "Ebook"
                  : "",
              best.release.formats?.join(", ").toUpperCase(),
              best.release.size_bytes == null
                ? ""
                : transferSize(best.release.size_bytes),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {best.assessment.explanation.some(
            (reason) =>
              !/^Source:|seeders|^Seed count|popularity|completed downloads/i.test(
                reason,
              ),
          ) && (
            <ul className="source-best-reasons">
              {best.assessment.explanation
                .filter(
                  (reason) =>
                    !/^Source:|seeders|^Seed count|popularity|completed downloads/i.test(
                      reason,
                    ),
                )
                .slice(0, 3)
                .map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
            </ul>
          )}
          <div className="source-best-download">
            <SourceReleaseDownload
              showLabel
              label="Download this one"
              reviewContext={reviewContext(best)}
              key={best.download?.operation_id || "unselected"}
              searchId={data.id}
              resultId={best.id}
              source={best.release.source}
              title={best.release.title}
              download={best.download}
              offerWedge={
                best.release.source === "mam" &&
                !best.release.freeleech &&
                !best.release.personal_freeleech
              }
              disabled={false}
            />
            <button type="button" onClick={() => setDetailId(best.id)}>
              <Info size={16} aria-hidden /> File info
            </button>
          </div>
          <div className="actions source-best-more">
            {!showAll && filtered.length > 1 && (
              <button
                type="button"
                onClick={() => updateView({ releaseAll: "1" })}
              >
                Show all {filtered.length} results
              </button>
            )}
          </div>
        </section>
      )}
      {showAll && (
        <>
          <p className="sr-only" aria-live="polite">
            {data.items.length} releases
            {filtered.length > 0
              ? ` · showing ${1}–${Math.min(visibleCount, filtered.length)}`
              : ""}
          </p>
          {data.status === "completed" &&
            data.items.length > 0 &&
            !needsRefresh &&
            !filtered.length && (
              <div className="source-refresh-notice" role="status">
                <div>
                  <strong>No matching releases found</strong>
                </div>
                <button disabled={refreshing} onClick={onRefresh}>
                  {refreshing ? "Searching…" : "Retry"}
                </button>
              </div>
            )}
          {!!filtered.length && (
            <div
              className="source-table-scroll"
              role="region"
              aria-label="Source releases"
              tabIndex={0}
            >
              <table className="source-table">
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Author(s)</th>
                    <th scope="col">Narrators</th>
                    <th scope="col">Size</th>
                    <th scope="col">Format</th>
                    <th scope="col">Tags</th>
                    <th scope="col">Status / actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, visibleCount).map(({ item, rank }) => (
                    <tr
                      className="source-release"
                      key={item.id}
                      aria-label={item.release.title}
                    >
                      <td className="release-title-cell">
                        <button
                          className="release-title-button"
                          onClick={() => setDetailId(item.id)}
                        >
                          {item.release.title}
                        </button>
                        <small>
                          #{rank + 1}
                          {item.assessment.identity === "possible"
                            ? " · Needs checking"
                            : item.assessment.identity === "unmatched"
                              ? " · Unmatched"
                              : ""}
                          {unavailableReason(item)
                            ? ` · ${unavailableReason(item)}`
                            : item.assessment.blocked.length
                              ? " · Blocked"
                              : ""}
                        </small>
                      </td>
                      <td data-label="Authors">
                        {item.release.authors?.join(", ") || "—"}
                      </td>
                      <td data-label="Narrators">
                        {item.release.narrators?.join(", ") || "—"}
                      </td>
                      <td data-label="Size" className="release-numeric">
                        {item.release.size_bytes == null
                          ? "Unknown"
                          : transferSize(item.release.size_bytes)}
                      </td>
                      <td data-label="Format">
                        <span className="release-format">
                          {item.release.formats?.join(", ").toUpperCase() ||
                            (item.release.medium === "audio"
                              ? "Audiobook"
                              : item.release.medium === "ebook"
                                ? "Ebook"
                                : "Unknown")}
                        </span>
                      </td>
                      <td data-label="Tags">
                        <ReleaseTags release={item.release} />
                        {item.release.source === "mam" &&
                          !item.release.freeleech &&
                          !item.release.vip && <span className="muted">—</span>}
                      </td>
                      <td className="source-actions-cell">
                        <div className="source-row-actions">
                          {canAcquire && canDownload(item.release.medium) && (
                            <SourceReleaseDownload
                              showLabel
                              row
                              possibleCollection={item.possible_collection}
                              reviewContext={reviewContext(item)}
                              key={item.download?.operation_id || "unselected"}
                              searchId={data.id}
                              resultId={item.id}
                              source={item.release.source}
                              title={item.release.title}
                              download={item.download}
                              offerWedge={
                                item.release.source === "mam" &&
                                !item.release.freeleech &&
                                !item.release.personal_freeleech
                              }
                              disabled={
                                !!unavailableReason(item) ||
                                item.assessment.blocked.length > 0
                              }
                              disabledReason={
                                unavailableReason(item)
                                  ? `${unavailableReason(item)}. Refresh results to download.`
                                  : undefined
                              }
                            />
                          )}
                          <button
                            className="release-file-info"
                            aria-label={`File info for ${item.release.title}`}
                            title="File info"
                            onClick={() => setDetailId(item.id)}
                          >
                            <Info size={16} aria-hidden="true" /> File info
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {detailItem && (
        <SourceReleaseDetails
          item={detailItem}
          workId={data.work_id}
          reviewContext={reviewContext(detailItem)}
          rank={detailIndex}
          searchId={data.id}
          close={() => setDetailId(null)}
          canAcquire={canAcquire && canDownload(detailItem.release.medium)}
          disabled={
            !!unavailableReason(detailItem) ||
            detailItem.assessment.blocked.length > 0
          }
        />
      )}
      <InfiniteScroll
        query={{
          hasNextPage: showAll && visibleCount < filtered.length,
          isFetching: refreshing,
          isFetchNextPageError: false,
          fetchNextPage: async () => setPageIndex((n) => n + 1),
        }}
      />
    </>
  );
}
