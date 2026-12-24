# readr desktop

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A macOS desktop build of [readr](../readr): one self-contained Electron app that opens a PDF,
reads it aloud with word-synced Microsoft Edge neural voices, and keeps your library, reading
position, highlights, notes and bookmarks on your own machine.

Select text in the PDF to highlight it in one of four colours, strike it through, or attach a
note. The Annotations panel lists everything for the document and jumps back to the page.

Bookmark a page from the header to return to it later: the Bookmarks menu lists every saved page
and jumps straight there.

The React UI and the HTTP API both run inside the Electron process. There is no login, no server
and no open port; the network is used only for text-to-speech.

## Requirements

- macOS (Apple Silicon or Intel)
- Node 24 (`nvm use`) and pnpm
- Network access for text-to-speech

## Develop

```sh
make install
make dev
```

`make dev` opens the app from `readr://app/`. Vite serves the renderer through the custom scheme,
so `/api/*` fetches hit the in-process router in both dev and production.

`make help` lists every target. Each one wraps the matching pnpm script, so `pnpm dev` etc. still
work if you prefer them.

## Verify

```sh
make typecheck   # tsc project references
make lint        # Biome
make test        # Vitest (main process: db, library, router, API, TTS)
make e2e         # Playwright _electron smoke test (builds first)
make check       # lint + typecheck + unit tests
make ci          # full local CI
```

`pnpm install` enables a local git pre-push hook (`.githooks/pre-push`) that runs the same checks
as `make ci` — lint, typecheck, unit tests, build and e2e — before every push.

## Design

`design/mockup.html` is a static, to-scale board of every screen and state: home, library,
delete confirmation, reader, selection annotations, note composer, both side panels, playback,
voice menu, scanned pages, and all three themes. It also has a **Play flow** mode that steps
through the same screens with clickable hotspots, so the flow can be checked without a backend
or build step. The board also includes a palette/type sheet, a component sheet, and a short
design audit.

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
├─ readr.db        # SQLite (WAL): pdfs, reading_sessions, pdf_notes, pdf_annotations, pdf_bookmarks
├─ library/        # PDF bytes: <timestamp>-<safe-name>.pdf
└─ window-state.json
```

Chromium caches stay in Electron's standard `userData` folder. Set `READR_DATA_DIR` to use another
folder (used by tests).

## Architecture

The UI and the API share one origin (`readr://app`), so the renderer makes plain relative
`fetch('/api/…')` calls and the main process answers them in-process — no localhost port, no
separate server.

```mermaid
flowchart TB
    subgraph APP["readr desktop — one Electron app"]
        subgraph MAIN["Main process (Node)"]
            LIFE["Lifecycle<br/>window · menu · single instance<br/>Finder open-file · window state"]
            PROTO["readr:// protocol<br/>standard · secure · stream"]
            ROUTER["Router<br/>method + path"]
            API["API handlers<br/>Request → Response"]
            DB[("SQLite<br/>readr.db")]
            LIB["PDF bytes<br/>library/*.pdf"]
            TTS["Edge TTS<br/>msedge-tts"]
            VOICES["Voices<br/>24h cache + fallback"]
        end

        PRELOAD["Preload · contextBridge<br/>openPdfDialog() · onOpenPdf()"]

        subgraph RENDERER["Renderer — readr://app"]
            UI["React 19 UI<br/>library · reader · notes"]
            PDF["pdf.js<br/>bundled worker"]
            PLAY["useTtsPlayer<br/>progressive chunks<br/>word highlight"]
        end
    end

    DISK["~/.readr-desktop/<br/>readr.db · library/ · window-state.json"]
    EDGE["Microsoft Edge<br/>TTS endpoint"]

    UI -->|"fetch('/api/…')"| PROTO
    PROTO --> ROUTER
    ROUTER -->|"/api/*"| API
    ROUTER -->|"static files + index.html"| RENDERER
    API --> DB
    API --> LIB
    API --> TTS
    API --> VOICES
    DB --> DISK
    LIB --> DISK
    TTS <-->|"only outbound network call"| EDGE
    UI --> PDF
    UI --> PLAY
    PLAY -->|"POST /api/tts"| PROTO
    LIFE --> RENDERER
    PRELOAD <-->|"IPC"| LIFE
    RENDERER <-->|"window.readr"| PRELOAD
```

### Opening and reading a PDF

```mermaid
sequenceDiagram
    actor U as Reader
    participant R as Renderer (readr://app)
    participant M as Main · router
    participant D as SQLite
    participant F as library/
    participant E as Edge TTS

    U->>R: Drop a PDF or choose Open PDF…
    R->>M: POST /api/upload-pdf (multipart)
    M->>F: write timestamp-safe-name.pdf
    M->>D: INSERT INTO pdfs
    M-->>R: stored path
    R->>R: pdf.js renders page + word boxes
    U->>R: Play
    loop progressive chunks (100 → 250 → 400 chars)
        R->>M: POST /api/tts with text and voice
        M->>E: synthesize
        E-->>M: MP3 + word boundaries
        M-->>R: audio + boundaries
        R->>R: play clip · advance highlight
    end
    R->>M: POST /api/session (page, wordIndex)
    M->>D: upsert reading_sessions
    Note over R,D: On relaunch the saved page and word position restore
```

**In short**

- One window, one origin: the renderer never talks to an external host; TTS is the only outbound
  traffic, and it goes through the main process.
- The router decides by method + pathname: `/api/*` runs a handler, everything else serves a built
  asset or falls back to `index.html` for client routes such as `/read/…`.
- PDFs live on disk, metadata and notes live in SQLite; deleting a PDF cascades its session and
  notes and removes the file.
- The renderer keeps reading offline; only playback needs the network.
- A sandboxed preload exposes just two capabilities: pick a PDF and receive PDFs opened from the
  menu or Finder.

Security baseline: `contextIsolation`, `sandbox`, no `nodeIntegration`, a strict CSP with
`connect-src 'self'`, navigation locked to `readr://app`, and API paths validated to stay inside
`library/`.

Out of scope in v1: AI assistant, accounts, browser extension, data import from the web app,
Windows/Linux, signing/notarization, auto-update and sync.

## Contributing

Contributions are welcome — bug reports, docs, tests and features. Start with
[CONTRIBUTING.md](CONTRIBUTING.md) for setup, project layout, quality gates and pull request
expectations.

- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
- Report security issues privately, following [SECURITY.md](SECURITY.md) — never in a public issue.
- Use the issue templates for bugs and feature requests; look for `good first issue` if you want a
  small place to start.

## License

readr desktop is released under the [MIT License](LICENSE).

Copyright © 2026 Udyan Saha Upal and readr contributors.
