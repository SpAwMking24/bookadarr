import { useNavigate } from "react-router-dom";
import LayoutChoice from "../components/LayoutChoice";
import { ThemePicker } from "../themes";
import {
  layoutAreas,
  saveDisplayPreferences,
  setTheme,
  useDisplayPreferences,
  useTheme,
  type CoverStyle,
} from "../displayPreferences";

const coverStyles: { id: CoverStyle; label: string; note: string }[] = [
  { id: "flat", label: "Flat", note: "Plain cover, no spine or depth" },
  { id: "3d", label: "3D", note: "Spine edge and page edge, face on" },
  { id: "angled", label: "3D angled", note: "Turned so spine and cover show" },
];

export default function DisplaySettings() {
  const navigate = useNavigate();
  const display = useDisplayPreferences();
  const theme = useTheme();
  return (
    <div className="display-settings">
      <fieldset className="theme-setting">
        <legend>Theme</legend>
        <ThemePicker value={theme} onChange={setTheme} />
      </fieldset>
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
      <fieldset className="cover-style-setting">
        <legend>Book cover appearance</legend>
        <p className="muted">Choose how covers look throughout Bookadarr.</p>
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
        <p className="muted">Set a layout for each page on this device.</p>
        {layoutAreas.map((area) => (
          <div key={area.id} className="page-layout-row">
            <strong>{area.label}</strong>
            <LayoutChoice area={area.id} />
          </div>
        ))}
      </fieldset>
      <div className="display-opening">
        <label className="check-label">
          <input
            type="checkbox"
            checked={display.expandedSidebar}
            onChange={(event) =>
              saveDisplayPreferences({
                ...display,
                expandedSidebar: event.target.checked,
              })
            }
          />
          Show labels in the desktop sidebar
        </label>
      </div>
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
    </div>
  );
}
