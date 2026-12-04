# Selection "Means" lookup (on-device explanation, save as note)

## Goal

When the user selects text in the PDF reader, the selection toolbar (`HIGHLIGHT` + 4 color dots |
`Strike` | `Note`) gets a new `Means` button. Clicking it opens a small card near the selection that
shows a loading state, then a 1-2 line plain explanation of the selected word/phrase. The card also
shows a source label ("Apple Intelligence" or "Dictionary"). The explanation comes from a small
native Swift helper run by the main process. The helper tries Apple's on-device Foundation Models
(`SystemLanguageModel`, macOS 26+) and falls back to macOS Dictionary Services
(`DCSCopyTextDefinition`). If neither gives a result, the card says "No explanation found." The card
has a `Save as note` button that creates a normal `comment` annotation on the same selection with
the explanation as its note text, through the existing annotation path. Escape, clicking outside, a
new selection, or a page change closes the card.

## Out of scope

- Do not touch `src/preload/index.ts` (preload must not grow).
- Do not change the CSP in `src/main/router.ts` (`connect-src 'self'` stays).
- No new DB migration and no schema change. Do not change `src/main/api/annotations.ts`.
- Do not change `asarUnpack` or the better-sqlite3 lines in `electron-builder.yml`.
- Do not change `.github/workflows/ci.yml`, `README.md`, `PLAN.md`.
- No cloud/network AI of any kind. No commits, pushes, or edits under `.claude/`.
- Do not change the `test:e2e` script.

## Context

- Conventions (Biome): tabs, single quotes, no semicolons, 100 columns. `console` is a lint error
  everywhere (rule `suspicious.noConsole`), including `scripts/*.mjs`. Use `process.stdout.write` /
  `process.stderr.write` in scripts. Run `pnpm lint:fix` to sort imports and format.
- API handlers: `src/main/api/*.ts`, type `ApiHandler = (req: Request, ctx: ApiContext) =>
  Promise<Response>` from `src/main/api/context.ts`. Errors use `jsonError(message, status)` from the
  same file. Routes register in the `API_ROUTES` array in `src/main/router.ts`.
- `src/main/router.ts` and everything it imports must NOT import `electron` (unit tests run under
  `ELECTRON_RUN_AS_NODE=1`, where `app` is undefined). Electron-dependent path logic lives in
  `src/main/paths.ts`, which is imported only by `src/main/index.ts`.
- `ApiContext` is built in `src/main/index.ts` as `const ctx = { db, libraryDir }`. This plan adds an
  optional `define?: DefineRunner` field so tests can inject a fake runner and existing tests that
  build `{ db, libraryDir }` keep compiling.
- Renderer pattern: `src/renderer/App.tsx` does all `fetch` calls and passes async callbacks to
  `src/renderer/components/PdfViewer.tsx` (see `handleCreateAnnotation`, `readApiError`).
- Selection model in `PdfViewer.tsx`: `selectionDraft: SelectionDraft | null` holds `pageNumber`,
  `startWord`, `endWord`, `text`, `left`, `top`, `bottom`. Word arrays per page are in
  `wordsRef.current[pageNumber]` (type `Word[]`, each has `.text`). Popover position helper:
  `popoverStyleFor(centerLeft, top, bottom)`. Constant `DEFAULT_HIGHLIGHT` is defined in this file.
  Note annotations are created via `onAnnotationCreate({ pageNumber, startWord, endWord, type:
  'comment', color: DEFAULT_HIGHLIGHT, text, comment })` (see `saveAnnotationComment`). Reuse that.
- The document-level `mousedown`/`mouseup`/`keydown` listeners are in the `useEffect` that depends
  on `[captureSelection]`. The `mouseup` ignore list already includes `.note-editor-popover`, which
  the new card also uses as a class.
- Native helper design (verified on this machine: compiles for arm64 and x86_64 with deployment
  target macOS 13, FoundationModels is weak-linked, runs on macOS 27):
  - Source `native/readr-define/main.swift`. Reads `{"text": string, "context": string}` JSON on
    stdin. Prints one line `{"meaning": string, "source": "apple-intelligence" | "dictionary"}` or
    `{"source":"none"}` (the `meaning` key is omitted when nil) on stdout, exit 0. Bad input prints
    `invalid input` to stderr, exit 2.
  - `#if canImport(FoundationModels)` + `if #available(macOS 26.0, *)` so it builds on SDKs without
    FoundationModels and runs on older macOS (falls back to the dictionary).
  - Env `READR_DEFINE_DISABLE_MODEL=1` skips the model (manual testing of the fallback).
  - Built by `scripts/build-define.mjs` into a universal (arm64 + x86_64) binary at
    `native/build/readr-define` (git-ignored), ad-hoc signed. Same universal binary ships in both the
    arm64 and x64 app builds.
  - Packaged app: copied by electron-builder `extraResources` to `Contents/Resources/bin/readr-define`
    (outside the asar, so `execFile` works). Resolved with `process.resourcesPath`.
  - Dev and e2e: `path.join(app.getAppPath(), 'native', 'build', 'readr-define')`. The env var
    `READR_DEFINE_BIN` overrides both (e2e uses it with a fake shell script).
- Limits: selection text max 300 chars (reject with 400), context max 600 chars (truncate), helper
  timeout 15 s, helper stdout max 64 KiB. Missing binary returns 503.

## Steps

### 1. Add the Swift helper source

- File: `native/readr-define/main.swift` (create)
- Change: write exactly this content (tabs for indentation):

