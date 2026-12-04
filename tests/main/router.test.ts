import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRouter, safeResolve } from '../../src/main/router'
import { type Db, openDatabase } from '../../src/main/services/db'
import { writePdf } from '../../src/main/services/library'
import { cleanup, makeTempDir, PDF_BYTES } from './helpers'

let dir: string
let db: Db
let rendererDir: string
let libraryDir: string
let handle: (req: Request) => Promise<Response>

function request(pathname: string, init?: RequestInit): Request {
	return new Request(`readr://app${pathname}`, init)
}

beforeEach(async () => {
	dir = makeTempDir()
	rendererDir = path.join(dir, 'renderer')
	libraryDir = path.join(dir, 'library')
	db = openDatabase(dir)

	fs.mkdirSync(path.join(rendererDir, 'assets'), { recursive: true })
	fs.mkdirSync(path.join(rendererDir, 'brand'), { recursive: true })
	fs.writeFileSync(
		path.join(rendererDir, 'index.html'),
		'<!doctype html><html><body><div id="root"></div></body></html>',
	)
	fs.writeFileSync(path.join(rendererDir, 'assets/app.js'), 'console.log("app")')
	fs.writeFileSync(path.join(rendererDir, 'brand/logo.svg'), '<svg></svg>')

	handle = createRouter({ ctx: { db, libraryDir }, rendererDir })
})

afterEach(() => {
	db.close()
	cleanup(dir)
})

describe('router static serving', () => {
	it('serves index.html at / with a CSP header', async () => {
		const res = await handle(request('/'))
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toContain('text/html')
		const csp = res.headers.get('content-security-policy') ?? ''
		expect(csp).toContain("default-src 'self'")
		expect(csp).toContain("worker-src 'self' blob:")
		expect(await res.text()).toContain('id="root"')
	})

	it('serves assets with the right content type', async () => {
		const js = await handle(request('/assets/app.js'))
		expect(js.status).toBe(200)
		expect(js.headers.get('content-type')).toContain('text/javascript')

		const svg = await handle(request('/brand/logo.svg'))
		expect(svg.headers.get('content-type')).toContain('image/svg+xml')
	})

	it('falls back to index.html for client routes', async () => {
		const res = await handle(request('/read/1700000000000-book.pdf'))
		expect(res.status).toBe(200)
		expect(await res.text()).toContain('id="root"')
	})

	it('404s for missing build assets', async () => {
		expect((await handle(request('/assets/missing.js'))).status).toBe(404)
		expect((await handle(request('/missing.png'))).status).toBe(404)
	})

	it('rejects path traversal', async () => {
		for (const target of [
			'/..%2F..%2Fetc%2Fpasswd',
			'/assets/..%2F..%2F..%2Fetc%2Fpasswd',
			'/%00index.html',
		]) {
			const res = await handle(request(target))
			expect(res.status).toBe(404)
			const body = await res.text()
			expect(body).not.toContain('root:')
			expect(body).not.toContain('id="root"')
		}
	})

	it('resolves only paths inside the renderer directory', () => {
		expect(safeResolve(rendererDir, '/%2e%2e/%2e%2e/etc/passwd')).toBeNull()
		expect(safeResolve(rendererDir, '/..%2F..%2Fetc%2Fpasswd')).toBeNull()
		expect(safeResolve(rendererDir, '/assets/app.js')).toBe(path.join(rendererDir, 'assets/app.js'))
	})

	it('rejects non-GET static methods', async () => {
		expect((await handle(request('/assets/app.js', { method: 'POST' }))).status).toBe(405)
	})
})

describe('router api dispatch', () => {
	it('serves /api/health', async () => {
		const res = await handle(request('/api/health'))
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ ok: true })
	})

	it('404s unknown api routes and 405s known ones with the wrong method', async () => {
		expect((await handle(request('/api/nope'))).status).toBe(404)
		expect((await handle(request('/api/health', { method: 'POST' }))).status).toBe(405)
	})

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

	it('streams a stored pdf body through the protocol handler', async () => {
		const stored = await writePdf(libraryDir, PDF_BYTES, 'stream-test.pdf')
		db.prepare('INSERT INTO pdfs (path, name, size, created_at) VALUES (?, ?, ?, ?)').run(
			stored.path,
			stored.name,
			stored.size,
			new Date().toISOString(),
		)

		const res = await handle(request(`/api/pdf?path=${encodeURIComponent(stored.path)}`))
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('application/pdf')
		expect(res.headers.get('content-length')).toBe(String(PDF_BYTES.byteLength))

		const bytes = new Uint8Array(await res.arrayBuffer())
		expect(Array.from(bytes)).toEqual(Array.from(PDF_BYTES))
	})

	it('404s pdf requests for keys outside the library', async () => {
		expect((await handle(request('/api/pdf?path=..%2Fsecret.pdf'))).status).toBe(404)
		expect((await handle(request('/api/pdf'))).status).toBe(404)
	})
})
