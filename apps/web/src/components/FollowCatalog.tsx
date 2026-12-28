import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import { Check, Download, Plus } from "lucide-react";
import AuthorGuide from "./AuthorGuide";
import { api, ApiError, result } from "../api/client";
import type { components } from "../api/schema";

type CatalogFollow = components["schemas"]["CatalogFollowView"];
export const followDefaults: components["schemas"]["FollowFilters"] = {
  compilations: false,
  box_sets: false,
  anthologies: false,
  non_main_series: false,
  coauthored: true,
  language: null,
};

export function useFollowing() {
  return useQuery({
    queryKey: ["following"],
    queryFn: async () => result(await api.GET("/api/following")),
    staleTime: 30_000,
  });
}

export default function FollowCatalog({
  kind,
  externalId,
  name,
  compact,
  iconOnly,
}: {
  kind: "author" | "series";
  externalId: string;
  name: string;
  compact?: boolean;
  iconOnly?: boolean;
}) {
  const followedButton = useRef<HTMLButtonElement>(null);
  const [guide, setGuide] = useState(false);
  const cache = useQueryClient();
  const query = useFollowing();
  const mutationKey = ["follow-catalog", kind, externalId];
  const saving = useIsMutating({ mutationKey }) > 0;
  const existing = query.data?.find(
    (f) => f.source_kind === kind && f.external_id === externalId,
  );
  const follow = useMutation({
    mutationKey,
    mutationFn: async () =>
      result(
        await api.POST("/api/following", {
          body: {
            source_kind: kind,
            external_id: Number(externalId),
            name: name.slice(0, 200),
            filters: followDefaults,
          },
        }),
      ),
    onSuccess: (value) => {
      cache.setQueryData<CatalogFollow[]>(["following"], (old) => [
        ...(old || []).filter((f) => f.list_id !== value.list_id),
        value,
      ]);
      void cache.invalidateQueries({ queryKey: ["following"] });
    },
  });
  const unfollow = useMutation({
    mutationKey,
    mutationFn: async (listId: string) =>
      result(
        await api.DELETE("/api/following/{list_id}", {
          params: { path: { list_id: listId } },
        }),
      ),
    onSuccess: (_value, listId) => {
      cache.setQueryData<CatalogFollow[]>(["following"], (old) =>
        (old || []).filter((f) => f.list_id !== listId),
      );
      void cache.invalidateQueries({ queryKey: ["following"] });
    },
  });
  useEffect(() => {
    if (follow.isSuccess)
      followedButton.current?.focus({ preventScroll: true });
  }, [follow.isSuccess]);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    if (!iconOnly || !follow.isSuccess) return;
    setConfirmed(true);
    const timer = window.setTimeout(() => setConfirmed(false), 3000);
    return () => window.clearTimeout(timer);
  }, [iconOnly, follow.isSuccess]);
  const error = follow.error || unfollow.error || query.error;
  return (
    <span className="catalog-follow-control">
      {guide && (
        <AuthorGuide
          name={name}
          externalId={externalId}
          initial={followDefaults}
          close={() => {
            setGuide(false);
            requestAnimationFrame(() =>
              followedButton.current?.focus({ preventScroll: true }),
            );
          }}
        />
      )}
      {existing && iconOnly ? (
        <button
          ref={followedButton}
          type="button"
          className={`following-toggle follow-icon-only is-following${confirmed ? " is-confirmed" : ""}`}
          disabled={saving}
          onClick={() => unfollow.mutate(existing.list_id)}
          aria-label={"Following " + name + ". Press to unfollow."}
          title={"Following " + name + ". Press to unfollow."}
        >
          <Check size={11} aria-hidden="true" />
          {confirmed && <span className="follow-word">Following</span>}
        </button>
      ) : existing ? (
        <button
          ref={followedButton}
          type="button"
          className="reader-action-link following-toggle"
          disabled={saving}
          onClick={() => unfollow.mutate(existing.list_id)}
          aria-label={"Unfollow " + name}
          title={"Unfollow " + name}
        >
          <Check size={14} aria-hidden="true" />
          {unfollow.isPending
            ? "Unfollowing…"
            : existing.subscription.enabled
              ? "Following"
              : "Following · Updates paused"}
        </button>
      ) : (
        <button
          type="button"
          className={iconOnly ? "primary follow-icon-only" : "primary"}
          disabled={query.isPending || !!query.error || saving}
          onClick={() => (kind === "author" ? setGuide(true) : follow.mutate())}
          aria-label={iconOnly ? "Follow " + name : undefined}
          title={iconOnly ? "Follow " + name : undefined}
        >
          <Plus size={iconOnly ? 11 : 14} aria-hidden="true" />
          {iconOnly
            ? null
            : saving
              ? "Following…"
              : kind === "author"
                ? compact
                  ? "Follow"
                  : "Follow author"
                : "Follow future additions"}
        </button>
      )}
      {follow.isSuccess && existing && !iconOnly && (
        <span className="follow-feedback" role="status">
          Following {name}.
        </span>
      )}
      {error && (
        <span className="follow-feedback" role="alert">
          {error.message}{" "}
          {error instanceof ApiError && error.status === 409 && !existing ? (
            <Link to="/metadata">Connection settings</Link>
          ) : null}
          {query.error && (
            <button type="button" onClick={() => query.refetch()}>
              Retry follow status
            </button>
          )}
        </span>
      )}
    </span>
  );
}

export function DownloadAllChoice({
  externalId,
  name,
}: {
  externalId: string;
  name: string;
}) {
  const query = useFollowing();
  const follow = query.data?.find(
    (f) => f.source_kind === "author" && f.external_id === externalId,
  );
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="reader-action-link"
        disabled={!query.isSuccess}
        onClick={() => setOpen(true)}
      >
        <Download size={15} aria-hidden />{" "}
        {follow ? "Follow settings & downloads" : "Download all"}
      </button>
      {open && (
        <AuthorGuide
          externalId={externalId}
          name={name}
          existing={follow}
          initial={follow?.filters || followDefaults}
          download
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function AuthorFollows({
  authors,
}: {
  authors: components["schemas"]["AuthorDetails"][];
}) {
  // Author-only provider contributions, never display-name matching.
  if (!authors.length) return null;
  if (authors.length === 1)
    return (
      <FollowCatalog
        kind="author"
        externalId={authors[0].external_id}
        name={authors[0].name}
        iconOnly
      />
    );
  return (
    <details className="book-author-follows">
      <summary className="reader-action-link">Follow authors</summary>
      <ul>
        {authors.map((author) => (
          <li key={author.external_id}>
            <Link to={"/authors/hardcover/" + author.external_id}>
              {author.name}
            </Link>
            <FollowCatalog
              kind="author"
              externalId={author.external_id}
              name={author.name}
            />
          </li>
        ))}
      </ul>
    </details>
  );
}
