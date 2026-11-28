import { useNavigate } from "react-router-dom";
export default function DisplaySettings() {
  const navigate = useNavigate();
  return (
    <div className="display-settings">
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
