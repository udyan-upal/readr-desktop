import { Readability } from '@mozilla/readability'
import { JSDOM } from 'jsdom'

export const ARTICLE_FETCH_TIMEOUT_MS = 20_000
export const MAX_ARTICLE_HTML_BYTES = 5 * 1024 * 1024
const MAX_URL_LENGTH = 2048

export class ArticleImportError extends Error {
	readonly status: number

	constructor(message: string, status = 422) {
		super(message)
		this.name = 'ArticleImportError'
		this.status = status
	}
}

export interface ExtractedArticle {
	title: string
	byline: string | null
	siteName: string | null
	excerpt: string | null
	content: string
	textContent: string
}

export interface FetchedArticleHtml {
	html: string
	finalUrl: string
}

/** Accepts bare domains by assuming https, and allows only http(s) URLs. */
export function normalizeArticleUrl(input: string): string {
	const trimmed = input.trim()
	if (!trimmed) throw new ArticleImportError('Paste a link to import', 400)
	if (trimmed.length > MAX_URL_LENGTH) throw new ArticleImportError('That link is too long', 400)

	const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
	let url: URL
	try {
		url = new URL(candidate)
	} catch {
		throw new ArticleImportError('That does not look like a valid link', 400)
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new ArticleImportError('Only http and https links are supported', 400)
	}
	if (!url.hostname) throw new ArticleImportError('That does not look like a valid link', 400)
	url.hash = ''
	return url.toString()
}

function detectCharset(contentType: string, bytes: Uint8Array): string {
	const fromHeader = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1]
	if (fromHeader) return fromHeader.trim()
	const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
	const fromMeta = /<meta[^>]+charset\s*=\s*["']?([a-zA-Z0-9._-]+)/i.exec(head)?.[1]
	return fromMeta ?? 'utf-8'
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
	const contentLength = Number(response.headers.get('content-length'))
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		throw new ArticleImportError('That page is too large to import')
	}
	if (!response.body) {
		const buffer = new Uint8Array(await response.arrayBuffer())
		if (buffer.byteLength > maxBytes)
			throw new ArticleImportError('That page is too large to import')
		return buffer
	}

	const reader = response.body.getReader()
	const chunks: Uint8Array[] = []
	let total = 0
	while (true) {
		const { done, value } = await reader.read()
		if (done) break
		if (!value) continue
		total += value.byteLength
		if (total > maxBytes) {
			await reader.cancel()
			throw new ArticleImportError('That page is too large to import')
		}
		chunks.push(value)
	}

	const result = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		result.set(chunk, offset)
		offset += chunk.byteLength
	}
	return result
}

/** Downloads an HTML page with a timeout and size cap. Network runs in main only. */
export async function fetchArticleHtml(
	url: string,
	fetchImpl: typeof fetch = fetch,
	timeoutMs = ARTICLE_FETCH_TIMEOUT_MS,
): Promise<FetchedArticleHtml> {
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), timeoutMs)
	try {
		let response: Response
		try {
			response = await fetchImpl(url, {
				redirect: 'follow',
				signal: controller.signal,
				headers: {
					accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
					'accept-language': 'en-US,en;q=0.8',
					'user-agent':
						'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 Readr/1.0',
				},
			})
		} catch {
			if (controller.signal.aborted) {
				throw new ArticleImportError('The site took too long to respond')
			}
			throw new ArticleImportError('Could not reach that link. Check the address and try again.')
		}

		if (!response.ok) {
			throw new ArticleImportError(
				response.status === 404
					? 'That page could not be found (404)'
					: `The site returned an error (${response.status})`,
			)
		}

		const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
		if (
			contentType &&
			!contentType.includes('text/html') &&
			!contentType.includes('application/xhtml+xml')
		) {
			throw new ArticleImportError('That link is not an HTML page')
		}

		let bytes: Uint8Array
		try {
			bytes = await readLimited(response, MAX_ARTICLE_HTML_BYTES)
		} catch (err) {
			if (err instanceof ArticleImportError) throw err
			if (controller.signal.aborted) {
				throw new ArticleImportError('The site took too long to respond')
			}
			throw new ArticleImportError('Could not read that page')
		}

		const charset = detectCharset(contentType, bytes)
		let html: string
		try {
			html = new TextDecoder(charset).decode(bytes)
		} catch {
			html = new TextDecoder('utf-8').decode(bytes)
		}
		return { html, finalUrl: response.url || url }
	} finally {
		clearTimeout(timer)
	}
}

