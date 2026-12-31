import type { components } from "../api/schema";
import { useEffect } from "react";
import { api, result } from "../api/client";
import { liveDownloadStates } from "../pages/requestStatus";
import { nextRequestOffset, type RequestFilter } from "../pages/requestFilters";
import { usePagedQuery } from "./usePagedQuery";

type Request = components["schemas"]["RequestView"];
export type QueueGroup = Exclude<
  keyof components["schemas"]["QueueSnapshot"],
  "active" | "preview"
>;

function inProgress(request: Request) {
  return request.targets.some(
    (target) =>
      ["queued", "running", "searching", "scheduled"].includes(
        target.selection_status || "",
      ) ||
      (target.attempt_state && liveDownloadStates.has(target.attempt_state)) ||
      ["queued", "inspecting", "importing"].includes(target.import_state || ""),
  );
}

export function useRequestBoard(
  status: RequestFilter,
  sort: "newest" | "title",
  q: string,
) {
  const requests = usePagedQuery({
    queryKey: ["requests", "board", status, sort, q],
    queryFn: async (offset, signal) =>
      result(
        await api.GET("/api/requests", {
          signal,
          params: {
            query: {
              offset,
              limit: status === "open" ? (offset ? 100 : 20) : 10,
              sort,
              q: q || undefined,
              status: status === "all" ? "open" : status,
            },
          },
        }),
      ),
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) => page.items.some(inProgress))
        ? query.state.data.pages.length > 1
          ? 10000
          : 3000
        : 15000,
    staleTime: 3000,
    gcTime: 10 * 60_000,
    retry: false,
    initial: 0,
    next: (page, pages, requested) => nextRequestOffset(page, pages, requested),
  });
  // Fill the same active table in the background, independent of which filter
  // is selected. Never cancel an in-flight page when the visible rows change.
  const { hasNextPage, isFetching, isError, fetchNextPage } = requests;
  useEffect(() => {
    if (status === "open" && hasNextPage && !isFetching && !isError)
      void fetchNextPage({ cancelRefetch: false });
  }, [
    status,
    hasNextPage,
    isFetching,
    isError,
    fetchNextPage,
    requests.data?.items.length,
  ]);
  const seen = new Set<string>();
  // Requests whose every format is verified in the library are tidied away.
  const visible = (requests.data?.items ?? []).filter((request) => {
    if (seen.has(request.id)) return false;
    seen.add(request.id);
    return (
      status === "library" ||
      !(
        request.targets.length > 0 &&
        request.targets.every((target) => target.state === "satisfied") &&
        request.reasons.some((reason) => reason.active) &&
        request.approval_status !== "pending" &&
        request.approval_status !== "declined"
      )
    );
  });
  const data = requests.data;
  const bounded = !!data?.total_bounded;
  const total =
    !data || bounded
      ? visible.length
      : Math.max(
          visible.length,
          data.total - (data.items.length - visible.length),
        );
  return { requests, visible, total, bounded };
}
