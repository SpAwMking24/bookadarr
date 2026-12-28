import { Link } from "react-router-dom";

export type PageTab = { to: string; label: string; current: boolean };

/** Section tabs always follow the shared search and view controls. */
export default function PageTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: PageTab[];
}) {
  return (
    <div className="page-tabs-bar">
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
    </div>
  );
}
