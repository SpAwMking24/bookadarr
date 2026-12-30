import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Search } from "lucide-react";

/** Keep search behaviour with the page, but give every page the same slot. */
export default function SectionSearch({
  children,
  slotId = "section-search",
}: {
  children: ReactNode;
  slotId?: string;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.getElementById(slotId)), [slotId]);
  return slot ? createPortal(children, slot) : null;
}

export function FilterSearch({
  label,
  value,
  change,
  submit,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
  submit?: () => void;
}) {
  return (
    <SectionSearch>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          submit?.();
        }}
      >
        <Search size={18} aria-hidden />
        <input
          type="search"
          aria-label={label}
          placeholder={label}
          value={value}
          onChange={(event) => change(event.target.value)}
        />
      </form>
    </SectionSearch>
  );
}
