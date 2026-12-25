# Spec2Agent Website & Interactive CLI Playground

Vite + TailwindCSS landing page and 18-command interactive CLI playground for **Spec2Agent**.

## Build & Sync Source of Truth

```bash
# From repo root: build the CLI first so sync:truth can execute real bin/spec2agent fixtures
npm run build

# Sync repo metrics/formats/CLI captures and build website/dist/
npm --prefix website run build
```

`website/scripts/sync-repo-truth.mjs` runs automatically during `npm --prefix website run build` to derive `src/data/site-truth.json`, `src/data/captured-cli-outputs.json`, `src/data/hero-outputs.json`, `src/data/ir-outputs.json`, and `public/llms.txt` directly from repository source files and live CLI execution.

## Local Preview & E2E

```bash
npm --prefix website run dev
npm --prefix website run test:e2e
```
