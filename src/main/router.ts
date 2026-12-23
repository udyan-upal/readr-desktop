import fs from 'node:fs/promises'
import path from 'node:path'
import {
	createAnnotation,
	deleteAnnotation,
	listAnnotations,
	updateAnnotation,
} from './api/annotations'
import { createBookmark, deleteBookmark, listBookmarks } from './api/bookmarks'
import type { ApiContext, ApiHandler } from './api/context'
import { explainSelection } from './api/define'
import { importUrl } from './api/import-url'
import { listPdfs } from './api/list-pdfs'
import { createNote, deleteNote, listNotes, updateNote } from './api/notes'
import { deletePdf, getPdf } from './api/pdf'
import { repairPageWords } from './api/repair-words'
import { getSession, saveSession } from './api/session'
import { synthesize } from './api/tts'
import { uploadPdf } from './api/upload-pdf'
import { getVoices } from './api/voices'

interface Route {
	method: string
	path: string
	handler: ApiHandler
}

const API_ROUTES: Route[] = [
	{ method: 'GET', path: '/api/health', handler: async () => Response.json({ ok: true }) },
	{ method: 'GET', path: '/api/list-pdfs', handler: listPdfs },
	{ method: 'POST', path: '/api/upload-pdf', handler: uploadPdf },
	{ method: 'POST', path: '/api/import-url', handler: importUrl },
	{ method: 'GET', path: '/api/pdf', handler: getPdf },
	{ method: 'DELETE', path: '/api/pdf', handler: deletePdf },
	{ method: 'GET', path: '/api/session', handler: getSession },
	{ method: 'POST', path: '/api/session', handler: saveSession },
	{ method: 'GET', path: '/api/notes', handler: listNotes },
	{ method: 'POST', path: '/api/notes', handler: createNote },
	{ method: 'PATCH', path: '/api/notes', handler: updateNote },
	{ method: 'DELETE', path: '/api/notes', handler: deleteNote },
	{ method: 'GET', path: '/api/annotations', handler: listAnnotations },
	{ method: 'POST', path: '/api/annotations', handler: createAnnotation },
	{ method: 'PATCH', path: '/api/annotations', handler: updateAnnotation },
	{ method: 'DELETE', path: '/api/annotations', handler: deleteAnnotation },
	{ method: 'GET', path: '/api/bookmarks', handler: listBookmarks },
	{ method: 'POST', path: '/api/bookmarks', handler: createBookmark },
	{ method: 'DELETE', path: '/api/bookmarks', handler: deleteBookmark },
	{ method: 'POST', path: '/api/tts', handler: synthesize },
	{ method: 'GET', path: '/api/voices', handler: getVoices },
	{ method: 'POST', path: '/api/define', handler: explainSelection },
	{ method: 'POST', path: '/api/repair-words', handler: repairPageWords },
]

const CONTENT_TYPES: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
	'.ico': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.wasm': 'application/wasm',
	'.map': 'application/json; charset=utf-8',
	'.pdf': 'application/pdf',
}

/** Extensions that identify a build asset: a miss here is a real 404, not a route. */
const ASSET_EXTENSIONS = new Set([
	'.js',
	'.mjs',
	'.css',
	'.json',
	'.svg',
	'.png',
	'.jpg',
	'.jpeg',
	'.webp',
	'.gif',
	'.ico',
	'.woff',
	'.woff2',
	'.ttf',
	'.wasm',
	'.map',
])

export interface RouterOptions {
	ctx: ApiContext
	/** Directory containing the built renderer (`out/renderer`). */
	rendererDir: string
	/** Dev server URL; when set, static requests are proxied to it. */
	devServerUrl?: string
}

function notFound(message = 'Not found'): Response {
	return new Response(message, { status: 404, headers: { 'content-type': 'text/plain' } })
}

