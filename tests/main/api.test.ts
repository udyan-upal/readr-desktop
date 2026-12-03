import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApiContext } from '../../src/main/api/context'
import { listPdfs } from '../../src/main/api/list-pdfs'
import { createNote, deleteNote, listNotes, updateNote } from '../../src/main/api/notes'
import { deletePdf, getPdf } from '../../src/main/api/pdf'
import { getSession, saveSession } from '../../src/main/api/session'
import { uploadPdf } from '../../src/main/api/upload-pdf'
import { type Db, openDatabase } from '../../src/main/services/db'
import { cleanup, makeTempDir, PDF_BYTES } from './helpers'

let dir: string
let ctx: ApiContext
let db: Db

function req(pathname: string, init?: RequestInit): Request {
	return new Request(`readr://app${pathname}`, init)
}

function jsonRequest(pathname: string, method: string, body: unknown): Request {
	return req(pathname, {
		method,
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})
}

async function upload(name = 'Design Notes.pdf'): Promise<string> {
	const form = new FormData()
	form.append('file', new File([PDF_BYTES as BlobPart], name, { type: 'application/pdf' }))
	const res = await uploadPdf(req('/api/upload-pdf', { method: 'POST', body: form }), ctx)
	expect(res.status).toBe(200)
	const { path: storedPath } = (await res.json()) as { path: string }
	return storedPath
}

beforeEach(() => {
	dir = makeTempDir()
	db = openDatabase(dir)
	ctx = { db, libraryDir: path.join(dir, 'library') }
})

afterEach(() => {
	db.close()
	cleanup(dir)
})

describe('upload + list', () => {
	it('stores uploaded bytes and a metadata row', async () => {
		const storedPath = await upload()
		expect(storedPath).toMatch(/^\d+-Design_Notes.pdf$/)

		const file = await fs.readFile(path.join(ctx.libraryDir, storedPath))
		expect(file).toEqual(Buffer.from(PDF_BYTES))

		const row = db.prepare('SELECT name, size FROM pdfs WHERE path = ?').get(storedPath) as {
			name: string
			size: number
		}
		expect(row.name).toBe('Design Notes.pdf')
		expect(row.size).toBe(PDF_BYTES.byteLength)
	})

	it('rejects non-pdf and empty uploads', async () => {
		const notPdf = new FormData()
		notPdf.append('file', new File(['hello'], 'notes.txt', { type: 'text/plain' }))
		const res = await uploadPdf(req('/api/upload-pdf', { method: 'POST', body: notPdf }), ctx)
		expect(res.status).toBe(400)

		const empty = new FormData()
		const missing = await uploadPdf(req('/api/upload-pdf', { method: 'POST', body: empty }), ctx)
		expect(missing.status).toBe(400)
	})

	it('lists newest first with the web response shape', async () => {
		const first = await upload('First.pdf')
		const second = await upload('Second.pdf')
		await saveSession(
			jsonRequest('/api/session', 'POST', {
				path: second,
				name: 'Second.pdf',
				page: 7,
				wordIndex: 33,
				voice: 'en-US-EmmaNeural',
				rate: '+0%',
			}),
			ctx,
		)

		const res = await listPdfs(req('/api/list-pdfs'), ctx)
		const { files } = (await res.json()) as {
			files: Array<Record<string, unknown>>
		}
		expect(files).toHaveLength(2)
		expect(files[0].path).toBe(second)
		expect(files[0]).toMatchObject({
			name: 'Second.pdf',
			url: `/api/pdf?path=${encodeURIComponent(second)}`,
			lastPage: 7,
			wordIndex: 33,
			voice: 'en-US-EmmaNeural',
			rate: '+0%',
		})
		expect(files[1].path).toBe(first)
		expect(files[1].lastPage).toBeNull()
		expect(typeof files[0].createdAt).toBe('string')
	})
})

describe('pdf get + delete', () => {
	it('streams the stored file and deletes it with its data', async () => {
		const storedPath = await upload()
		await saveSession(
			jsonRequest('/api/session', 'POST', {
				path: storedPath,
				name: 'Design Notes.pdf',
				page: 2,
				wordIndex: 1,
				voice: 'en-US-EmmaNeural',
				rate: '+0%',
			}),
			ctx,
		)
		const note = await createNote(
			jsonRequest('/api/notes', 'POST', {
				path: storedPath,
				pageNumber: 2,
				noteText: 'important',
				lineY: 40,
				wordIndex: 1,
			}),
			ctx,
		)
		expect(note.status).toBe(200)

		const getRes = await getPdf(req(`/api/pdf?path=${encodeURIComponent(storedPath)}`), ctx)
		expect(getRes.status).toBe(200)
		expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(PDF_BYTES)

		const delRes = await deletePdf(
			req(`/api/pdf?path=${encodeURIComponent(storedPath)}`, { method: 'DELETE' }),
			ctx,
		)
		expect(delRes.status).toBe(200)
		expect(await delRes.json()).toEqual({ deleted: storedPath })

		expect(db.prepare('SELECT COUNT(*) AS n FROM pdfs').get()).toEqual({ n: 0 })
		expect(db.prepare('SELECT COUNT(*) AS n FROM reading_sessions').get()).toEqual({ n: 0 })
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_notes').get()).toEqual({ n: 0 })
		await expect(fs.stat(path.join(ctx.libraryDir, storedPath))).rejects.toMatchObject({
			code: 'ENOENT',
		})
	})

	it('404s invalid or unknown paths without touching disk', async () => {
		expect((await getPdf(req('/api/pdf?path=../1-x.pdf'), ctx)).status).toBe(404)
		expect((await getPdf(req('/api/pdf?path=1700000000000-missing.pdf'), ctx)).status).toBe(404)
		expect(
			(await deletePdf(req('/api/pdf?path=1700000000000-missing.pdf', { method: 'DELETE' }), ctx))
				.status,
		).toBe(404)
	})
})

