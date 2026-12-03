import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function makeTempDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'readr-desktop-test-'))
}

export function cleanup(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true })
}

/** Minimal PDF bytes — the API never parses the file, only stores and streams it. */
export const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n')
