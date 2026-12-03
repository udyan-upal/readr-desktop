import { writePdf } from '../services/library'
import { type ApiHandler, jsonError } from './context'

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

/** multipart `file` → write to `library/<path>`, insert metadata row → `{ path }`. */
export const uploadPdf: ApiHandler = async (req, ctx) => {
	let formData: FormData
	try {
		formData = await req.formData()
	} catch {
		return jsonError('Invalid multipart body')
	}

	const file = formData.get('file')
	if (!(file instanceof File)) return jsonError('No file provided')

	const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
	if (!isPdf) return jsonError('Only PDF files are supported')
	if (file.size > MAX_UPLOAD_BYTES) return jsonError('File exceeds 20 MB limit', 413)

	const bytes = new Uint8Array(await file.arrayBuffer())
	const stored = await writePdf(ctx.libraryDir, bytes, file.name)

	ctx.db
		.prepare('INSERT INTO pdfs (path, name, size, created_at) VALUES (?, ?, ?, ?)')
		.run(stored.path, stored.name, stored.size, new Date().toISOString())

	return Response.json({ path: stored.path })
}
