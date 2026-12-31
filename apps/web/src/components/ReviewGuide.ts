import { createContext } from "react";

export const ReviewGuide = createContext<{
  confirming: boolean;
  advance: () => void;
  back: () => void;
  search?: () => void;
  details?: () => void;
} | null>(null);
