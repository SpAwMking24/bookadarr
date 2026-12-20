import { lazy, Suspense } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import ContentSkeleton from "../components/ContentSkeleton";
import { useRequestCounts } from "../hooks/useRequestCounts";
import { requestFilter } from "./requestFilters";

const SavedRequests = lazy(() => import("./ActivityRequests"));

export default function Requests({
  admin,
  canRequest,
  canApprove,
}: {
  admin: boolean;
  canRequest: boolean;
  canApprove: boolean;
}) {
  const { hash, search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  // Downloads shows what is actually downloading. Other filters stay reachable by link.
  const selected =
    !hash && !params.get("status")
      ? "downloading"
      : requestFilter(hash, params.get("status"));
  const sort = params.get("sort") === "title" ? "title" : "newest";
  const counts = useRequestCounts().data;
  const attention =
    (canApprove ? (counts?.pending ?? 0) : 0) +
    (admin ? (counts?.review ?? 0) : 0);
  const status =
    (selected === "review" && !admin) ||
    (selected === "pending" && !canApprove) ||
    selected === "library"
      ? "all"
      : selected;

  const cleared = new URLSearchParams(search);
  cleared.delete("q");
  return (
    <div className="requests-page">
      <h1 className="workspace-title">
        Downloads
        {attention > 0 && (
          <span className="requests-tab-count">{attention}</span>
        )}
      </h1>
      <form
        className="request-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const next = new URLSearchParams(search);
          const q = String(
            new FormData(event.currentTarget).get("q") || "",
          ).trim();
          if (q) next.set("q", q);
          else next.delete("q");
          navigate(`/requests?${next}`);
        }}
      >
        <input
          type="search"
          name="q"
          aria-label="Search requests"
          placeholder="Search requests by title or author…"
          defaultValue={params.get("q") || ""}
          key={params.get("q") || ""}
          maxLength={200}
        />
        {params.get("q") && (
          <Link to={`/requests?${cleared}`}>Clear search</Link>
        )}
      </form>
      <Suspense fallback={<ContentSkeleton />}>
        <SavedRequests
          canManage={canRequest}
          admin={admin}
          status={status}
          sort={sort}
          q={params.get("q") || ""}
        />
      </Suspense>
    </div>
  );
}
