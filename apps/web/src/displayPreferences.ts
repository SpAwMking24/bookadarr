import { useSyncExternalStore } from "react";
import { isTheme, palettes, paletteStyle, design, type Theme } from "./themes";
import { skinKey, savedSkin } from "./skins";

export const shortcuts = [
  "Discover",
  "Library",
  "Favourites",
  "Downloads",
] as const;
export type Shortcut = (typeof shortcuts)[number];
export const menuOptions = {
  menuStyle: ["Classic", "Floating", "Minimal"],
  menuSide: ["Left", "Right"],
  menuAlign: ["Top", "Centre", "Bottom"],
  menuIcons: ["Before", "Above", "After"],
} as const;
type MenuPreferences = {
  [K in keyof typeof menuOptions]: (typeof menuOptions)[K][number];
} & { menuOrder: Shortcut[]; expandedSidebar: boolean };
export const menuDefaults: MenuPreferences = {
  menuStyle: "Classic",
  menuSide: "Left",
  menuAlign: "Centre",
  menuIcons: "Before",
  menuOrder: [...shortcuts],
  expandedSidebar: false,
};
type DisplayPreferences = MenuPreferences & {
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
  { id: "podcasts", label: "Podcasts", path: /^\/podcasts$/ },
  { id: "magazines", label: "Magazines", path: /^\/magazines$/ },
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
  ...menuDefaults,
  areas: {},
};
const key = "book-search:display:v1";
let snapshot = displayDefaults;
function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "{}");
    snapshot = { ...displayDefaults };
    if (saved.openingAnimation === false) snapshot.openingAnimation = false;
    snapshot.expandedSidebar = saved.expandedSidebar === true;
    for (const k of Object.keys(menuOptions) as (keyof typeof menuOptions)[]) {
      if ((menuOptions[k] as readonly string[]).includes(saved[k]))
        Object.assign(snapshot, { [k]: saved[k] });
    }
    if (Array.isArray(saved.menuOrder)) {
      const valid = saved.menuOrder.filter((v: Shortcut) =>
        shortcuts.includes(v),
      );
      snapshot.menuOrder = [...new Set<Shortcut>([...valid, ...shortcuts])];
    }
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

export type { Theme };
export function readTheme(): Theme {
  const id = document.documentElement.dataset.palette;
  return isTheme(id) ? id : "dark";
}
function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = palettes[theme].scheme;
  root.dataset.palette = theme;
  const scene = design(theme).scene;
  root.style.setProperty(
    "--scene",
    scene < 0 ? "none" : "url(/assets/themes/" + scene + ".webp)",
  );
  root.toggleAttribute("data-illustrated", scene >= 0);
  for (const [key, value] of Object.entries(paletteStyle(theme))) {
    if (key.startsWith("--")) root.style.setProperty(key, String(value));
  }
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute(
      "content",
      theme === "light" ? "#f6f3ed" : palettes[theme].bg,
    );
}
function restoreTheme() {
  let saved;
  try {
    saved = localStorage.getItem("bookadarr:theme");
  } catch {
    /* Storage disabled */
  }
  applyTheme(isTheme(saved) ? saved : "dark");
}
restoreTheme();
window.addEventListener("storage", (event) => {
  if (event.key === skinKey || event.key === null)
    palettes.custom = savedSkin();
  if (
    event.key === "bookadarr:theme" ||
    event.key === skinKey ||
    event.key === null
  ) {
    restoreTheme();
    window.dispatchEvent(new Event("bookadarr:theme"));
  }
});
export function oppositeTheme(theme: Theme): Theme {
  const scheme = palettes[theme].scheme === "light" ? "dark" : "light";
  try {
    const saved = localStorage.getItem("bookadarr:last-" + scheme);
    if (isTheme(saved) && palettes[saved].scheme === scheme) return saved;
  } catch {
    /* Storage disabled */
  }
  return scheme;
}
export function setTheme(theme: Theme) {
  applyTheme(theme);
  try {
    localStorage.setItem("bookadarr:theme", theme);
    localStorage.setItem("bookadarr:last-" + palettes[theme].scheme, theme);
  } catch {
    /* Still apply the theme to this session. */
  }
  window.dispatchEvent(new Event("bookadarr:theme"));
}
export function useTheme() {
  return useSyncExternalStore((changed) => {
    window.addEventListener("bookadarr:theme", changed);
    return () => window.removeEventListener("bookadarr:theme", changed);
  }, readTheme);
}
export function useDesign() {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener("bookadarr:theme", notify);
      return () => window.removeEventListener("bookadarr:theme", notify);
    },
    () => palettes[readTheme()],
  );
}