```swift
// readr-define: reads {"text","context"} JSON on stdin, prints {"meaning","source"} JSON on stdout.
// Tries Apple Foundation Models (on-device, macOS 26+), then Dictionary Services.
import CoreServices
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

struct DefineInput: Decodable {
	let text: String
	let context: String?
}

struct DefineOutput: Encodable {
	let meaning: String?
	let source: String
}

func emit(_ output: DefineOutput) -> Never {
	let data = (try? JSONEncoder().encode(output)) ?? Data("{\"meaning\":null,\"source\":\"none\"}".utf8)
	FileHandle.standardOutput.write(data)
	FileHandle.standardOutput.write(Data("\n".utf8))
	exit(0)
}

/// Collapses whitespace and keeps at most `maxSentences` sentences / `maxChars` characters.
func trimToLines(_ raw: String, maxSentences: Int = 2, maxChars: Int = 280) -> String {
	let collapsed = raw.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
	var sentences: [String] = []
	collapsed.enumerateSubstrings(in: collapsed.startIndex..<collapsed.endIndex, options: .bySentences) {
		sub, _, _, stop in
		if let sub = sub?.trimmingCharacters(in: .whitespaces), !sub.isEmpty { sentences.append(sub) }
		if sentences.count >= maxSentences { stop = true }
	}
	var result = sentences.isEmpty ? collapsed : sentences.joined(separator: " ")
	if result.count > maxChars {
		result = String(result.prefix(maxChars - 1)).trimmingCharacters(in: .whitespaces) + "…"
	}
	return result
}

/// Drops the "headword | pronunciation |" prefix, usage examples and trailing sections.
func cleanDictionaryEntry(_ raw: String) -> String {
	var entry = raw.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
	if let header = entry.range(of: #"^[^|]*\|[^|]*\|\s*"#, options: .regularExpression) {
		entry.removeSubrange(header)
	}
	for marker in [":", " • ", " DERIVATIVES", " ORIGIN", " PHRASES", " PHRASAL VERBS"] {
		if let cut = entry.range(of: marker) { entry = String(entry[..<cut.lowerBound]) }
	}
	return entry.trimmingCharacters(in: .whitespaces)
}

func dictionaryDefinition(_ text: String) -> String? {
	let term = text as NSString
	let range = CFRange(location: 0, length: term.length)
	guard let unmanaged = DCSCopyTextDefinition(nil, term as CFString, range) else { return nil }
	let definition = unmanaged.takeRetainedValue() as String
	let trimmed = trimToLines(cleanDictionaryEntry(definition))
	return trimmed.isEmpty ? nil : trimmed
}

func modelExplanation(_ text: String, context: String?) async -> String? {
	#if canImport(FoundationModels)
	if #available(macOS 26.0, *) {
		let model = SystemLanguageModel.default
		guard case .available = model.availability else { return nil }
		let session = LanguageModelSession(
			model: model,
			instructions: """
				You explain words and phrases for a reader. Reply with one or two short, plain \
				sentences that explain what the selection means in its context. No preamble, \
				no quotes, no lists, no markdown.
				"""
		)
		var prompt = "Selection: \(text)"
		if let context, !context.isEmpty { prompt += "\nSurrounding text: \(context)" }
		do {
			let response = try await session.respond(to: prompt)
			let trimmed = trimToLines(response.content)
			return trimmed.isEmpty ? nil : trimmed
		} catch {
			return nil
		}
	}
	#endif
	return nil
}

let inputData = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode(DefineInput.self, from: inputData) else {
	FileHandle.standardError.write(Data("invalid input\n".utf8))
	exit(2)
}
let text = input.text.trimmingCharacters(in: .whitespacesAndNewlines)
if text.isEmpty { emit(DefineOutput(meaning: nil, source: "none")) }

if ProcessInfo.processInfo.environment["READR_DEFINE_DISABLE_MODEL"] != "1",
	let meaning = await modelExplanation(text, context: input.context)
{
	emit(DefineOutput(meaning: meaning, source: "apple-intelligence"))
}
if let meaning = dictionaryDefinition(text) {
	emit(DefineOutput(meaning: meaning, source: "dictionary"))
}
emit(DefineOutput(meaning: nil, source: "none"))
```

- Done when: the file exists with exactly this content.

### 2. Add the helper build script

- File: `scripts/build-define.mjs` (create)
- Change: write exactly this content:

```js
// Builds the native meaning helper as a universal (arm64 + x86_64) macOS binary.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'native', 'readr-define', 'main.swift')
const outDir = path.join(root, 'native', 'build')
const output = path.join(outDir, 'readr-define')
const MIN_MACOS = '13.0'

function upToDate() {
	if (!fs.existsSync(output)) return false
	return fs.statSync(output).mtimeMs >= fs.statSync(source).mtimeMs
}

if (process.platform !== 'darwin') {
	process.stderr.write('readr-define: skipped (macOS only)\n')
	process.exit(0)
}

if (upToDate() && !process.argv.includes('--force')) process.exit(0)

fs.mkdirSync(outDir, { recursive: true })
const slices = []
for (const arch of ['arm64', 'x86_64']) {
	const slice = path.join(outDir, `readr-define-${arch}`)
	execFileSync(
		'xcrun',
		['swiftc', '-O', '-target', `${arch}-apple-macos${MIN_MACOS}`, source, '-o', slice],
		{ stdio: 'inherit' },
	)
	slices.push(slice)
}
execFileSync('xcrun', ['lipo', '-create', ...slices, '-output', output], { stdio: 'inherit' })
for (const slice of slices) fs.rmSync(slice)
execFileSync('codesign', ['--force', '--sign', '-', output], { stdio: 'inherit' })
process.stdout.write(`readr-define: built ${path.relative(root, output)}\n`)
```

