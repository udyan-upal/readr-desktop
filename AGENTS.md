# AGENTS.md

macOS-only Electron app: React renderer plus an in-process API served from one `readr://app`
origin. Read `README.md` for the product/diagrams, `PLAN.md` for scope, and `CONTRIBUTING.md` for
the human workflow. This file is the agent-specific delta.

## Commands

| Task            | Command                                                                                            |
| --------------- | -------------------------------------------------------------------------------------------------- |
| Install         | `pnpm install` (runs `electron-builder install-app-deps`; `node-gyp` is a dev dep on purpose)      |
| Dev app         | `pnpm dev` — window loads `readr://app/`; Vite on `localhost:5173` only serves renderer assets/HMR |
| Typecheck       | `pnpm typecheck` (= `tsc -b`, not `tsc --noEmit`)                                                  |
| Lint / fix      | `pnpm lint` / `pnpm lint:fix`                                                                      |
| Unit tests      | `pnpm test`                                                                                        |
| One test file   | `pnpm test tests/main/db.test.ts`                                                                  |
| One test        | `pnpm test tests/main/db.test.ts -t "cascades"`                                                    |
| E2E             | `pnpm test:e2e` (builds first; uses a temp `READR_DATA_DIR`)                                       |
| Build / package | `pnpm build` / `pnpm dist:mac` (unsigned, arm64 + x64)                                             |

- Keep `pnpm test` as `ELECTRON_RUN_AS_NODE=1 electron ... vitest`; it runs tests under Electron's
  Node so native modules match the shipped runtime. Don't swap in bare `npx vitest`.
- CI (`.github/workflows/ci.yml`, macOS) runs lint → typecheck → test → build, then e2e with a
  frozen lockfile. pnpm's version comes only from `packageManager`; adding `version:` to
  `pnpm/action-setup` fails with `ERR_PNPM_BAD_PM_VERSION`.

## Architecture facts that change how you edit

- **One origin, no localhost API.** The window always loads `readr://app/`; `src/main/protocol.ts`
  validates the host and `src/main/router.ts` dispatches. In dev, static renderer requests are
  proxied from the router to Vite. Never make the window load the Vite URL.
- **New API route:** add a handler in `src/main/api/*` and register method + path in `API_ROUTES`
  (`router.ts`). Handlers are `(req: Request, ctx: ApiContext) => Promise<Response>`, where `ctx`
  is `{ db, libraryDir }`.
- **PDFs:** bytes live in `<dataDir>/library/`, metadata/sessions/notes in SQLite. Never concatenate
  file paths — use `services/library.ts` (`isValidPdfPath`, `resolvePdfFile`, `writePdf`,
  `deletePdfFile`). Keys must match `^\d+-[A-Za-z0-9._-]+\.pdf$` and stay inside `library/`.
- **Schema changes:** add `src/main/services/migrations/0002_*.sql`, import it with `?raw`, and
  append to `MIGRATIONS` in `db.ts`. Versions live in `PRAGMA user_version`; never edit an applied
  migration.
- **DB rows are snake_case** (`page_number`, `note_text`); the renderer normalizes. Keep API shapes
  compatible with the web app (`files[]`, `{ session }`, `{ notes }`).
- **No renderer network calls.** TTS is the only outbound request and runs in main
  (`src/main/api/tts.ts`). CSP is built in `router.ts` with `connect-src 'self'`. The pdf.js worker
  is bundled via `?url`; never reintroduce the CDN worker.
- **Preload is the only bridge** (`src/preload/index.ts`, sandboxed). Keep it limited to opening a
  PDF and receiving PDFs opened from the menu/Finder.
- `?raw` and `?url` imports are resolved by Vite, not Node. Don't replace them with runtime `fs`
  reads; the app ships from an asar.
- Tailwind scans only `src/renderer/**/*`. Aliases: `@/*` → `src/renderer`, `@shared/*` →
  `src/shared`.
- Data defaults to `~/.readr-desktop`; `READR_DATA_DIR` overrides it. Tests and e2e use temp dirs —
  never point them at a real library.

## Conventions and traps

- Biome: tabs, single quotes, no semicolons, 100 columns. It also formats Markdown/YAML, so run
  `pnpm lint` before committing. `console` is a lint error in main-process code.
- pnpm 12 quirks: `node-linker=hoisted` in `.npmrc`; `allowBuilds` in `pnpm-workspace.yaml` is a
  **mapping of package → boolean**, not a list. New dependencies with install scripts need an entry.
- `better-sqlite3` packaging depends on `asarUnpack` and the macOS-only prebuild exclusion in
  `electron-builder.yml`; don't remove either.
- Dev port 5173 is intentionally pinned (`strictPort`, HMR host/port) because the page origin is
  `readr://app`. Changing it breaks HMR.
- Out of scope by design: accounts/auth, AI, sync, browser extension, import from web,
  Windows/Linux. Treat these as non-goals, not missing features.
- Native macOS paths (menu Open PDF, Finder `open-file`, window-state restore) have no automated
  coverage; if you change them, test manually and note it.
- `origin` fetches over HTTPS but pushes over SSH because the `gh` OAuth token lacks `workflow`
  scope. Keep the SSH push URL when changing workflows.

## Verification bar

- Main-process/db/library change: `pnpm test` with a new test under `tests/main/`.
- Renderer, API or storage change: also `pnpm test:e2e` (`pnpm typecheck` and `pnpm lint` always).
- Keep the e2e assertions that the renderer makes no external requests and logs no console errors.
- Report the commands you ran and any manual macOS checks.
