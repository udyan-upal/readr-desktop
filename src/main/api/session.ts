import { isValidPdfPath } from '../services/library'
import { type ApiHandler, jsonError, toInt } from './context'

interface SessionBody {
	path?: unknown
	name?: unknown
	page?: unknown
	wordIndex?: unknown
	voice?: unknown
	rate?: unknown
}

export const getSession: ApiHandler = async (req, ctx) => {
	const pdfPath = new URL(req.url).searchParams.get('path')
	if (!isValidPdfPath(pdfPath)) return Response.json({ session: null })

	const session = ctx.db.prepare('SELECT * FROM reading_sessions WHERE pdf_path = ?').get(pdfPath)

	return Response.json({ session: session ?? null })
}

export const saveSession: ApiHandler = async (req, ctx) => {
	let body: SessionBody
	try {
		body = (await req.json()) as SessionBody
	} catch {
		return jsonError('Invalid JSON body')
	}

	const pdfPath = body.path
	if (!isValidPdfPath(pdfPath)) return jsonError('Invalid PDF path')
	if (!ctx.db.prepare('SELECT 1 FROM pdfs WHERE path = ?').get(pdfPath)) {
		return jsonError('PDF not found', 404)
	}

	const name = typeof body.name === 'string' && body.name ? body.name : pdfPath
	const page = toInt(body.page)
	const wordIndex = toInt(body.wordIndex)
	if (page === null || page < 1 || wordIndex === null || wordIndex < 0) {
		return jsonError('Invalid session payload')
	}

	ctx.db
		.prepare(
			`INSERT INTO reading_sessions
				(pdf_path, pdf_name, current_page, word_index, voice, rate, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (pdf_path) DO UPDATE SET
				pdf_name = excluded.pdf_name,
				current_page = excluded.current_page,
				word_index = excluded.word_index,
				voice = excluded.voice,
				rate = excluded.rate,
				updated_at = excluded.updated_at`,
		)
		.run(
			pdfPath,
			name,
			page,
			wordIndex,
			typeof body.voice === 'string' ? body.voice : null,
			typeof body.rate === 'string' ? body.rate : null,
			new Date().toISOString(),
		)

	return Response.json({ ok: true })
}
