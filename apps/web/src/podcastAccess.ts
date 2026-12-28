import { createContext, useContext } from "react";

export const PodcastAccess = createContext(false);
export const usePodcastAccess = () => useContext(PodcastAccess);
