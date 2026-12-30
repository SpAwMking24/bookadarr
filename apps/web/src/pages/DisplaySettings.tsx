import { Link, useLocation, useNavigate } from "react-router-dom";
import { ChevronUp, ChevronDown } from "lucide-react";
import LayoutChoice from "../components/LayoutChoice";
import { ThemePicker, palettes } from "../themes";
import ThemeStudio from "../components/ThemeStudio";
import {
  layoutAreas,
  menuDefaults,
  menuOptions,
  saveDisplayPreferences,
  setTheme,
  useDisplayPreferences,
  useTheme,
  useDesign,
  type CoverStyle,
} from "../displayPreferences";

const coverStyles: { id: CoverStyle; label: string; note: string }[] = [
  { id: "flat", label: "Flat", note: "Plain cover, no spine or depth" },
  { id: "3d", label: "3D", note: "Spine edge and page edge, face on" },
  { id: "angled", label: "3D angled", note: "Turned so spine and cover show" },
];

const panels = ["Themes", "Custom", "Layout", "Sidebar"];
export default function DisplaySettings({
  appearance = false,
}: {
  appearance?: boolean;
}) {
  const navigate = useNavigate();
  const display = useDisplayPreferences();
  const theme = useTheme();
  useDesign();
  const selected = new URLSearchParams(useLocation().search).get("panel") || "";
  const panel = panels.find((p) => p.toLowerCase() === selected) || "Themes";
  return (
    <div className="display-settings" data-appearance={appearance}>
      {appearance ? (
        <>
          <div
            role="navigation"
            className="appearance-switch"
            aria-label="Appearance sections"
          >
            {panels.map((name) => (
              <Link
                key={name}
                aria-current={panel === name ? "page" : undefined}
                to={
                  name === "Themes"
                    ? "/settings#appearance"
                    : "/settings?panel=" + name.toLowerCase() + "#appearance"
                }
              >
                {name}
              </Link>
            ))}
          </div>
          {panel === "Themes" && (
            <>
              <fieldset className="theme-setting">
                <legend>Classic themes</legend>
                <div className="active-skin">
                  Active: <strong>{palettes[theme].label}</strong>
                </div>
                <ThemePicker value={theme} onChange={setTheme} />
              </fieldset>
              <ThemeStudio />
            </>
          )}
          <div hidden={panel !== "Custom"}>
            <ThemeStudio custom />
          </div>
          {panel === "Layout" && (
            <>
              <fieldset className="cover-style-setting">
                <legend>Book cover appearance</legend>
                <p className="muted">
                  Choose how covers look throughout Bookadarr.
                </p>
                <div className="cover-style-options">
                  {coverStyles.map((option) => (
                    <label key={option.id} className="cover-style-option">
                      <input
                        type="radio"
                        name="cover-style"
                        value={option.id}
                        checked={display.coverStyle === option.id}
                        onChange={() =>
                          saveDisplayPreferences({
                            ...display,
                            coverStyle: option.id,
                          })
                        }
                      />
                      <span className={`cover-style-demo demo-${option.id}`}>
                        <i />
                      </span>
                      <b>{option.label}</b>
                      <small>{option.note}</small>
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="page-layouts">
                <legend>Page layouts</legend>
                <p className="muted">
                  Set a layout for each page on this device.
                </p>
                {layoutAreas.map((area) => (
                  <div key={area.id} className="page-layout-row">
                    <strong>{area.label}</strong>
                    <LayoutChoice area={area.id} />
                  </div>
                ))}
              </fieldset>
            </>
          )}
          {panel === "Sidebar" && (
            <>
              <SideMenuSettings />
              <Link
                className="appearance-link"
                to="/settings?panel=custom#appearance"
              >
                Change individual icons in Custom
              </Link>
            </>
          )}
        </>
      ) : (
        <>
          {window.BookadarrAndroid && (
            <fieldset className="theme-setting">
              <legend>Server</legend>
              <button
                type="button"
                onClick={() => window.BookadarrAndroid?.changeServer()}
              >
                Change server address
              </button>
            </fieldset>
          )}
          <div className="display-opening">
            <label className="check-label">
              <input
                type="checkbox"
                checked={display.openingAnimation}
                onChange={(event) =>
                  saveDisplayPreferences({
                    ...display,
                    openingAnimation: event.target.checked,
                  })
                }
              />
              Animated logo when Bookadarr opens
            </label>
          </div>
          <div className="display-onboarding">
            <h3>Setup guide</h3>
            <p className="muted">
              Review folders, downloads and accounts without resetting your
              settings.
            </p>
            <button type="button" onClick={() => navigate("/onboarding")}>
              Open setup guide
            </button>
          </div>
          <Link className="appearance-link" to="/settings#appearance">
            Themes, layouts and sidebar settings →
          </Link>
        </>
      )}
    </div>
  );
}

function SideMenuSettings() {
  const display = useDisplayPreferences();
  const save = (patch: Partial<typeof menuDefaults>) =>
    saveDisplayPreferences({ ...display, ...patch });
  const move = (from: number, to: number) => {
    const order = [...display.menuOrder];
    order.splice(to, 0, ...order.splice(from, 1));
    save({ menuOrder: order });
  };
  const labels = {
    menuStyle: "Style",
    menuSide: "Screen side",
    menuAlign: "Icon alignment",
    menuIcons: "Icon position",
  };
  return (
    <fieldset className="side-options">
      <legend>Side menu</legend>
      <p className="muted">
        Desktop changes appear immediately. Shortcut order also applies to the
        bottom bar on this device.
      </p>
      {(Object.keys(menuOptions) as (keyof typeof menuOptions)[]).map((key) => {
        const icons = key === "menuIcons";
        return (
          <div
            className="side-choice"
            key={key}
            role="group"
            aria-label={labels[key]}
          >
            <strong>{labels[key]}</strong>
            <div>
              {icons && (
                <button
                  type="button"
                  aria-pressed={!display.expandedSidebar}
                  onClick={() => save({ expandedSidebar: false })}
                >
                  Icons only
                </button>
              )}
              {menuOptions[key].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={
                    (!icons || display.expandedSidebar) &&
                    display[key] === value
                  }
                  onClick={() =>
                    save({
                      [key]: value,
                      ...(icons ? { expandedSidebar: true } : {}),
                    })
                  }
                >
                  {value}
                  {icons ? " label" : ""}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      <div className="side-choice">
        <strong>Shortcut order</strong>
        <ol>
          {display.menuOrder.map((name, i) => (
            <li key={name}>
              <span>{name}</span>
              <button
                type="button"
                aria-label={"Move " + name + " up"}
                disabled={i === 0}
                onClick={() => move(i, i - 1)}
              >
                <ChevronUp size={17} />
              </button>
              <button
                type="button"
                aria-label={"Move " + name + " down"}
                disabled={i === display.menuOrder.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <ChevronDown size={17} />
              </button>
            </li>
          ))}
        </ol>
      </div>
      <button type="button" onClick={() => save(menuDefaults)}>
        Reset side menu
      </button>
    </fieldset>
  );
}
