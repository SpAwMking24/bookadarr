import ProfilePicture from "../components/ProfilePicture";
import type { Auth } from "../api/client";
import { Suspense, useEffect, useState } from "react";
import { FilterSearch } from "../components/SectionSearch";
import { ChevronLeft, ChevronRight, LogOut } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, result, setCsrf } from "../api/client";
import { Link, Navigate, useLocation } from "react-router-dom";
import { Loading, Notice } from "../components";
import "../settings-menu.css";
import "../settings-refresh.css";
import { settingsMenu, settingsSections } from "./SettingsSections";

const keywords: Record<string, string> = {
  display: "startup animation setup guide server",
  appearance:
    "theme layout appearance book covers sidebar side menu icons colours colors template custom anime illustrated navigation",
  reading: "shelves lists goodreads sync",
  "reading-apps": "kindle send email smtp opds feed",
  notifications: "alerts channels webhooks",
  libraries:
    "library folders storage destinations import ebooks audiobooks magazines mags podcasts",
  catalog: "catalogue book details providers google books",
  naming: "folder names file format templates",
  sources: "indexers prowlarr mam audiobookbay soulseek",
  downloaders:
    "qbittorrent transmission deluge sabnzbd nzbget soulseek storage reserve recovery",
  preferences: "automatic downloads formats quality conversion",
  accounts:
    "users roles permissions access onboarding plex identity provider sign-in",
  logs: "activity errors history worker",
  updates: "version build software installation check now",
};

const hints: Record<string, string> = {
  display: "Manage startup and setup on this device.",
  catalog:
    "Book details and artwork work without a key. Extra services are optional.",
  reading: "Connect only the accounts you want to sync.",
  "reading-apps":
    "The built-in reader needs no setup. Use these options for external devices.",
  libraries:
    "Use paths inside the container. Keep library folders separate from downloads.",
  sources: "Start with one source. Search timing and retries are automatic.",
  downloaders:
    "Connect one client first. Change storage limits or recovery rules only if needed.",
  preferences:
    "Choose your preferred formats. Leave quality rules at their defaults to start.",
  naming:
    "Defaults work without a template. Preview any changes before saving.",
  accounts: "Invite people or change access. External sign-in is optional.",
  notifications:
    "Choose which events to receive. No connection is required for reading.",
  logs: "Filter by time or activity to investigate a problem.",
  updates:
    "Compare the installed build with the latest available on your channel.",
};
export default function Settings({
  role,
  permissions = [],
}: {
  role: string;
  permissions?: string[];
}) {
  const sections = settingsSections(role, permissions);
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matches = sections.filter((item) => {
    const text = [item.title, item.id, keywords[item.id], hints[item.id]]
      .join(" ")
      .toLowerCase();
    return query.split(/\s+/).every((word) => text.includes(word));
  });
  const client = useQueryClient();
  const user = client.getQueryData<Auth>(["session"])?.user;
  const logout = useMutation({
    mutationFn: async () => result(await api.POST("/api/auth/logout")),
    onSuccess: () => {
      setCsrf("");
      client.clear();
      window.location.assign("/");
    },
  });
  const location = useLocation();
  const selected =
    sections.find((section) => section.id === location.hash.slice(1)) ||
    sections[0];
  const pictureMatch =
    !!user && (!query || "profile picture avatar photo icon".includes(query));
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.hash, location.search]);
  if (location.hash === "#recovery" || location.hash === "#quotas") {
    const group = location.hash.slice(1);
    const search = new URLSearchParams(location.search);
    search.set("group", group);
    return (
      <Navigate
        replace
        to={`/settings?${search}#${group === "recovery" ? "downloaders" : "accounts"}`}
      />
    );
  }
  if (location.hash === "#lists")
    return <Navigate replace to={`/settings${location.search}#reading`} />;
  if (location.hash === "#profiles")
    return (
      <Navigate
        replace
        to={`/settings${location.search}#${role === "viewer" ? "display" : "preferences"}`}
      />
    );
  if (location.hash === "#storage")
    return <Navigate replace to={`/settings${location.search}#libraries`} />;
  return (
    <div
      className="settings-page settings-focused"
      data-open={location.hash && !query ? "true" : undefined}
    >
      <h1 className="sr-only">Settings</h1>
      <FilterSearch label="Search settings" value={filter} change={setFilter} />
      <div className="settings-menu">
        {role === "admin" && !query && (
          <Link className="setup-shortcut" to="/onboarding">
            Review setup <ChevronRight size={16} />
          </Link>
        )}
        {user && pictureMatch && <ProfilePicture menu user={user} />}
        {!matches.length && !pictureMatch && (
          <p role="status">No matching settings.</p>
        )}
        <nav aria-label="Settings categories">
          {settingsMenu.map((group) => {
            const items = group.items.flatMap(({ id, icon }) => {
              const section = matches.find((item) => item.id === id);
              return section ? [{ id, Icon: icon, title: section.title }] : [];
            });
            return items.length ? (
              <div key={group.title} className="settings-menu-group">
                <h2>{group.title}</h2>
                {items.map(({ id, Icon, title }) => (
                  <Link
                    key={id}
                    to={`/settings#${id}`}
                    onClick={() => setFilter("")}
                    aria-current={selected.id === id ? "page" : undefined}
                  >
                    <Icon size={17} aria-hidden="true" />
                    {title}
                    <ChevronRight
                      className="settings-menu-arrow"
                      size={17}
                      aria-hidden="true"
                    />
                  </Link>
                ))}
              </div>
            ) : null;
          })}
        </nav>
        <Notice error={logout.error} />
        <button
          type="button"
          className="settings-menu-signout"
          onClick={() => logout.mutate()}
          disabled={logout.isPending}
        >
          <LogOut size={17} aria-hidden="true" />
          {logout.isPending ? "Signing out…" : "Sign out"}
        </button>
      </div>
      <div className="settings-main">
        <Link className="settings-back" to="/settings">
          <ChevronLeft size={18} aria-hidden="true" />
          Settings
        </Link>
        <section
          id={selected.id}
          className="settings-section"
          aria-labelledby="settings-section-title"
        >
          <header className="settings-section-heading">
            <h2 id="settings-section-title">{selected.title}</h2>
            {role === "admin" &&
              [
                "libraries",
                "sources",
                "downloaders",
                "storage",
                "naming",
                "accounts",
              ].includes(selected.id) && (
                <span className="settings-scope">Administrator</span>
              )}
          </header>
          <div className="settings-section-body">
            {hints[selected.id] && (
              <p className="muted">{hints[selected.id]}</p>
            )}
            <Suspense key={selected.id} fallback={<Loading />}>
              {selected.content}
            </Suspense>
          </div>
        </section>
      </div>
    </div>
  );
}
