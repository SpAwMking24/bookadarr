import type { CSSProperties } from "react";
import { Check } from "lucide-react";
import { scenes, savedSkin, baseIcons, type NavIcons } from "./skins";

export const papers = {
  kindle: {
    label: "Kindle",
    scheme: "light",
    bg: "#f4f2e9",
    fg: "#171714",
    link: "#24241f",
    surface: "#faf9f1",
  },
  light: {
    label: "Light",
    scheme: "light",
    bg: "#faf9f6",
    fg: "#1c1917",
    link: "#2558a8",
    surface: "#ffffff",
  },
  ink: {
    label: "E-Ink",
    scheme: "light",
    bg: "#e8e9e5",
    fg: "#101110",
    link: "#202220",
    surface: "#f5f6f3",
  },
  sepia: {
    label: "Sepia",
    scheme: "light",
    bg: "#f5eedf",
    fg: "#3b2f1e",
    link: "#854317",
    surface: "#fff8e9",
  },
  sage: {
    label: "Sage",
    scheme: "light",
    bg: "#dfe9df",
    fg: "#1d3027",
    link: "#22583f",
    surface: "#eff5ed",
  },
  dark: {
    label: "Dark",
    scheme: "dark",
    bg: "#16171a",
    fg: "#e8e6e1",
    link: "#ebcda7",
    surface: "#1c1d21",
  },
  midnight: {
    label: "Midnight",
    scheme: "dark",
    bg: "#101929",
    fg: "#dce5f1",
    link: "#9dc6fc",
    surface: "#1a273c",
  },
} as const;
export const palettes = { ...papers, ...scenes, custom: savedSkin() };
export type Theme = keyof typeof palettes;
export function design(id: Theme) {
  const p = palettes[id];
  const icons: NavIcons =
    "icons" in p
      ? p.icons
      : {
          ...baseIcons,
          ...("icon" in p
            ? {
                Discover: p.icon,
                Favourites: "Star" as const,
                Library: "Library" as const,
                Downloads: "CloudDownload" as const,
                Settings: "SlidersHorizontal" as const,
              }
            : {}),
        };
  return { ...p, icons, scene: "scene" in p ? p.scene : -1 };
}
export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && Object.hasOwn(palettes, value);
}

export function paletteStyle(theme: Theme) {
  const p = palettes[theme];
  return {
    "--paper": p.bg,
    "--paper-ink": p.fg,
    "--paper-link": p.link,
    "--paper-surface": p.surface,
    colorScheme: p.scheme,
  } as CSSProperties;
}

export function ThemePicker({
  value,
  onChange,
}: {
  value: Theme;
  onChange: (theme: Theme) => void;
}) {
  return (
    <div className="paper-picker">
      {(Object.keys(papers) as Theme[]).map((id) => {
        const p = palettes[id];
        return (
          <button
            key={id}
            data-paper={id}
            type="button"
            aria-pressed={value === id}
            style={{ background: p.bg, color: p.fg }}
            onClick={() => onChange(id)}
          >
            <span aria-hidden="true">Aa</span>
            {p.label}
            {value === id && (
              <Check size={14} strokeWidth={2.5} aria-hidden="true" />
            )}
          </button>
        );
      })}
    </div>
  );
}
