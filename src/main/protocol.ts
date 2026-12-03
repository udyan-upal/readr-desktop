import { protocol } from 'electron'

export const APP_SCHEME = 'readr'
export const APP_HOST = 'app'

/**
 * Must run before `app.whenReady()`. `standard` + `secure` give the renderer a
 * normal origin (relative fetch, pdf.js worker, storage); `stream` allows file
 * and audio responses to be streamed.
 */
export function registerPrivilegedScheme(): void {
	protocol.registerSchemesAsPrivileged([
		{
			scheme: APP_SCHEME,
			privileges: {
				standard: true,
				secure: true,
				supportFetchAPI: true,
				stream: true,
				corsEnabled: true,
			},
		},
	])
}

/** Serves every `readr://app/*` request through the in-process router. */
export function installProtocolHandler(handle: (request: Request) => Promise<Response>): void {
	protocol.handle(APP_SCHEME, async (request) => {
		let url: URL
		try {
			url = new URL(request.url)
		} catch {
			return new Response('Bad request', { status: 400 })
		}
		if (url.host !== APP_HOST) {
			return new Response('Not found', { status: 404 })
		}
		return handle(request)
	})
}