- Done when: `node scripts/build-define.mjs --force` prints `readr-define: built native/build/readr-define`
  and `lipo -info native/build/readr-define` lists `x86_64 arm64`.

### 3. Wire the build into scripts, packaging and git-ignore

- File: `package.json` (modify) — in `"scripts"`:
  - add `"build:native": "node scripts/build-define.mjs",` (put it right after `"build"`)
  - change `"dev"` to `"node scripts/build-define.mjs && electron-vite dev"`
  - change `"build"` to `"node scripts/build-define.mjs && electron-vite build"`
  - change `"dist:mac"` to `"node scripts/build-define.mjs && electron-vite build && electron-builder --mac"`
  - leave `"test:e2e"` and all others unchanged.
- File: `electron-builder.yml` (modify) — insert this block directly after the existing
  `asarUnpack:` block (keep `asarUnpack` exactly as it is):

```yaml
# Native meaning helper (universal binary from scripts/build-define.mjs), outside the asar.
extraResources:
  - from: native/build/readr-define
    to: bin/readr-define
```

- File: `.gitignore` (modify) — add a line `native/build/` after `dist/`.
- Done when: `git status` does not show `native/build/` after building, and `pnpm build` runs the
  native build first.

### 4. Add shared types

- File: `src/shared/types.ts` (modify) — append at the end of the file:

```ts
/** Where a selection explanation came from. */
export type DefineSource = 'apple-intelligence' | 'dictionary' | 'none'

/** `POST /api/define` response. */
export interface DefineResponse {
	meaning: string | null
	source: DefineSource
}
```

- Done when: `pnpm typecheck` passes.

### 5. Add the helper runner service (main, no electron import)

- File: `src/main/services/define.ts` (create) — exactly:

```ts
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import type { DefineResponse, DefineSource } from '@shared/types'

export const DEFINE_TIMEOUT_MS = 15_000
const MAX_OUTPUT_BYTES = 64 * 1024
const SOURCES: ReadonlySet<string> = new Set(['apple-intelligence', 'dictionary', 'none'])
const INVALID_OUTPUT = 'The explanation helper returned invalid output'

export interface DefineInput {
	text: string
	context: string
}

export type DefineRunner = (input: DefineInput) => Promise<DefineResponse>

export class DefineUnavailableError extends Error {
	constructor(message = 'The explanation helper is not installed') {
		super(message)
		this.name = 'DefineUnavailableError'
	}
}

export class DefineTimeoutError extends Error {
	constructor(message = 'The explanation took too long') {
		super(message)
		this.name = 'DefineTimeoutError'
	}
}

/** Parses the helper's stdout JSON into a normalized response. */
export function parseDefineOutput(stdout: string): DefineResponse {
	let parsed: unknown
	try {
		parsed = JSON.parse(stdout.trim())
	} catch {
		throw new Error(INVALID_OUTPUT)
	}
	if (!parsed || typeof parsed !== 'object') throw new Error(INVALID_OUTPUT)
	const { meaning, source } = parsed as { meaning?: unknown; source?: unknown }
	const text = typeof meaning === 'string' ? meaning.trim() : ''
	if (!text) return { meaning: null, source: 'none' }
	const known = typeof source === 'string' && SOURCES.has(source)
	return { meaning: text, source: known ? (source as DefineSource) : 'none' }
}

/**
 * Runs the native `readr-define` helper with JSON on stdin. Runs in main only;
 * the renderer reaches it through `POST /api/define`.
 */
export function createDefineRunner(binPath: string, timeoutMs = DEFINE_TIMEOUT_MS): DefineRunner {
	return (input) =>
		new Promise<DefineResponse>((resolve, reject) => {
			if (!fs.existsSync(binPath)) {
				reject(new DefineUnavailableError())
				return
			}
			const child = execFile(
				binPath,
				[],
				{ timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
				(error, stdout) => {
					if (error) {
						if (error.killed) reject(new DefineTimeoutError())
						else reject(new Error(`The explanation helper failed: ${error.message}`))
						return
					}
					try {
						resolve(parseDefineOutput(stdout))
					} catch (err) {
						reject(err)
					}
				},
			)
			child.stdin?.on('error', () => {
				// The helper may exit before reading stdin; the exit callback reports it.
			})
			child.stdin?.end(JSON.stringify(input))
		})
}
```

- Done when: `pnpm typecheck` passes.

### 6. Extend ApiContext with an optional runner

- File: `src/main/api/context.ts` (modify)
- Change: add `import type { DefineRunner } from '../services/define'` below the existing `Db`
  import, and change the interface to:

```ts
export interface ApiContext {
	db: Db
	libraryDir: string
	/** Native meaning lookup. Absent in tests unless injected; `/api/define` then returns 503. */
	define?: DefineRunner
}
```

- Done when: `pnpm typecheck` passes with no other file changed.

### 7. Add the API handler

- File: `src/main/api/define.ts` (create) — exactly:

