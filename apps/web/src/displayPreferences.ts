import { useSyncExternalStore } from "react";

type DisplayPreferences = {
  defaultShape: "square" | "portrait";
  audioShape: "square" | "portrait";
  ebookShape: "square" | "portrait";
  coverStyle: CoverStyle;
  openingAnimation: boolean;
  areas: Partial<Record<LayoutArea, AreaLayout>>;
};
export type CoverStyle = "flat" | "3d" | "angled";
export type PageLayout = "small" | "covers" | "large" | "list";
export const layoutAreas = [
  { id: "discover", label: "Discover", path: /^\/(discover|lists)/ },
  { id: "library", label: "Library", path: /^\/library/ },
  { id: "favourites", label: "Favourites", path: /^\/favourites/ },
  { id: "authors", label: "Authors and series", path: /^\/(authors|series)/ },
  { id: "search", label: "Search", path: /^\/search/ },
] as const;
export type LayoutArea = (typeof layoutAreas)[number]["id"];
export type AreaLayout = { layout: PageLayout; cover: CoverStyle | "default" };
const displayDefaults: DisplayPreferences = {
  defaultShape: "portrait",
  audioShape: "portrait",
  ebookShape: "portrait",
  coverStyle: "3d",
  openingAnimation: true,
  areas: {},
};
const key = "book-search:display:v1";
let snapshot = displayDefaults;
function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "{}");
    snapshot = { ...displayDefaults };
    if (saved.openingAnimation === false) snapshot.openingAnimation = false;
    for (const { id } of layoutAreas) {
      const area = saved.areas?.[id];
      if (
        ["small", "covers", "large", "list"].includes(area?.layout) &&
        ["default", "flat", "3d", "angled"].includes(area?.cover)
      )
        snapshot.areas = {
          ...snapshot.areas,
          [id]: { layout: area.layout, cover: area.cover },
        };
    }
    if (
      saved.coverStyle === "flat" ||
      saved.coverStyle === "3d" ||
      saved.coverStyle === "angled"
    )
      snapshot.coverStyle = saved.coverStyle;
    for (const name of ["defaultShape", "audioShape", "ebookShape"] as const) {
      const value = saved[name];
      if (
        name === "audioShape" ||
        name === "ebookShape" ||
        name === "defaultShape"
      ) {
        if (value === "square" || value === "portrait") snapshot[name] = value;
      }
    }
  } catch {
    snapshot = displayDefaults;
  }
  applyCoverStyle();
}
let currentArea: LayoutArea | undefined;
export function areaLayout(
  preferences: DisplayPreferences,
  area?: LayoutArea,
): AreaLayout {
  return (
    (area && preferences.areas[area]) || { layout: "covers", cover: "default" }
  );
}
function applyCoverStyle() {
  const { layout, cover } = areaLayout(snapshot, currentArea);
  const page = document.documentElement.dataset;
  page.coverStyle = cover === "default" ? snapshot.coverStyle : cover;
  page.layout = layout;
}
/** Each part of the app keeps its own layout, applied when it is opened. */
export function showArea(path: string) {
  currentArea = layoutAreas.find((area) => area.path.test(path))?.id;
  applyCoverStyle();
  return currentArea;
}
read();
const listeners = new Set<() => void>();
window.addEventListener("storage", (event) => {
  if (event.key === key || event.key === null) {
    read();
    listeners.forEach((notify) => notify());
  }
});
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
export function readDisplayPreferences() {
  return snapshot;
}
export function useDisplayPreferences() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
export function saveDisplayPreferences(value: DisplayPreferences) {
  localStorage.setItem(key, JSON.stringify(value));
  snapshot = value;
  applyCoverStyle();
  listeners.forEach((notify) => notify());
}

export type Theme = "dark" | "light";
const readTheme = (): Theme =>
  document.documentElement.dataset.theme === "light" ? "light" : "dark";
export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("dewarr:theme", theme);
  window.dispatchEvent(new Event("bookadarr:theme"));
}
export function useTheme() {
  return useSyncExternalStore((changed) => {
    window.addEventListener("bookadarr:theme", changed);
    return () => window.removeEventListener("bookadarr:theme", changed);
  }, readTheme);
}
