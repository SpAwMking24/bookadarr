import {
  BookOpen,
  Compass,
  Heart,
  Download,
  Settings,
  Flower,
  Cat,
  Trees,
  Mountain,
  Rocket,
  Music,
  Waves,
  Orbit,
  Zap,
  Castle,
  Coffee,
  Sun,
  Sparkles,
  Moon,
  Cloud,
  Scroll,
  Disc,
  Library,
  Star,
  Bookmark,
  CloudDownload,
  ArrowDownCircle,
  SlidersHorizontal,
  Wrench,
  Headphones,
  Map,
  Search,
} from "lucide-react";
export const icons = {
  Compass,
  BookOpen,
  Heart,
  Download,
  Settings,
  Flower,
  Cat,
  Trees,
  Mountain,
  Rocket,
  Music,
  Waves,
  Orbit,
  Zap,
  Castle,
  Coffee,
  Sun,
  Sparkles,
  Moon,
  Cloud,
  Scroll,
  Disc,
  Library,
  Star,
  Bookmark,
  CloudDownload,
  ArrowDownCircle,
  SlidersHorizontal,
  Wrench,
  Headphones,
  Map,
  Search,
};
export const baseIcons = {
  Discover: "Compass",
  Library: "BookOpen",
  Favourites: "Heart",
  Downloads: "Download",
  Settings: "Settings",
} as const;
export type NavIcons = Record<keyof typeof baseIcons, keyof typeof icons>;
export const scenes = {
  anime: {
    label: "Anime",
    bg: "#291c32",
    fg: "#ffeaf5",
    link: "#ffaecb",
    surface: "#402d48",
    scheme: "dark",
    scene: 0,
    icon: "Flower",
  },
  cartoon: {
    label: "Cartoon",
    bg: "#fff1c7",
    fg: "#322143",
    link: "#8c3900",
    surface: "#fff9eb",
    scheme: "light",
    scene: 1,
    icon: "Cat",
  },
  nature: {
    label: "Nature",
    bg: "#10251e",
    fg: "#e1f4df",
    link: "#a4e3a2",
    surface: "#1d392e",
    scheme: "dark",
    scene: 2,
    icon: "Trees",
  },
  landscape: {
    label: "Landscape",
    bg: "#f8e6c9",
    fg: "#3c281e",
    link: "#923e12",
    surface: "#fff5e2",
    scheme: "light",
    scene: 3,
    icon: "Mountain",
  },
  scifi: {
    label: "Sci-Fi",
    bg: "#081927",
    fg: "#dcfcff",
    link: "#5ee4fa",
    surface: "#132d40",
    scheme: "dark",
    scene: 4,
    icon: "Rocket",
  },
  music: {
    label: "Music",
    bg: "#281328",
    fg: "#fff0f9",
    link: "#ff94cf",
    surface: "#402039",
    scheme: "dark",
    scene: 5,
    icon: "Music",
  },
  ocean: {
    label: "Ocean",
    bg: "#05282f",
    fg: "#e1fbff",
    link: "#68e9dc",
    surface: "#123d43",
    scheme: "dark",
    scene: 6,
    icon: "Waves",
  },
  galaxy: {
    label: "Galaxy",
    bg: "#1c1635",
    fg: "#f0eaff",
    link: "#c8aaff",
    surface: "#30264b",
    scheme: "dark",
    scene: 7,
    icon: "Orbit",
  },
  cyberpunk: {
    label: "Cyberpunk",
    bg: "#210f1d",
    fg: "#fceef4",
    link: "#ff879e",
    surface: "#391b2b",
    scheme: "dark",
    scene: 8,
    icon: "Zap",
  },
  fantasy: {
    label: "Fantasy",
    bg: "#241e24",
    fg: "#fff5d8",
    link: "#f4ca77",
    surface: "#3a3033",
    scheme: "dark",
    scene: 9,
    icon: "Castle",
  },
  coffee: {
    label: "Coffee",
    bg: "#30201c",
    fg: "#fff1df",
    link: "#ebbb8a",
    surface: "#45302a",
    scheme: "dark",
    scene: 10,
    icon: "Coffee",
  },
  woodblock: {
    label: "Woodblock",
    bg: "#f5edd7",
    fg: "#173142",
    link: "#a12c24",
    surface: "#fff9ee",
    scheme: "light",
    scene: 11,
    icon: "Sun",
  },
  meadow: {
    label: "Meadow",
    bg: "#edf3d8",
    fg: "#243820",
    link: "#4a6213",
    surface: "#f9fbe9",
    scheme: "light",
    scene: 12,
    icon: "Flower",
  },
  desert: {
    label: "Desert",
    bg: "#f5dec9",
    fg: "#3c1f16",
    link: "#8b321a",
    surface: "#fff5eb",
    scheme: "light",
    scene: 13,
    icon: "Sun",
  },
  aurora: {
    label: "Aurora",
    bg: "#071c21",
    fg: "#d8ffed",
    link: "#69efbc",
    surface: "#123238",
    scheme: "dark",
    scene: 14,
    icon: "Sparkles",
  },
  noir: {
    label: "Noir",
    bg: "#101113",
    fg: "#f3f3f3",
    link: "#d2d6db",
    surface: "#222326",
    scheme: "dark",
    scene: 15,
    icon: "Moon",
  },
  popart: {
    label: "Pop-Art",
    bg: "#fff4ab",
    fg: "#231930",
    link: "#972332",
    surface: "#fff9dd",
    scheme: "light",
    scene: 16,
    icon: "Zap",
  },
  clouds: {
    label: "Clouds",
    bg: "#e1efff",
    fg: "#1d3247",
    link: "#29589c",
    surface: "#f6fbff",
    scheme: "light",
    scene: 17,
    icon: "Cloud",
  },
  gothic: {
    label: "Gothic",
    bg: "#1b1512",
    fg: "#f8ebd5",
    link: "#ffbd71",
    surface: "#32251f",
    scheme: "dark",
    scene: 18,
    icon: "Scroll",
  },
  synthwave: {
    label: "Synthwave",
    bg: "#20123a",
    fg: "#fbedff",
    link: "#ff98e4",
    surface: "#392059",
    scheme: "dark",
    scene: 19,
    icon: "Disc",
  },
} as const;
export type Skin = {
  label: string;
  bg: string;
  fg: string;
  link: string;
  surface: string;
  scheme: "light" | "dark";
  scene: number;
  icons: NavIcons;
};
export const starter: Skin = {
  label: "My night sky",
  bg: "#14192b",
  fg: "#f2f5ff",
  link: "#a0dafa",
  surface: "#212944",
  scheme: "dark",
  scene: 7,
  icons: { ...baseIcons, Discover: "Orbit", Favourites: "Star" },
};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const x = parseInt(hex.slice(i, i + 2), 16) / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function validateSkin(input: unknown): Skin {
  const s = input as Skin;
  if (
    !s ||
    typeof s.label !== "string" ||
    !s.label.trim() ||
    s.label.length > 32 ||
    !Number.isInteger(s.scene) ||
    s.scene < -1 ||
    s.scene >= Object.keys(scenes).length ||
    ![s.bg, s.fg, s.link, s.surface].every(
      (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c),
    )
  )
    throw Error(
      "Use a name, four six-digit hex colours and an available scene.",
    );
  const picked: NavIcons = { ...baseIcons };
  for (const key of Object.keys(picked) as (keyof NavIcons)[]) {
    const icon = s.icons?.[key];
    if (typeof icon !== "string" || !Object.hasOwn(icons, icon))
      throw Error("Choose a listed icon for " + key + ".");
    picked[key] = icon;
  }
  for (const bg of [s.bg, s.surface])
    for (const ink of [s.fg, s.link]) {
      const a = luminance(bg) + 0.05,
        b = luminance(ink) + 0.05;
      if (Math.max(a, b) / Math.min(a, b) < 4.5)
        throw Error(
          "Increase text and accent contrast against both backgrounds (4.5:1).",
        );
    }
  return {
    label: s.label.trim(),
    bg: s.bg,
    fg: s.fg,
    link: s.link,
    surface: s.surface,
    scheme: luminance(s.bg) < luminance(s.fg) ? "dark" : "light",
    scene: s.scene,
    icons: picked,
  };
}
export const skinKey = "bookadarr:custom:v1";
export function savedSkin() {
  try {
    return validateSkin(JSON.parse(localStorage.getItem(skinKey) || "null"));
  } catch {
    return starter;
  }
}
