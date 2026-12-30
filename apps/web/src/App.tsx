import ProfilePicture from "./components/ProfilePicture";
import { useDownloadQueue } from "./hooks/useDownloadQueue";
import "./side-menu.css";
import "./studio.css";
import { PodcastAccess, usePodcastAccess } from "./podcastAccess";
import { SearchScope } from "./components/SearchScope";
import NavigationContinuity from "./components/NavigationContinuity";
import { AudioPlayerProvider } from "./components/AudioPlayerContext";
import { AudioPlayerUI } from "./components/AudioPlayerUI";
import ContentSkeleton from "./components/ContentSkeleton";
import ConnectionHealth from "./components/ConnectionHealth";
import LayoutMenu from "./components/LayoutMenu";
import {
  oppositeTheme,
  saveDisplayPreferences,
  useDisplayPreferences,
  setTheme,
  showArea,
  useTheme,
} from "./displayPreferences";
import { palettes, design } from "./themes";
import { useDesign } from "./displayPreferences";
import { icons } from "./skins";
import { ApplicationRelease } from "./components/ApplicationRelease";
import { useRefreshReadingLists } from "./hooks/useRefreshReadingLists";
import { lazy, Suspense, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronsRight,
  ChevronsLeft,
  LogOut,
  ArrowLeft,
  WifiOff,
} from "lucide-react";
import {
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { api, ApiError, result, setCsrf } from "./api/client";
import type { Auth } from "./api/client";
import { Loading, Notice } from "./components";
import { ErrorBoundary } from "./components/ErrorBoundary";
import DiscoverSearch from "./components/DiscoverSearch";
import { canManageOwnRequests } from "./permissions";
import Favourites from "./pages/Favourites";
import { clearOffline, refreshOfflineCovers } from "./offline/offlineStore";
import { sendOfflinePositions } from "./api/reader";
import { useOnline } from "./offline/useOnline";

const AddDiscoveryList = lazy(() => import("./pages/AddDiscoveryList"));
const SettingsPage = lazy(() => import("./pages/Settings"));
const GettingStarted = lazy(() => import("./pages/GettingStarted"));
const DiscoverBook = lazy(() => import("./pages/DiscoverBook"));
const Discover = lazy(() => import("./pages/Discover"));
const CommunityLists = lazy(() => import("./pages/CommunityLists"));
const BookDetail = lazy(() => import("./pages/BookDetail"));
const EbookReader = lazy(() => import("./pages/EbookReader"));
const AudiobookPlayer = lazy(() => import("./pages/AudiobookPlayer"));
const AuthorDetail = lazy(() => import("./pages/AuthorDetail"));
const PodcastDetail = lazy(() => import("./pages/PodcastDetail"));
const Series = lazy(() => import("./pages/Series"));
const Lists = lazy(() => import("./pages/Lists"));
const RequestsPage = lazy(() => import("./pages/Requests"));
const SourceArtifact = lazy(() => import("./pages/SourceArtifact"));
const MyLibrary = lazy(() => import("./pages/MyLibrary"));
const ProviderSearch = lazy(() => import("./pages/ProviderSearch"));
const CombinedSearch = lazy(() => import("./pages/CombinedSearch"));
const ImportReview = lazy(() => import("./pages/ImportReview"));
const LibraryReview = lazy(() => import("./pages/LibraryReview"));
const Recovery = lazy(() => import("./pages/Recovery"));

function ThemeToggle() {
  const theme = useTheme();
  const next = oppositeTheme(theme);
  const label = palettes[next].label + " theme";
  return (
    <button
      type="button"
      className="nav-theme"
      aria-label={label}
      title={label}
      onClick={() => setTheme(next)}
    >
      {label}
    </button>
  );
}

export default function App() {
  const client = useQueryClient();
  useEffect(() => {
    const expire = () => {
      setCsrf("");
      // A new document discards private query caches and outstanding requests.
      window.location.replace("/");
    };
    window.addEventListener("book:session-expired", expire);
    return () => window.removeEventListener("book:session-expired", expire);
  }, [client]);
  const session = useQuery({
    queryKey: ["session"],
    queryFn: async () => {
      const response = await api.GET("/api/auth/me");
      if (response.response.status === 401) return null;
      const auth = result(response);
      setCsrf(auth.csrf_token);
      return auth;
    },
  });
  if (session.isPending) return <Loading />;
  if (session.isError)
    return (
      <main className="auth-page">
        <div className="panel">
          <h1>Unable to connect</h1>
          <Notice error={session.error} />
          <button onClick={() => session.refetch()}>Try again</button>
        </div>
      </main>
    );
  if (!session.data)
    return (
      <SignIn
        onSuccess={(auth) => {
          setCsrf(auth.csrf_token);
          client.setQueryData(["session"], auth);
        }}
      />
    );
  if (session.data.recovery)
    return (
      <Suspense fallback={<Loading />}>
        <Recovery />
      </Suspense>
    );
  const { user } = session.data;
  return (
    <PodcastAccess.Provider
      value={user.role === "admin" || user.podcast_access !== false}
    >
      <SearchScope key={user.id} user={user.id}>
        <Shell auth={session.data} />
      </SearchScope>
    </PodcastAccess.Provider>
  );
}

const OIDC_ERRORS: Record<string, string> = {
  denied: "Your identity provider did not sign you in.",
  mismatch: "That sign-in attempt expired. Try again.",
  rejected:
    "This account cannot sign in with the identity provider. If you have a local account, sign in with your password and link it in Settings → Sign-in.",
  unavailable: "The identity provider could not be reached.",
  paused: "Sign-in is paused during recovery review.",
  limited: "Too many sign-in attempts. Try again in ten minutes.",
};

const PLEX_ERRORS: Record<string, string> = {
  denied: "Plex did not sign you in.",
  mismatch: "That sign-in attempt expired. Try again.",
  rejected: "This Plex account cannot sign in.",
  unavailable: "Plex could not be reached.",
  paused: "Sign-in is paused during recovery review.",
  limited: "Too many sign-in attempts. Try again in ten minutes.",
};

function SignIn({ onSuccess }: { onSuccess: (auth: Auth) => void }) {
  const [oidcError] = useState(() => {
    const code = new URLSearchParams(window.location.search).get("oidc_error");
    return code ? OIDC_ERRORS[code] : "";
  });
  const [plexError] = useState(() => {
    const code = new URLSearchParams(window.location.search).get("plex_error");
    return code ? PLEX_ERRORS[code] : "";
  });
  useEffect(() => {
    if (!oidcError && !plexError) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("oidc_error");
    url.searchParams.delete("plex_error");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [oidcError, plexError]);
  const setup = useQuery({
    queryKey: ["setup"],
    queryFn: async () => result(await api.GET("/api/auth/setup")),
  });
  const oidc = useQuery({
    queryKey: ["oidc-status"],
    queryFn: async () => result(await api.GET("/api/auth/oidc")),
  });
  const plex = useQuery({
    queryKey: ["plex-status"],
    queryFn: async () => result(await api.GET("/api/auth/plex")),
  });
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const mutation = useMutation({
    mutationFn: async () => {
      if (setup.data?.needs_setup)
        return result(
          await api.POST("/api/auth/bootstrap", {
            body: {
              username,
              password,
              display_name: displayName,
            },
          }),
        );
      return result(
        await api.POST("/api/auth/login", { body: { username, password } }),
      );
    },
    onSuccess,
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) setup.refetch();
    },
  });
  if (setup.isPending) return <Loading />;
  return (
    <main className="auth-page">
      <div className="auth-intro">
        <div className="brand">
          <img
            src="/assets/bookadarr-mark.png?v=4"
            width="40"
            height="40"
            alt=""
          />
          <span>Bookadarr</span>
        </div>
        <h1>
          Your next chapter
          <br />
          starts here.
        </h1>
        <p>
          A home for your reading lists.
          <br />A clear view of the books you own.
        </p>
        <div className="spines" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
      </div>
      <form
        className="panel auth-form"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <p className="eyebrow">YOUR PERSONAL BOOKSHELF</p>
        <h2>
          {setup.data?.needs_setup ? "Set up your library" : "Welcome back"}
        </h2>
        <p className="muted">
          {setup.data?.needs_setup
            ? "Create the administrator account for this installation."
            : "Sign in to browse your catalog and lists."}
        </p>
        <Notice
          error={
            setup.error ||
            mutation.error ||
            (oidcError ? new Error(oidcError) : null) ||
            (plexError ? new Error(plexError) : null)
          }
        />
        {setup.data?.needs_setup ? (
          <label>
            Your name
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              autoComplete="name"
              required
              maxLength={120}
            />
          </label>
        ) : null}
        <label>
          Username
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
            minLength={3}
            maxLength={100}
            pattern="[A-Za-z0-9_.@\-]+"
          />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={
              setup.data?.needs_setup ? "new-password" : "current-password"
            }
            required
            minLength={12}
            maxLength={256}
          />
        </label>
        <button
          className="primary"
          disabled={mutation.isPending || setup.isError}
        >
          {mutation.isPending
            ? "Connecting…"
            : setup.data?.needs_setup
              ? "Create administrator"
              : "Sign in"}
        </button>
        {!setup.data?.needs_setup &&
        ((oidc.data?.enabled && oidc.data.label) || plex.data?.enabled) ? (
          <>
            <p className="auth-divider">or</p>
            {oidc.data?.enabled && oidc.data.label ? (
              <a className="auth-provider" href="/api/auth/oidc/start">
                Sign in with {oidc.data.label}
              </a>
            ) : null}
            {plex.data?.enabled ? (
              <a className="auth-provider" href="/api/auth/plex/start">
                Sign in with Plex
              </a>
            ) : null}
          </>
        ) : null}
      </form>
    </main>
  );
}

