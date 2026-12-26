# Screenshots

These show the real Bookadarr interface with demo books, podcasts and generated artwork. Files `01` to `10` in `guide/` come from the setup video, where stand-ins played the part of qBittorrent and Prowlarr. The wiki copies its pictures from here.

Refresh the others with a demo book at `/tmp/demo.epub` and any short audio file at `/tmp/demo.wav`:

```sh
cd apps/web && npm run build && DOCS_SHOTS=1 npx playwright test -c playwright.ui.config.ts tests/ui/docs-screenshots.spec.ts
```
