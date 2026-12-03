import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";

// At most two Google lookups run at once, so a long grid does not flood the server.
let running = 0;
const waiting: Array<() => void> = [];
function slot(): Promise<() => void> {
  const release = () => {
    running -= 1;
    waiting.shift()?.();
  };
  if (running < 2) {
    running += 1;
    return Promise.resolve(release);
  }
  return new Promise((resolve) =>
    waiting.push(() => {
      running += 1;
      resolve(release);
    }),
  );
}

async function lookup(title: string, author: string) {
  const release = await slot();
  try {
    const params = new URLSearchParams({ title, author });
    const response = await fetch(`/api/metadata/google-preview?${params}`, {
      credentials: "same-origin",
    });
    if (!response.ok) return null;
    return ((await response.json()) as { volume_id: string | null }).volume_id;
  } finally {
    release();
  }
}

/** A small "Sample" ribbon on a cover, shown only when Google Books offers a sample. */
export default function SampleBanner({
  title,
  author,
}: {
  title: string;
  author?: string;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = node.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          watcher.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);
  const found = useQuery({
    queryKey: ["google-preview", title, author || "", ""],
    queryFn: () => lookup(title, author || ""),
    enabled: visible,
    staleTime: Infinity,
    retry: false,
  });
  return (
    <span ref={node} className="cover-sample-anchor">
      {found.data && <span className="cover-sample">Sample</span>}
    </span>
  );
}
