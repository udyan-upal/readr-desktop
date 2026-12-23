import { ArticleImportError } from '../services/article-parse'
import { writePdf } from '../services/library'
import { type ApiHandler, jsonError } from './context'

interface ImportBody {
	url?: unknown
}

function displayTitle(title: string, url: string): string {
	const cleaned = title.replace(/\s+/g, ' ').replace(/[\\/]/g, '–').trim().slice(0, 120)
	if (cleaned) return cleaned
	try {
		return new URL(url).hostname
	} catch {
		return 'Untitled article'
	}
}

/** JSON `{ url }` → fetch + Readability + print-to-PDF → store as a library document. */
export const importUrl: ApiHandler = async (req, ctx) => {
	let body: ImportBody
	try {
		body = (await req.json()) as ImportBody
	} catch {
		return jsonError('Invalid JSON body')
	}

	const url = typeof body.url === 'string' ? body.url.trim() : ''
	if (!url) return jsonError('Paste a link to import')
	if (!ctx.article) return jsonError('Link import is not available', 503)

	try {
		const imported = await ctx.article(url)
		const title = displayTitle(imported.title, imported.url)
		const stored = await writePdf(ctx.libraryDir, imported.bytes, title)

		ctx.db
			.prepare(
				'INSERT INTO pdfs (path, name, size, created_at, kind, source_url) VALUES (?, ?, ?, ?, ?, ?)',
			)
			.run(stored.path, stored.name, stored.size, new Date().toISOString(), 'link', imported.url)

		return Response.json({
			path: stored.path,
			name: stored.name,
			title,
			url: imported.url,
		})
	} catch (err) {
		if (err instanceof ArticleImportError) return jsonError(err.message, err.status)
		return jsonError(err instanceof Error ? err.message : 'Could not import the link', 500)
	}
}
