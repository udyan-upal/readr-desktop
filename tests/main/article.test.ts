import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApiContext } from '../../src/main/api/context'
import { importUrl } from '../../src/main/api/import-url'
import { listPdfs } from '../../src/main/api/list-pdfs'
import {
	ArticleImportError,
	buildArticleDocument,
	extractReadableArticle,
	fetchArticleHtml,
	normalizeArticleUrl,
} from '../../src/main/services/article-parse'
import { type Db, openDatabase } from '../../src/main/services/db'
import { cleanup, makeTempDir, PDF_BYTES } from './helpers'

const ARTICLE_HTML = `<!doctype html>
<html>
<head>
	<title>The Quiet Web</title>
	<meta name="author" content="Ada Reader">
</head>
<body>
	<nav>NAVIGATION JUNK</nav>
	<article>
		<h1>The Quiet Web</h1>
		<p>Reading on the web used to feel calm, before every page began shouting for attention with pop-ups and sidebars full of unrelated links.</p>
		<p>A reader that extracts the main story gives that calm back. It keeps the words you came for and leaves the machinery of the page behind.</p>
		<p>When the article is clear, listening becomes easier too. The voice follows the same sentences your eyes would, with nothing to skip and nothing in the way.</p>
		<p>That is the promise of a quiet reading tool: the page becomes a document, and the document becomes a place to think.</p>
		<script>window.evil = "SCRIPT JUNK"</script>
	</article>
	<footer>FOOTER JUNK</footer>
</body>
</html>`

function req(pathname: string, init?: RequestInit): Request {
	return new Request(`readr://app${pathname}`, init)
}

describe('article parsing', () => {
	it('normalizes http and https links', () => {
		expect(normalizeArticleUrl('example.com/story#part')).toBe('https://example.com/story')
		expect(normalizeArticleUrl(' http://example.com/a?b=1 ')).toBe('http://example.com/a?b=1')
		expect(() => normalizeArticleUrl('')).toThrow(ArticleImportError)
		expect(() => normalizeArticleUrl('ftp://example.com/file')).toThrow(/http and https/i)
	})

	it('extracts the main article and strips page clutter', () => {
		const article = extractReadableArticle(ARTICLE_HTML, 'https://example.com/story')
		expect(article.title).toBe('The Quiet Web')
		expect(article.content).toContain('Reading on the web used to feel calm')
		expect(article.content).not.toContain('NAVIGATION JUNK')
		expect(article.content).not.toContain('FOOTER JUNK')
		expect(article.content).not.toContain('SCRIPT JUNK')
		expect(article.content).not.toContain('<script')
		expect(article.textContent).toContain('a quiet reading tool')
	})

	it('builds a print-ready document with a CSP and base URL', () => {
		const article = extractReadableArticle(ARTICLE_HTML, 'https://example.com/story')
		const doc = buildArticleDocument(article, 'https://example.com/story')
		expect(doc).toContain('<title>The Quiet Web</title>')
		expect(doc).toContain('<base href="https://example.com/story">')
		expect(doc).toContain('Content-Security-Policy')
		expect(doc).toContain('@page { size: A4;')
		expect(doc).toContain('Reading on the web used to feel calm')
		expect(doc).not.toContain('<script')
	})
})

describe('fetching article html', () => {
	let server: http.Server
	let url: string

	beforeEach(async () => {
		server = http.createServer((request, response) => {
			if (request.url === '/story') {
				response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
				response.end(ARTICLE_HTML)
				return
			}
			if (request.url === '/image') {
				response.writeHead(200, { 'content-type': 'image/png' })
				response.end('not html')
				return
			}
			response.writeHead(404, { 'content-type': 'text/html' })
			response.end('missing')
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		const address = server.address()
		if (!address || typeof address === 'string') throw new Error('No server address')
		url = `http://127.0.0.1:${address.port}`
	})

	afterEach(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()))
	})

	it('downloads html and reports a friendly error for non-html responses', async () => {
		const fetched = await fetchArticleHtml(`${url}/story`)
		expect(fetched.html).toContain('The Quiet Web')
		expect(fetched.finalUrl).toBe(`${url}/story`)

		await expect(fetchArticleHtml(`${url}/image`)).rejects.toThrow(/not an HTML page/i)
		await expect(fetchArticleHtml(`${url}/missing`)).rejects.toThrow(/404/)
	})
})

describe('import-url API', () => {
	let dir: string
	let db: Db
	let ctx: ApiContext

	beforeEach(() => {
		dir = makeTempDir()
		db = openDatabase(dir)
		ctx = {
			db,
			libraryDir: path.join(dir, 'library'),
			article: async () => ({
				title: 'A Quiet Article',
				url: 'https://example.com/story',
				bytes: PDF_BYTES,
			}),
		}
	})

	afterEach(() => {
		db.close()
		cleanup(dir)
	})

	it('stores the generated PDF and returns it in the library', async () => {
		const res = await importUrl(
			req('/api/import-url', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ url: 'https://example.com/story' }),
			}),
			ctx,
		)
		expect(res.status).toBe(200)
		const result = (await res.json()) as { path: string; name: string; url: string }
		expect(result.path).toMatch(/^\d+-A_Quiet_Article\.pdf$/)
		expect(result.name).toBe('A Quiet Article')

		const stored = await fs.readFile(path.join(ctx.libraryDir, result.path))
		expect(stored).toEqual(Buffer.from(PDF_BYTES))

		const listRes = await listPdfs(req('/api/list-pdfs'), ctx)
		const { files } = (await listRes.json()) as {
			files: Array<{ path: string; name: string; kind: string; sourceUrl: string | null }>
		}
		expect(files).toEqual([
			expect.objectContaining({
				path: result.path,
				name: 'A Quiet Article',
				kind: 'link',
				sourceUrl: 'https://example.com/story',
			}),
		])
	})

	it('validates requests and maps article errors', async () => {
		const empty = await importUrl(
			req('/api/import-url', { method: 'POST', body: JSON.stringify({}) }),
			ctx,
		)
		expect(empty.status).toBe(400)

		const invalid = await importUrl(req('/api/import-url', { method: 'POST', body: 'nope' }), ctx)
		expect(invalid.status).toBe(400)

		const unavailable = await importUrl(
			req('/api/import-url', {
				method: 'POST',
				body: JSON.stringify({ url: 'https://example.com/story' }),
			}),
			{ db, libraryDir: ctx.libraryDir },
		)
		expect(unavailable.status).toBe(503)

		const failing: ApiContext = {
			...ctx,
			article: async () => {
				throw new ArticleImportError('Could not find an article on that page', 422)
			},
		}
		const failed = await importUrl(
			req('/api/import-url', {
				method: 'POST',
				body: JSON.stringify({ url: 'https://example.com/story' }),
			}),
			failing,
		)
		expect(failed.status).toBe(422)
		expect(await failed.json()).toEqual({ error: 'Could not find an article on that page' })
	})
})
