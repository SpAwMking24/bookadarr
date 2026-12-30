import { useEffect, useRef, useState } from "react";
import { MoveDiagonal2, LayoutGrid, EyeOff, Scaling } from "lucide-react";

const layouts = ["Default", "Compact", "Grid"] as const;
type Size = {
  width?: number;
  height?: number;
  layout?: (typeof layouts)[number];
};
type Sizes = Record<string, Size>;
const widths = [2, 3, 4, 6];
export function useModuleSizes(preset = "Custom") {
  const storage =
    "bookadarr:discover-sizes:v1" + (preset === "Custom" ? "" : ":" + preset);
  const [sizes, setSizes] = useState<Sizes>(() => {
    const result: Sizes = {};
    try {
      const saved = JSON.parse(localStorage.getItem(storage) || "{}");
      for (const [key, value] of Object.entries<Size>(saved)) {
        const { width, height } = value || {};
        result[key] = {
          layout:
            value?.layout && layouts.includes(value.layout)
              ? value.layout
              : undefined,
          width: width && widths.includes(width) ? width : undefined,
          height:
            typeof height === "number" && height >= 210 && height <= 900
              ? height
              : undefined,
        };
      }
    } catch {
      /* Default sizes are safe when storage is unavailable. */
    }
    return result;
  });
  const [preview, setPreview] = useState<Sizes>({});
  function resize(id: string, size: Size, commit: boolean) {
    if (!commit) {
      setPreview({ [id]: size });
      return;
    }
    setPreview({});
    const next = { ...sizes, [id]: size };
    setSizes(next);
    try {
      localStorage.setItem(storage, JSON.stringify(next));
    } catch {
      /* Keep changes for the current session. */
    }
  }
  return { sizes: { ...sizes, ...preview }, resize };
}

export function ModuleResize({
  title,
  size = {},
  resize,
  hide,
  busy,
}: {
  hide: () => void;
  busy: boolean;
  title: string;
  size?: Size;
  resize: (size: Size, commit: boolean) => void;
}) {
  const [open, setOpen] = useState<false | "layout" | "size">(false);
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    w: number;
    h: number;
    board: number;
    initial: Size;
    next?: Size;
  } | null>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!open) return;
    function close(e: PointerEvent | KeyboardEvent) {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        host.current?.querySelector("button")?.focus();
      } else if (host.current?.contains(e.target as Node)) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div
      className="box-resize"
      ref={host}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        className="card-size"
        aria-label={"Size options for " + title}
        title="Resize"
        aria-expanded={open === "size"}
        onClick={() => setOpen(open === "size" ? false : "size")}
      >
        <Scaling size={16} />
      </button>
      <button
        type="button"
        className="card-layout"
        aria-label={"Layout for " + title}
        title="Layout and visibility"
        aria-expanded={open === "layout"}
        onClick={() => setOpen(open === "layout" ? false : "layout")}
      >
        <LayoutGrid size={16} />
      </button>
      <button
        type="button"
        className="size-grip"
        title="Drag to resize or click for sizes"
        aria-label={"Resize " + title}
        aria-expanded={open === "size"}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          const panel =
            e.currentTarget.closest<HTMLElement>(".discover-module")!;
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            w: panel.offsetWidth,
            h: panel.offsetHeight,
            board: panel.parentElement!.clientWidth,
            initial: size,
          };
          moved.current = false;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const dx = e.clientX - d.x,
            dy = e.clientY - d.y;
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 6 && !moved.current)
            return;
          moved.current = true;
          setOpen(false);
          const target = ((d.w + dx + 18) * 6) / (d.board + 18);
          d.next = { ...d.initial };
          if (Math.abs(dx) > 12 && matchMedia("(min-width:961px)").matches)
            d.next.width = widths.reduce((a, b) =>
              Math.abs(a - target) < Math.abs(b - target) ? a : b,
            );
          if (Math.abs(dy) > 12)
            d.next.height = Math.round(Math.max(210, Math.min(900, d.h + dy)));
          resize(d.next, false);
        }}
        onPointerUp={() => {
          const d = drag.current;
          if (d?.next) resize(d.next, true);
          drag.current = null;
        }}
        onPointerCancel={() => {
          if (drag.current) resize(drag.current.initial, true);
          drag.current = null;
        }}
        onClick={(e) => {
          if (!moved.current || e.detail === 0)
            setOpen(open === "size" ? false : "size");
          moved.current = false;
        }}
      >
        <MoveDiagonal2 size={16} aria-hidden="true" />
      </button>
      {open === "layout" && (
        <div className="box-sizes" role="group" aria-label={title + " layout"}>
          <strong>Layout</strong>
          {layouts.map((layout) => (
            <button
              key={layout}
              type="button"
              aria-pressed={(size.layout || "Default") === layout}
              onClick={() => resize({ ...size, layout }, true)}
            >
              {layout}
            </button>
          ))}
          <button
            type="button"
            className="card-hide"
            disabled={busy}
            aria-label={"Hide " + title}
            onClick={() => {
              setOpen(false);
              hide();
            }}
          >
            <EyeOff size={15} /> Hide section
          </button>
        </div>
      )}
      {open === "size" && (
        <div className="box-sizes" role="group" aria-label={title + " size"}>
          <div className="box-widths">
            <strong>Width</strong>
            {["Auto", "⅓", "½", "⅔", "Full"].map((label, i) => (
              <button
                key={label}
                type="button"
                aria-pressed={size.width === widths[i - 1]}
                onClick={() => resize({ ...size, width: widths[i - 1] }, true)}
              >
                {label}
              </button>
            ))}
          </div>
          <div>
            <strong>Height</strong>
            {["Auto", "Short", "Tall"].map((label, i) => {
              const height = [undefined, 260, 480][i];
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={size.height === height}
                  onClick={() => resize({ ...size, height }, true)}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              resize({ layout: size.layout }, true);
              setOpen(false);
            }}
          >
            Reset size
          </button>
        </div>
      )}
    </div>
  );
}