function Shell({ auth }: { auth: Auth }) {
  const display = useDisplayPreferences();
  useDesign();
  const glyphs = design(useTheme()).icons;
  const Download = icons[glyphs.Downloads],
    Settings = icons[glyphs.Settings];
  const expanded = display.expandedSidebar;
  const sidebarLabel = expanded ? "Collapse sidebar" : "Expand sidebar";
  const podcasts = usePodcastAccess();
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileMenu, setMobileMenu] = useState(false);
  useEffect(() => setMobileMenu(false), [location.pathname]);
  useEffect(() => {
    const nav = document.getElementById("main-navigation");
    if (!nav) return;
    const reveal = () => {
      const tab = nav.querySelector<HTMLElement>('a[aria-current="page"]');
      if (!tab || nav.scrollWidth <= nav.clientWidth) return;
      const left = tab.offsetLeft;
      if (
        left < nav.scrollLeft ||
        left + tab.offsetWidth > nav.scrollLeft + nav.clientWidth
      )
        nav.scrollLeft = left - (nav.clientWidth - tab.offsetWidth) / 2;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    reveal();
    return () => observer.disconnect();
  }, [location.pathname]);
  const params = new URLSearchParams(location.search);
  const section = ["/discover", "/library"].includes(location.pathname)
    ? params.get("view")
    : null;
  const discoverHome =
    location.pathname === "/discover" &&
    (!section || section === "home") &&
    !["list", "shelf"].some((name) =>
      new URLSearchParams(location.search).has(name),
    );
  const area = showArea(
    section === "magazines" || (section === "podcasts" && podcasts)
      ? "/" + section
      : location.pathname,
  );
  const [addingList, setAddingList] = useState(false);
  const listsRefresh = useRefreshReadingLists();
  const bookPath = /^\/(discover\/)?books\//.test(location.pathname);
  const listPath =
    /^\/(discover(?:\/collections\/[^/]+)?|lists(?:\/.*)?|following(?:\/.*)?)$/.test(
      location.pathname,
    );
  const permissions = auth.user.permissions ?? [];
  // Every unfinished request, not just the cards on the first Downloads page.
  const { countFor } = useDownloadQueue(
    auth.user.role === "admin",
    "open",
    location.pathname === "/requests" ? "fast" : "slow",
  );
  const waiting = countFor("active");
  const waitingLabel = String(waiting);
  const online = useOnline();
  useEffect(() => {
    if (!online) return;
    void refreshOfflineCovers();
    void sendOfflinePositions();
  }, [online]);
  const canEdit = auth.user.role !== "viewer";
  const logout = useMutation({
    mutationFn: async () => result(await api.POST("/api/auth/logout")),
    onSuccess: async () => {
      await clearOffline();
      setCsrf("");
      client.clear();
      window.location.assign("/");
    },
  });
  if (
    auth.user.onboarding_status === "pending" &&
    auth.user.onboarding_required !== false &&
    location.pathname !== "/onboarding"
  )
    return <Navigate to="/onboarding" replace />;
  if (location.pathname === "/onboarding")
    return (
      <main className="onboarding-shell">
        <Suspense fallback={<Loading />}>
          <GettingStarted role={auth.user.role} />
        </Suspense>
      </main>
    );
  return (
    <AudioPlayerProvider>
      <div
        className="app-shell"
        data-expanded-sidebar={expanded}
        data-menu-style={display.menuStyle}
        data-menu-side={display.menuSide}
        data-menu-align={display.menuAlign}
        data-menu-icons={display.menuIcons}
      >
        {!online && (
          <div role="status" className="offline-banner">
            <WifiOff size={15} aria-hidden="true" />
            <span>You are offline. Saved books and podcasts still work.</span>
            {!/^\/(library|podcasts)/.test(location.pathname) && (
              <Link to="/library">Open library</Link>
            )}
          </div>
        )}
        <NavigationContinuity />
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <aside className="sidebar" data-menu-open={mobileMenu}>
          <button
            type="button"
            className="mobile-menu-button"
            aria-expanded={mobileMenu}
            aria-controls="main-navigation"
            onClick={() => setMobileMenu(!mobileMenu)}
          >
            {mobileMenu ? "Close menu" : "Menu"}
          </button>
          <div className="brand-row">
            <NavLink to="/" className="brand" aria-label="Bookadarr home">
              <img
                src="/assets/bookadarr-mark.png?v=4"
                width="40"
                height="40"
                alt=""
              />
            </NavLink>
            <ApplicationRelease />
          </div>
          <button
            type="button"
            className="sidebar-toggle"
            aria-label={sidebarLabel}
            title={sidebarLabel}
            aria-expanded={expanded}
            aria-controls="main-navigation"
            onClick={() =>
              saveDisplayPreferences({ ...display, expandedSidebar: !expanded })
            }
          >
            {expanded !== (display.menuSide === "Right") ? (
              <ChevronsLeft size={18} />
            ) : (
              <ChevronsRight size={18} />
            )}
          </button>
          <nav
            id="main-navigation"
            aria-label="Main navigation"
            onClick={(event) => {
              if ((event.target as HTMLElement).closest("a"))
                setMobileMenu(false);
            }}
          >
            {display.menuOrder.map((label) => {
              if (label !== "Downloads") {
                const Icon = icons[glyphs[label]];
                return (
                  <NavLink
                    key={label}
                    to={"/" + label.toLowerCase()}
                    end={label === "Library"}
                    data-label={label}
                  >
                    <Icon size={19} />
                    {label}
                  </NavLink>
                );
              }
              return (
                <NavLink
                  key={label}
                  to="/requests"
                  aria-label="Downloads"
                  data-label="Downloads"
                  title={`${waitingLabel} active ${waitingLabel === "1" ? "request" : "requests"}`}
                >
                  <span className="downloads-icon">
                    <Download size={19} />
                    {waiting > 0 && (
                      <span
                        className="nav-count"
                        data-wide={waitingLabel.length > 2}
                      >
                        {waiting > 999 ? "999+" : waitingLabel}
                        <span className="sr-only"> active requests</span>
                      </span>
                    )}
                  </span>
                  Downloads
                </NavLink>
              );
            })}
            <NavLink
              to="/settings"
              data-label="Settings"
              className="nav-settings"
            >
              <Settings size={19} />
              Settings
            </NavLink>
          </nav>
          <ThemeToggle />
        </aside>
        <div className="workspace">
          <header className="topbar">
            <div id="section-search" />
            {bookPath && (
              <button
                type="button"
                className="topbar-back"
                aria-label="Back"
                onClick={() => navigate(-1)}
              >
                <ArrowLeft size={20} aria-hidden="true" />
              </button>
            )}
            {!bookPath &&
              !(
                (location.pathname === "/discover" &&
                  !new URLSearchParams(location.search).has("list") &&
                  !new URLSearchParams(location.search).has("shelf") &&
                  [
                    "home",
                    "collections",
                    "awards",
                    "podcasts",
                    "magazines",
                    "calendar",
                  ].includes(
                    new URLSearchParams(location.search).get("view") || "home",
                  )) ||
                location.pathname === "/podcasts" ||
                location.pathname === "/magazines" ||
                location.pathname === "/library" ||
                location.pathname === "/favourites" ||
                location.pathname === "/requests" ||
                location.pathname === "/settings" ||
                location.pathname === "/search"
              ) && <DiscoverSearch inline />}
            <div className="topbar-actions">
              {(area ||
                location.pathname === "/requests" ||
                location.pathname === "/settings") && (
                <LayoutMenu
                  key={
                    discoverHome
                      ? "discover-home"
                      : location.pathname + location.search
                  }
                  area={area}
                  shelves={discoverHome}
                />
              )}
              {online && auth.user.role === "admin" && <ConnectionHealth />}
              <div className="topbar-profile">
                <ProfilePicture user={auth.user} />
                <button
                  className="icon-button"
                  aria-label="Sign out"
                  title="Sign out"
                  onClick={() => logout.mutate()}
                  disabled={logout.isPending}
                >
                  <LogOut size={18} />
                </button>
              </div>
            </div>
          </header>
          {addingList && (
            <Suspense fallback={<Loading />}>
              <AddDiscoveryList close={() => setAddingList(false)} />
            </Suspense>
          )}
          <main id="main" className="main-content">
            {online &&
              auth.user.role === "admin" &&
              ["/requests", "/settings"].includes(location.pathname) && (
                <ConnectionHealth inline />
              )}
            <Notice error={logout.error} />
            <Notice error={listsRefresh.error} />
            {listPath && (listsRefresh.busy || listsRefresh.message) && (
              <p role="status">
                {listsRefresh.busy ? "Refreshing lists…" : listsRefresh.message}
              </p>
            )}
            <ErrorBoundary key={location.pathname}>
              <Suspense
                fallback={
                  <ContentSkeleton
                    kind={
                      location.pathname.includes("/books/") ? "book" : "rows"
                    }
                  />
                }
              >
                <Routes>
                  <Route
                    path="/getting-started"
                    element={<SettingsRedirect to="/onboarding" />}
                  />
                  <Route
                    path="/settings"
                    element={
                      <SettingsPage
                        role={auth.user.role}
                        permissions={permissions}
                      />
                    }
                  />
                  <Route
                    path="/following"
                    element={
                      canEdit ? (
                        <Navigate
                          to={`/library?view=following${location.search ? "&" + location.search.slice(1) : ""}`}
                          replace
                        />
                      ) : (
                        <Navigate to="/" replace />
                      )
                    }
                  />
                  <Route
                    path="/authors/hardcover/:externalId"
                    element={<AuthorDetail canEdit={canEdit} />}
                  />
                  <Route
                    path="/discover"
                    element={
                      <Discover
                        admin={auth.user.role === "admin"}
                        canEdit={auth.user.role !== "viewer"}
                      />
                    }
                  />
                  <Route
                    path="/discover/series"
                    element={<Navigate to="/discover?view=series" replace />}
                  />
                  <Route
                    path="/discover/collections/:collectionId"
                    element={<Discover canEdit={auth.user.role !== "viewer"} />}
                  />
                  <Route
                    path="/discover/books/:provider/:externalId"
                    element={
                      <DiscoverBook canEdit={auth.user.role !== "viewer"} />
                    }
                  />
                  <Route
                    path="/discover/lists"
                    element={
                      <CommunityLists canEdit={auth.user.role !== "viewer"} />
                    }
                  />
                  <Route
                    path="/discover/lists/:externalId"
                    element={
                      <CommunityLists canEdit={auth.user.role !== "viewer"} />
                    }
                  />
                  <Route
                    path="/download-preferences"
                    element={<SettingsRedirect to="/settings#preferences" />}
                  />
                  <Route
                    path="/"
                    element={<SettingsRedirect to="/library" />}
                  />
                  <Route
                    path="/books/:id"
                    element={
                      <BookDetail
                        canEdit={auth.user.role !== "viewer"}
                        admin={auth.user.role === "admin"}
                      />
                    }
                  />
                  <Route path="/read/:assetId" element={<EbookReader />} />
                  <Route
                    path="/read/magazine/:assetId"
                    element={<EbookReader magazineUser={auth.user.id} />}
                  />
                  <Route
                    path="/listen/:assetId"
                    element={<AudiobookPlayer />}
                  />
                  <Route
                    path="/search"
                    element={
                      params.has("provider") &&
                      params.get("provider") !== "automatic" ? (
                        <ProviderSearch canEdit={auth.user.role !== "viewer"} />
                      ) : (
                        <CombinedSearch admin={auth.user.role === "admin"} />
                      )
                    }
                  />
                  <Route
                    path="/series/hardcover/:externalId"
                    element={<Series canEdit={auth.user.role !== "viewer"} />}
                  />
                  <Route
                    path="/metadata"
                    element={<SettingsRedirect to="/settings#catalog" />}
                  />
                  <Route
                    path="/sources"
                    element={<SettingsRedirect to="/search" />}
                  />
                  <Route
                    path="/sources/audiobookbay"
                    element={<SettingsRedirect to="/search" />}
                  />
                  <Route
                    path="/sources/prowlarr"
                    element={<SettingsRedirect to="/search" />}
                  />
                  <Route
                    path="/sources/artifacts/:id"
                    element={
                      auth.user.role !== "viewer" ? (
                        <SourceArtifact />
                      ) : (
                        <Navigate to="/" replace />
                      )
                    }
                  />
                  <Route
                    path="/downloaders"
                    element={<SettingsRedirect to="/settings#downloaders" />}
                  />
                  <Route
                    path="/organization/destinations"
                    element={<SettingsRedirect to="/settings#libraries" />}
                  />
                  <Route
                    path="/organization/inspections"
                    element={
                      auth.user.role === "admin" ? (
                        <ImportReview />
                      ) : (
                        <Navigate to="/" replace />
                      )
                    }
                  />
                  <Route
                    path="/organization"
                    element={<SettingsRedirect to="/settings#naming" />}
                  />
                  <Route
                    path="/lists"
                    element={<Lists canEdit={auth.user.role !== "viewer"} />}
                  />
                  <Route
                    path="/lists/:id"
                    element={<Lists canEdit={auth.user.role !== "viewer"} />}
                  />
                  <Route
                    path="/requests"
                    element={
                      <RequestsPage
                        admin={auth.user.role === "admin"}
                        canRequest={canManageOwnRequests(
                          permissions,
                          auth.user.role,
                        )}
                        canApprove={
                          auth.user.role === "admin" ||
                          permissions.includes("manage_requests")
                        }
                      />
                    }
                  />
                  <Route
                    path="/activity"
                    element={<LegacyActivityRedirect />}
                  />
                  <Route
                    path="/accounts"
                    element={<SettingsRedirect to="/settings#accounts" />}
                  />
                  {podcasts && (
                    <Route
                      path="/podcasts"
                      element={
                        <Navigate
                          replace
                          to={
                            params.get("q")
                              ? "/discover?view=podcasts&q=" +
                                encodeURIComponent(params.get("q")!)
                              : "/library?view=podcasts"
                          }
                        />
                      }
                    />
                  )}
                  {podcasts && (
                    <Route path="/podcasts/:id" element={<PodcastDetail />} />
                  )}
                  <Route
                    path="/magazines"
                    element={
                      <Navigate
                        replace
                        to="/discover?view=magazines"
                        state={location.state}
                      />
                    }
                  />
                  <Route path="/favourites" element={<Favourites />} />
                  <Route
                    path="/library"
                    element={
                      <MyLibrary
                        admin={auth.user.role === "admin"}
                        canEdit={auth.user.role !== "viewer"}
                      />
                    }
                  />
                  <Route
                    path="/review"
                    element={
                      auth.user.role === "admin" ? (
                        <LibraryReview />
                      ) : (
                        <Navigate to="/library" replace />
                      )
                    }
                  />
                  <Route
                    path="/connections"
                    element={<SettingsRedirect to="/settings#libraries" />}
                  />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </ErrorBoundary>
          </main>
        </div>
        <AudioPlayerUI />
      </div>
    </AudioPlayerProvider>
  );
}

function SettingsRedirect({ to }: { to: string }) {
  const location = useLocation();
  const [path, hash] = to.split("#");
  return (
    <Navigate
      to={`${path}${location.search}${hash ? `#${hash}` : ""}`}
      replace
    />
  );
}

function LegacyActivityRedirect() {
  const location = useLocation();
  return (
    <SettingsRedirect
      to={
        location.hash === "#downloads"
          ? "/requests#downloads"
          : "/settings#logs"
      }
    />
  );
}
