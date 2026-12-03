import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	createAnnotation,
	deleteAnnotation,
	listAnnotations,
	updateAnnotation,
} from '../../src/main/api/annotations'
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

async function create(
	body: Record<string, unknown>,
): Promise<{ status: number; annotation?: Record<string, unknown> }> {
	const res = await createAnnotation(
		jsonReq('/api/annotations', 'POST', { path: storedPath, ...body }),
		ctx,
	)
	return { status: res.status, ...(await res.json()) }
}

beforeEach(async () => {
	dir = makeTempDir()
	db = openDatabase(dir)
	ctx = { db, libraryDir: path.join(dir, 'library') }

	const form = new FormData()
	form.append(
		'file',
		new File([PDF_BYTES as BlobPart], 'annotated.pdf', { type: 'application/pdf' }),
	)
	const uploaded = await uploadPdf(req('/api/upload-pdf', { method: 'POST', body: form }), ctx)
	storedPath = ((await uploaded.json()) as { path: string }).path
})

afterEach(() => {
	db.close()
	cleanup(dir)
})

describe('annotations API', () => {
	it('creates a highlight with a default color and lists it', async () => {
		const created = await create({
			pageNumber: 1,
			startWord: 0,
			endWord: 3,
			type: 'highlight',
			text: 'The quick brown',
		})
		expect(created.status).toBe(200)
		expect(created.annotation).toMatchObject({
			pdf_path: storedPath,
			page_number: 1,
			start_word: 0,
			end_word: 3,
			type: 'highlight',
			color: '#f5c84c',
			text: 'The quick brown',
			comment: null,
		})

		const res = await listAnnotations(
			req(`/api/annotations?path=${encodeURIComponent(storedPath)}`),
			ctx,
		)
		const { annotations } = (await res.json()) as { annotations: unknown[] }
		expect(annotations).toHaveLength(1)
	})

	it('stores a comment annotation and sorts by page and word', async () => {
		await create({
			pageNumber: 2,
			startWord: 8,
			endWord: 10,
			type: 'comment',
			text: 'later words',
			comment: '  think about this  ',
			color: '#7fb3ff',
		})
		await create({
			pageNumber: 1,
			startWord: 4,
			endWord: 5,
			type: 'strikethrough',
			text: 'strike me',
		})
		await create({
			pageNumber: 1,
			startWord: 0,
			endWord: 1,
			type: 'highlight',
			text: 'first',
		})

		const all = (await (
			await listAnnotations(req(`/api/annotations?path=${encodeURIComponent(storedPath)}`), ctx)
		).json()) as { annotations: Array<Record<string, unknown>> }
		expect(all.annotations.map((a) => [a.page_number, a.start_word])).toEqual([
			[1, 0],
			[1, 4],
			[2, 8],
		])
		expect(all.annotations[2]).toMatchObject({
			type: 'comment',
			comment: 'think about this',
			color: '#7fb3ff',
		})
		expect(all.annotations[1]).toMatchObject({ type: 'strikethrough', color: null })

		const pageOne = (await (
			await listAnnotations(
				req(`/api/annotations?path=${encodeURIComponent(storedPath)}&page=1`),
				ctx,
			)
		).json()) as { annotations: unknown[] }
		expect(pageOne.annotations).toHaveLength(2)
	})

	it('updates the comment and color, and clears the comment', async () => {
		const created = await create({
			pageNumber: 1,
			startWord: 0,
			endWord: 2,
			type: 'comment',
			text: 'quoted',
			comment: 'initial',
		})
		const id = created.annotation?.id as string

		const patched = await updateAnnotation(
			jsonReq(`/api/annotations?id=${id}`, 'PATCH', { comment: 'edited', color: '#ff9ec7' }),
			ctx,
		)
		expect(patched.status).toBe(200)
		expect(
			((await patched.json()) as { annotation: Record<string, unknown> }).annotation,
		).toMatchObject({ comment: 'edited', color: '#ff9ec7' })

		const cleared = await updateAnnotation(
			jsonReq(`/api/annotations?id=${id}`, 'PATCH', { comment: '' }),
			ctx,
		)
		expect(
			((await cleared.json()) as { annotation: Record<string, unknown> }).annotation,
		).toMatchObject({ comment: null, color: '#ff9ec7' })

		expect(
			(await updateAnnotation(jsonReq(`/api/annotations?id=${id}`, 'PATCH', {}), ctx)).status,
		).toBe(400)
		expect(
			(
				await updateAnnotation(
					jsonReq('/api/annotations?id=missing', 'PATCH', { comment: 'x' }),
					ctx,
				)
			).status,
		).toBe(404)
	})

	it('deletes an annotation', async () => {
		const created = await create({
			pageNumber: 1,
			startWord: 0,
			endWord: 1,
			type: 'highlight',
			text: 'x',
		})
		const id = created.annotation?.id as string

		expect(
			(await deleteAnnotation(req(`/api/annotations?id=${id}`, { method: 'DELETE' }), ctx)).status,
		).toBe(200)
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_annotations').get()).toEqual({ n: 0 })
		expect(
			(await deleteAnnotation(req('/api/annotations', { method: 'DELETE' }), ctx)).status,
		).toBe(400)
	})

	it('rejects invalid payloads and unknown PDFs', async () => {
		const cases = [
			{ pageNumber: 0, startWord: 0, endWord: 1, type: 'highlight', text: 'x' },
			{ pageNumber: 1, startWord: 3, endWord: 2, type: 'highlight', text: 'x' },
			{ pageNumber: 1, startWord: -1, endWord: 1, type: 'highlight', text: 'x' },
			{ pageNumber: 1, startWord: 0, endWord: 1, type: 'underline', text: 'x' },
			{ pageNumber: 1, startWord: 0, endWord: 1, type: 'highlight', text: '   ' },
			{
				pageNumber: 1,
				startWord: 0,
				endWord: 1,
				type: 'highlight',
				text: 'x',
				color: 'red',
			},
		]
		for (const body of cases) {
			expect((await create(body)).status).toBe(400)
		}

		const res = await createAnnotation(
			jsonReq('/api/annotations', 'POST', {
				path: '1700000000000-missing.pdf',
				pageNumber: 1,
				startWord: 0,
				endWord: 1,
				type: 'highlight',
				text: 'x',
			}),
			ctx,
		)
		expect(res.status).toBe(404)
	})

	it('returns an empty list for invalid or missing paths', async () => {
		for (const query of ['', '?path=..%2Fsecret.pdf', '?path=1700000000000-missing.pdf']) {
			const res = await listAnnotations(req(`/api/annotations${query}`), ctx)
			expect(await res.json()).toEqual({ annotations: [] })
		}
	})
})
