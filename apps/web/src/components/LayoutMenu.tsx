import { LayoutGrid } from "lucide-react";
import { useEffect, useRef } from "react";
import type { LayoutArea } from "../displayPreferences";
import LayoutChoice from "./LayoutChoice";

/** Changes how the page being viewed shows its books. */
export default function LayoutMenu({
  area,
  phone,
}: {
  area: LayoutArea;
  phone?: boolean;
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
      <summary aria-label="Page layout" title="Page layout">
        <LayoutGrid size={18} aria-hidden="true" />
      </summary>
      <div className="layout-menu-panel">
        <strong>Layout</strong>
        <LayoutChoice area={area} />
      </div>
    </details>
  );
}