```ts
import { DefineTimeoutError, DefineUnavailableError } from '../services/define'
import { type ApiHandler, jsonError } from './context'

export const MAX_DEFINE_TEXT = 300
export const MAX_DEFINE_CONTEXT = 600

interface Body {
	text?: unknown
	context?: unknown
}

function collapse(value: unknown): string {
	return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

/** `POST /api/define` — explains a short selection through the native helper (main only). */
export const explainSelection: ApiHandler = async (req, ctx) => {
	let body: Body
	try {
		body = (await req.json()) as Body
	} catch {
		return jsonError('Invalid JSON body')
	}
	if (!body || typeof body !== 'object') return jsonError('Invalid JSON body')

	const text = collapse(body.text)
	if (!text) return jsonError('text is required')
	if (text.length > MAX_DEFINE_TEXT) return jsonError('Selection is too long to explain')
	const context = collapse(body.context).slice(0, MAX_DEFINE_CONTEXT)

	if (!ctx.define) return jsonError('Explanations are not available', 503)

	try {
		const result = await ctx.define({ text, context })
		return Response.json({ meaning: result.meaning, source: result.source })
	} catch (err) {
		if (err instanceof DefineUnavailableError) return jsonError(err.message, 503)
		if (err instanceof DefineTimeoutError) return jsonError(err.message, 504)
		const message = err instanceof Error ? err.message : 'Explanation failed'
		return jsonError(message, 502)
	}
}
```

- Done when: `pnpm typecheck` passes.

### 8. Register the route

- File: `src/main/router.ts` (modify)
- Change: add `import { explainSelection } from './api/define'` (Biome import order: after the
  `type { ApiContext, ApiHandler }` import from `./api/context`). In `API_ROUTES`, add this entry
  directly after the `'/api/voices'` entry:

```ts
	{ method: 'POST', path: '/api/define', handler: explainSelection },
```

- Do not change `contentSecurityPolicy`.
- Done when: `pnpm typecheck` passes.

### 9. Resolve the binary path and build the runner in main

- File: `src/main/paths.ts` (modify) — append:

```ts
export const DEFINE_BIN_ENV = 'READR_DEFINE_BIN'

/** Native meaning helper: `READR_DEFINE_BIN`, the packaged resource, or the dev build output. */
export function resolveDefineBinary(): string {
	const override = process.env[DEFINE_BIN_ENV]
	if (override?.trim()) return path.resolve(override)
	if (app.isPackaged) return path.join(process.resourcesPath, 'bin', 'readr-define')
	return path.join(app.getAppPath(), 'native', 'build', 'readr-define')
}
```

- File: `src/main/index.ts` (modify)
  - Change the import `import { resolveDataDir, resolveLibraryDir } from './paths'` to
    `import { resolveDataDir, resolveDefineBinary, resolveLibraryDir } from './paths'`.
  - Add `import { createDefineRunner } from './services/define'` after the `./services/db` import.
  - In `start()`, change `const ctx = { db, libraryDir }` to
    `const ctx = { db, libraryDir, define: createDefineRunner(resolveDefineBinary()) }`.
- Done when: `pnpm typecheck` passes.

### 10. Renderer: App callback

- File: `src/renderer/App.tsx` (modify)
  - Add `DefineResponse,` to the `import type { ... } from '@shared/types'` list, right after
    `AnnotationType,`.
  - Directly after the `handleDeleteAnnotation` `useCallback` block, add:

```tsx
	const handleExplainSelection = useCallback(
		async (text: string, context: string): Promise<DefineResponse> => {
			const res = await fetch('/api/define', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text, context }),
			})
			if (!res.ok) throw new Error(await readApiError(res, 'Could not explain the selection'))
			return (await res.json()) as DefineResponse
		},
		[],
	)
```

  - In the `<PdfViewer ... />` JSX, add after the `onAnnotationDelete=...` prop:
    `onExplainSelection={currentPdfPath ? handleExplainSelection : undefined}`
- Done when: `pnpm typecheck` passes after step 11.

### 11. Renderer: Means button and card in PdfViewer

- File: `src/renderer/components/PdfViewer.tsx` (modify). Make these edits in order.

a) Imports. Add `DefineResponse,` and `DefineSource,` to the `import type { ... } from
'@shared/types'` list (alphabetical: after nothing, before `NewAnnotation`). Change the react-icons
import to `import { FaBookOpen, FaCommentDots, FaNotesMedical, FaStrikethrough } from 'react-icons/fa'`.

b) Props. In `interface Props`, after `onAnnotationDelete?: ...`, add:

```ts
	/** Explains a short selection (word or phrase) with optional surrounding context. */
	onExplainSelection?: (text: string, context: string) => Promise<DefineResponse>
```

c) Module constants and helper. Directly after the `AnnotationEditor` type declaration, add:

```ts
interface MeaningCard {
	draft: SelectionDraft
	status: 'loading' | 'ready' | 'error'
	meaning: string | null
	source: DefineSource
	error: string | null
}

const MAX_MEANING_TEXT = 300
const MAX_MEANING_CONTEXT = 600
const MEANING_CONTEXT_WORDS = 30

const MEANING_SOURCE_LABELS: Record<DefineSource, string> = {
	'apple-intelligence': 'Apple Intelligence',
	dictionary: 'Dictionary',
	none: '',
}

/** Words around a selection, so the explanation can use the sentence it sits in. */
function selectionContext(words: Word[] | undefined, start: number, end: number): string {
	if (!words?.length) return ''
	const from = Math.max(0, start - MEANING_CONTEXT_WORDS)
	const to = Math.min(words.length - 1, end + MEANING_CONTEXT_WORDS)
	return words
		.slice(from, to + 1)
		.map((word) => word.text)
		.join(' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, MAX_MEANING_CONTEXT)
}
```

d) Destructure the new prop: in the `PdfViewer({ ... }: Props)` parameter list add
`onExplainSelection,` after `onAnnotationDelete,`.

e) State. Directly after `const annotationTextareaRef = useRef<HTMLTextAreaElement>(null)` add:

