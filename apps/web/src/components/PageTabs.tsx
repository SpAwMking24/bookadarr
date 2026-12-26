import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

export type PageTab = { to: string; label: string; current: boolean };

const wide = "(min-width: 721px)";

/** The tabs of one page: in the top bar where there is room, above the page on phones. */
export default function PageTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: PageTab[];
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const query = window.matchMedia(wide);
    const place = () =>
      setSlot(query.matches ? document.getElementById("topbar-tabs") : null);
    place();
    query.addEventListener("change", place);
    return () => query.removeEventListener("change", place);
  }, []);
  const nav: ReactNode = (
    <nav className="page-tabs" aria-label={label}>
      {tabs.map((tab) => (
        <Link
          key={tab.to}
          to={tab.to}
          aria-current={tab.current ? "page" : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
  return slot ? (
    createPortal(nav, slot)
  ) : (
    <div className="page-tabs-bar">{nav}</div>
  );
}
