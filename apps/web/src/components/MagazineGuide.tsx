import { useState } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import BookDialog from "./BookDialog";
import "./author-guide.css";

const choices = [
  ["latest", "Latest and future issues"],
  ["future", "Future issues only"],
  ["all", "All available and future issues"],
  ["once", "Latest issue only"],
];
export default function MagazineGuide({
  initial,
  fixed,
  genre,
  genres = [],
  country,
  busy,
  error,
  close,
  submit,
}: {
  initial: string;
  fixed: boolean;
  genre: string;
  genres?: string[];
  country: string;
  busy: boolean;
  error?: string;
  close: () => void;
  submit: (name: string, mode: string, genre: string, country: string) => void;
}) {
  const [name, setName] = useState(initial);
  const [category, setCategory] = useState(genre);
  const [location, setLocation] = useState(country);
  const [mode, setMode] = useState("latest");
  const [step, setStep] = useState(0);
  return createPortal(
    <BookDialog
      title="Follow magazine"
      className="author-guide magazine-guide"
      close={() => {
        if (!busy) close();
      }}
    >
      <ol aria-label="Follow setup">
        {["Magazine", "Downloads", "Review"].map((s, i) => (
          <li
            key={s}
            aria-current={i === step ? "step" : undefined}
            data-complete={i < step}
          >
            <span>{i < step ? <Check size={13} /> : i + 1}</span>
            {s}
          </li>
        ))}
      </ol>
      <h2>
        {
          [
            "Which magazine?",
            "Which issues should we add?",
            "Review your choices",
          ][step]
        }
      </h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) {
            if (step < 2) setStep(step + 1);
            else submit(name.trim(), mode, category, location.trim());
          }
        }}
      >
        {step === 0 ? (
          <>
            <label className="ag-language">
              Magazine title
              <input
                value={name}
                readOnly={fixed}
                required
                minLength={2}
                maxLength={100}
                placeholder="Title without issue date"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="ag-language">
              Genre
              <select
                value={category}
                disabled={fixed && genre !== "Other"}
                onChange={(e) => setCategory(e.target.value)}
              >
                {Array.from(
                  new Set([
                    "Technology",
                    "Science",
                    "Comics",
                    "Gaming",
                    "Photography",
                    "Motoring",
                    "History",
                    "Home & Garden",
                    "Food & Drink",
                    "Sport",
                    "Business",
                    "Entertainment",
                    "Travel",
                    ...genres,
                    "Other",
                  ]),
                ).map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
            </label>
            <label className="ag-language">
              Country
              <input
                value={location}
                maxLength={70}
                list="magazine-countries"
                placeholder="Unclassified"
                readOnly={fixed && !!country}
                onChange={(e) => setLocation(e.target.value)}
              />
              <datalist id="magazine-countries">
                {[
                  "United Kingdom",
                  "United States",
                  "Australia",
                  "Canada",
                  "France",
                  "Germany",
                  "India",
                  "Ireland",
                  "Italy",
                  "Japan",
                  "New Zealand",
                  "Spain",
                  "Switzerland",
                ].map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
          </>
        ) : step === 1 ? (
          <>
            <div
              className="ag-options"
              role="radiogroup"
              aria-label="Download options"
            >
              {choices.map(([id, label]) => (
                <label key={id}>
                  {label}
                  <input
                    name="issues"
                    type="radio"
                    checked={mode === id}
                    onChange={() => setMode(id)}
                  />
                </label>
              ))}
            </div>
            <p>
              Already saved issues are skipped.{" "}
              {mode === "all"
                ? "A large archive may use significant storage."
                : ""}
            </p>
          </>
        ) : (
          <>
            <p>
              <strong>{name}</strong> · {category}
              {location && " · " + location}
            </p>
            <p>{choices.find((c) => c[0] === mode)?.[1]}</p>
            <p>
              Bookadarr checks free archives and your configured sources
              automatically. PDFs are shared with all readers.
            </p>
            {error && <p role="alert">{error}</p>}
          </>
        )}
        <div className="ag-footer">
          <button
            type="button"
            disabled={busy}
            onClick={() => (step ? setStep(step - 1) : close())}
          >
            {step ? "Back" : "Cancel"}
          </button>
          <button
            className="primary"
            type="submit"
            disabled={busy || name.trim().length < 2}
          >
            {busy
              ? "Saving…"
              : step === 0
                ? "Continue"
                : step === 1
                  ? "Review"
                  : mode === "once"
                    ? "Add issue"
                    : "Follow magazine"}
          </button>
        </div>
      </form>
    </BookDialog>,
    document.body,
  );
}
