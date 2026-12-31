import { createContext } from "react";

export const ReviewGuide = createContext<{
  confirming: boolean;
  advance: () => void;
  back: () => void;
} | null>(null);
