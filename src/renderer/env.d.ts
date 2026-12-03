/// <reference types="vite/client" />

import type { OpenPdfPayload } from '@shared/types'

declare global {
	interface Window {
		readr?: {
			openPdfDialog: () => Promise<OpenPdfPayload | null>
			onOpenPdf: (callback: (payload: OpenPdfPayload) => void) => () => void
			platform: string
		}
	}
}
