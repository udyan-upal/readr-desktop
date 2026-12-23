import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

const ARTICLE_HTML = `<!doctype html>
<html>
<head>
	<title>A Quiet Article</title>
	<meta name="author" content="Ada Reader">
</head>
<body>
	<nav>MENU JUNK</nav>
	<article>
		<h1>A Quiet Article</h1>
		<p>Reading on the web can feel calm when a reader keeps only the story and leaves the sidebar and the pop-ups behind.</p>
		<p>This article exists to prove that a link can become a document inside the app, ready to be read aloud with the same controls as any PDF.</p>
		<p>The words should come through in order, with the title at the top and the body clearly available in the text layer of the viewer.</p>
		<p>A quiet reading tool turns the page into a document, and the document becomes a place to think without distractions.</p>
	</article>
	<footer>FOOTER JUNK</footer>
</body>
</html>`

let dataDir: string
let server: http.Server
let baseUrl: string

test.beforeAll(async () => {
	dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readr-link-e2e-'))
	server = http.createServer((request, response) => {
		if (request.url === '/story') {
			// Simulate a Cloudflare-style site: reject the plain HTTP client, serve the
			// browser fallback (like Medium does for the app's normal fetch).
			const ua = request.headers['user-agent'] ?? ''
			if (ua.includes('Readr/1.0')) {
				response.writeHead(403, { 'content-type': 'text/html' })
				response.end('blocked')
				return
			}
			response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
			response.end(ARTICLE_HTML)
			return
		}
		response.writeHead(404, { 'content-type': 'text/plain' })
		response.end('not found')
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const address = server.address()
	if (!address || typeof address === 'string') throw new Error('No server address')
	baseUrl = `http://127.0.0.1:${address.port}`
})

test.afterAll(async () => {
	await new Promise<void>((resolve) => server.close(() => resolve()))
	fs.rmSync(dataDir, { recursive: true, force: true })
})

test('imports a link and opens the parsed article like a PDF', async () => {
	const app = await electron.launch({
		args: ['.', `--user-data-dir=${path.join(dataDir, 'user-data')}`],
		env: { ...process.env, READR_DATA_DIR: dataDir },
	})
	const page = await app.firstWindow()
	const consoleErrors: string[] = []
	page.on('console', (message) => {
		if (message.type() === 'error') consoleErrors.push(message.text())
	})

	await expect(page.getByText('Drop a PDF here')).toBeVisible()
	await page.getByLabel('Article link').fill(`${baseUrl}/story`)
	await page.getByRole('button', { name: 'Read link' }).click()

	await expect(page.locator('.pdf-textlayer')).toContainText('A Quiet Article')
	await expect(page.locator('.pdf-textlayer')).toContainText('quiet reading tool')
	await expect(page.locator('.pdf-textlayer')).not.toContainText('MENU JUNK')
	await expect(page.locator('.pdf-textlayer')).not.toContainText('FOOTER JUNK')
	await expect(page.locator('.doc-title')).toHaveText('A Quiet Article')

	const externalResources = await page.evaluate(() =>
		performance
			.getEntriesByType('resource')
			.map((entry) => entry.name)
			.filter((name) => !name.startsWith('readr://app/')),
	)
	expect(externalResources).toEqual([])
	expect(consoleErrors).toEqual([])

	await page.getByTitle('Back to library').click()
	await expect(page.getByText('A Quiet Article')).toBeVisible()
	await expect(page.locator('.library-type-badge')).toHaveText('Link')

	await app.close()
})
