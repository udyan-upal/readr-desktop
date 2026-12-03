import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

/** Stored PDF keys are always `<timestamp>-<safe original name>.pdf`. */
export const PDF_PATH_PATTERN = /^\d+-[A-Za-z0-9._-]+\.pdf$/

export interface StoredPdf {
	/** Key / file name inside `library/`. */
	path: string
	/** Original display name, e.g. `Designing Data-Intensive Applications.pdf`. */
	name: string
	size: number
}

export function isValidPdfPath(value: unknown): value is string {
	return typeof value === 'string' && PDF_PATH_PATTERN.test(value)
}

/** Resolves a stored key to an absolute path, refusing anything outside the library. */
export function resolvePdfFile(libraryDir: string, pdfPath: unknown): string | null {
	if (!isValidPdfPath(pdfPath)) return null
	const root = path.resolve(libraryDir)
	const resolved = path.resolve(root, pdfPath)
	if (path.dirname(resolved) !== root) return null
	return resolved
}

function safeFileName(originalName: string): string {
	const base = path.basename(originalName || 'document.pdf')
	const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_')
	return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`
}

/** Writes PDF bytes under `library/` and returns the stored key + display metadata. */
export async function writePdf(
	libraryDir: string,
	bytes: Uint8Array,
	originalName: string,
): Promise<StoredPdf> {
	await fs.mkdir(libraryDir, { recursive: true })
	const name = path.basename(originalName || 'document.pdf')
	const baseStamp = Date.now()
	for (let attempt = 0; attempt < 1000; attempt++) {
		const storedPath = `${baseStamp + attempt}-${safeFileName(name)}`
		const absolute = resolvePdfFile(libraryDir, storedPath)
		if (!absolute) throw new Error('Invalid PDF destination')
		try {
			// `wx` makes the write fail instead of overwriting a same-millisecond upload.
			await fs.writeFile(absolute, bytes, { flag: 'wx' })
			return { path: storedPath, name, size: bytes.byteLength }
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
		}
	}
	throw new Error('Could not allocate a unique PDF path')
}

export function readPdfStream(libraryDir: string, pdfPath: string) {
	const absolute = resolvePdfFile(libraryDir, pdfPath)
	if (!absolute) throw new Error('Invalid PDF path')
	return createReadStream(absolute)
}

export async function statPdf(libraryDir: string, pdfPath: string): Promise<number | null> {
	const absolute = resolvePdfFile(libraryDir, pdfPath)
	if (!absolute) return null
	try {
		const stat = await fs.stat(absolute)
		return stat.isFile() ? stat.size : null
	} catch {
		return null
	}
}

/** Removes a PDF from disk. Missing files are treated as already deleted. */
export async function deletePdfFile(libraryDir: string, pdfPath: string): Promise<void> {
	const absolute = resolvePdfFile(libraryDir, pdfPath)
	if (!absolute) return
	try {
		await fs.unlink(absolute)
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
	}
}
