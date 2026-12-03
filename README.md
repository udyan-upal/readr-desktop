# readr desktop

A macOS desktop build of [readr](../readr): one self-contained Electron app that opens a PDF,
reads it aloud with word-synced Microsoft Edge neural voices, and keeps your library, reading
position and notes on your own machine.

The React UI and the HTTP API both run inside the Electron process. There is no login, no server
and no open port; the network is used only for text-to-speech.

## Requirements

- macOS (Apple Silicon or Intel)
- Node 24 (`nvm use`) and pnpm
- Network access for text-to-speech

## Develop

```sh
pnpm install
pnpm dev
```

`pnpm dev` opens the app from `readr://app/`. Vite serves the renderer through the custom scheme,
so `/api/*` fetches hit the in-process router in both dev and production.

## Verify

```sh
pnpm typecheck   # tsc project references
pnpm lint        # Biome
pnpm test        # Vitest (main process: db, library, router, API, TTS)
pnpm test:e2e    # Playwright _electron smoke test (builds first)
```

## Build a macOS app

```sh
pnpm dist:mac
```

Produces unsigned `readr-<version>-arm64.dmg` / `.zip` and `readr-<version>-x64.dmg` / `.zip` in
`dist/`.

The app is not signed or notarized. Gatekeeper blocks the first launch of an unsigned build:
**right-click the app → Open**, or clear the quarantine flag:

```sh
xattr -dr com.apple.quarantine /Applications/readr.app
```

## Where data lives

```
~/.readr-desktop/
├─ readr.db        # SQLite (WAL): pdfs, reading_sessions, pdf_notes
├─ library/        # PDF bytes: <timestamp>-<safe-name>.pdf
└─ window-state.json
```

Chromium caches stay in Electron's standard `userData` folder. Set `READR_DATA_DIR` to use another
folder (used by tests).

## Architecture

```
Electron main process
├─ protocol.handle('readr')  → router
│    ├─ readr://app/api/*    → Request → Response handlers (same shape as the web app)
│    └─ readr://app/*        → built renderer + SPA fallback
├─ services: SQLite (better-sqlite3), library files, Edge TTS, voices cache
└─ window, menu, single instance, open-file / "Open With", window state
Preload (contextBridge): openPdfDialog(), onOpenPdf()
Renderer: Vite + React 19 + Tailwind, pdf.js bundled locally
```

Security baseline: `contextIsolation`, `sandbox`, no `nodeIntegration`, a strict CSP with
`connect-src 'self'`, navigation locked to `readr://app`, and API paths validated to stay inside
`library/`.

Out of scope in v1: AI assistant, accounts, browser extension, data import from the web app,
Windows/Linux, signing/notarization, auto-update and sync.
