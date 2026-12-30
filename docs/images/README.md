# Screenshots

These show the interface from builds 115 to 117 using sample accounts, demo books and mocked connections. The illustration sheet was generated for Bookadarr. Issue thumbnails in the Downloads example are publisher artwork from https://www.newsstand.co.uk/. No live credentials or personal library data are used.

Refresh from the repository root with a demo book at `/tmp/demo.epub` and a short audio file at `/tmp/demo.wav`. Review every frame before publishing. Keep the issue examples unless replacement artwork is available.

```sh
DOCS_SHOTS=1 STUDIO_DIR="$PWD/docs/images/guide" python3 scripts/check.py ui application-release.spec.ts docs-screenshots.spec.ts theme-studio.spec.ts
python3 scripts/guide_videos.py
python3 scripts/build_wiki.py "$(mktemp -d)"
```
