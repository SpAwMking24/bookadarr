import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import {
  ErrorBoundary,
  reloadOnceForStaleChunk,
} from "./components/ErrorBoundary";
import OpeningLogo from "./components/OpeningLogo";
import SelectMenu from "./components/SelectMenu";
import "./app.css";
import "./premium.css";
import "./mobile.css";
import "./top-pills.css";
import "./cover-styles.css";
import "./setup.css";
import "./layouts.css";
import "./themes.css";
import "./section-bar.css";

window.addEventListener("vite:preloadError", (event) => {
  if (reloadOnceForStaleChunk()) {
    event.preventDefault();
  }
});

if (window.BookadarrAndroid) document.documentElement.dataset.android = "true";

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: false } },
});
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
          <SelectMenu />
          <OpeningLogo />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .catch(() => {});
  });
}
