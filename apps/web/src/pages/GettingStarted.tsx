import { lazy, Suspense, useEffect, useRef, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Check, Circle } from "lucide-react";
import { api, result, type Auth } from "../api/client";
import type { components } from "../api/schema";
import { Loading, Notice } from "../components";
import { settingsSections } from "./SettingsSections";
import { useMediaFolders, type MediaPaths } from "./libraryFolderSettings";

const LibraryFolderForm = lazy(() => import("../components/LibraryFolderForm"));
const ReadingAccounts = lazy(() => import("./ReadingAccounts"));
const MetadataSettings = lazy(() => import("./MetadataSettings"));
const Downloaders = lazy(() => import("./Downloaders"));
type Progress = components["schemas"]["OnboardingProgress"];
type Readiness = components["schemas"]["SetupReadiness"];
type Step = { id: string; title: string; text: string; content: ReactNode };

const stepText: Record<string, string> = {
  downloaders:
    "Add one download client and test its connection. You can add others later.",
  sources:
    "Add one source to find books. Leave search timing and retries on automatic.",
  catalog:
    "Covers and book details work without an account. Add a free key for better results.",
  reading:
    "Optional. Connect a reading account to bring in your shelves and wish lists.",
  preferences: "Choose the formats you prefer.",
};

function setupChecks(data: Readiness, media?: MediaPaths) {
  const folders = data.destinations.filter(
    (item) => item.enabled && item.configured && item.publication_available,
  );
  const clients = data.downloaders.filter((item) => item.enabled);
  const sources = data.sources.filter(
    (item) => item.enabled && item.status === "connected",
  );
  const working = clients.filter(
    (item) => item.status === "connected" && item.mappings_current,
  );
  const names = [
    ...folders.map((item) =>
      item.medium === "audio" ? "Audiobooks" : "Ebooks",
    ),
    media?.magazine && "Magazines",
    media?.podcast && "Podcasts",
  ].filter(Boolean);
  return [
    {
      id: "folders",
      title: "Library folders",
      done: names.length > 0,
      note: names.length ? names.join(", ") : "Needed to import books",
    },
    {
      id: "downloaders",
      title: "Download client",
      done: working.length > 0,
      note: working.length
        ? working.map((item) => item.name).join(", ")
        : clients.length
          ? "Check the connection and download folder mapping"
          : "Needed to download books",
    },
    {
      id: "sources",
      title: "Download sources",
      done: sources.length > 0,
      note: sources.length
        ? sources.map((item) => item.name).join(", ")
        : "Connect and test a source to find books",
    },
  ];
}
export default function GettingStarted({ role }: { role: string }) {
  const admin = role === "admin";
  const media = useMediaFolders(admin);
  const cache = useQueryClient();
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  const progress = useQuery({
    queryKey: ["onboarding"],
    queryFn: async () => result(await api.GET("/api/setup/onboarding")),
  });
  const readiness = useQuery({
    queryKey: ["setup-readiness"],
    enabled: admin,
    queryFn: async () => result(await api.GET("/api/setup/readiness")),
    refetchInterval: 15000,
  });
  const steps: Step[] = [
    ...(admin
      ? [
          {
            id: "folders",
            title: "Library folders",
            text: "Choose a separate folder for each format you use.",
            content: <LibraryFolderForm />,
          },
        ]
      : []),
    ...settingsSections(role)
      .filter((section) =>
        (admin
          ? ["downloaders", "sources", "catalog", "reading"]
          : ["catalog", "preferences", "reading"]
        ).includes(section.id),
      )
      .map((section) => ({
        id: section.id,
        title: section.title,
        text: stepText[section.id],
        content:
          section.id === "downloaders" ? (
            <Downloaders embedded />
          ) : section.id === "catalog" ? (
            <MetadataSettings admin={admin} embedded accountsOnly />
          ) : (
            section.content
          ),
      })),
    { id: "finish", title: "Ready to go", text: "", content: null },
  ];
  const order = admin
    ? ["folders", "downloaders", "sources", "catalog", "reading", "finish"]
    : ["catalog", "preferences", "reading", "finish"];
  steps.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const checks = readiness.data ? setupChecks(readiness.data, media.data) : [];
  const ready = (step: string) =>
    checks.some((check) => check.id === step && check.done);
  const firstMissing = checks.findIndex((check) => !check.done);
  const suggested = firstMissing < 0 ? steps.length - 1 : firstMissing;
  const current = Math.min(
    ["completed", "skipped"].includes(progress.data?.status || "")
      ? admin && checks.length
        ? suggested
        : 0
      : progress.data?.step || 0,
    steps.length - 1,
  );
  const section = steps[current];
  const id = section.id;
  const update = useMutation({
    mutationFn: async (next: Progress) =>
      result(await api.PUT("/api/setup/onboarding", { body: next })),
    onSuccess: (next) => {
      cache.setQueryData(["onboarding"], next);
      cache.setQueryData<Auth>(["session"], (old) =>
        old
          ? {
              ...old,
              user: {
                ...old.user,
                onboarding_status: next.status || "pending",
              },
            }
          : old,
      );
      cache.invalidateQueries({ queryKey: ["setup-readiness"] });
      if (next.status !== "pending") navigate("/discover", { replace: true });
    },
  });
  function move(step: number) {
    update.mutate({ status: "pending", step, skipped: [] });
  }
  function leave(status: "completed" | "deferred") {
    update.mutate({
      status,
      step: current,
      skipped: [],
    });
  }
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [current, progress.isSuccess]);
  if (progress.isPending || (admin && readiness.isPending)) return <Loading />;
  return (
    <div className="onboarding-page">
      <header className="onboarding-header">
        <span className="brand">
          <img
            src="/assets/bookadarr-mark.png?v=4"
            width="40"
            height="40"
            alt=""
          />
          <span>Bookadarr</span>
        </span>
        <button disabled={update.isPending} onClick={() => leave("deferred")}>
          Finish later
        </button>
      </header>
      <div className="onboarding-intro">
        <h1>Let’s set up your library</h1>
        <p>
          {admin
            ? "Set up folders, a download client and a source. Metadata and reading accounts are optional."
            : "Every step is optional."}
        </p>
      </div>
      <Notice error={progress.error || update.error} />
      {progress.error ? (
        <button onClick={() => progress.refetch()}>Retry setup</button>
      ) : (
        <div className="onboarding-layout">
          <nav aria-label="Setup steps" className="onboarding-steps">
            {steps.map((step, index) => (
              <button
                key={step.id}
                disabled={update.isPending}
                aria-current={index === current ? "step" : undefined}
                data-done={ready(step.id) || undefined}
                onClick={() => move(index)}
              >
                <span className="onboarding-step-number">
                  {ready(step.id) ? <Check size={16} /> : index + 1}
                </span>
                <span>
                  {step.title}
                  {ready(step.id) && <small>Done</small>}
                </span>
              </button>
            ))}
          </nav>
          <div className="onboarding-card">
            <p className="eyebrow">
              STEP {current + 1} OF {steps.length}
            </p>
            <div className="onboarding-title">
              <h2 ref={heading} tabIndex={-1}>
                {section.title}
              </h2>
            </div>
            {section.text && (
              <p className="onboarding-step-description">{section.text}</p>
            )}
            {id === "finish" ? (
              <div className="onboarding-finish">
                {!admin && <p>Your setup is saved. Start browsing.</p>}
                {admin && (
                  <>
                    <Notice error={readiness.error} />
                    {readiness.isPending && <Loading />}
                    {readiness.data && (
                      <>
                        <p className="onboarding-finish-note">
                          {checks.every((check) => check.done) &&
                          readiness.data.download_dispatch_enabled
                            ? "The essential settings are in place. You can now request a book."
                            : "You can browse now. Finish the steps below when you want to start downloading."}
                        </p>
                        <ul className="onboarding-checks">
                          {checks.map((check) => (
                            <li key={check.id} data-done={check.done}>
                              {check.done ? (
                                <Check size={18} aria-hidden="true" />
                              ) : (
                                <Circle size={18} aria-hidden="true" />
                              )}
                              <span>
                                <strong>{check.title}</strong>
                                <small>{check.note}</small>
                              </span>
                              {!check.done && (
                                <button
                                  type="button"
                                  disabled={update.isPending}
                                  onClick={() =>
                                    move(
                                      steps.findIndex(
                                        (step) => step.id === check.id,
                                      ),
                                    )
                                  }
                                >
                                  Set up
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    {readiness.data &&
                      !readiness.data.download_dispatch_enabled && (
                        <p className="onboarding-finish-note">
                          Downloads are switched off on this server. Remove{" "}
                          <code>BOOK_DOWNLOAD_DISPATCH_ENABLED=false</code> from
                          the compose file and restart to use them.
                        </p>
                      )}
                  </>
                )}
              </div>
            ) : (
              <div className="settings-section-body">
                <Suspense fallback={<Loading />}>
                  {id === "reading" ? (
                    <ReadingAccounts
                      onConfigureHardcover={() =>
                        move(steps.findIndex((step) => step.id === "catalog"))
                      }
                    />
                  ) : (
                    section.content
                  )}
                </Suspense>
              </div>
            )}
            <footer className="onboarding-actions">
              <button
                disabled={current === 0 || update.isPending}
                onClick={() => move(current - 1)}
              >
                Back
              </button>
              <div>
                <button
                  className={
                    id === "finish" || ready(id) || !admin || current > 2
                      ? "primary"
                      : undefined
                  }
                  disabled={update.isPending}
                  onClick={() =>
                    id === "finish"
                      ? leave("completed")
                      : move(
                          admin && current < 3 && checks.length
                            ? steps.findIndex(
                                (s, i) =>
                                  i > current &&
                                  (s.id === "finish" ||
                                    (i < 3 && !ready(s.id))),
                              )
                            : current + 1,
                        )
                  }
                >
                  {update.isPending
                    ? "Saving…"
                    : id === "finish"
                      ? "Start browsing"
                      : ready(id) || !admin || current > 2
                        ? admin &&
                          current < 3 &&
                          checks.length &&
                          checks.slice(current + 1).every((c) => c.done)
                          ? "Review setup"
                          : "Next"
                        : "Skip for now"}
                  <ArrowRight size={16} />
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
