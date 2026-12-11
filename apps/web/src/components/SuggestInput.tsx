import { useEffect, useId, useRef, useState } from "react";
import { api, result } from "../api/client";

export type Suggester = (q: string, signal: AbortSignal) => Promise<string[]>;

function uniq(values: Array<string | null | undefined>, max: number) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const v = (raw || "").trim();
    const k = v.toLowerCase();
    if (!v || seen.has(k)) continue;
    seen.add(k);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

const memo = new Map<string, string[]>();
function remember(key: string, values: string[]) {
  if (memo.size > 200) memo.clear();
  memo.set(key, values);
  return values;
}

/** Authors first, then titles, from books already in the user's libraries. */
export const suggestLibrary: Suggester = async (q, signal) => {
  const cached = memo.get(`lib:${q.toLowerCase()}`);
  if (cached) return cached;
  const page = await result(
    await api.GET("/api/library/books", {
      signal,
      params: { query: { q, medium: "any", limit: 8 } },
    }),
  );
  const items = (page.items || []) as Array<{
    title?: string;
    authors?: Array<string | { name?: string }>;
  }>;
  const lower = q.toLowerCase();
  const authors = items
    .flatMap((i) =>
      (i.authors || []).map((a) => (typeof a === "string" ? a : a?.name || "")),
    )
    .filter((a) => a.toLowerCase().includes(lower));
  return remember(
    `lib:${lower}`,
    uniq([...authors.slice(0, 3), ...items.map((i) => i.title)], 6),
  );
};

/** Authors first, then titles from providers, leaving out books already owned. */
export const suggestDiscover: Suggester = async (q, signal) => {
  const lower = q.toLowerCase();
  const cached = memo.get(`disc:${lower}`);
  if (cached) return cached;
  const page = await result(
    await api.GET("/api/metadata/search", { signal, params: { query: { q } } }),
  );
  const known = (page.known_works || {}) as Record<string, unknown>;
  const items = (page.items || []).filter(
    (item) => !known[item.external_id],
  ) as Array<{ title?: string; authors?: string[] | null }>;
  const authors = items
    .flatMap((i) => i.authors || [])
    .filter((a) => a.toLowerCase().includes(lower));
  return remember(
    `disc:${lower}`,
    uniq([...authors.slice(0, 3), ...items.map((i) => i.title)], 6),
  );
};

export default function SuggestInput({
  suggest,
  value,
  onValue,
  minChars = 2,
  delay = 120,
  ...rest
}: {
  suggest: Suggester;
  value: string;
  onValue: (v: string) => void;
  minChars?: number;
  delay?: number;
} & Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "list"
>) {
  const id = useId();
  const [items, setItems] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const ref = useRef<HTMLInputElement>(null);
  const skip = useRef(false);
  const deleting = useRef(false);
  const composing = useRef(false);

  useEffect(() => {
    const q = value.trim();
    if (skip.current) {
      skip.current = false;
      return;
    }
    if (q.length < minChars) {
      setItems([]);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      suggest(q, ctl.signal)
        .then((list) => {
          // Best match first: suggestions that continue what was typed lead the list.
          const lower = q.toLowerCase();
          const ordered = [
            ...list.filter((s) => s.toLowerCase().startsWith(lower)),
            ...list.filter((s) => !s.toLowerCase().startsWith(lower)),
          ];
          setItems(ordered.filter((s) => s.toLowerCase() !== lower));
          setActive(-1);
          complete(q, ordered[0]);
        })
        .catch(() => setItems([]));
    }, delay);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [value, suggest, minChars, delay]);

  /** Fill in the rest of the best match as selected text, like a browser address bar. */
  function complete(typed: string, best?: string) {
    const input = ref.current;
    if (
      !input ||
      !best ||
      deleting.current ||
      composing.current ||
      document.activeElement !== input ||
      input.value.trim() !== typed ||
      input.selectionStart !== input.value.length ||
      !best.toLowerCase().startsWith(typed.toLowerCase()) ||
      best.length <= typed.length
    )
      return;
    const full = input.value + best.slice(typed.length);
    skip.current = true;
    onValue(full);
    requestAnimationFrame(() => {
      if (document.activeElement === input && input.value === full)
        input.setSelectionRange(typed.length, full.length);
    });
  }

  function pick(text: string) {
    skip.current = true;
    onValue(text);
    setItems([]);
    setOpen(false);
    const form = ref.current?.form;
    // Let the controlled value land before the form reads it.
    setTimeout(() => form?.requestSubmit(), 0);
  }

  const show = open && items.length > 0;
  return (
    <div className="suggest-wrap">
      <input
        {...rest}
        ref={ref}
        value={value}
        autoComplete="off"
        role="combobox"
        aria-expanded={show}
        aria-controls={id}
        aria-autocomplete="list"
        onChange={(e) => {
          const native = e.nativeEvent as InputEvent;
          deleting.current = !!native.inputType?.startsWith("delete");
          onValue(e.target.value);
          setOpen(true);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!show) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => (a + 1) % items.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
          } else if (e.key === "Enter" && active >= 0) {
            e.preventDefault();
            pick(items[active]);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
      />
      {show && (
        <ul className="suggest-list" id={id} role="listbox">
          {items.map((s, i) => (
            <li
              key={s}
              role="option"
              aria-selected={i === active}
              className={i === active ? "active" : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
            >
              {s}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
