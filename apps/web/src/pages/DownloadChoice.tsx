import { lazy, Suspense } from "react";
import { Loading } from "../components";

const BookSources = lazy(() => import("./BookSources"));

export default function DownloadChoice({
  workId,
  requestId,
  slot,
}: {
  workId: string;
  requestId: string;
  slot: "audio" | "ebook";
}) {
  return (
    <Suspense fallback={<Loading />}>
      <BookSources
        work={{ id: workId }}
        canAcquire
        guided={{ requestId, slot }}
      />
    </Suspense>
  );
}
