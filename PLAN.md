# readr desktop — plan (v2)

Electron desktop build of readr (`readr/apps/web`). One self-contained macOS app: the React UI (frontend) and the API (backend) both run inside the Electron process. No Cloudflare, no login, no separate server. Network is needed only for text-to-speech.

Status: implemented. See `README.md` for development, testing and packaging commands.

## Decisions (confirmed)

| #   | Topic             | Decision                                                                           |
| --- | ----------------- | ---------------------------------------------------------------------------------- |
| 1   | Code reuse        | Copy files from `readr/apps/web`. No link to the readr monorepo. Goal: functional. |
| 2   | Auth + data       | No login. Single local user. All data in SQLite.                                   |
| 3   | AI                | Skipped for now. No AssistPanel, no `/api/ai`, no API keys.                        |
| 4   | Browser extension | Unrelated. Desktop app exposes nothing for it.                                     |
| 5   | Data import       | None. App starts empty.                                                            |
| 6   | Platform          | macOS only (arm64 + x64). No signing/notarization in v1.                           |
| 7   | Data location     | Hidden folder `~/.readr-desktop/`                                                  |

---

## 1. What the web app is today

Source: `/Users/upal/Desktop/personal/readr/apps/web` (Next 15, React 19, Tailwind 3, Cloudflare Workers via OpenNext).

| Area       | Today (web)                                                              | Desktop                                |
| ---------- | ------------------------------------------------------------------------ | -------------------------------------- |
| UI         | One client page `app/page.tsx` + `components/*`, `hooks/useTtsPlayer.ts` | Port to Vite renderer                  |
| PDF render | `pdfjs-dist` 4.8.69, worker from cdnjs                                   | Bundle worker locally                  |
| Fonts      | Google Fonts (Caprasimo, Figtree)                                        | Self-host via `@fontsource`            |
| Theme      | `localStorage['readr.theme']` + inline init script                       | Keep                                   |
| Auth       | `/api/login`, `/api/me`, JWT, `apiFetch` adds `Bearer`                   | Remove                                 |
| Files      | R2, keys `<userId>/<ts>-<name>.pdf`                                      | Files on disk + metadata row in SQLite |
| Data       | D1: `reading_sessions`, `pdf_notes`                                      | SQLite (`better-sqlite3`)              |
| TTS        | `/api/tts` via `msedge-tts` (Node) or Workers WebSocket                  | Node `msedge-tts` only                 |
| Voices     | `/api/voices`, 24h cache, static fallback                                | Keep                                   |
| AI         | `/api/ai` + `AssistPanel`                                                | Drop                                   |

Every web route handler has the shape `(req: Request) => Promise<Response>`. The desktop backend reuses that shape.

---

## 2. Architecture

```
┌──────────────────────── Electron ────────────────────────┐
│ Main process (Node)                                       │
│  ├─ protocol.handle('readr', router)                      │
│  │    ├─ readr://app/*      → renderer static files       │
│  │    └─ readr://app/api/*  → API handlers (Request→Resp) │
│  ├─ services: db (SQLite), files (fs), tts, voices        │
│  └─ window, menu, open-file, single instance              │
│ Preload (contextBridge): openPdfDialog()                  │
│ Renderer (Vite + React 19 + Tailwind): ported web UI      │
└───────────────────────────────────────────────────────────┘
```

### Custom protocol, not a localhost port

Register privileged scheme `readr` (`standard`, `secure`, `supportFetchAPI`, `stream`). One `protocol.handle` serves both the UI and `/api/*`.

- UI and API share one origin, so `fetch('/api/…')` calls and PDF byte responses work unchanged.
- Route handlers port nearly verbatim.
- No open TCP port: other local processes cannot call the API.

Rejected: Next standalone server in Electron (heavy, opens a port). Rejected: IPC for everything (rewrites every fetch call site).

### Data: `~/.readr-desktop/`

```
~/.readr-desktop/
├─ readr.db        # SQLite (WAL mode)
└─ library/        # PDF bytes: <id>.pdf
```

- Path: `path.join(app.getPath('home'), '.readr-desktop')`. Created on first launch.
- Chromium caches stay in Electron's default `userData`; only app data lives here.
- Services take the data dir as a parameter so tests use temp dirs.

### Schema (`migrations/0001_init.sql`)

User id columns removed (single user). PDF metadata moves from R2 listing into a table.

