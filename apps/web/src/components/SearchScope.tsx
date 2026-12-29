import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ListFilter } from "lucide-react";
import { usePodcastAccess } from "../podcastAccess";
import "./search-scope.css";

const labels = {
  ebook: "Ebooks",
  audio: "Audiobooks",
  magazines: "Magazines",
  podcasts: "Podcasts",
};
type Kind = keyof typeof labels;
const all = Object.keys(labels) as Kind[];
const Scope = createContext<{
  available: Kind[];
  selected: Kind[];
  change: (items: Kind[]) => void;
}>({ available: [], selected: [], change: () => {} });
export const useScope = () => useContext(Scope);

export function SearchScope({
  user,
  children,
}: {
  user: string;
  children: ReactNode;
}) {
  const podcasts = usePodcastAccess();
  const available = all.filter((k) => k !== "podcasts" || podcasts);
  const key = "bookadarr:search-types:" + user;
  const [saved, setSaved] = useState<Kind[]>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(value)) return all.filter((k) => value.includes(k));
    } catch {
      /* Preferences can be unavailable. */
    }
    return all;
  });
  const chosen = available.filter((k) => saved.includes(k));
  const selected = chosen.length ? chosen : available;
  function change(items: Kind[]) {
    if (!items.length) return;
    setSaved(items);
    try {
      localStorage.setItem(key, JSON.stringify(items));
    } catch {
      /* Keep session choice. */
    }
  }
  return (
    <Scope.Provider value={{ available, selected, change }}>
      {children}
    </Scope.Provider>
  );
}

export function SearchTypes() {
  const { available, selected, change } = useScope();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      if (ref.current && !ref.current.contains(event.target as Node))
        ref.current.open = false;
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, []);
  return (
    <details
      className="search-types"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.currentTarget.open = false;
          e.currentTarget.querySelector("summary")?.focus();
        }
      }}
    >
      <summary aria-label="Default search types" title="Default search types">
        <ListFilter size={17} aria-hidden />
        <span>
          {selected.length === available.length
            ? "All types"
            : selected.length === 1
              ? labels[selected[0]]
              : selected.length + " types"}
        </span>
        {selected.length !== available.length && <b>{selected.length}</b>}
      </summary>
      <div
        className="type-picker"
        role="group"
        aria-label="Default search types"
      >
        <strong>Search by default</strong>
        {available.map((k) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={selected.includes(k)}
              disabled={selected.length === 1 && selected.includes(k)}
              onChange={(e) =>
                change(
                  e.target.checked
                    ? [...selected, k]
                    : selected.filter((item) => item !== k),
                )
              }
            />
            {labels[k]}
          </label>
        ))}
        {selected.length !== available.length && (
          <button type="button" onClick={() => change(available)}>
            Select all
          </button>
        )}
      </div>
    </details>
  );
}