```ts
	// Meaning card state
	const [meaningCard, setMeaningCard] = useState<MeaningCard | null>(null)
	const [meaningPopoverStyle, setMeaningPopoverStyle] = useState<CSSProperties>({})
	const meaningRequestRef = useRef(0)

	/** Closes the meaning card and drops any in-flight response. */
	const dismissMeaning = useCallback(() => {
		meaningRequestRef.current += 1
		setMeaningCard(null)
	}, [])
```

f) Document listeners. In the `useEffect` that registers `onMouseUp`/`onMouseDown`/`onKeyDown`:
- Replace the body of `onMouseDown` with:

```ts
			const target = event.target instanceof Element ? event.target : null
			if (!target?.closest('.meaning-popover')) dismissMeaning()
			if (target?.closest('.annotation-toolbar, .note-editor-popover')) return
			setSelectionDraft(null)
```

- In `onKeyDown`, after `if (event.key !== 'Escape') return`, add `dismissMeaning()`.
- Change the effect dependency array from `[captureSelection]` to `[captureSelection, dismissMeaning]`.

g) Callbacks. Directly after the `openCommentForSelection` `useCallback`, add:

```ts
	const openMeaningForSelection = useCallback(async () => {
		if (!selectionDraft || !onExplainSelection) return
		const draft = selectionDraft
		const requestId = meaningRequestRef.current + 1
		meaningRequestRef.current = requestId
		setMeaningCard({ draft, status: 'loading', meaning: null, source: 'none', error: null })
		setMeaningPopoverStyle(popoverStyleFor(draft.left, draft.top, draft.bottom))
		setSelectionDraft(null)
		const context = selectionContext(
			wordsRef.current[draft.pageNumber],
			draft.startWord,
			draft.endWord,
		)
		try {
			const result = await onExplainSelection(draft.text, context)
			if (meaningRequestRef.current !== requestId) return
			setMeaningCard({
				draft,
				status: 'ready',
				meaning: result.meaning,
				source: result.source,
				error: null,
			})
		} catch (err) {
			if (meaningRequestRef.current !== requestId) return
			setMeaningCard({
				draft,
				status: 'error',
				meaning: null,
				source: 'none',
				error: err instanceof Error ? err.message : 'Could not explain the selection.',
			})
		}
	}, [selectionDraft, onExplainSelection])

	const saveMeaningAsNote = useCallback(async () => {
		if (!meaningCard?.meaning || !onAnnotationCreate) return
		const { draft, meaning } = meaningCard
		setSavingAnnotation(true)
		setMeaningCard((card) => (card ? { ...card, error: null } : card))
		try {
			await onAnnotationCreate({
				pageNumber: draft.pageNumber,
				startWord: draft.startWord,
				endWord: draft.endWord,
				type: 'comment',
				color: DEFAULT_HIGHLIGHT,
				text: draft.text,
				comment: meaning,
			})
			dismissMeaning()
			window.getSelection()?.removeAllRanges()
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Could not save the note.'
			setMeaningCard((card) => (card ? { ...card, error: message } : card))
		} finally {
			setSavingAnnotation(false)
		}
	}, [meaningCard, onAnnotationCreate, dismissMeaning])
```

h) Page change. In the existing `useEffect` with the comment
`// Page navigation invalidates the viewport-anchored selection UI.` (deps `[currentPage]`), add
`dismissMeaning()` as the last statement and change deps to `[currentPage, dismissMeaning]`.

i) Toolbar button. In the `annotation-toolbar` JSX, directly after the `Note` button (the one with
`title="Add note"`) and before the `{annotationError && !annotationEditor && ...}` line, add:

```tsx
					{onExplainSelection && (
						<button
							type="button"
							className="annotation-tool-btn"
							title={
								selectionDraft.text.length > MAX_MEANING_TEXT
									? 'Select a shorter phrase to explain'
									: 'Explain meaning'
							}
							disabled={savingAnnotation || selectionDraft.text.length > MAX_MEANING_TEXT}
							onClick={() => void openMeaningForSelection()}
						>
							<FaBookOpen size={11} /> Means
						</button>
					)}
```

j) Card. Directly after the closing `)}` of the `{annotationEditor && ( ... )}` block (and before
`<div className="reader-float-stack">`), add:

```tsx
			{meaningCard && (
				<div
					className="note-editor-popover meaning-popover"
					style={meaningPopoverStyle}
					role="dialog"
					aria-label="Meaning"
					onMouseDown={(event) => event.stopPropagation()}
				>
					<div className="note-editor-header">Means</div>
					<div className="meaning-term" title={meaningCard.draft.text}>
						{meaningCard.draft.text}
					</div>
					{meaningCard.status === 'loading' && (
						<div className="meaning-loading">Looking it up…</div>
					)}
					{meaningCard.status === 'ready' && (
						<p className="meaning-text">{meaningCard.meaning ?? 'No explanation found.'}</p>
					)}
					{meaningCard.status === 'ready' && meaningCard.meaning && (
						<div className="meaning-source">{MEANING_SOURCE_LABELS[meaningCard.source]}</div>
					)}
					{meaningCard.error && <div className="note-editor-error">{meaningCard.error}</div>}
					<div className="note-editor-actions">
						<button
							type="button"
							className="note-btn note-btn-cancel"
							onClick={dismissMeaning}
							disabled={savingAnnotation}
						>
							Close
						</button>
						<button
							type="button"
							className="note-btn note-btn-save"
							onClick={() => void saveMeaningAsNote()}
							disabled={
								savingAnnotation ||
								meaningCard.status !== 'ready' ||
								!meaningCard.meaning ||
								!onAnnotationCreate
							}
						>
							{savingAnnotation ? 'Saving...' : 'Save as note'}
						</button>
					</div>
				</div>
			)}
```

