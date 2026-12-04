import { DefineTimeoutError, DefineUnavailableError } from '../services/define'
import { type ApiHandler, jsonError } from './context'

export const MAX_DEFINE_TEXT = 300
export const MAX_DEFINE_CONTEXT = 600

interface Body {
	text?: unknown
	context?: unknown
}

function collapse(value: unknown): string {
	return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

/** `POST /api/define` — explains a short selection through the native helper (main only). */
export const explainSelection: ApiHandler = async (req, ctx) => {
	let body: Body
	try {
		body = (await req.json()) as Body
	} catch {
		return jsonError('Invalid JSON body')
	}
	if (!body || typeof body !== 'object') return jsonError('Invalid JSON body')

	const text = collapse(body.text)
	if (!text) return jsonError('text is required')
	if (text.length > MAX_DEFINE_TEXT) return jsonError('Selection is too long to explain')
	const context = collapse(body.context).slice(0, MAX_DEFINE_CONTEXT)

	if (!ctx.define) return jsonError('Explanations are not available', 503)

	try {
		const result = await ctx.define({ text, context })
		return Response.json({ meaning: result.meaning, source: result.source })
	} catch (err) {
		if (err instanceof DefineUnavailableError) return jsonError(err.message, 503)
		if (err instanceof DefineTimeoutError) return jsonError(err.message, 504)
		const message = err instanceof Error ? err.message : 'Explanation failed'
		return jsonError(message, 502)
	}
}
