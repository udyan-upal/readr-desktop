import fs from 'node:fs'

/**
 * Writes a single-page PDF with real, extractable text. Hand-built so the smoke
 * test has no external fixture dependency.
 */
export function writeFixturePdf(filePath: string): void {
	const content = 'BT /F1 18 Tf 72 720 Td (The quick brown fox jumps over the lazy dog.) Tj ET\n'
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
		`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
		'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
	]

	let pdf = '%PDF-1.4\n'
	const offsets: number[] = []
	for (let i = 0; i < objects.length; i++) {
		offsets.push(Buffer.byteLength(pdf))
		pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
	}

	const xrefOffset = Buffer.byteLength(pdf)
	const size = objects.length + 1
	pdf += `xref\n0 ${size}\n0000000000 65535 f \n`
	for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
	pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`

	fs.writeFileSync(filePath, pdf)
}
