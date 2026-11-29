import { useNavigate } from "react-router-dom";
import {
  saveDisplayPreferences,
  useDisplayPreferences,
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
  return (
    <div className="display-settings">
      <fieldset className="cover-style-setting">
        <legend>Book cover appearance</legend>
        <p className="muted">
          Applies to every book cover in the app. Saved on this device.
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
      <div className="display-onboarding">
        <h3>Onboarding setup wizard</h3>
        <p className="muted">
          Reopen the setup wizard to review or finish setting up your library.
          Your saved settings will be kept.
        </p>
        <button type="button" onClick={() => navigate("/onboarding")}>
          Open onboarding setup wizard
        </button>
      </div>
    </div>
  );
}
