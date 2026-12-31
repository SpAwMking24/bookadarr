import { lazy, Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, result } from "../api/client";
import { Loading, Notice } from "../components";

const BookSources = lazy(() => import("./BookSources"));
const BookMetadata = lazy(() => import("./BookMetadata"));

export default function DownloadChoice({
  mode,
  workId,
  requestId,
  slot,
}: {
  mode: "details" | "search";
  workId: string;
  requestId: string;
  slot: "audio" | "ebook";
}) {
  const [details, setDetails] = useState(mode === "details");
  const book = useQuery({
    queryKey: ["work", workId],
    enabled: details,
    queryFn: async () =>
      result(
        await api.GET("/api/catalog/works/{work_id}", {
          params: { path: { work_id: workId } },
        }),
      ),
  });
  return (
    <Suspense fallback={<Loading />}>
      {details ? (
        <>
          <Notice error={book.error} />
          {book.isPending && <Loading />}
          {book.data && (
            <BookMetadata work={book.data} admin toolsOnly detailsOnly />
          )}
          <p>
            Save any corrections before searching. This won’t import the held
            file.
          </p>
          <button className="primary" onClick={() => setDetails(false)}>
            Find another download
          </button>
        </>
      ) : (
        <BookSources
          work={{ id: workId }}
          canAcquire
          guided={{ requestId, slot }}
        />
      )}
    </Suspense>
  );
}
