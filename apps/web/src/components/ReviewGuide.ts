import { createContext } from "react";

export const ReviewGuide = createContext<{
  confirming: boolean;
  previewRequested?: boolean;
  previewClosed?: () => void;
  advance: () => void;
  back: () => void;
  search?: () => void;
} | null>(null);
