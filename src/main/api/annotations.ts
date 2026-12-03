import type { PdfAnnotationRow } from '@shared/types'
import { isValidPdfPath } from '../services/library'
import { type ApiHandler, jsonError, toInt } from './context'

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const DEFAULT_HIGHLIGHT = '#f5c84c'
const MAX_TEXT = 10_000
const MAX_COMMENT = 5_000
const TYPES = new Set(['highlight', 'strikethrough', 'comment'])

interface CreateBody {
	path?: unknown
	pageNumber?: unknown
	startWord?: unknown
	endWord?: unknown
	type?: unknown
	color?: unknown
	text?: unknown
	comment?: unknown
}

interface UpdateBody {
	comment?: unknown
	color?: unknown
}

function findAnnotation(ctx: Parameters<ApiHandler>[1], id: string): PdfAnnotationRow | undefined {
	return ctx.db.prepare('SELECT * FROM pdf_annotations WHERE id = ?').get(id) as
		| PdfAnnotationRow
		| undefined
}

export const listAnnotations: ApiHandler = async (req, ctx) => {
	const { searchParams } = new URL(req.url)
	const pdfPath = searchParams.get('path')
	const page = searchParams.get('page')
	if (!isValidPdfPath(pdfPath)) return Response.json({ annotations: [] })

	if (!page) {
		const annotations = ctx.db
			.prepare(
				`SELECT * FROM pdf_annotations
				WHERE pdf_path = ?
				ORDER BY page_number, start_word, created_at`,
			)
			.all(pdfPath) as PdfAnnotationRow[]
		return Response.json({ annotations })
	}

	const pageNumber = toInt(page)
	if (pageNumber == null || pageNumber < 1) return Response.json({ annotations: [] })

	const annotations = ctx.db
		.prepare(
			`SELECT * FROM pdf_annotations
			WHERE pdf_path = ? AND page_number = ?
			ORDER BY start_word, created_at`,
		)
		.all(pdfPath, pageNumber) as PdfAnnotationRow[]
	return Response.json({ annotations })
}

export const createAnnotation: ApiHandler = async (req, ctx) => {
	let body: CreateBody
	try {
		body = (await req.json()) as CreateBody
	} catch {
		return jsonError('Invalid JSON body')
	}

	const pdfPath = body.path
	const pageNumber = toInt(body.pageNumber)
	const startWord = toInt(body.startWord)
	const endWord = toInt(body.endWord)
	const type = body.type
	const text = typeof body.text === 'string' ? body.text.trim() : ''

	if (!isValidPdfPath(pdfPath)) return jsonError('Invalid PDF path')
	if (pageNumber == null || pageNumber < 1) return jsonError('Invalid page number')
	if (startWord == null || startWord < 0 || endWord == null || endWord < startWord) {
		return jsonError('Invalid word range')
	}
	if (typeof type !== 'string' || !TYPES.has(type)) return jsonError('Invalid annotation type')
	if (!text) return jsonError('Annotation text is required')
	if (text.length > MAX_TEXT) return jsonError('Annotation text is too long')

	const rawComment = typeof body.comment === 'string' ? body.comment.trim() : ''
	if (rawComment.length > MAX_COMMENT) return jsonError('Comment is too long')
	const comment = rawComment || null

	let color: string | null = null
	if (type !== 'strikethrough') {
		const requested = typeof body.color === 'string' ? body.color : ''
		if (requested && !HEX_COLOR.test(requested)) return jsonError('Invalid annotation color')
		color = requested || DEFAULT_HIGHLIGHT
	}

	if (!ctx.db.prepare('SELECT 1 FROM pdfs WHERE path = ?').get(pdfPath)) {
		return jsonError('PDF not found', 404)
	}

	const id = crypto.randomUUID()
	const now = new Date().toISOString()
	ctx.db
		.prepare(
			`INSERT INTO pdf_annotations
				(id, pdf_path, page_number, start_word, end_word, type, color, text, comment, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(id, pdfPath, pageNumber, startWord, endWord, type, color, text, comment, now, now)

	return Response.json({ annotation: findAnnotation(ctx, id) ?? null })
}

export const updateAnnotation: ApiHandler = async (req, ctx) => {
	const id = new URL(req.url).searchParams.get('id')
	if (!id) return jsonError('Missing id')

	let body: UpdateBody
	try {
		body = (await req.json()) as UpdateBody
	} catch {
		return jsonError('Invalid JSON body')
	}

	const sets: string[] = []
	const params: Array<string | number | null> = []

	if (Object.hasOwn(body, 'comment')) {
		const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
		if (comment.length > MAX_COMMENT) return jsonError('Comment is too long')
		sets.push('comment = ?')
		params.push(comment || null)
	}

	if (Object.hasOwn(body, 'color')) {
		const color = typeof body.color === 'string' ? body.color : ''
		if (color && !HEX_COLOR.test(color)) return jsonError('Invalid annotation color')
		sets.push('color = ?')
		params.push(color || null)
	}

	if (sets.length === 0) return jsonError('Nothing to update')

	sets.push('updated_at = ?')
	params.push(new Date().toISOString())
	params.push(id)

	const result = ctx.db
		.prepare(`UPDATE pdf_annotations SET ${sets.join(', ')} WHERE id = ?`)
		.run(...params)
	if (result.changes === 0) return jsonError('Annotation not found', 404)

	return Response.json({ annotation: findAnnotation(ctx, id) ?? null })
}

export const deleteAnnotation: ApiHandler = async (req, ctx) => {
	const id = new URL(req.url).searchParams.get('id')
	if (!id) return jsonError('Missing id')

	ctx.db.prepare('DELETE FROM pdf_annotations WHERE id = ?').run(id)
	return Response.json({ ok: true })
}
