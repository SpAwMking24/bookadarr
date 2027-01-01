import { useContext, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, result } from "../api/client";
import { fetchListenBook } from "../api/reader";
import type { components } from "../api/schema";
import { Notice } from "../components";
import { useAssetMatch } from "./AssetMatchForm";
import { ReviewGuide } from "./ReviewGuide";
import { runningTime } from "./importComparison";

type Props = {
  assetId: string;
  request: components["schemas"]["RequestView"];
  onDone: () => void;
};

export default function PreDownloadReview(props: Props) {
  const copy = useQuery({
    queryKey: ["assets", "possible-copy", props.assetId],
    queryFn: async ({ signal }) =>
      result(
        await api.GET("/api/library/assets", {
          signal,
          params: {
            query: {
              asset_id: props.assetId,
              state: "present",
              needs_review: true,
            },
          },
        }),
      ).items.find((item) => item.id === props.assetId) ?? null,
    retry: false,
  });
  if (copy.isLoading) return <p role="status">Checking the existing file…</p>;
  const asset = copy.data;
  if (!asset?.match_revision || asset.collection || !asset.files?.length)
    return (
      <div>
        <p role="alert">
          {copy.isError
            ? "Bookadarr couldn’t load the existing file."
            : "This copy is no longer available for review."}
        </p>
        {copy.isError && (
          <button
            disabled={copy.isFetching}
            onClick={() => void copy.refetch()}
          >
            Retry file check
          </button>
        )}
        <button onClick={props.onDone}>Refresh Downloads</button>
      </div>
    );
  return <CopyDecision {...props} asset={asset} />;
}

function CopyDecision({
  asset,
  request,
  onDone,
}: Props & { asset: components["schemas"]["AssetView"] }) {
  const guide = useContext(ReviewGuide)!;
  const [useCopy, setUseCopy] = useState(true);
  const [revision, setRevision] = useState(asset.match_revision);
  const match = useAssetMatch(asset, onDone);
  const files = asset.files || [];
  const recording = useQuery({
    queryKey: ["library-file-details", asset.id, asset.last_seen_at],
    queryFn: ({ signal }) => fetchListenBook(asset.id, signal),
    enabled: asset.medium === "audio",
    staleTime: 60000,
    retry: false,
  });
  const tracks =
    recording.data?.asset_id === asset.id ? recording.data.tracks : [];
  const duration =
    tracks.length === files.length &&
    runningTime(tracks.map((t) => t.duration));
  const chapters = tracks.reduce(
    (total, t) => total + (t.chapters?.length ?? 0),
    0,
  );
  function decide(accept: boolean) {
    setUseCopy(accept);
    setRevision(asset.match_revision);
    guide.advance();
  }
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <h3>Existing {asset.medium === "audio" ? "audiobook" : "ebook"}</h3>
      <p>
        {asset.title} · {asset.authors?.join(", ") || "Unknown author"}
      </p>
      <p>
        {files.length === 1
          ? files[0].path.split("/").pop()
          : files.length + " files"}
        {duration && " · " + duration}
        {!!chapters && " · " + chapters + " chapters"}
      </p>
      {files.length > 1 && (
        <details>
          <summary>View files</summary>
          <ul>
            {files.map((file) => (
              <li key={file.path}>{file.path.split("/").pop()}</li>
            ))}
          </ul>
        </details>
      )}
      <Notice error={match.error} />
      {guide.confirming ? (
        <>
          <p>
            {useCopy
              ? "Confirm this is the complete copy of “" +
                request.work_title +
                "”. Bookadarr will use it instead of downloading another copy."
              : "Leave this file unmatched in the library. Bookadarr can look for a different copy. The file will not be deleted."}
          </p>
          {revision !== asset.match_revision && (
            <p role="alert">The file changed. Go back and review it again.</p>
          )}
          <div className="guide-actions">
            <button disabled={match.isPending} onClick={guide.back}>
              Back
            </button>
            <button
              className="primary"
              disabled={match.isPending || revision !== asset.match_revision}
              onClick={() =>
                match.mutate({
                  id: useCopy ? request.work_id : null,
                  part: null,
                })
              }
            >
              {useCopy ? "Confirm match" : "Leave unmatched"}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            Is this the complete copy of “{request.work_title}”
            {request.authors?.length ? " by " + request.authors.join(", ") : ""}
            ?
          </p>
          <div className="guide-actions">
            <button onClick={() => decide(false)}>Not the right copy</button>
            <button className="primary" onClick={() => decide(true)}>
              Use existing copy
            </button>
          </div>
        </>
      )}
    </div>
  );
}