```sql
CREATE TABLE pdfs (
	path TEXT PRIMARY KEY,          -- "<ts>-<safe-name>.pdf", also the file name under library/
	name TEXT NOT NULL,             -- original display name
	size INTEGER NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE reading_sessions (
	pdf_path TEXT PRIMARY KEY REFERENCES pdfs(path) ON DELETE CASCADE,
	pdf_name TEXT NOT NULL,
	current_page INTEGER NOT NULL,
	word_index INTEGER NOT NULL,
	voice TEXT,
	rate TEXT,
	updated_at TEXT NOT NULL
);

CREATE TABLE pdf_notes (
	id TEXT PRIMARY KEY,
	pdf_path TEXT NOT NULL REFERENCES pdfs(path) ON DELETE CASCADE,
	page_number INTEGER NOT NULL,
	note_text TEXT NOT NULL,
	line_y INTEGER NOT NULL,
	word_index INTEGER NOT NULL,
	created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_pdf_notes_lookup ON pdf_notes (pdf_path, page_number, line_y);
```

- `PRAGMA foreign_keys = ON`, `journal_mode = WAL`.
- Migrations tracked in `PRAGMA user_version`; run at startup before the window opens.
- PDF bytes stay on disk, not in SQLite (large blobs bloat the DB and slow backups).

### API (same URLs and response shapes as web, minus auth/AI)

| Route                              | Behaviour                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| `GET /api/list-pdfs`               | `pdfs` LEFT JOIN `reading_sessions`, newest first. Same `files[]` shape as web |
| `POST /api/upload-pdf`             | multipart `file` → write `library/<path>`, insert `pdfs` row → `{ path }`      |
| `GET /api/pdf?path=`               | stream file, `content-type: application/pdf`                                   |
| `DELETE /api/pdf?path=`            | delete row (cascades notes + session), then file                               |
| `GET/POST /api/session`            | read / upsert reading position                                                 |
| `GET/POST/PATCH/DELETE /api/notes` | same as web                                                                    |
| `POST /api/tts`                    | `msedge-tts` → `{ audio, boundaries }`                                         |
| `GET /api/voices`                  | upstream list, 24h in-memory cache, static fallback                            |

Path safety: `path` must match `^\d+-[A-Za-z0-9._-]+\.pdf$` and exist in `pdfs`; resolved path must stay inside `library/`.

### Frontend changes

1. `app/page.tsx` → `src/renderer/App.tsx`, mounted from `main.tsx`.
2. `layout.tsx` → `index.html` (title, icons, theme-init script).
3. `next/image` → `<img>` in `BrandLockup.tsx`.
4. pdf.js worker: `import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'` in `PdfViewer.tsx`.
5. Fonts: `@fontsource/caprasimo`, `@fontsource/figtree` (400–700).
6. Remove auth: delete `AuthPanel`, `UserMenu`, `useAuthUser`, `auth-client.ts`; `apiFetch` → plain `fetch` (or delete and call `fetch`); drop the signed-out branch in `App.tsx`.
7. Remove AI: delete `AssistPanel.tsx`, `extract-pdf-text.ts`, and their wiring in `App.tsx`.
8. Remove `app/voice-test`.
9. `/read/:path` URLs: router serves `index.html` for any non-asset, non-`/api` path, so restore via `history.replaceState` keeps working.
10. Add "Open PDF…" (menu + button) using preload `openPdfDialog()` → bytes → existing upload flow. Drag-drop stays.

### Security baseline

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `webSecurity: true`.
- CSP: `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; worker-src 'self' blob:; font-src 'self'; connect-src 'self'`. Renderer never calls external hosts; TTS goes through main.
- Block navigation away from `readr://app`; external links open via `shell.openExternal` (http/https only).
- Keep the web routes' input validation.
- `app.requestSingleInstanceLock()`.

---

## 3. Repo layout (`/Users/upal/Desktop/personal/readr-desktop`)

```
readr-desktop/
├─ package.json
├─ pnpm-workspace.yaml       # allowBuilds: electron, better-sqlite3, esbuild
├─ .npmrc                    # node-linker=hoisted
├─ .nvmrc                    # 24
├─ electron.vite.config.ts
├─ electron-builder.yml      # mac only
├─ biome.json
├─ tsconfig.json (+ tsconfig.node.json, tsconfig.web.json)
├─ build/                    # icon.icns (from readr/brand/kit), entitlements.mac.plist
├─ src/
│  ├─ main/
│  │  ├─ index.ts            # lifecycle, window, single instance, open-file
│  │  ├─ paths.ts            # ~/.readr-desktop resolution
│  │  ├─ protocol.ts         # scheme registration
│  │  ├─ router.ts           # method + path → handler, static + SPA fallback
│  │  ├─ menu.ts
│  │  ├─ api/                # list-pdfs, pdf, upload-pdf, session, notes, tts, voices
│  │  └─ services/
│  │     ├─ db.ts            # better-sqlite3 open + migrate
│  │     ├─ migrations/0001_init.sql
│  │     ├─ library.ts       # file read/write/delete inside library/
│  │     └─ voices-fallback.ts
│  ├─ preload/index.ts
│  ├─ renderer/
│  │  ├─ index.html  main.tsx  App.tsx  globals.css
│  │  ├─ components/  hooks/  lib/  public/brand/
│  └─ shared/types.ts        # Word, PageText, Voice, PdfNote, TtsResponse…
└─ tests/
   ├─ main/                  # vitest
   └─ e2e/                   # Playwright _electron smoke
```

