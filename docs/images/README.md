# Screenshots

The images here show the real Bookadarr interface running against demo data and generated covers. They are not a connected library.

Regenerate them with:

```sh
cd apps/web
npm run build
DOCS_SHOTS=1 npx playwright test -c playwright.ui.config.ts tests/ui/docs-screenshots.spec.ts
```
