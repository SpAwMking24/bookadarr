import { lazy } from "react";
import {
  BookOpen,
  Bell,
  Database,
  Download,
  FileText,
  Library,
  ListChecks,
  Palette,
  PenLine,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Smartphone,
  Users,
} from "lucide-react";
import SettingsGroup from "../components/SettingsGroup";
import { Updates } from "../components/ApplicationRelease";

const Notifications = lazy(() => import("./Notifications"));
const Logs = lazy(() => import("./Activity"));
const Display = lazy(() => import("./DisplaySettings"));
const ReadingAccounts = lazy(() => import("./ReadingAccounts"));
const Metadata = lazy(() => import("./MetadataSettings"));
const Libraries = lazy(() => import("./Connections"));
const Sources = lazy(() => import("./SourceSettings"));
const Downloaders = lazy(() => import("./Downloaders"));
const Preferences = lazy(() => import("./DownloadPreferences"));
const Naming = lazy(() => import("./Organization"));
const Recovery = lazy(() => import("./DownloadRecoverySettings"));
const Capacity = lazy(() => import("./CapacitySettings"));
const ReadingApps = lazy(() => import("./ReadingApps"));
const Accounts = lazy(() => import("./Accounts"));

/** Side menu order, with the icon and heading for each page. */
export const settingsMenu = [
  {
    title: "Your account",
    items: [
      { id: "display", icon: SlidersHorizontal },
      { id: "appearance", icon: Palette },
      { id: "reading", icon: BookOpen },
      { id: "reading-apps", icon: Smartphone },
      { id: "notifications", icon: Bell },
    ],
  },
  {
    title: "Library",
    items: [
      { id: "libraries", icon: Library },
      { id: "catalog", icon: Database },
      { id: "naming", icon: PenLine },
    ],
  },
  {
    title: "Downloads",
    items: [
      { id: "sources", icon: Search },
      { id: "downloaders", icon: Download },
      { id: "preferences", icon: ListChecks },
    ],
  },
  {
    title: "Server",
    items: [
      { id: "accounts", icon: Users },
      { id: "logs", icon: FileText },
      { id: "updates", icon: RefreshCw },
    ],
  },
];

export function settingsSections(role: string, permissions: string[] = []) {
  const admin = role === "admin";
  const manageUsers = admin || permissions.includes("manage_users");
  return [
    { id: "display", title: "General", content: <Display /> },
    { id: "appearance", title: "Appearance", content: <Display appearance /> },
    {
      id: "catalog",
      title: "Metadata",
      content: <Metadata admin={admin} embedded />,
    },
    ...(role !== "viewer"
      ? [
          {
            id: "reading",
            title: "Reading accounts",
            content: <ReadingAccounts />,
          },
        ]
      : []),
    {
      id: "reading-apps",
      title: "Reading apps & Kindle",
      content: <ReadingApps admin={admin} />,
    },
    ...(!admin && role !== "viewer"
      ? [
          {
            id: "libraries",
            title: "Libraries",
            content: <Preferences admin={false} embedded librariesOnly />,
          },
        ]
      : []),
    ...(admin
      ? [
          {
            id: "libraries",
            title: "Libraries",
            content: <Libraries embedded />,
          },
          { id: "sources", title: "Download sources", content: <Sources /> },
          {
            id: "downloaders",
            title: "Download clients",
            content: (
              <>
                <Downloaders embedded />
                <Capacity />
                <SettingsGroup
                  id="recovery"
                  title="Download recovery"
                  description="Retry stalled downloads, review replacements, and manage blocked releases."
                >
                  <Recovery />
                </SettingsGroup>
              </>
            ),
          },
        ]
      : []),
    ...(role !== "viewer"
      ? [
          {
            id: "preferences",
            title: "Download preferences",
            content: <Preferences admin={admin} embedded />,
          },
        ]
      : []),
    ...(admin
      ? [{ id: "naming", title: "File naming", content: <Naming embedded /> }]
      : []),
    ...(manageUsers
      ? [
          {
            id: "accounts",
            title: "Users & access",
            content: (
              <>
                <Accounts embedded />
              </>
            ),
          },
        ]
      : []),
    {
      id: "notifications",
      title: "Notifications",
      content: <Notifications admin={admin} />,
    },
    { id: "logs", title: "Logs", content: <Logs admin={admin} /> },
    { id: "updates", title: "Updates", content: <Updates admin={admin} /> },
  ];
}
