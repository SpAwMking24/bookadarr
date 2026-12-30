import { LayoutGrid, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef } from "react";
import type { LayoutArea } from "../displayPreferences";
import LayoutChoice from "./LayoutChoice";
import { Link, useLocation, useSearchParams } from "react-router-dom";

/** Discover's first page opens its shelf picker when it hears this. */
export const chooseShelvesEvent = "bookadarr:choose-shelves";

/** The one place to customise the page being viewed. */
export default function LayoutMenu({
  area,
  shelves,
}: {
  area?: LayoutArea;
  /** The page has shelves to show, hide and reorder. */
  shelves?: boolean;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const calendar =
    pathname === "/discover" && params.get("view") === "calendar";
  const update = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next);
  };
  useEffect(() => {
    const close = (event: Event) => {
      const target = event.target as Element | null;
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      // The styled select list is drawn outside this menu.
      if (
        event.type === "pointerdown" &&
        (menu.current?.contains(target) ||
          target?.closest?.("[role=listbox], [class*=app-select]"))
      )
        return;
      menu.current?.removeAttribute("open");
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details className="layout-menu" ref={menu}>
      <summary
        aria-label={shelves ? "Manage Discover sections" : "Customise view"}
        title={shelves ? "Manage Discover sections" : "Customise view"}
      >
        <LayoutGrid size={18} aria-hidden="true" />
      </summary>
      <div className="layout-menu-panel">
        <strong>{shelves ? "Discover sections" : "Customise view"}</strong>
        {shelves && <div id="discover-sections" />}
        {area && !calendar && <LayoutChoice area={area} />}
        {calendar && (
          <label>
            Calendar layout
            <select
              value={params.get("layout") || "month"}
              onChange={(e) => update("layout", e.target.value)}
            >
              <option value="month">Month</option>
              <option value="agenda">Agenda</option>
            </select>
          </label>
        )}
        {pathname === "/requests" && (
          <>
            <label>
              Sort by
              <select
                value={params.get("sort") || ""}
                onChange={(e) => update("sort", e.target.value)}
              >
                <option value="">Newest first</option>
                <option value="title">Title</option>
              </select>
            </label>
            <label>
              Show
              <select
                value={params.get("status") || ""}
                onChange={(e) => update("status", e.target.value)}
              >
                <option value="">All active</option>
                <option value="downloading">Downloading</option>
                <option value="attention">Needs attention</option>
                <option value="closed">Closed</option>
              </select>
            </label>
          </>
        )}
        {pathname === "/settings" && (
          <Link
            to="/settings#display"
            onClick={() => menu.current?.removeAttribute("open")}
          >
            Display and layouts
          </Link>
        )}
        {shelves && (
          <button
            type="button"
            className="layout-menu-shelves"
            onClick={() => {
              menu.current?.removeAttribute("open");
              window.dispatchEvent(new Event(chooseShelvesEvent));
            }}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            Choose shelves
          </button>
        )}
      </div>
    </details>
  );
}
