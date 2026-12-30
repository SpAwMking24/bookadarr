import { useState } from "react";
import { design, palettes, type Theme } from "../themes";
import {
  scenes,
  icons,
  starter,
  validateSkin,
  skinKey,
  type Skin,
  type NavIcons,
} from "../skins";
import { setTheme, useTheme, useDesign } from "../displayPreferences";
function download(s: Skin) {
  const a = document.createElement("a");
  a.href =
    "data:application/json;charset=utf-8," +
    encodeURIComponent(JSON.stringify(s, null, 2));
  a.download = "bookadarr-theme.json";
  a.click();
}
export default function ThemeStudio({ custom = false }: { custom?: boolean }) {
  const theme = useTheme();
  useDesign();
  const [draft, edit] = useState<Skin | null>(null);
  const [message, say] = useState("");
  const entries = Object.entries(scenes);
  function attempt(fn: () => void) {
    try {
      say("");
      fn();
    } catch (e) {
      say(e instanceof Error ? e.message : "Unable to save theme.");
    }
  }
  return (
    <div className="studio">
      {!custom ? (
        <>
          <h3>Illustrated themes</h3>
          <div className="scene-grid">
            {entries.map(([id, p]) => (
              <button
                key={id}
                type="button"
                aria-pressed={theme === id}
                onClick={() => {
                  setTheme(id as Theme);
                  edit(null);
                  say("");
                }}
                style={{ color: p.fg, background: p.surface }}
              >
                <img src={"/assets/themes/" + p.scene + ".webp"} alt="" />
                <span>{p.label}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <h3>Custom theme</h3>
          <p className="muted">
            Start from {palettes[theme].label} or import a theme. Changes stay
            on this device.
          </p>
          <div className="skin-actions">
            <button
              type="button"
              aria-pressed={theme === "custom"}
              onClick={() => {
                setTheme("custom");
                edit(null);
                say("");
              }}
            >
              Use {palettes.custom.label}
            </button>
            <button
              type="button"
              onClick={() => {
                edit({
                  ...design(theme),
                  label:
                    theme === "custom"
                      ? palettes.custom.label
                      : "My " + palettes[theme].label,
                });
                say("");
              }}
            >
              Edit colours &amp; icons
            </button>
          </div>
          <h3>Theme files</h3>
          <div className="skin-actions">
            <button type="button" onClick={() => download(starter)}>
              Download template
            </button>
            <button
              type="button"
              onClick={() => download(validateSkin(design(theme)))}
            >
              Export theme
            </button>
            <label className="skin-file">
              Import JSON
              <input
                type="file"
                accept=".json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  try {
                    if (file.size > 16384)
                      throw Error("Use a theme file under 16 KB.");
                    edit(validateSkin(JSON.parse(await file.text())));
                    say("Preview loaded. Save to apply it.");
                  } catch {
                    say(
                      "Invalid theme. Check the template, colours and icons.",
                    );
                  }
                }}
              />
            </label>
          </div>
          {draft && (
            <div className="skin-editor">
              <p>
                Save replaces your custom theme on this device. Export it first
                to keep a copy.
              </p>
              <div
                className="skin-demo"
                style={{ background: draft.bg, color: draft.fg }}
              >
                <strong>{draft.label}</strong>
                <span style={{ background: draft.surface, color: draft.link }}>
                  {Object.values(draft.icons).map((id, i) => {
                    const Icon = icons[id];
                    return <Icon size={20} key={i} />;
                  })}
                </span>
              </div>
              <div className="skin-fields">
                <label>
                  Name
                  <input
                    maxLength={32}
                    value={draft.label}
                    onChange={(e) => edit({ ...draft, label: e.target.value })}
                  />
                </label>
                <label>
                  Illustration
                  <select
                    value={draft.scene}
                    onChange={(e) =>
                      edit({ ...draft, scene: Number(e.target.value) })
                    }
                  >
                    <option value={-1}>None</option>
                    {entries.map(([id, p]) => (
                      <option key={id} value={p.scene}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                {(["bg", "surface", "fg", "link"] as const).map((k, i) => (
                  <label key={k}>
                    {["Background", "Panel", "Text", "Accent"][i]}
                    <input
                      type="color"
                      value={draft[k]}
                      onChange={(e) => edit({ ...draft, [k]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
              <h3>Sidebar icons</h3>
              <div className="skin-fields">
                {(Object.keys(draft.icons) as (keyof NavIcons)[]).map((key) => (
                  <label key={key}>
                    {key}
                    <select
                      aria-label={key + " icon"}
                      value={draft.icons[key]}
                      onChange={(e) =>
                        edit({
                          ...draft,
                          icons: { ...draft.icons, [key]: e.target.value },
                        })
                      }
                    >
                      {Object.keys(icons).map((name) => (
                        <option key={name}>{name}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <div className="skin-actions">
                <button
                  className="primary"
                  type="button"
                  onClick={() =>
                    attempt(() => {
                      const skin = validateSkin(draft);
                      localStorage.setItem(skinKey, JSON.stringify(skin));
                      palettes.custom = skin;
                      setTheme("custom");
                      edit(null);
                      say("Custom theme saved.");
                    })
                  }
                >
                  Save theme
                </button>
                <button
                  type="button"
                  onClick={() => {
                    edit(null);
                    say("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {message && <p role="status">{message}</p>}
        </>
      )}
    </div>
  );
}
