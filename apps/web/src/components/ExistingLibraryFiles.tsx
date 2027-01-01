import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import AssetMatchForm from "./AssetMatchForm";

import { fetchListenBook } from "../api/reader";
import { runningTime } from "./importComparison";

export default function ExistingLibraryFiles({
  item,
  destination,
}: {
  item?: components["schemas"]["PlannedItem"];
  destination?: components["schemas"]["DestinationView"];
}) {
  const [matching, setMatching] = useState(false);
  // The plan starts with a virtual medium root. Publication uses only the
  // remaining components beneath the selected library's physical root.
  const relative = item?.folder?.split("/").slice(1).join("/");
  const root = destination?.backend_path?.replace(/\/+$/, "");
  const folder = relative && root !== undefined ? root + "/" + relative : null;
  const library = destination?.library_id;
  const medium = item?.medium;
  const work = item?.work_id;
  const lookup = useQuery({
    queryKey: ["assets", "import-folder", library, work, medium, folder],
    enabled: !!(
      library &&
      work &&
      folder &&
      destination?.workflow !== "bookdrop"
    ),
    retry: false,
    queryFn: async ({ signal }) => {
      if (
        !library ||
        !work ||
        !folder ||
        (medium !== "audio" && medium !== "ebook")
      )
        return [];
      const data = result(
        await api.GET("/api/library/assets", {
          signal,
          params: {
            query: {
              library_id: library,
              work_id: work,
              medium,
              state: "present",
              limit: 100,
            },
          },
        }),
      );
      return data.items.filter(
        (asset) =>
          asset.library_id === library &&
          asset.work_ids.includes(work) &&
          asset.medium === medium &&
          asset.state === "present" &&
          asset.files?.some(
            (file) => file.path.slice(0, file.path.lastIndexOf("/")) === folder,
          ),
      );
    },
  });
  const assets = lookup.data ?? [];
  const files = assets
    .flatMap((asset) => asset.files ?? [])
    .filter(
      (file) => file.path.slice(0, file.path.lastIndexOf("/")) === folder,
    );
  const asset = assets.length === 1 ? assets[0] : undefined;
  const recording = useQuery({
    queryKey: ["library-file-details", asset?.id, asset?.last_seen_at],
    enabled:
      !!asset &&
      medium === "audio" &&
      files.length === 1 &&
      asset.files?.length === 1 &&
      /\.m4b$/i.test(files[0].path),
    queryFn: ({ signal }) => fetchListenBook(asset!.id, signal),
    retry: false,
    staleTime: 60000,
  });
  const track =
    recording.data?.asset_id === asset?.id &&
    recording.data?.tracks.length === 1
      ? recording.data.tracks[0]
      : null;
  const duration = runningTime([track?.duration]);
  const reviewable =
    asset?.match_status === "needs-review" &&
    asset.match_revision &&
    !asset.collection &&
    asset.work_ids.length === 1;
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <strong>Library folder already in use</strong>
      <p role="status">
        Bookadarr paused the import to avoid overwriting the existing files.
      </p>
      {lookup.isFetching ? (
        <p>Checking the library folder…</p>
      ) : files.length ? (
        <>
          <strong>Already in this folder</strong>
          <p>
            {files.length === 1
              ? files[0].path.split("/").pop()
              : `${files.length} files`}
            {duration && ` · ${duration}`}
            {!!track?.chapters?.length &&
              ` · ${track.chapters.length} chapters`}
          </p>
          {track && (
            <p>
              One M4B file can contain the whole audiobook. The number of files
              doesn’t tell you whether any audio is missing.
            </p>
          )}
          {asset?.match_status === "needs-review" && (
            <p>
              Bookadarr hasn’t confirmed that this is the right{" "}
              {medium === "audio" ? "recording" : "edition"}.
            </p>
          )}
          {asset?.read_issues?.includes("narrators") && (
            <p>The narrator details couldn’t be read reliably.</p>
          )}
          {reviewable &&
            asset &&
            (matching ? (
              <AssetMatchForm asset={asset} close={() => setMatching(false)} />
            ) : (
              <button type="button" onClick={() => setMatching(true)}>
                Review existing copy
              </button>
            ))}
        </>
      ) : (
        <p>
          Bookadarr couldn’t identify the existing files. Check{" "}
          {relative || "the library folder"} before retrying.
        </p>
      )}
      {files.length > 0 && (
        <p className="muted">
          Retry only if the folder is free. Stopping this import keeps both the
          download and the existing files.
        </p>
      )}
    </div>
  );
}