function contentSecurityPolicy(devServerUrl?: string): string {
	const devConnect = devServerUrl ? ` ${devServerUrl} ${devServerUrl.replace(/^http/, 'ws')}` : ''
	// Vite injects the React refresh preamble inline during development only.
	const scriptSrc = devServerUrl ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'"
	return [
		"default-src 'self'",
		scriptSrc,
		// The React UI relies on inline style props.
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob:",
		"media-src 'self' blob: data:",
		"worker-src 'self' blob:",
		"font-src 'self' data:",
		`connect-src 'self'${devConnect}`,
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'none'",
	].join('; ')
}

function isInside(root: string, candidate: string): boolean {
	const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`
	return candidate === root || candidate.startsWith(rootWithSep)
}

/** Decodes a URL path and resolves it inside `root`, or null for traversal attempts. */
export function safeResolve(root: string, requestPath: string): string | null {
	let decoded: string
	try {
		decoded = decodeURIComponent(requestPath)
	} catch {
		return null
	}
	if (decoded.includes('\0')) return null
	const rel = decoded.replace(/^\/+/, '')
	const absoluteRoot = path.resolve(root)
	const resolved = path.resolve(absoluteRoot, rel)
	return isInside(absoluteRoot, resolved) ? resolved : null
}

async function fileResponse(filePath: string, devServerUrl?: string): Promise<Response> {
	const body = await fs.readFile(filePath)
	const ext = path.extname(filePath).toLowerCase()
	const headers: Record<string, string> = {
		'content-type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
	}
	if (ext === '.html') {
		headers['content-security-policy'] = contentSecurityPolicy(devServerUrl)
	}
	return new Response(body, { headers })
}

async function proxyToDevServer(
	request: Request,
	pathname: string,
	search: string,
	devServerUrl: string,
): Promise<Response> {
	const target = new URL(pathname + search, devServerUrl)
	const upstream = await fetch(target, {
		method: request.method,
		headers: request.headers,
	})
	const headers = new Headers(upstream.headers)
	const contentType = headers.get('content-type') ?? ''
	if (contentType.includes('text/html')) {
		headers.set('content-security-policy', contentSecurityPolicy(devServerUrl))
	}
	return new Response(upstream.body, { status: upstream.status, headers })
}

async function serveStatic(
	request: Request,
	pathname: string,
	search: string,
	options: RouterOptions,
): Promise<Response> {
	if (options.devServerUrl) {
		return proxyToDevServer(request, pathname, search, options.devServerUrl)
	}

	const relative = pathname === '/' ? 'index.html' : pathname
	const resolved = safeResolve(options.rendererDir, relative)
	if (!resolved) return notFound()

	try {
		const stat = await fs.stat(resolved)
		if (stat.isFile()) return fileResponse(resolved, options.devServerUrl)
	} catch {
		// Fall through to the SPA fallback below.
	}

	// Client-side routes such as `/read/<path>` restore through history.replaceState.
	if (!ASSET_EXTENSIONS.has(path.extname(pathname).toLowerCase())) {
		const index = path.join(options.rendererDir, 'index.html')
		try {
			return await fileResponse(index, options.devServerUrl)
		} catch {
			return notFound('Renderer build missing')
		}
	}

	return notFound()
}

/**
 * Builds the `readr://app` request handler: API routes first, then static files
 * with an SPA fallback. Ported route handlers keep the web app's Request → Response shape.
 */
export function createRouter(options: RouterOptions) {
	return async function handleRequest(request: Request): Promise<Response> {
		const url = new URL(request.url)
		const { pathname, search } = url

		if (pathname === '/api' || pathname.startsWith('/api/')) {
			const route = API_ROUTES.find((r) => r.method === request.method && r.path === pathname)
			if (!route) {
				const pathExists = API_ROUTES.some((r) => r.path === pathname)
				return Response.json(
					{ error: pathExists ? 'Method not allowed' : 'Not found' },
					{ status: pathExists ? 405 : 404 },
				)
			}
			try {
				return await route.handler(request, options.ctx)
			} catch (err) {
				const message = err instanceof Error ? err.message : 'Internal error'
				return Response.json({ error: message }, { status: 500 })
			}
		}

		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return new Response('Method not allowed', { status: 405 })
		}

		return serveStatic(request, pathname, search, options)
	}
}
