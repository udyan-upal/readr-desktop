# Verify: Selection "Means" lookup (on-device explanation, save as note)

Verdict: PASS

## Commands
- `node scripts/build-define.mjs --force`: pass (`readr-define: built native/build/readr-define`; ad-hoc signed, `Signature=adhoc`; FoundationModels linked `weak` per `otool -L`)
- `lipo -info native/build/readr-define`: pass (`are: x86_64 arm64`)
- real helper, model path: pass (`{"meaning":"Ephemeral means short-lasting. The cherry blossoms fade quickly.","source":"apple-intelligence"}`, exit 0, ~3 s)
- `READR_DEFINE_DISABLE_MODEL=1` helper: pass (`{"source":"dictionary","meaning":"adjective lasting for a very short time"}`, exit 0)
- extra helper checks: bad stdin gives `invalid input`, exit 2. Unknown word with model disabled gives `{"source":"none"}`
- `pnpm lint:fix` then `pnpm lint`: pass (exit 0; no fixes applied; only the 2 pre-existing `noImgElement` diagnostics in `src/renderer/components/BrandLockup.tsx`, no new ones)
- `pnpm typecheck`: pass
- `pnpm test`: pass (7 files, 52 tests; all 11 `define.test.ts` cases and the new router case pass)
- `pnpm test:e2e`: pass (2 passed: existing smoke test plus `means explains a selection and saves it as a note`)
- `pnpm build`: pass (exit 0; runs `node scripts/build-define.mjs` first)
- Not run: manual `pnpm dev` UI check and `pnpm dist:mac` packaging check (both need a human and the macOS GUI)

## Acceptance criteria
1. PASS: Swift helper. `native/readr-define/main.swift` is byte-identical to plan step 1 (diffed). It uses `canImport`/`#available(macOS 26.0, *)`, checks availability, and falls back to `DCSCopyTextDefinition`.
2. PASS: build script. `scripts/build-define.mjs` is identical to the plan, has no `console`, and outputs a universal binary. `.gitignore:4` has `native/build/`. `git status -uall native` shows only `main.swift`.
3. PASS: `package.json` has `build:native`. `dev`, `build` and `dist:mac` run the helper build first. `test:e2e` is unchanged.
4. PASS: `electron-builder.yml` has `extraResources` mapping `native/build/readr-define` to `bin/readr-define`, placed after `asarUnpack`. The better-sqlite3 lines are untouched.
5. PASS: `src/shared/types.ts` exports `DefineSource` and `DefineResponse`.
6. PASS: `src/main/services/define.ts` matches the plan exactly and has no `electron` import.
7. PASS: `context.ts` adds optional `define?: DefineRunner`. `index.ts` passes `createDefineRunner(resolveDefineBinary())`. `paths.ts` resolves `READR_DEFINE_BIN`, then `resourcesPath/bin`, then `<appPath>/native/build`.
8. PASS: the route is registered in `router.ts` after `/api/voices`. `src/main/api/define.ts` matches the plan, and unit tests cover the 400/503/504/502/200 and truncation cases.
9. PASS: CSP diff is empty. `src/preload/index.ts` is unchanged. The renderer's only new fetch is `/api/define` (`App.tsx`). The e2e external-resource assertion passes.
10. PASS: the `Means` button sits after `Note` in `PdfViewer.tsx` (title `Explain meaning`, `FaBookOpen`, class `annotation-tool-btn`). It is disabled when the selection is over 300 chars.
11. PASS: the `.meaning-popover` card shows loading, ready (falling back to "No explanation found."), error, and the source label. e2e confirms the `Dictionary` label and the text.
12. PASS: `saveMeaningAsNote` calls `onAnnotationCreate` with `type: 'comment'`, the draft anchor and `comment: meaning`, then dismisses the card. e2e confirms one `.pdf-annotation-marker` and that the note text shows in the panel. Annotations API and migrations are unchanged.
13. PASS: the card closes on Escape (`onKeyDown`), on mousedown outside it (`onMouseDown`, which also covers a new selection), and on page change (the `[currentPage, dismissMeaning]` effect). `meaningRequestRef` blocks late responses.
14. PASS: `tests/main/define.test.ts` matches the plan apart from Biome reflow (import order, one wrapped line). The router case passes.
15. PASS: the e2e test was added and uses `READR_DEFINE_BIN`. The existing test's assertions are unchanged, and `pnpm test:e2e` passes.
16. PASS: `AGENTS.md` has the Native helper table row, the `{ db, libraryDir, define? }` note, the Native meaning helper bullet covering `READR_DEFINE_BIN`, and the cloud-AI / on-device exception sentence.
17. PASS: lint, typecheck and build all pass.

## Findings (fix list for the executor)
1. `src/renderer/components/PdfViewer.tsx` (`onKeyDown`, right after `dismissMeaning()`): adds `window.getSelection()?.removeAllRanges()`, which the plan does not include. The run log says this was needed so the plan's e2e test can make a second selection over the same words. The change is small and justified, but it means Escape now always clears the native text selection. Non-blocking. Keep it, and record it as a known deviation from the plan.
2. `AGENTS.md:75-77` (the "Out of scope by design" bullet): the appended sentence was left unwrapped. Line 76 is 144 columns, while the doc convention is 100. Non-blocking. Fix: rewrap the bullet to 100 columns, e.g. `  Windows/Linux. Treat these as non-goals, not missing features. On-device Apple Foundation Models` / `  for short selection explanations ("Means") is the one allowed exception; never add cloud or` / `  network AI.`
3. Coverage gap (non-blocking): no automated test for the late-response guard (`meaningRequestRef`) or for closing the card on page change and outside mousedown. The real Swift helper and the packaged `extraResources` path have no automated coverage either, which the plan accepts. The manual `pnpm dev` check and the optional `pnpm dist:mac` check are still open.

No scope creep beyond finding 1. No AGENTS.md violations: no `console` in main or scripts, no path concatenation for PDFs, no migration edits, no new renderer network calls beyond `/api/define`, preload unchanged, no commits (HEAD is still `df85d1d`).
