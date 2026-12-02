import { defineConfig } from "vite";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** Lists the built scripts and styles so the service worker can cache the app for offline use. */
function precacheList(): Plugin {
  return {
    name: "bookadarr-precache-list",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter((name) => /\.(js|css)$/.test(name))
        .map((name) => `/${name}`);
      this.emitFile({
        type: "asset",
        fileName: "assets/precache.json",
        source: JSON.stringify(files),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), precacheList()],
  server: { proxy: { "/api": "http://127.0.0.1:8000" } },
});
