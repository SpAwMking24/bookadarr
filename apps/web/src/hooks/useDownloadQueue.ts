import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { api, result } from "../api/client";
import { plainRequest } from "../api/readingApps";
import type { MagazineDownload } from "../pages/MagazineDownloads";
import type { RequestFilter } from "../pages/requestFilters";
import type { QueueGroup } from "./useRequestBoard";

const shown: Partial<Record<RequestFilter, MagazineDownload["state"][]>> = {
  open: ["downloading", "queued", "failed"],
  downloading: ["downloading", "queued", "failed"],
  attention: ["failed"],
};

export const issueGroup = ({ state, retry_at }: MagazineDownload) =>
  state === "downloading"
    ? "downloading"
    : state === "failed" && !retry_at
      ? "review"
      : "waiting";

// The sidebar owns polling. Downloads subscribes to the same cached snapshot.
export function useDownloadQueue(
  admin: boolean,
  status: RequestFilter,
  poll?: "fast" | "slow",
) {
  const preview = poll !== "slow";
  const client = useQueryClient();
  const other = client.getQueryState<components["schemas"]["QueueSnapshot"]>([
    "requests",
    "counts",
    !preview,
  ]);
  const { data: counts, dataUpdatedAt } = useQuery({
    queryKey: ["requests", "counts", preview],
    // Reuse just the previous counts when opening Downloads, not stale titles.
    placeholderData:
      other && Date.now() - other.dataUpdatedAt < 60_000
        ? other.data
        : undefined,
    staleTime: 3000,
    queryFn: async () =>
      result(
        await api.GET("/api/requests/counts", {
          params: { query: { preview } },
        }),
      ),
    refetchInterval: (query) => {
      if (!poll) return false;
      if (poll === "slow") return 60000;
      const snapshot = query.state.data;
      return snapshot?.downloading || snapshot?.importing ? 3000 : 10000;
    },
    retry: false,
  });
  const { data } = useQuery({
    queryKey: ["magazines", "downloads"],
    staleTime: 3000,
    queryFn: () => plainRequest<MagazineDownload[]>("/magazines/downloads"),
    refetchInterval: poll ? (poll === "fast" ? 10000 : 60000) : false,
    enabled: admin,
    retry: false,
  });
  const all =
    admin && Array.isArray(data)
      ? data.filter((item) => shown.open!.includes(item.state))
      : [];
  const issues =
    status === "open"
      ? all
      : all.filter((item) =>
          status === "attention"
            ? issueGroup(item) === "review"
            : shown[status]?.includes(item.state),
        );
  const countFor = (key: QueueGroup | "active") =>
    (counts?.[key] ?? 0) +
    all.filter((item) => key === "active" || issueGroup(item) === key).length;
  return {
    issues,
    countFor,
    preview: Date.now() - dataUpdatedAt < 30_000 ? counts?.preview : undefined,
  };
}