- Done when: `pnpm typecheck` and `pnpm lint` pass; in `pnpm dev`, selecting a word shows the
  `Means` button after `Note`.

### 12. Card styles

- File: `src/renderer/globals.css` (modify) — insert directly after the `.annotation-comment-popover
  { ... }` rule:

```css
.meaning-popover {
	width: 300px;
	max-width: calc(100vw - 24px);
}
.meaning-term {
	font-size: 12px;
	font-weight: 600;
	color: var(--text-2);
	margin-bottom: 6px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.meaning-text {
	margin: 0;
	font-size: 13.5px;
	line-height: 1.5;
	color: var(--text-1);
}
.meaning-loading {
	font-size: 13px;
	color: var(--text-3);
	animation: pulse 1.2s ease-in-out infinite;
}
.meaning-source {
	margin-top: 6px;
	font-size: 10px;
	font-weight: 700;
	letter-spacing: 0.08em;
	text-transform: uppercase;
	color: var(--text-3);
}
```

- Done when: `pnpm lint` passes.

### 13. Update AGENTS.md

- File: `AGENTS.md` (modify). Make these exact replacements:
  1. In the Commands table, add a row after the `Build / package` row:
     `| Native helper   | `pnpm build:native` — builds `native/build/readr-define` (universal, needs Xcode CLT); `dev`/`build`/`dist:mac` run it first |`
     (let `pnpm lint:fix` re-align the table).
  2. Replace
     `is `{ db, libraryDir }`.`
     with
     `is `{ db, libraryDir, define? }` (`define` is the injectable native meaning runner).`
  3. After the "**No renderer network calls.**" bullet, add a new bullet:

```markdown
- **Native meaning helper.** `POST /api/define` (`src/main/api/define.ts`) runs
  `native/readr-define/main.swift` via `execFile` (JSON on stdin/stdout, 15 s timeout). It uses
  on-device Apple Foundation Models when available, else Dictionary Services. The binary is built
  by `scripts/build-define.mjs` into `native/build/` (git-ignored) and shipped through
  `extraResources` as `Resources/bin/readr-define`; `READR_DEFINE_BIN` overrides the path (e2e uses
  a fake script). Keep it out of the asar and keep the preload bridge unchanged.
```

  4. Replace
     `- Out of scope by design: accounts/auth, AI, sync, browser extension, import from web,`
     with
     `- Out of scope by design: accounts/auth, cloud AI, sync, browser extension, import from web,`
     and at the end of that bullet (after `Treat these as non-goals, not missing features.`) append
     the sentence: ` On-device Apple Foundation Models for short selection explanations ("Means") is
     the one allowed exception; never add cloud or network AI.`
- Done when: `pnpm lint` passes (it formats Markdown).

## Tests

### `tests/main/define.test.ts` (create) — exactly this content:

```ts
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiContext } from '../../src/main/api/context'
import { explainSelection } from '../../src/main/api/define'
import {
	createDefineRunner,
	DefineTimeoutError,
	DefineUnavailableError,
	type DefineRunner,
	parseDefineOutput,
} from '../../src/main/services/define'
import { cleanup, makeTempDir } from './helpers'

function defineRequest(body: unknown): Request {
	return new Request('readr://app/api/define', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: typeof body === 'string' ? body : JSON.stringify(body),
	})
}

function ctxWith(define?: DefineRunner): ApiContext {
	return { db: null as never, libraryDir: '', define }
}

function writeScript(dir: string, name: string, body: string): string {
	const file = path.join(dir, name)
	fs.writeFileSync(file, `#!/bin/sh\n${body}\n`)
	fs.chmodSync(file, 0o755)
	return file
}

describe('POST /api/define', () => {
	it('returns the helper meaning and source', async () => {
		const runner = vi.fn<DefineRunner>(async () => ({
			meaning: 'Lasting a very short time.',
			source: 'apple-intelligence',
		}))
		const res = await explainSelection(
			defineRequest({ text: ' ephemeral ', context: 'An ephemeral   bloom.' }),
			ctxWith(runner),
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			meaning: 'Lasting a very short time.',
			source: 'apple-intelligence',
		})
		expect(runner).toHaveBeenCalledWith({ text: 'ephemeral', context: 'An ephemeral bloom.' })
	})

	it('passes a null meaning through when nothing was found', async () => {
		const runner = vi.fn<DefineRunner>(async () => ({ meaning: null, source: 'none' }))
		const res = await explainSelection(defineRequest({ text: 'xqzv' }), ctxWith(runner))
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ meaning: null, source: 'none' })
	})

	it('truncates context to 600 characters', async () => {
		const runner = vi.fn<DefineRunner>(async () => ({ meaning: 'Hi.', source: 'dictionary' }))
		await explainSelection(
			defineRequest({ text: 'word', context: 'x'.repeat(900) }),
			ctxWith(runner),
		)
		expect(runner.mock.calls[0][0].context).toHaveLength(600)
	})

	it('rejects invalid bodies without calling the helper', async () => {
		const runner = vi.fn<DefineRunner>()
		expect((await explainSelection(defineRequest('not json'), ctxWith(runner))).status).toBe(400)
		expect((await explainSelection(defineRequest({}), ctxWith(runner))).status).toBe(400)
		expect((await explainSelection(defineRequest({ text: '   ' }), ctxWith(runner))).status).toBe(
			400,
		)
		expect(
			(await explainSelection(defineRequest({ text: 'a'.repeat(301) }), ctxWith(runner))).status,
		).toBe(400)
		expect(runner).not.toHaveBeenCalled()
	})

	it('returns 503 when no helper is configured', async () => {
		const res = await explainSelection(defineRequest({ text: 'word' }), ctxWith())
		expect(res.status).toBe(503)
	})

	it('maps helper failures to 503, 504 and 502', async () => {
		const failWith = (err: Error) => ctxWith(async () => Promise.reject(err))
		const body = { text: 'word' }
		expect(
			(await explainSelection(defineRequest(body), failWith(new DefineUnavailableError()))).status,
		).toBe(503)
		expect(
			(await explainSelection(defineRequest(body), failWith(new DefineTimeoutError()))).status,
		).toBe(504)
		const res = await explainSelection(defineRequest(body), failWith(new Error('boom')))
		expect(res.status).toBe(502)
		expect(((await res.json()) as { error: string }).error).toBe('boom')
	})
})

