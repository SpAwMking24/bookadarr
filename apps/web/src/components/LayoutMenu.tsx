import { LayoutGrid, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef } from "react";
import type { LayoutArea } from "../displayPreferences";
import LayoutChoice from "./LayoutChoice";

/** Discover's first page opens its shelf picker when it hears this. */
export const chooseShelvesEvent = "bookadarr:choose-shelves";

/** The one place to customise the page being viewed. */
export default function LayoutMenu({
  area,
  phone,
  shelves,
}: {
  area: LayoutArea;
  phone?: boolean;
  /** The page has shelves to show, hide and reorder. */
  shelves?: boolean;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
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
    <details className="layout-menu" data-phone={phone} ref={menu}>
      <summary aria-label="Customise view" title="Customise view">
        <LayoutGrid size={18} aria-hidden="true" />
      </summary>
      <div className="layout-menu-panel">
        <strong>Customise view</strong>
        <LayoutChoice area={area} />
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
