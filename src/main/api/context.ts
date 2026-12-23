import type { ArticleImporter } from '../services/article'
import type { Db } from '../services/db'
import type { DefineRunner } from '../services/define'

export interface ApiContext {
	db: Db
	libraryDir: string
	/** Native meaning lookup. Absent in tests unless injected; `/api/define` then returns 503. */
	define?: DefineRunner
	/** Link import. Absent in tests unless injected; `/api/import-url` then returns 503. */
	article?: ArticleImporter
}

export type ApiHandler = (req: Request, ctx: ApiContext) => Promise<Response>

export function jsonError(message: string, status = 400): Response {
	return Response.json({ error: message }, { status })
}

export function toInt(value: unknown): number | null {
	const n = Number(value)
	if (!Number.isFinite(n)) return null
	return Math.trunc(n)
}

export function toRoundedInt(value: unknown): number | null {
	const n = Number(value)
	if (!Number.isFinite(n)) return null
	return Math.round(n)
}
