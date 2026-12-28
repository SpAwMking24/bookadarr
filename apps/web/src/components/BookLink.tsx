import { type LinkProps } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import type { Work } from "../api/client";

import { ContextLink } from "./NavigationContinuity";

export type CardPreview = {
  title: string;
  authors?: string[];
  cover_url?: string | null;
  description?: string | null;
  provider: string;
  external_id?: string | null;
};

// Keep card snapshots separate from verified details and ownership.
export function useCardSnapshot() {
  const cache = useQueryClient();
  return (work?: Work | null, preview?: CardPreview) => {
    if (work) cache.setQueryData(["work-card", work.id], work);
    if (preview?.external_id)
      cache.setQueryData(
        ["provider-card", preview.provider, preview.external_id],
        preview,
      );
  };
}

export default function BookLink({
  children,
  className,
  work,
  preview,
  ...props
}: LinkProps & { work?: Work; preview?: CardPreview }) {
  const remember = useCardSnapshot();
  return (
    <div className={`book-link ${className || ""}`}>
      <ContextLink
        {...props}
        className="book-link-target"
        onClick={(event) => {
          props.onClick?.(event);
          if (event.defaultPrevented) return;
          remember(work, preview);
        }}
      />
      {children}
    </div>
  );
}
