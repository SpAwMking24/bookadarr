import { Grid2x2, Grid3x3, List, Square } from "lucide-react";
import {
  areaLayout,
  saveDisplayPreferences,
  useDisplayPreferences,
  type AreaLayout,
  type LayoutArea,
} from "../displayPreferences";

const layouts = [
  { id: "list", label: "List", Icon: List },
  { id: "small", label: "Small covers", Icon: Grid3x3 },
  { id: "covers", label: "Covers", Icon: Grid2x2 },
  { id: "large", label: "Large covers", Icon: Square },
] as const;

/** Layout and cover type for one part of the app. */
export default function LayoutChoice({ area }: { area: LayoutArea }) {
  const display = useDisplayPreferences();
  const current = areaLayout(display, area);
  const save = (next: Partial<AreaLayout>) =>
    saveDisplayPreferences({
      ...display,
      areas: { ...display.areas, [area]: { ...current, ...next } },
    });
  return (
    <div className="layout-choice">
      <div role="group" aria-label="Layout" className="layout-options">
        {layouts.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={current.layout === id}
            onClick={() => save({ layout: id })}
          >
            <Icon size={17} aria-hidden="true" />
          </button>
        ))}
      </div>
      {area !== "podcasts" && (
        <select
          aria-label="Cover type"
          value={current.cover}
          onChange={(event) =>
            save({ cover: event.target.value as AreaLayout["cover"] })
          }
        >
          <option value="default">Default covers</option>
          <option value="flat">Flat</option>
          <option value="3d">3D</option>
          <option value="angled">3D angled</option>
        </select>
      )}
    </div>
  );
}
