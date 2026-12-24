# Contributing to readr desktop

Thanks for wanting to make readr better. This project is a macOS Electron app that reads PDFs
aloud with word-synced Edge neural voices. Contributions of every size are welcome — bug reports,
docs fixes, tests, and features.

By taking part you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md). All contributions are
released under the [MIT License](LICENSE).

## Before you start

- **Scope.** v1 targets macOS only. AI assistance, accounts, a browser extension, import from the
  web app, Windows/Linux and auto-update are deliberately out of scope (see [PLAN.md](PLAN.md)).
- **Large changes.** Open an issue first so we can agree on the approach before you spend time on a
  PR. Small fixes can go straight to a pull request.
- **Security.** Never report a vulnerability in a public issue — see [SECURITY.md](SECURITY.md).

## Ways to contribute

- **Bug reports:** use the bug report template and include your macOS version, readr version or
  commit, and clear reproduction steps.
- **Feature ideas:** open a feature request describing the reader problem, not just the solution.
- **Docs:** README, screenshots, troubleshooting notes and clearer error messages are all valuable.
- **Code:** look for issues labelled `good first issue` or `help wanted`.

## Development setup

Requirements: macOS, [Node 24](https://nodejs.org) and [pnpm](https://pnpm.io).

```sh
git clone https://github.com/udyan-upal/readr-desktop.git
cd readr-desktop
pnpm install
pnpm dev
```

`pnpm install` also rebuilds `better-sqlite3` for Electron via `electron-builder install-app-deps`
and enables the local pre-push hook. If native modules ever get out of sync after switching
branches, run `pnpm install` again. To re-enable the hook manually, run `pnpm hooks:install`.

The app stores data in `~/.readr-desktop/` (`readr.db`, `library/`, `window-state.json`). For
experiments, point it elsewhere so your real library stays untouched:

```sh
READR_DATA_DIR=$(mktemp -d) pnpm dev
```

Tests and the end-to-end suite always use a temporary data directory.

## Project map

| Path                   | What lives there                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `src/main/index.ts`    | App lifecycle, window, menu, single instance, Finder open-file                      |
| `src/main/protocol.ts` | `readr://app` scheme registration and handler                                       |
| `src/main/router.ts`   | Method + path routing, static files, SPA fallback, CSP                              |
| `src/main/api/`        | `Request → Response` API handlers (PDFs, sessions, notes, annotations, TTS, voices) |
| `src/main/services/`   | SQLite, migrations, library files, voice fallback                                   |
| `src/preload/index.ts` | The only main↔renderer bridge: open a PDF, receive opened PDFs                      |
| `src/renderer/`        | React UI, pdf.js viewer, notes, annotation toolbar, TTS player hook                 |
| `src/shared/types.ts`  | Types used by both processes                                                        |
| `tests/main/`          | Vitest tests for the main process                                                   |
| `tests/e2e/`           | Playwright Electron smoke test                                                      |

For the request flow and data locations, see the diagrams in [README.md](README.md#architecture).

## Quality gates

The local git pre-push hook runs the same checks before every push:

```sh
pnpm lint        # Biome
pnpm typecheck   # tsc project references
pnpm test        # Vitest: db, library, router, API, TTS
pnpm build       # electron-vite build + native helper
pnpm test:e2e    # Playwright _electron smoke test (builds first)
```

Run `pnpm local-ci` (or `make ci`) to run them manually. Run `pnpm lint:fix` before committing to
apply formatting and import order.

### Tests are part of the change

- Main-process behaviour (handlers, SQL, file paths) needs a Vitest test.
- User-visible reader behaviour needs an e2e assertion, or a note in the PR explaining why it
  cannot be automated.
- Bug fixes should add a test that fails before the fix.

## Coding guidelines

- Keep the existing architecture: one `readr://app` origin, API handlers shaped
  `(req: Request, ctx: ApiContext) => Promise<Response>`, no localhost server.
- The renderer must never call an external host. TTS is the only outbound request, and it runs in
  the main process.
- Never build file paths by concatenation. Use `services/library.ts`; stored keys must match
  `<timestamp>-<safe-name>.pdf` and stay inside `library/`.
- Validate every user-supplied path, page number, note payload and TTS body; keep response shapes
  compatible with the web app where they already exist.
- Prefer small modules and explicit types. `strict` is on; avoid `any` and non-null assertions in
  main-process code.
- Formatting is Biome: tabs, single quotes, no semicolons, 100 columns. `console` is a lint error
  in main-process code.
- Do not commit secrets, personal PDFs or anything from `~/.readr-desktop/`.

## Commits and pull requests

1. Fork the repo and create a branch from `main`:
   `feat/short-description`, `fix/short-description`, `docs/...`, `test/...`, `chore/...`.
2. Keep each PR to one logical change. Small PRs are reviewed faster.
3. Write imperative commit subjects, for example:
   `fix: keep reading position when the voice changes`.
4. Fill in the pull request template: what changed, why, how you tested it, and anything the
   reviewer should know.
5. Link the related issue (`Closes #123`) when there is one.
6. Make sure the local pre-push checks pass. Maintainers may ask for changes or suggest splitting
   the PR.

There is no CLA. By opening a pull request you confirm you have the right to submit the code and
that it may be distributed under the MIT License.

## Reporting bugs and requesting features

Use the GitHub issue templates. Good reports include:

- what you did, what you expected, and what happened;
- macOS version and whether it is Apple Silicon or Intel;
- the readr version or commit;
- relevant logs or a screenshot, with private content removed.

Security issues go through [SECURITY.md](SECURITY.md) instead.

## License

readr desktop is released under the [MIT License](LICENSE). Contributions are accepted under the
same terms.
