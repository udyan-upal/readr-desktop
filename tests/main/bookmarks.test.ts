import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBookmark, deleteBookmark, listBookmarks } from '../../src/main/api/bookmarks'
import type { ApiContext } from '../../src/main/api/context'
import { uploadPdf } from '../../src/main/api/upload-pdf'
import { type Db, openDatabase } from '../../src/main/services/db'
import { cleanup, makeTempDir, PDF_BYTES } from './helpers'

let dir: string
let ctx: ApiContext
let db: Db
let storedPath: string

function req(pathname: string, init?: RequestInit): Request {
	return new Request(`readr://app${pathname}`, init)
}

function jsonReq(pathname: string, method: string, body: unknown): Request {
	return req(pathname, {
		method,
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})
}

async function create(pageNumber: unknown): Promise<{
	status: number
	bookmark?: Record<string, unknown>
	error?: string
}> {
	const res = await createBookmark(
		jsonReq('/api/bookmarks', 'POST', { path: storedPath, pageNumber }),
		ctx,
	)
	return { status: res.status, ...(await res.json()) }
}

async function list(): Promise<Array<Record<string, unknown>>> {
	const res = await listBookmarks(req(`/api/bookmarks?path=${encodeURIComponent(storedPath)}`), ctx)
	const data = (await res.json()) as { bookmarks: Array<Record<string, unknown>> }
	return data.bookmarks
}

beforeEach(async () => {
	dir = makeTempDir()
	db = openDatabase(dir)
	ctx = { db, libraryDir: path.join(dir, 'library') }

	const form = new FormData()
	form.append(
		'file',
		new File([PDF_BYTES as BlobPart], 'bookmarked.pdf', { type: 'application/pdf' }),
	)
	const uploaded = await uploadPdf(req('/api/upload-pdf', { method: 'POST', body: form }), ctx)
	storedPath = ((await uploaded.json()) as { path: string }).path
})

afterEach(() => {
	db.close()
	cleanup(dir)
})

describe('bookmarks API', () => {
	it('creates a bookmark and lists it by page', async () => {
		const created = await create(12)
		expect(created.status).toBe(200)
		expect(created.bookmark).toMatchObject({
			pdf_path: storedPath,
			page_number: 12,
		})
		expect(typeof created.bookmark?.created_at).toBe('string')

		expect(await list()).toEqual([
			expect.objectContaining({ pdf_path: storedPath, page_number: 12 }),
		])
	})

	it('returns the existing bookmark instead of duplicating a page', async () => {
		const first = await create(7)
		const second = await create(7)
		expect(second.status).toBe(200)
		expect(second.bookmark?.id).toBe(first.bookmark?.id)
		expect(await list()).toHaveLength(1)
	})

	it('lists bookmarks in page order', async () => {
		await create(40)
		await create(3)
		await create(21)
		expect((await list()).map((bookmark) => bookmark.page_number)).toEqual([3, 21, 40])
	})

	it('rejects invalid paths, pages and unknown PDFs', async () => {
		expect((await create(0)).status).toBe(400)
		expect((await create('nope')).status).toBe(400)

		const badPath = await createBookmark(
			jsonReq('/api/bookmarks', 'POST', { path: '../escape.pdf', pageNumber: 1 }),
			ctx,
		)
		expect(badPath.status).toBe(400)

		const missing = await createBookmark(
			jsonReq('/api/bookmarks', 'POST', { path: '99-missing.pdf', pageNumber: 1 }),
			ctx,
		)
		expect(missing.status).toBe(404)
	})

	it('deletes a bookmark', async () => {
		const created = await create(9)
		const id = String(created.bookmark?.id)

		const res = await deleteBookmark(req(`/api/bookmarks?id=${encodeURIComponent(id)}`), ctx)
		expect(res.status).toBe(200)
		expect(await list()).toEqual([])
	})

	it('returns an empty list for an invalid path', async () => {
		const res = await listBookmarks(req('/api/bookmarks?path=../escape.pdf'), ctx)
		expect(await res.json()).toEqual({ bookmarks: [] })
	})
})
