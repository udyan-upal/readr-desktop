import type { Db } from '../services/db'

export interface ApiContext {
	db: Db
	libraryDir: string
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
