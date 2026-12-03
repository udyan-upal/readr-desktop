import { type Readable, Readable as ReadableStream } from 'node:stream'
import { deletePdfFile, isValidPdfPath, readPdfStream, statPdf } from '../services/library'
import { type ApiHandler, jsonError } from './context'

interface PdfRow {
	path: string
}

function requestedPath(req: Request): string | null {
	const value = new URL(req.url).searchParams.get('path')
	return isValidPdfPath(value) ? value : null
}

function existsInDb(ctx: Parameters<ApiHandler>[1], pdfPath: string): boolean {
	const row = ctx.db.prepare('SELECT path FROM pdfs WHERE path = ?').get(pdfPath) as
		| PdfRow
		| undefined
	return !!row
}

/** Streams a stored PDF. Keys are validated and must exist in `pdfs`. */
export const getPdf: ApiHandler = async (req, ctx) => {
	const pdfPath = requestedPath(req)
	if (!pdfPath || !existsInDb(ctx, pdfPath)) return jsonError('Not found', 404)

	const size = await statPdf(ctx.libraryDir, pdfPath)
	if (size === null) return jsonError('Not found', 404)

	const stream = readPdfStream(ctx.libraryDir, pdfPath) as unknown as Readable
	const web = ReadableStream.toWeb(stream) as unknown as globalThis.ReadableStream

	return new Response(web, {
		headers: {
			'content-type': 'application/pdf',
			'content-length': String(size),
			'cache-control': 'private, max-age=0',
		},
	})
}

/** Deletes a stored PDF plus its notes and saved reading position (FK cascade). */
export const deletePdf: ApiHandler = async (req, ctx) => {
	const pdfPath = requestedPath(req)
	if (!pdfPath || !existsInDb(ctx, pdfPath)) return jsonError('Not found', 404)

	ctx.db.prepare('DELETE FROM pdfs WHERE path = ?').run(pdfPath)
	await deletePdfFile(ctx.libraryDir, pdfPath)

	return Response.json({ deleted: pdfPath })
}
