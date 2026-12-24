# AGENTS.md

macOS-only Electron app: React renderer plus an in-process API served from one `readr://app`
origin. Read `README.md` for the product/diagrams, `PLAN.md` for scope, and `CONTRIBUTING.md` for
the human workflow. This file is the agent-specific delta.

## Commands

| Task            | Command                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Install         | `pnpm install` (runs `electron-builder install-app-deps`; `node-gyp` is a dev dep on purpose)                                |
| Dev app         | `pnpm dev` — window loads `readr://app/`; Vite on `localhost:5173` only serves renderer assets/HMR                           |
| Typecheck       | `pnpm typecheck` (= `tsc -b`, not `tsc --noEmit`)                                                                            |
| Lint / fix      | `pnpm lint` / `pnpm lint:fix`                                                                                                |
| Unit tests      | `pnpm test`                                                                                                                  |
| One test file   | `pnpm test tests/main/db.test.ts`                                                                                            |
| One test        | `pnpm test tests/main/db.test.ts -t "cascades"`                                                                              |
| E2E             | `pnpm test:e2e` (builds first; uses a temp `READR_DATA_DIR`)                                                                 |
| Build / package | `pnpm build` / `pnpm dist:mac` (unsigned, arm64 + x64)                                                                       |
| Native helper   | `pnpm build:native` — builds `native/build/readr-define` (universal, needs Xcode CLT); `dev`/`build`/`dist:mac` run it first |

- Keep `pnpm test` as `ELECTRON_RUN_AS_NODE=1 electron ... vitest`; it runs tests under Electron's
  Node so native modules match the shipped runtime. Don't swap in bare `npx vitest`.
- Local CI (`.githooks/pre-push` → `scripts/local-ci.sh`, `pnpm local-ci` / `make ci`) runs lint →
  typecheck → test → build, then e2e before every push. The hook is enabled via
  `core.hooksPath=.githooks` (`pnpm prepare` / `pnpm hooks:install`). There is no GitHub Actions
  CI workflow.

## Architecture facts that change how you edit

- **One origin, no localhost API.** The window always loads `readr://app/`; `src/main/protocol.ts`
  validates the host and `src/main/router.ts` dispatches. In dev, static renderer requests are
  proxied from the router to Vite. Never make the window load the Vite URL.
- **New API route:** add a handler in `src/main/api/*` and register method + path in `API_ROUTES`
  (`router.ts`). Handlers are `(req: Request, ctx: ApiContext) => Promise<Response>`, where `ctx`
  is `{ db, libraryDir, define? }` (`define` is the injectable native meaning runner).
- **PDFs:** bytes live in `<dataDir>/library/`, metadata/sessions/notes in SQLite. Never concatenate
  file paths — use `services/library.ts` (`isValidPdfPath`, `resolvePdfFile`, `writePdf`,
  `deletePdfFile`). Keys must match `^\d+-[A-Za-z0-9._-]+\.pdf$` and stay inside `library/`.
- **Selection annotations** (highlight, strike, note) are anchored to
  `page_number + start_word/end_word` in `pdf_annotations`, not to DOM text. The viewer rebuilds
  their rectangles from the measured words, so keep that anchor model when touching the text layer.
- **Schema changes:** add a new numbered file in `src/main/services/migrations/` (next is
  `0003_*.sql`), import it with `?raw`, and append to `MIGRATIONS` in `db.ts`. Versions live in
  `PRAGMA user_version`; never edit an applied migration.
- **DB rows are snake_case** (`page_number`, `note_text`); the renderer normalizes. Keep API shapes
  compatible with the web app (`files[]`, `{ session }`, `{ notes }`).
- **No renderer network calls.** TTS and link import are the only outbound requests and run in main
  (`src/main/api/tts.ts`, `src/main/services/article.ts`). CSP is built in `router.ts` with
  `connect-src 'self'`. The pdf.js worker is bundled via `?url`; never reintroduce the CDN worker.
- **Link import** (`POST /api/import-url`, `src/main/api/import-url.ts`) fetches HTML, extracts the
  main article with Mozilla Readability + jsdom, then prints it to PDF through a hidden
  `BrowserWindow`. The saved PDF flows through the normal library/viewer/TTS/notes pipeline.
- **Native meaning helper.** `POST /api/define` (`src/main/api/define.ts`) runs
  `native/readr-define/main.swift` via `execFile` (JSON on stdin/stdout, 15 s timeout). It uses
  on-device Apple Foundation Models when available, else Dictionary Services. The binary is built
  by `scripts/build-define.mjs` into `native/build/` (git-ignored) and shipped through
  `extraResources` as `Resources/bin/readr-define`; `READR_DEFINE_BIN` overrides the path (e2e uses
  a fake script). Keep it out of the asar and keep the preload bridge unchanged.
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
- Out of scope by design: accounts/auth, cloud AI, sync, browser extension, import from web,
  Windows/Linux. Treat these as non-goals, not missing features. On-device Apple Foundation Models for short selection explanations ("Means") is
  the one allowed exception; never add cloud or network AI.
- Native macOS paths (menu Open PDF, Finder `open-file`, window-state restore) have no automated
  coverage; if you change them, test manually and note it.
- `origin` fetches over HTTPS but pushes over SSH because the `gh` OAuth token lacks `workflow`
  scope. Keep the SSH push URL when changing workflows.

## Git and commits

- **Do not commit, amend, push, tag or open a pull request unless the user explicitly asks.** Finish
  with the changes in the working tree and report what changed. When in doubt, leave them
  uncommitted.
- When asked to commit, follow the history's Conventional Commits style: `feat:`, `fix:`, `docs:`,
  `test:`, `chore:`, `ci:`. Imperative mood, lowercase subject, no trailing period, about 72
  characters; use the body to explain _why_, and reference issues where relevant.
- One logical change per commit. Stage only the files that belong to it, review `git diff --cached`,
  and never mix unrelated formatting or generated files into a feature commit.
- Run the verification bar below before committing. Never commit `out/`, `dist/`, `test-results/`,
  secrets, or anything from `~/.readr-desktop/`.
- Amend only an unpushed commit and only when the user asks. Never force-push `main`.

## Verification bar

- Main-process/db/library change: `pnpm test` with a new test under `tests/main/`.
- Renderer, API or storage change: also `pnpm test:e2e` (`pnpm typecheck` and `pnpm lint` always).
- Keep the e2e assertions that the renderer makes no external requests and logs no console errors.
- Report the commands you ran and any manual macOS checks.
