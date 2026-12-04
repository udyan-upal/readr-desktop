import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiContext } from '../../src/main/api/context'
import { explainSelection } from '../../src/main/api/define'
import {
	createDefineRunner,
	type DefineRunner,
	DefineTimeoutError,
	DefineUnavailableError,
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
		await expect(run({ text: 'fox', context: '' })).rejects.toThrow('The explanation helper failed')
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