describe('reading session', () => {
	it('upserts and reads the position', async () => {
		const storedPath = await upload()

		const empty = await getSession(req('/api/session?path=1700000000000-x.pdf'), ctx)
		expect(await empty.json()).toEqual({ session: null })

		await saveSession(
			jsonRequest('/api/session', 'POST', {
				path: storedPath,
				name: 'Design Notes.pdf',
				page: 4,
				wordIndex: 10,
				voice: 'en-US-EmmaNeural',
				rate: '+50%',
			}),
			ctx,
		)
		await saveSession(
			jsonRequest('/api/session', 'POST', {
				path: storedPath,
				name: 'Design Notes.pdf',
				page: 9,
				wordIndex: 21,
				voice: 'en-US-AvaNeural',
				rate: '+0%',
			}),
			ctx,
		)

		const res = await getSession(req(`/api/session?path=${encodeURIComponent(storedPath)}`), ctx)
		const { session } = (await res.json()) as { session: Record<string, unknown> }
		expect(session).toMatchObject({
			pdf_path: storedPath,
			current_page: 9,
			word_index: 21,
			voice: 'en-US-AvaNeural',
		})
	})

	it('validates the payload', async () => {
		const storedPath = await upload()
		const invalid = await saveSession(
			jsonRequest('/api/session', 'POST', { path: storedPath, page: 0, wordIndex: -1 }),
			ctx,
		)
		expect(invalid.status).toBe(400)

		const missing = await saveSession(
			jsonRequest('/api/session', 'POST', {
				path: '1700000000000-missing.pdf',
				page: 1,
				wordIndex: 0,
			}),
			ctx,
		)
		expect(missing.status).toBe(404)
	})
})

describe('notes', () => {
	it('creates, lists, updates and deletes notes', async () => {
		const storedPath = await upload()

		const created = await createNote(
			jsonRequest('/api/notes', 'POST', {
				path: storedPath,
				pageNumber: 2,
				noteText: '  first note  ',
				lineY: 120.4,
				wordIndex: 8,
			}),
			ctx,
		)
		expect(created.status).toBe(200)
		const { note } = (await created.json()) as { note: Record<string, unknown> }
		expect(note).toMatchObject({
			pdf_path: storedPath,
			page_number: 2,
			note_text: 'first note',
			line_y: 120,
			word_index: 8,
		})
		const id = note.id as string

		const byPage = await listNotes(
			req(`/api/notes?path=${encodeURIComponent(storedPath)}&page=2`),
			ctx,
		)
		expect(((await byPage.json()) as { notes: unknown[] }).notes).toHaveLength(1)

		const otherPage = await listNotes(
			req(`/api/notes?path=${encodeURIComponent(storedPath)}&page=3`),
			ctx,
		)
		expect(((await otherPage.json()) as { notes: unknown[] }).notes).toHaveLength(0)

		const all = await listNotes(req(`/api/notes?path=${encodeURIComponent(storedPath)}`), ctx)
		expect(((await all.json()) as { notes: unknown[] }).notes).toHaveLength(1)

		const patched = await updateNote(
			jsonRequest(`/api/notes?id=${id}`, 'PATCH', { noteText: 'edited' }),
			ctx,
		)
		expect(patched.status).toBe(200)
		expect(((await patched.json()) as { note: { note_text: string } }).note.note_text).toBe(
			'edited',
		)

		const deleted = await deleteNote(req(`/api/notes?id=${id}`, { method: 'DELETE' }), ctx)
		expect(deleted.status).toBe(200)
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_notes').get()).toEqual({ n: 0 })
	})

	it('rejects invalid note payloads and unknown ids', async () => {
		const storedPath = await upload()

		expect(
			(
				await createNote(
					jsonRequest('/api/notes', 'POST', {
						path: storedPath,
						pageNumber: 0,
						noteText: '',
						lineY: 0,
						wordIndex: 0,
					}),
					ctx,
				)
			).status,
		).toBe(400)

		expect(
			(
				await createNote(
					jsonRequest('/api/notes', 'POST', {
						path: '1700000000000-missing.pdf',
						pageNumber: 1,
						noteText: 'x',
						lineY: 1,
						wordIndex: 0,
					}),
					ctx,
				)
			).status,
		).toBe(404)

		const unknown = await updateNote(
			jsonRequest('/api/notes?id=nope', 'PATCH', { noteText: 'x' }),
			ctx,
		)
		expect(unknown.status).toBe(404)

		const noId = await deleteNote(req('/api/notes', { method: 'DELETE' }), ctx)
		expect(noId.status).toBe(400)
	})
})
