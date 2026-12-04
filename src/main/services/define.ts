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