describe('createDefineRunner', () => {
	let dir: string

	beforeEach(() => {
		dir = makeTempDir()
	})

	afterEach(() => {
		cleanup(dir)
	})

	it('sends JSON on stdin and parses the helper output', async () => {
		const inputFile = path.join(dir, 'input.json')
		const bin = writeScript(
			dir,
			'helper.sh',
			`cat > "${inputFile}"\nprintf '%s\\n' '{"meaning":"A fast animal.","source":"dictionary"}'`,
		)
		const result = await createDefineRunner(bin)({ text: 'fox', context: 'The quick brown fox' })
		expect(result).toEqual({ meaning: 'A fast animal.', source: 'dictionary' })
		expect(JSON.parse(fs.readFileSync(inputFile, 'utf8'))).toEqual({
			text: 'fox',
			context: 'The quick brown fox',
		})
	})

	it('rejects with DefineUnavailableError when the binary is missing', async () => {
		const run = createDefineRunner(path.join(dir, 'missing'))
		await expect(run({ text: 'fox', context: '' })).rejects.toBeInstanceOf(DefineUnavailableError)
	})

	it('rejects with DefineTimeoutError when the helper hangs', async () => {
		const bin = writeScript(dir, 'hang.sh', 'exec sleep 5')
		const run = createDefineRunner(bin, 200)
		await expect(run({ text: 'fox', context: '' })).rejects.toBeInstanceOf(DefineTimeoutError)
	})

	it('rejects when the helper exits non-zero', async () => {
		const bin = writeScript(dir, 'fail.sh', 'cat > /dev/null\nexit 2')
		const run = createDefineRunner(bin)
		await expect(run({ text: 'fox', context: '' })).rejects.toThrow(
			'The explanation helper failed',
		)
	})
})

describe('parseDefineOutput', () => {
	it('normalizes unknown sources and empty meanings', () => {
		expect(parseDefineOutput('{"meaning":"  Hi.  ","source":"dictionary"}\n')).toEqual({
			meaning: 'Hi.',
			source: 'dictionary',
		})
		expect(parseDefineOutput('{"meaning":"Hi.","source":"cloud"}')).toEqual({
			meaning: 'Hi.',
			source: 'none',
		})
		expect(parseDefineOutput('{"source":"none"}')).toEqual({ meaning: null, source: 'none' })
		expect(() => parseDefineOutput('not json')).toThrow('invalid output')
	})
})
```

(After writing, run `pnpm lint:fix`; Biome may reflow lines. That is fine.)

### `tests/main/router.test.ts` (modify) — add one case

Inside `describe('router static serving', ...)`, directly after the case
`'404s unknown api routes and 405s known ones with the wrong method'`, add:

```ts
	it('routes POST /api/define and reports 503 without a helper', async () => {
		const res = await handle(
			request('/api/define', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ text: 'word' }),
			}),
		)
		expect(res.status).toBe(503)
		expect((await handle(request('/api/define'))).status).toBe(405)
	})
```

### `tests/e2e/smoke.spec.ts` (modify)

1. Add a module-level `let defineBin: string` next to `let pdfPath: string`.
2. In `test.beforeAll`, after `writeFixturePdf(pdfPath)`, add:

```ts
	// Fake native helper: the real one needs Swift and Apple Intelligence, CI has neither for sure.
	defineBin = path.join(dataDir, 'fake-define.sh')
	fs.writeFileSync(
		defineBin,
		`#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' '{"meaning":"A fast reddish animal.","source":"dictionary"}'\n`,
		{ mode: 0o755 },
	)