---

## 4. Stack

| Concern         | Choice                                                                          |
| --------------- | ------------------------------------------------------------------------------- |
| Runtime         | Electron (current stable); Node 24 for tooling                                  |
| Build           | `electron-vite`                                                                 |
| Package         | `electron-builder` → `.dmg` + `.zip`, arm64 and x64, unsigned                   |
| Package manager | pnpm, `node-linker=hoisted`; `electron-builder install-app-deps` on postinstall |
| DB              | `better-sqlite3` (raw SQL, no ORM)                                              |
| UI              | React 19, Tailwind 3.4, `react-icons`, `pdfjs-dist` 4.8.69 (same as web)        |
| TTS             | `msedge-tts` 2.1.1                                                              |
| Lint/format     | Biome (rules from readr `tools/biome/base.json`)                                |
| Tests           | Vitest (main), Playwright `_electron` (smoke)                                   |

Scripts: `dev`, `build`, `typecheck`, `lint`, `test`, `test:e2e`, `dist:mac`.

---

## 5. Phases

Each phase ends with a check that must pass before the next.

1. **Scaffold** — pnpm + electron-vite + React + Tailwind + Biome + TS. Window shows "readr".
   → verify: `pnpm dev` opens window; `pnpm typecheck && pnpm lint` clean.
2. **Protocol + router** — `readr` scheme, static serving, SPA fallback, `/api/health`, one streamed test response.
   → verify: vitest router tests (static, fallback, 404, traversal rejected); app loads from `readr://app/`; streamed body arrives in renderer.
3. **Data layer** — `paths.ts`, `db.ts` + migration, `library.ts`.
   → verify: vitest on temp dir: migrate idempotent, FK cascade deletes notes/session, file write/read/delete, traversal rejected.
4. **Library + reading API** — `list-pdfs`, `upload-pdf`, `pdf` (GET/DELETE), `session`, `notes`.
   → verify: vitest per handler with real `Request` objects; response shapes match web.
5. **TTS + voices** — port Node path of `tts`, `voices` with cache + fallback.
   → verify: unit tests with mocked `MsEdgeTTS`; manual: a sentence plays with word highlight.
6. **Port UI** — copy components/hooks/lib; apply §2 frontend changes; "Open PDF…".
   → verify manually: upload → read aloud → notes add/edit/delete → quit + relaunch resumes position → delete PDF removes file and notes. Devtools shows no external requests from renderer.
7. **macOS polish** — app menu (Open PDF…, standard Edit/View/Window), window size/position persisted, single instance, `open-file` event + `.pdf` file association ("Open With readr").
   → verify manually on macOS.
8. **Packaging** — electron-builder mac config, `icon.icns`, `asarUnpack` for `better-sqlite3`, hardened runtime off (unsigned).
   → verify: `pnpm dist:mac` produces `.dmg`; installed app (right-click → Open first time) runs; library works offline; TTS works online; data lands in `~/.readr-desktop/`.
9. **Smoke test** — Playwright `_electron`: launch with temp data dir, upload fixture PDF, first page renders, note saves.
   → verify: `pnpm test:e2e` green.

Out of scope: AI, login, browser extension, data import, Windows/Linux, signing/notarization, auto-update, sync with web.

---

## 6. Risks

| Risk                                           | Mitigation                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `better-sqlite3` ABI mismatch with Electron    | `install-app-deps` on postinstall; `asarUnpack`                                           |
| pnpm symlinks break electron-builder           | `node-linker=hoisted`                                                                     |
| Streaming `Response` through `protocol.handle` | Proved in phase 2 before real routes                                                      |
| pdf.js worker under custom scheme              | `standard` + `secure` scheme, `worker-src 'self' blob:`; checked in phase 6               |
| Edge TTS endpoint changes (`Sec-MS-GEC`)       | Same exposure as web; pin `msedge-tts`; clear error in UI                                 |
| Unsigned app blocked by Gatekeeper             | Document right-click → Open; signing later if needed                                      |
| Tests touching real `~/.readr-desktop`         | Data dir injected; tests and e2e use temp dirs (`READR_DATA_DIR` override, dev/test only) |
