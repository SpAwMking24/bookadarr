import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Bell, BookOpen, Check, Headphones, Layers } from "lucide-react";
import { api, result } from "../api/client";
import type { components } from "../api/schema";
import ListPolicy from "../pages/ListPolicy";
import BookDialog from "./BookDialog";
import "./author-guide.css";

type Follow = components["schemas"]["CatalogFollowView"];
type Filters = Follow["filters"];
const criteria = [
  ["coauthored", "Co-authored books"],
  ["compilations", "Compilations"],
  ["box_sets", "Box sets"],
  ["anthologies", "Anthologies"],
  ["non_main_series", "Series extras and side stories"],
] as const;
const formats = [
  ["none", "Follow only", Bell],
  ["ebook", "Ebooks", BookOpen],
  ["audio", "Audiobooks", Headphones],
  ["both", "Ebooks and audiobooks", Layers],
] as const;
type Format = (typeof formats)[number][0];

export default function AuthorGuide({
  name,
  externalId,
  initial,
  existing,
  download = false,
  close,
}: {
  name: string;
  externalId: string;
  initial: Filters;
  existing?: Follow;
  download?: boolean;
  close: () => void;
}) {
  const cache = useQueryClient();
  const [original] = useState(existing);
  const [filters, setFilters] = useState(initial);
  const [format, setFormat] = useState<Format | null>(download ? null : "both");
  const [backlog, setBacklog] = useState(download);
  const [step, setStep] = useState(0);
  const [saved, setSaved] = useState<Follow>();
  const [failure, setFailure] = useState("");
  const [count, setCount] = useState<number>();
  const heading = useRef<HTMLHeadingElement>(null);
  const changed =
    !!original &&
    (criteria.some(([k]) => original.filters[k] !== filters[k]) ||
      (original.filters.language || "") !== (filters.language || ""));
  const automatic = original?.active && original.mode === "automatic";
  const save = useMutation({
    mutationKey: ["follow-catalog", "author", externalId],
    mutationFn: async () => {
      if (!original)
        return result(
          await api.POST("/api/following", {
            body: {
              source_kind: "author",
              external_id: Number(externalId),
              name: name.slice(0, 200),
              filters,
            },
          }),
        );
      if (
        !changed &&
        original.subscription.enabled &&
        !(automatic && format === "none")
      )
        return original;
      return result(
        await api.PATCH("/api/following/{list_id}", {
          params: { path: { list_id: original.list_id } },
          body: {
            expected_generation: original.subscription.generation,
            enabled: true,
            filters,
          },
        }),
      );
    },
    onSuccess: (value) => {
      cache.setQueryData<Follow[]>(["following"], (old) => [
        ...(old || []).filter((f) => f.list_id !== value.list_id),
        value,
      ]);
      for (const key of [
        "following",
        "list-policy",
        "list-policy-books",
        "list-books",
        "list-policy-selected",
        "follow-observations",
      ])
        void cache.invalidateQueries({ queryKey: [key] });
      if (format === "none") {
        close();
        return;
      }
      setSaved(value);
      setStep(3);
    },
  });
  const live = useQuery({
    queryKey: ["following"],
    queryFn: async () => result(await api.GET("/api/following")),
    enabled: !!saved && step === 3 && !failure,
    refetchInterval: step === 3 && saved && !failure ? 2000 : false,
  });
  const current = live.data?.find((f) => f.list_id === saved?.list_id);
  const ready =
    !!saved &&
    !!current &&
    current.subscription.generation === saved.subscription.generation &&
    current.subscription.enabled &&
    current.subscription.completeness === "verified-observation";
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest("dialog")?.scrollTo(0, 0);
  }, [step]);
  useEffect(() => {
    if (step !== 3 || failure) return;
    const timer = setTimeout(
      () =>
        setFailure(
          "This is taking longer than expected. Check Downloads before retrying.",
        ),
      90000,
    );
    return () => clearTimeout(timer);
  }, [step, failure]);
  const steps = ["Books", "Downloads", "Review"];
  const active = Math.min(step, 2);
  const title = [
    "Which books should we follow?",
    "What should we download?",
    "Review your choices",
    failure
      ? "Downloads need attention"
      : ready
        ? "Checking your library…"
        : "Refreshing the catalogue…",
    count === 0
      ? "Nothing missing"
      : count + " " + (count === 1 ? "book" : "books") + " queued",
  ][step];
  const problem = failure || save.error?.message;
  return createPortal(
    <BookDialog
      title={name}
      className="author-guide"
      close={() => {
        if (!save.isPending) close();
      }}
    >
      {step < 3 && (
        <ol aria-label="Follow setup">
          {steps.map((label, i) => (
            <li
              key={label}
              aria-current={active === i ? "step" : undefined}
              data-complete={i < active}
            >
              <span>
                {i < active ? <Check size={13} aria-hidden /> : i + 1}
              </span>
              {label}
            </li>
          ))}
        </ol>
      )}
      <h2 tabIndex={-1} ref={heading}>
        {title}
      </h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (save.isPending || step >= 3) return;
          if (step < 2) {
            if (step === 0 || format) setStep(step + 1);
          } else if (format) save.mutate();
        }}
      >
        {step === 0 && (
          <>
            <p>Individual books are included. Choose what else to follow.</p>
            <div className="ag-options">
              {criteria.map(([k, label]) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={!!filters[k]}
                    onChange={(e) =>
                      setFilters({ ...filters, [k]: e.target.checked })
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
            <label className="ag-language">
              Edition language
              <input
                aria-label="Edition language"
                maxLength={2}
                placeholder="Any"
                pattern="[a-z]{2}"
                title="Use a two-letter code, such as en"
                value={filters.language || ""}
                onChange={(e) =>
                  setFilters({
                    ...filters,
                    language: e.target.value.toLowerCase() || null,
                  })
                }
              />
            </label>
            <p>Leave blank for any language, or enter a code such as en.</p>
          </>
        )}
        {step === 1 && (
          <>
            <p>
              Automatically add new releases in your chosen formats. Announced
              books wait for release day.
            </p>
            <div
              className="ag-options"
              role="radiogroup"
              aria-label="Download options"
            >
              {formats.map(([key, label, Icon]) => (
                <label key={key}>
                  <Icon size={17} aria-hidden />
                  {label}
                  <input
                    type="radio"
                    name="media"
                    checked={format === key}
                    onChange={() => setFormat(key)}
                  />
                </label>
              ))}
            </div>
            {format && format !== "none" && (
              <div className="ag-options">
                <label>
                  <input
                    type="checkbox"
                    checked={backlog}
                    onChange={(e) => setBacklog(e.target.checked)}
                  />
                  Include missing back catalogue
                </label>
              </div>
            )}
            <p>
              {format === "none"
                ? "Follow without downloading any books."
                : "Formats already in your library will be skipped."}
            </p>
          </>
        )}
        {step === 2 && (
          <>
            <dl>
              <dt>Include</dt>
              <dd>
                {[
                  "Individual books",
                  ...criteria
                    .filter(([k]) => filters[k])
                    .map(([, label]) => label.toLowerCase()),
                ].join(", ")}
              </dd>
              <dt>Language</dt>
              <dd>{filters.language?.toUpperCase() || "Any"}</dd>
              <dt>Downloads</dt>
              <dd>{formats.find(([key]) => key === format)?.[1]}</dd>
            </dl>
            <p>
              {format === "none"
                ? automatic
                  ? "This pauses automatic downloads for this author."
                  : "No books will be downloaded."
                : backlog
                  ? "Download missing formats now and automatically request future matches. Existing copies and exclusions are preserved."
                  : "Automatically download new releases, including announced titles on release day. Skip the back catalogue."}
            </p>
            {original && !original.subscription.enabled && (
              <p>This resumes catalogue updates.</p>
            )}
            {changed && automatic && format !== "none" && (
              <p>
                Changing filters pauses the old schedule until setup succeeds.
              </p>
            )}
          </>
        )}
        {step === 3 && !failure && (
          <>
            <p role="status">
              Following {name}. Keep this window open until setup finishes.
            </p>
            {ready && format && format !== "none" && (
              <ListPolicy
                listId={saved.list_id}
                follow
                downloadAll
                futureOnly={!backlog}
                medium={format}
                headless
                onError={setFailure}
                onActivated={(n) => {
                  setCount(n ?? 0);
                  setStep(4);
                  void cache.invalidateQueries({ queryKey: ["requests"] });
                }}
              />
            )}
          </>
        )}
        {problem && (
          <p role="alert">
            {saved && "Your follow was saved. "}
            {problem}{" "}
            <Link to="/settings" onClick={close}>
              Connection settings
            </Link>
          </p>
        )}
        {step === 4 && (
          <p>
            {!backlog
              ? "New releases will be added and downloaded automatically."
              : count === 0
                ? "Nothing to download now. Future matches will be requested automatically."
                : "Bookadarr will search for these books in batches."}
          </p>
        )}
        <div className="ag-footer">
          {step < 3 ? (
            <>
              <button
                type="button"
                disabled={save.isPending}
                onClick={() => {
                  save.reset();
                  step === 0 ? close() : setStep(step - 1);
                }}
              >
                {step === 0 ? "Cancel" : "Back"}
              </button>
              <button
                type="submit"
                className="primary"
                disabled={save.isPending || (step === 1 && !format)}
              >
                {save.isPending
                  ? "Saving…"
                  : step === 0
                    ? "Next"
                    : step === 1
                      ? "Review"
                      : format !== "none"
                        ? backlog
                          ? "Download all"
                          : "Follow author"
                        : original
                          ? "Save follow"
                          : "Follow author"}
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={close}>
                {step === 4 ? "Done" : "Close"}
              </button>
              {step === 4 && !!count && (
                <Link to="/requests" onClick={close}>
                  View downloads
                </Link>
              )}
            </>
          )}
        </div>
      </form>
    </BookDialog>,
    document.body,
  );
}
