import type { ApiContext, ApiHandler } from './context'

interface PdfListRow {
	path: string
	name: string
	size: number
	created_at: string
	current_page: number | null
	word_index: number | null
	voice: string | null
	rate: string | null
}

/** `pdfs` LEFT JOIN `reading_sessions`, newest first. Same `files[]` shape the web app returned. */
export const listPdfs: ApiHandler = async (_req, ctx: ApiContext) => {
	const rows = ctx.db
		.prepare(
			`SELECT p.path, p.name, p.size, p.created_at,
				s.current_page, s.word_index, s.voice, s.rate
			FROM pdfs p
			LEFT JOIN reading_sessions s ON s.pdf_path = p.path
			ORDER BY p.created_at DESC, p.rowid DESC`,
		)
		.all() as PdfListRow[]

	const files = rows.map((row) => ({
		name: row.name,
		path: row.path,
		url: `/api/pdf?path=${encodeURIComponent(row.path)}`,
		createdAt: row.created_at,
		lastPage: row.current_page ?? null,
		wordIndex: row.word_index ?? null,
		voice: row.voice ?? null,
		rate: row.rate ?? null,
	}))

	return Response.json({ files })
}
