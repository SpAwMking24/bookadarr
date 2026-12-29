import SectionSearch from "../components/SectionSearch";
import MagazineDownloads from "./MagazineDownloads";
import { Search } from "lucide-react";
import { lazy, Suspense } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import ContentSkeleton from "../components/ContentSkeleton";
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
  const selected = requestFilter(hash, params.get("status"));
  const sort = params.get("sort") === "title" ? "title" : "newest";
  const status =
    (selected === "review" && !admin) ||
    (selected === "pending" && !canApprove) ||
    // Books and issues already in the library are not downloads.
    selected === "all" ||
    selected === "library"
      ? "open"
      : selected;

  const cleared = new URLSearchParams(search);
  cleared.delete("q");
  return (
    <div className="requests-page">
      <h1 className="workspace-title">Downloads</h1>
      <SectionSearch>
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
          <Search size={18} aria-hidden />
          <input
            type="search"
            name="q"
            aria-label="Search requests"
            placeholder="Search downloads"
            defaultValue={params.get("q") || ""}
            key={params.get("q") || ""}
            maxLength={200}
          />
          {params.get("q") && (
            <Link to={`/requests?${cleared}`}>Clear search</Link>
          )}
        </form>
      </SectionSearch>
      <Suspense fallback={<ContentSkeleton />}>
        {admin && (
          <MagazineDownloads filter={status} q={params.get("q") || ""} />
        )}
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