function cleanText(value: string | null | undefined): string | null {
	if (!value) return null
	const text = value.replace(/\s+/g, ' ').trim()
	return text || null
}

const FORBIDDEN_TAGS = [
	'script',
	'style',
	'iframe',
	'frame',
	'frameset',
	'object',
	'embed',
	'applet',
	'form',
	'input',
	'button',
	'textarea',
	'select',
	'option',
	'link',
	'meta',
	'base',
	'noscript',
	'template',
	'dialog',
	'canvas',
	'video',
	'audio',
	'source',
].join(',')

function sanitizeArticleContent(html: string, title: string): HTMLElement {
	const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`)
	const body = dom.window.document.body

	for (const element of Array.from(body.querySelectorAll(FORBIDDEN_TAGS))) element.remove()

	for (const element of Array.from(body.querySelectorAll('*'))) {
		for (const attr of Array.from(element.attributes)) {
			const name = attr.name.toLowerCase()
			if (
				name.startsWith('on') ||
				name === 'style' ||
				name === 'srcdoc' ||
				name === 'contenteditable' ||
				name === 'class' ||
				name === 'id'
			) {
				element.removeAttribute(attr.name)
			}
		}

		const tag = element.tagName.toLowerCase()
		if (tag === 'a') {
			const href = element.getAttribute('href')
			if (!href || /^\s*(javascript|data|vbscript):/i.test(href)) {
				element.removeAttribute('href')
			}
		}
		if (tag === 'img') {
			const lazySrc =
				element.getAttribute('data-src') ||
				element.getAttribute('data-original') ||
				element.getAttribute('data-lazy-src') ||
				element.getAttribute('data-url')
			const src = element.getAttribute('src')?.trim() ?? ''
			if ((!src || /^data:image\/(gif|svg\+xml)/i.test(src)) && lazySrc) {
				element.setAttribute('src', lazySrc)
			}
			if (!element.getAttribute('srcset')) {
				const lazySrcset = element.getAttribute('data-srcset')
				if (lazySrcset) element.setAttribute('srcset', lazySrcset)
			}
			element.setAttribute('loading', 'eager')
			element.setAttribute('decoding', 'sync')
		}
	}

	const firstHeading = body.querySelector('h1')
	if (firstHeading && cleanText(firstHeading.textContent) === cleanText(title)) {
		firstHeading.remove()
	}
	return body
}

/** Extracts the main article from raw HTML using Mozilla Readability. */
export function extractReadableArticle(html: string, url: string): ExtractedArticle {
	let dom: JSDOM
	try {
		dom = new JSDOM(html, { url })
	} catch {
		throw new ArticleImportError('Could not read that page')
	}
	const document = dom.window.document
	const fallbackTitle = cleanText(document.title) ?? new URL(url).hostname

	let article: ReturnType<Readability['parse']>
	try {
		const reader = new Readability(document, { charThreshold: 120, keepClasses: false })
		article = reader.parse()
	} catch {
		throw new ArticleImportError('Could not read that page')
	}
	if (!article?.content || !cleanText(article.textContent)) {
		throw new ArticleImportError('Could not find an article on that page')
	}

	const title = cleanText(article.title) ?? fallbackTitle
	const sanitized = sanitizeArticleContent(article.content, title)
	const textContent = cleanText(sanitized.textContent)
	if (!textContent) throw new ArticleImportError('Could not find an article on that page')

	return {
		title,
		byline: cleanText(article.byline),
		siteName: cleanText(article.siteName),
		excerpt: cleanText(article.excerpt),
		content: sanitized.innerHTML,
		textContent,
	}
}

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (char) => {
		switch (char) {
			case '&':
				return '&amp;'
			case '<':
				return '&lt;'
			case '>':
				return '&gt;'
			case '"':
				return '&quot;'
			default:
				return '&#39;'
		}
	})
}

function siteFromUrl(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, '')
	} catch {
		return ''
	}
}

const PRINT_CSS = `
@page { size: A4; margin: 18mm 17mm 20mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #ffffff; }
body {
	color: #201e1d;
	font-family: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
	font-size: 11.4pt;
	line-height: 1.56;
	-webkit-font-smoothing: antialiased;
}
.article-head {
	margin-bottom: 8mm;
	padding-bottom: 5mm;
	border-bottom: 1px solid #ddd2c2;
}
.kicker {
	margin: 0 0 3.5mm;
	font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif;
	font-size: 7.8pt;
	font-weight: 700;
	letter-spacing: 0.14em;
	text-transform: uppercase;
	color: #a85f30;
}
h1.title {
	margin: 0 0 3mm;
	font-family: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
	font-size: 25pt;
	font-weight: 700;
	line-height: 1.12;
	letter-spacing: -0.012em;
	color: #171513;
	text-wrap: balance;
}
.dek {
	margin: 0 0 3.5mm;
	font-size: 12pt;
	font-style: italic;
	line-height: 1.45;
	color: #5f564b;
	text-wrap: pretty;
}
.byline {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
	margin: 0;
	font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif;
	font-size: 8.6pt;
	color: #6d6255;
}
.byline .dot { color: #b9aa98; }
.article-body > :first-child { margin-top: 0; }
.article-body p { margin: 0 0 4.2mm; orphans: 3; widows: 3; text-wrap: pretty; }
.article-body h2,
.article-body h3,
.article-body h4 {
	font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif;
	color: #171513;
	break-after: avoid;
	page-break-after: avoid;
}
.article-body h2 { margin: 8mm 0 3mm; font-size: 14pt; line-height: 1.25; letter-spacing: -0.01em; }
.article-body h3 { margin: 6mm 0 2.5mm; font-size: 11.8pt; line-height: 1.3; }
.article-body h4 { margin: 5mm 0 2mm; font-size: 10.5pt; line-height: 1.35; }
.article-body a { color: #8c491a; text-decoration: underline; text-decoration-color: rgba(140, 73, 26, 0.35); }
.article-body img { display: block; max-width: 100%; height: auto; margin: 5mm auto; border-radius: 3px; break-inside: avoid; page-break-inside: avoid; }
.article-body figure { margin: 6mm 0; break-inside: avoid; page-break-inside: avoid; }
.article-body figcaption { margin-top: 2mm; font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 8.4pt; line-height: 1.4; color: #6d6255; text-align: center; }
.article-body blockquote {
	margin: 5mm 0;
	padding: 0 0 0 5mm;
	border-left: 2px solid #c67139;
	color: #4e463d;
	font-style: italic;
	break-inside: avoid;
	page-break-inside: avoid;
}
.article-body blockquote p:last-child { margin-bottom: 0; }
.article-body ul,
.article-body ol { margin: 0 0 4.2mm; padding-left: 6mm; }
.article-body li { margin-bottom: 1.5mm; }
.article-body pre {
	margin: 5mm 0;
	padding: 4mm;
	border-radius: 3px;
	background: #f7f2ea;
	font-family: "SF Mono", Menlo, Consolas, monospace;
	font-size: 8.2pt;
	line-height: 1.45;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
	break-inside: avoid;
	page-break-inside: avoid;
}
.article-body code {
	padding: 0.4mm 1mm;
	border-radius: 2px;
	background: #f7f2ea;
	font-family: "SF Mono", Menlo, Consolas, monospace;
	font-size: 9pt;
}
.article-body pre code { padding: 0; background: transparent; font-size: inherit; }
.article-body table { width: 100%; margin: 5mm 0; border-collapse: collapse; font-size: 9.2pt; break-inside: avoid; page-break-inside: avoid; }
.article-body th,
.article-body td { padding: 2mm; border: 1px solid #ded4c5; text-align: left; vertical-align: top; }
.article-body hr { margin: 6mm 0; border: 0; border-top: 1px solid #ded4c5; }
`

/** Builds a clean, print-ready HTML document for the extracted article. */
export function buildArticleDocument(article: ExtractedArticle, url: string): string {
	const site = article.siteName ?? siteFromUrl(url)
	const byline = [
		article.byline ? `<span>${escapeHtml(article.byline)}</span>` : '',
		article.byline && site ? '<span class="dot">·</span>' : '',
		site ? `<span>${escapeHtml(site)}</span>` : '',
	]
		.filter(Boolean)
		.join('')

	const csp =
		"default-src 'none'; img-src http: https: data: blob:; style-src 'unsafe-inline'; base-uri *"
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<base href="${escapeHtml(url)}">
<title>${escapeHtml(article.title)}</title>
<style>${PRINT_CSS}</style>
</head>
<body>
<main class="article">
<header class="article-head">
${site ? `<p class="kicker">${escapeHtml(site)}</p>` : ''}
<h1 class="title">${escapeHtml(article.title)}</h1>
${article.excerpt ? `<p class="dek">${escapeHtml(article.excerpt)}</p>` : ''}
${byline ? `<p class="byline">${byline}</p>` : ''}
</header>
<article class="article-body">
${article.content}
</article>
</main>
</body>
</html>`
}
