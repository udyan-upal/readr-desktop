import type { PdfBookmarkRow } from '@shared/types'
import { isValidPdfPath } from '../services/library'
import { type ApiHandler, jsonError, toInt } from './context'

interface CreateBody {
	path?: unknown
	pageNumber?: unknown
}

function findBookmark(ctx: Parameters<ApiHandler>[1], id: string): PdfBookmarkRow | undefined {
	return ctx.db.prepare('SELECT * FROM pdf_bookmarks WHERE id = ?').get(id) as
		| PdfBookmarkRow
		| undefined
}

export const listBookmarks: ApiHandler = async (req, ctx) => {
	const pdfPath = new URL(req.url).searchParams.get('path')
	if (!isValidPdfPath(pdfPath)) return Response.json({ bookmarks: [] })

	const bookmarks = ctx.db
		.prepare('SELECT * FROM pdf_bookmarks WHERE pdf_path = ? ORDER BY page_number, created_at')
		.all(pdfPath) as PdfBookmarkRow[]
	return Response.json({ bookmarks })
}

export const createBookmark: ApiHandler = async (req, ctx) => {
	let body: CreateBody
	try {
		body = (await req.json()) as CreateBody
	} catch {
		return jsonError('Invalid JSON body')
	}

	const pdfPath = body.path
	const pageNumber = toInt(body.pageNumber)
	if (!isValidPdfPath(pdfPath)) return jsonError('Invalid PDF path')
	if (pageNumber == null || pageNumber < 1) return jsonError('Invalid page number')

	if (!ctx.db.prepare('SELECT 1 FROM pdfs WHERE path = ?').get(pdfPath)) {
		return jsonError('PDF not found', 404)
	}

	// One bookmark per page; asking twice returns the existing row.
	const existing = ctx.db
		.prepare('SELECT * FROM pdf_bookmarks WHERE pdf_path = ? AND page_number = ?')
		.get(pdfPath, pageNumber) as PdfBookmarkRow | undefined
	if (existing) return Response.json({ bookmark: existing })

	const id = crypto.randomUUID()
	ctx.db
		.prepare('INSERT INTO pdf_bookmarks (id, pdf_path, page_number) VALUES (?, ?, ?)')
		.run(id, pdfPath, pageNumber)

	return Response.json({ bookmark: findBookmark(ctx, id) ?? null })
}

export const deleteBookmark: ApiHandler = async (req, ctx) => {
	const id = new URL(req.url).searchParams.get('id')
	if (!id) return jsonError('Missing id')

	ctx.db.prepare('DELETE FROM pdf_bookmarks WHERE id = ?').run(id)
	return Response.json({ ok: true })
}
