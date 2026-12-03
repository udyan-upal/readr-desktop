import type { PdfNoteRow } from '@shared/types'
import { isValidPdfPath } from '../services/library'
import { type ApiHandler, jsonError, toInt, toRoundedInt } from './context'

interface NoteBody {
	path?: unknown
	pageNumber?: unknown
	noteText?: unknown
	lineY?: unknown
	wordIndex?: unknown
}

function findNote(ctx: Parameters<ApiHandler>[1], id: string): PdfNoteRow | undefined {
	return ctx.db.prepare('SELECT * FROM pdf_notes WHERE id = ?').get(id) as PdfNoteRow | undefined
}

export const listNotes: ApiHandler = async (req, ctx) => {
	const { searchParams } = new URL(req.url)
	const pdfPath = searchParams.get('path')
	const page = searchParams.get('page')
	if (!isValidPdfPath(pdfPath)) return Response.json({ notes: [] })

	if (!page) {
		// Return all notes for this PDF across all pages
		const notes = ctx.db
			.prepare('SELECT * FROM pdf_notes WHERE pdf_path = ? ORDER BY page_number, line_y')
			.all(pdfPath) as PdfNoteRow[]
		return Response.json({ notes })
	}

	const pageNumber = toInt(page)
	if (pageNumber == null || pageNumber < 1) return Response.json({ notes: [] })

	const notes = ctx.db
		.prepare('SELECT * FROM pdf_notes WHERE pdf_path = ? AND page_number = ? ORDER BY line_y')
		.all(pdfPath, pageNumber) as PdfNoteRow[]
	return Response.json({ notes })
}

export const createNote: ApiHandler = async (req, ctx) => {
	let body: NoteBody
	try {
		body = (await req.json()) as NoteBody
	} catch {
		return jsonError('Invalid JSON body')
	}

	const pdfPath = body.path
	const pageNumber = toInt(body.pageNumber)
	const noteText = typeof body.noteText === 'string' ? body.noteText.trim() : ''
	const lineY = toRoundedInt(body.lineY)
	const wordIndex = toInt(body.wordIndex)

	if (
		!isValidPdfPath(pdfPath) ||
		pageNumber == null ||
		pageNumber < 1 ||
		!noteText ||
		lineY == null ||
		wordIndex == null ||
		wordIndex < 0
	) {
		return jsonError('Invalid note payload')
	}

	if (!ctx.db.prepare('SELECT 1 FROM pdfs WHERE path = ?').get(pdfPath)) {
		return jsonError('PDF not found', 404)
	}

	const id = crypto.randomUUID()
	ctx.db
		.prepare(
			`INSERT INTO pdf_notes (id, pdf_path, page_number, note_text, line_y, word_index)
			VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.run(id, pdfPath, pageNumber, noteText, lineY, wordIndex)

	return Response.json({ note: findNote(ctx, id) ?? null })
}

export const updateNote: ApiHandler = async (req, ctx) => {
	const id = new URL(req.url).searchParams.get('id')
	if (!id) return jsonError('Missing id')

	let body: { noteText?: unknown }
	try {
		body = (await req.json()) as { noteText?: unknown }
	} catch {
		return jsonError('Invalid JSON body')
	}

	const noteText = typeof body.noteText === 'string' ? body.noteText.trim() : ''
	if (!noteText) return jsonError('Note text is required')

	const result = ctx.db.prepare('UPDATE pdf_notes SET note_text = ? WHERE id = ?').run(noteText, id)
	if (result.changes === 0) return jsonError('Note not found', 404)

	return Response.json({ note: findNote(ctx, id) ?? null })
}

export const deleteNote: ApiHandler = async (req, ctx) => {
	const id = new URL(req.url).searchParams.get('id')
	if (!id) return jsonError('Missing id')

	ctx.db.prepare('DELETE FROM pdf_notes WHERE id = ?').run(id)
	return Response.json({ ok: true })
}
