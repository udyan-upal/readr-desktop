import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BrowserWindow } from 'electron'
import {
	ARTICLE_FETCH_TIMEOUT_MS,
	ArticleImportError,
	buildArticleDocument,
	extractReadableArticle,
	fetchArticleHtml,
	normalizeArticleUrl,
} from './article-parse'

export interface ImportedArticle {
	title: string
	url: string
	bytes: Uint8Array
}

export type ArticleImporter = (url: string) => Promise<ImportedArticle>

const PDF_RENDER_TIMEOUT_MS = 30_000
const BROWSER_LOAD_TIMEOUT_MS = 25_000

/** Fetches a page, extracts its main article with Readability, and turns it into a print-quality PDF. */
export function createArticleImporter(
	fetchImpl: typeof fetch = fetch,
	timeoutMs = ARTICLE_FETCH_TIMEOUT_MS,
): ArticleImporter {
	return async (rawUrl) => {
		const url = normalizeArticleUrl(rawUrl)
		let page: { html: string; finalUrl: string }
		try {
			page = await fetchArticleHtml(url, fetchImpl, timeoutMs)
		} catch (primaryErr) {
			// Some sites (e.g. Medium/Cloudflare) reject plain HTTP clients but serve the page
			// to a real Chromium window. Retry there before giving up.
			try {
				page = await loadHtmlInBrowser(url)
			} catch (fallbackErr) {
				if (
					fallbackErr instanceof ArticleImportError &&
					!/^Could not (reach|read) that link/i.test(fallbackErr.message)
				) {
					throw fallbackErr
				}
				if (primaryErr instanceof ArticleImportError) throw primaryErr
				throw fallbackErr
			}
		}
		const article = extractReadableArticle(page.html, page.finalUrl)
		const documentHtml = buildArticleDocument(article, page.finalUrl)
		const bytes = await renderHtmlToPdf(documentHtml)
		return { title: article.title, url: page.finalUrl, bytes }
	}
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
	let timer: NodeJS.Timeout | undefined
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new ArticleImportError(message)), timeoutMs)
	})
	return Promise.race([promise, timeout]).finally(() => {
		if (timer) clearTimeout(timer)
	})
}

/** Loads a page in an isolated hidden Chromium window and returns its rendered HTML. */
async function loadHtmlInBrowser(url: string): Promise<{ html: string; finalUrl: string }> {
	const window = new BrowserWindow({
		show: false,
		width: 1200,
		height: 900,
		webPreferences: {
			javascript: true,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			partition: 'readr-article-fetch',
			backgroundThrottling: false,
		},
	})
	window.webContents.setAudioMuted(true)
	window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
	let responseCode = 0
	window.webContents.on('did-navigate', (_event, _navUrl, httpResponseCode) => {
		responseCode = httpResponseCode
	})

	try {
		try {
			await withTimeout(
				window.loadURL(url),
				BROWSER_LOAD_TIMEOUT_MS,
				'That page took too long to load',
			)
		} catch (err) {
			if (err instanceof ArticleImportError) throw err
			throw new ArticleImportError('Could not reach that link. Check the address and try again.')
		}
		if (responseCode >= 400) {
			throw new ArticleImportError(
				responseCode === 404
					? 'That page could not be found (404)'
					: `The site returned an error (${responseCode})`,
			)
		}
		const html = await withTimeout(
			window.webContents.executeJavaScript('document.documentElement.outerHTML'),
			5_000,
			'That page took too long to load',
		)
		if (typeof html !== 'string' || !html.trim()) {
			throw new ArticleImportError('Could not read that link')
		}
		return { html, finalUrl: window.webContents.getURL() || url }
	} finally {
		if (!window.isDestroyed()) window.destroy()
	}
}

async function renderHtmlToPdf(html: string): Promise<Uint8Array> {
	const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'readr-article-'))
	const htmlPath = path.join(tempDir, 'article.html')
	let window: BrowserWindow | null = null

	try {
		await fs.writeFile(htmlPath, html, 'utf8')
		window = new BrowserWindow({
			show: false,
			width: 900,
			height: 1200,
			webPreferences: {
				javascript: false,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				webSecurity: false,
				backgroundThrottling: false,
			},
		})
		window.webContents.setAudioMuted(true)
		await withTimeout(
			window.loadFile(htmlPath),
			PDF_RENDER_TIMEOUT_MS,
			'That page took too long to render',
		)
		const pdf = await window.webContents.printToPDF({
			printBackground: false,
			preferCSSPageSize: true,
		})
		return new Uint8Array(pdf)
	} catch (err) {
		if (err instanceof ArticleImportError) throw err
		throw new ArticleImportError('Could not turn that article into a document', 500)
	} finally {
		if (window && !window.isDestroyed()) window.destroy()
		await fs.rm(tempDir, { recursive: true, force: true })
	}
}