```

3. In `launch()`, change the env to `env: { ...process.env, READR_DATA_DIR: dataDir, READR_DEFINE_BIN: defineBin },`.
4. Add a second test at the end of the file (after the existing test). The existing test ends with an
   empty library, so this one starts from the drop zone:

```ts
test('means explains a selection and saves it as a note', async () => {
	const app = await launch()
	const page = await app.firstWindow()
	const consoleErrors: string[] = []
	page.on('console', (message) => {
		if (message.type() === 'error') consoleErrors.push(message.text())
	})

	await expect(page.getByText('Drop a PDF here')).toBeVisible()
	await page.locator('input[type=file]').setInputFiles(pdfPath)
	await expect(page.locator('.pdf-textlayer span').first()).toHaveText(/quick/)

	// The card shows the helper's explanation and source; Escape dismisses it.
	await selectPdfText(page, 15)
	await page.locator('.annotation-toolbar').getByTitle('Explain meaning').click()
	const card = page.locator('.meaning-popover')
	await expect(card).toContainText('A fast reddish animal.')
	await expect(card).toContainText('Dictionary')
	await page.keyboard.press('Escape')
	await expect(card).toHaveCount(0)

	// Save the explanation as a note anchored to the same selection.
	await selectPdfText(page, 15)
	await page.locator('.annotation-toolbar').getByTitle('Explain meaning').click()
	await expect(card).toContainText('A fast reddish animal.')
	await card.getByRole('button', { name: 'Save as note' }).click()
	await expect(card).toHaveCount(0)
	await expect(page.locator('.pdf-annotation-marker')).toHaveCount(1)

	await page.getByRole('button', { name: 'Toggle annotations' }).click()
	await expect(page.getByText('A fast reddish animal.')).toBeVisible()

	const externalResources = await page.evaluate(() =>
		performance
			.getEntriesByType('resource')
			.map((entry) => entry.name)
			.filter((name) => !name.startsWith('readr://app/')),
	)
	expect(externalResources).toEqual([])
	expect(consoleErrors).toEqual([])

	await app.close()
})
```

Keep every existing assertion in the first test unchanged (including the external-request and
console-error checks).

## Verification commands

Run in this order from the repo root:

1. `node scripts/build-define.mjs --force`
2. `lipo -info native/build/readr-define` (expect `x86_64 arm64`)
3. `printf '{"text":"ephemeral","context":"The ephemeral beauty of cherry blossoms."}' | native/build/readr-define`
   (expect a JSON line with `"source":"apple-intelligence"` on this machine)
4. `printf '{"text":"ephemeral"}' | READR_DEFINE_DISABLE_MODEL=1 native/build/readr-define`
   (expect `"source":"dictionary"`)
5. `pnpm lint:fix` then `pnpm lint`
6. `pnpm typecheck`
7. `pnpm test`
8. `pnpm test:e2e`
9. `pnpm build`

Manual macOS check to report (no automated coverage of the real helper): `pnpm dev`, open a PDF,
select a word, click `Means`, confirm the explanation and "Apple Intelligence" label, click
`Save as note`, confirm a note marker appears. Optionally `pnpm dist:mac` and confirm
`dist/mac-arm64/readr.app/Contents/Resources/bin/readr-define` exists.

## Acceptance criteria

1. `native/readr-define/main.swift` exists, uses `#if canImport(FoundationModels)` and
   `if #available(macOS 26.0, *)`, checks `SystemLanguageModel.default.availability`, and falls back
   to `DCSCopyTextDefinition`.
2. `scripts/build-define.mjs` builds a universal arm64 + x86_64 binary at
   `native/build/readr-define`, has no `console` calls, and `native/build/` is in `.gitignore`.
3. `package.json` has `build:native`; `dev`, `build`, and `dist:mac` run
   `node scripts/build-define.mjs` first; `test:e2e` is unchanged.
4. `electron-builder.yml` has `extraResources` mapping `native/build/readr-define` to
   `bin/readr-define`; `asarUnpack` and the better-sqlite3 prebuild exclusion are unchanged.
5. `src/shared/types.ts` exports `DefineSource` and `DefineResponse`.
6. `src/main/services/define.ts` exports `createDefineRunner`, `parseDefineOutput`,
   `DefineUnavailableError`, `DefineTimeoutError`, `DEFINE_TIMEOUT_MS = 15_000`, and does not import
   `electron`.
7. `ApiContext` has optional `define?: DefineRunner`; `src/main/index.ts` passes
   `createDefineRunner(resolveDefineBinary())`; `resolveDefineBinary` honors `READR_DEFINE_BIN`,
   uses `process.resourcesPath/bin/readr-define` when packaged, else
   `<appPath>/native/build/readr-define`.
8. `POST /api/define` is registered in `API_ROUTES` and handled by `explainSelection`: 400 for
   invalid/empty/over-300-char text, context truncated to 600 chars, 503 when no runner or binary
   missing, 504 on timeout, 502 on other helper failures, 200 `{ meaning, source }` otherwise.
9. CSP in `router.ts` and `src/preload/index.ts` are unchanged; no new renderer request goes
   anywhere except `/api/define` on the app origin.
10. The selection toolbar shows a `Means` button (title `Explain meaning`, `FaBookOpen` icon, class
    `annotation-tool-btn`) after `Note`, disabled for selections over 300 chars.
11. Clicking `Means` shows a `.meaning-popover` card with "Looking it up…", then the explanation (or
    "No explanation found." when `meaning` is null, or the API error message), plus a source label
    "Apple Intelligence" / "Dictionary".
12. `Save as note` calls the existing `onAnnotationCreate` with `type: 'comment'`, the selection's
    `pageNumber`/`startWord`/`endWord`/`text`, and `comment` = the explanation, then closes the card.
    No schema or annotations API change.
13. The card closes on Escape, on mousedown outside it, on a new selection, and on page change; a
    late response after closing does not reopen it.
14. `tests/main/define.test.ts` exists with the cases listed above and passes; the new router case
    passes; `pnpm test` passes.
15. `tests/e2e/smoke.spec.ts` has the new `means explains a selection and saves it as a note` test
    using `READR_DEFINE_BIN`, keeps the existing no-external-requests and no-console-errors
    assertions, and `pnpm test:e2e` passes.
16. `AGENTS.md` documents the helper build, `READR_DEFINE_BIN`, the `define?` ctx field, and states
    that only on-device Apple Foundation Models for selection explanations is allowed while cloud AI
    stays out of scope.
17. `pnpm lint`, `pnpm typecheck`, and `pnpm build` pass.
