import { contextBridge, ipcRenderer } from 'electron'
import type { OpenPdfPayload } from '../shared/types'

type PdfListener = (payload: OpenPdfPayload) => void

const listeners = new Set<PdfListener>()
const pending: OpenPdfPayload[] = []

// The main process may deliver a PDF (menu / Finder) before React mounts, so
// hold the latest payload until a listener arrives.
ipcRenderer.on('pdf:open', (_event, payload: OpenPdfPayload) => {
	if (listeners.size === 0) {
		pending.length = 0
		pending.push(payload)
		return
	}
	for (const listener of listeners) listener(payload)
})

const api = {
	/** Native open panel in the main process; resolves null when cancelled. */
	openPdfDialog: (): Promise<OpenPdfPayload | null> => ipcRenderer.invoke('dialog:open-pdf'),

	/** Fires when a PDF arrives from the menu or a Finder "Open With". */
	onOpenPdf: (callback: PdfListener): (() => void) => {
		listeners.add(callback)
		if (pending.length > 0) {
			const payload = pending.shift()
			if (payload) callback(payload)
		}
		return () => listeners.delete(callback)
	},

	platform: process.platform,
}

contextBridge.exposeInMainWorld('readr', api)

export type ReadrApi = typeof api
