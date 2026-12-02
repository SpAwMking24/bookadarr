import { Search, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import SuggestInput, { suggestLibrary } from "./SuggestInput";
import "../library-lean.css";

type Medium = "any" | "ebook" | "audio";

/** The My Library search pill, media chips and Filters panel, shared by the
 *  Authors and Series views. */
export default function LibraryToolbar({
  label,
  placeholder,
  q,
  onSearch,
  medium,
  onMedium,
  libraries,
  libraryId,
  onLibrary,
  onClear,
  following,
  onFollowing,
}: {
  label: string;
  placeholder: string;
  q: string;
  onSearch: (q: string) => void;
  medium: Medium;
  onMedium: (medium: Medium) => void;
  libraries?: Array<{ id: string; name: string }>;
  libraryId?: string;
  onLibrary?: (id: string) => void;
  onClear?: (() => void) | null;
  following?: boolean;
  onFollowing?: (on: boolean) => void;
}) {
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(q), [q]);
  return (
    <div className="library-controls">
      <form
        className="library-find"
        role="search"
        aria-label={label}
        onSubmit={(event) => {
          event.preventDefault();
          onSearch(
            String(new FormData(event.currentTarget).get("q") || "").trim(),
          );
        }}
      >
        <Search size={18} aria-hidden="true" />
        <SuggestInput
          suggest={suggestLibrary}
          value={draft}
          onValue={setDraft}
          name="q"
          aria-label={label}
          maxLength={300}
          type="search"
          enterKeyHint="search"
          placeholder={placeholder}
        />
      </form>
      <div className="library-media-chips" role="group" aria-label="Media">
        {(
          [
            ["any", "All"],
            ["ebook", "Ebooks"],
            ["audio", "Audiobooks"],
          ] as const
        ).map(([value, text]) => (
          <button
            key={value}
            type="button"
            aria-pressed={medium === value}
            onClick={() => onMedium(value)}
          >
            {text}
          </button>
        ))}
        {onFollowing && (
          <button
            type="button"
            aria-pressed={!!following}
            onClick={() => onFollowing(!following)}
          >
            Following
          </button>
        )}
        {onClear && (
          <button type="button" onClick={onClear}>
            Clear
          </button>
        )}
        {libraries && onLibrary && (
          <details className="library-more">
            <summary>
              <SlidersHorizontal size={15} aria-hidden="true" /> Filters
            </summary>
            <div className="library-filters library-shelf-filters">
              <label>
                Library
                <select
                  value={libraryId || ""}
                  onChange={(event) => {
                    event.currentTarget
                      .closest("details")
                      ?.removeAttribute("open");
                    onLibrary(event.target.value);
                  }}
                >
                  <option value="">All accessible libraries</option>
                  {libraries.map((library) => (
                    <option key={library.id} value={library.id}>
                      {library.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
