import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
	deletePdfFile,
	isValidPdfPath,
	resolvePdfFile,
	statPdf,
	writePdf,
} from '../../src/main/services/library'
import { cleanup, makeTempDir, PDF_BYTES } from './helpers'

let dir: string | null = null

afterEach(() => {
	if (dir) cleanup(dir)
	dir = null
})

describe('library', () => {
	it('accepts only timestamped pdf keys', () => {
		expect(isValidPdfPath('1700000000000-my-book.pdf')).toBe(true)
		expect(isValidPdfPath('1-a.PDF')).toBe(false)
		expect(isValidPdfPath('../evil.pdf')).toBe(false)
		expect(isValidPdfPath('1-../evil.pdf')).toBe(false)
		expect(isValidPdfPath('1-a.pdf.exe')).toBe(false)
		expect(isValidPdfPath('a.pdf')).toBe(false)
		expect(isValidPdfPath(null)).toBe(false)
	})

	it('rejects traversal when resolving files', () => {
		const library = '/tmp/readr-library'
		expect(resolvePdfFile(library, '../1-a.pdf')).toBeNull()
		expect(resolvePdfFile(library, '1-../../etc/passwd.pdf')).toBeNull()
		expect(resolvePdfFile(library, '1-a/../../b.pdf')).toBeNull()
		expect(resolvePdfFile(library, '1-a.pdf')).toBe(path.join(library, '1-a.pdf'))
	})

	it('writes, stats, reads and deletes a pdf inside library/', async () => {
		dir = makeTempDir()
		const library = path.join(dir, 'library')

		const stored = await writePdf(library, PDF_BYTES, 'My Book (final).pdf')
		expect(stored.path).toMatch(/^\d+-My_Book__final_.pdf$/)
		expect(stored.name).toBe('My Book (final).pdf')
		expect(stored.size).toBe(PDF_BYTES.byteLength)

		const absolute = path.join(library, stored.path)
		expect(await fs.readFile(absolute)).toEqual(Buffer.from(PDF_BYTES))
		expect(await statPdf(library, stored.path)).toBe(PDF_BYTES.byteLength)

		await deletePdfFile(library, stored.path)
		await expect(fs.stat(absolute)).rejects.toMatchObject({ code: 'ENOENT' })
		// Deleting again is a no-op.
		await expect(deletePdfFile(library, stored.path)).resolves.toBeUndefined()
	})

	it('sanitizes names that try to escape the library', async () => {
		dir = makeTempDir()
		const library = path.join(dir, 'library')
		const stored = await writePdf(library, PDF_BYTES, '../../etc/passwd.pdf')
		expect(stored.path).toMatch(/^\d+-passwd.pdf$/)
		expect(resolvePdfFile(library, stored.path)).not.toBeNull()
		expect(await statPdf(library, stored.path)).toBe(PDF_BYTES.byteLength)
	})

	it('never overwrites a same-millisecond upload', async () => {
		dir = makeTempDir()
		const library = path.join(dir, 'library')
		const [a, b] = await Promise.all([
			writePdf(library, PDF_BYTES, 'same.pdf'),
			writePdf(library, PDF_BYTES, 'same.pdf'),
		])
		expect(a.path).not.toBe(b.path)
		expect(await statPdf(library, a.path)).toBe(PDF_BYTES.byteLength)
		expect(await statPdf(library, b.path)).toBe(PDF_BYTES.byteLength)
	})
})
