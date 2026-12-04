import fs from 'node:fs'

function escapePdfText(text: string): string {
	return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

/**
 * Writes a PDF with real, extractable text. Hand-built so the smoke tests have
 * no external fixture dependency. Each entry in `pages` becomes one page.
 */
export function writeFixturePdf(
	filePath: string,
	pages: string[] = ['The quick brown fox jumps over the lazy dog.'],
): void {
	const contents = pages.map((text) => `BT /F1 18 Tf 72 720 Td (${escapePdfText(text)}) Tj ET\n`)
	const kids = contents.map((_, i) => `${4 + i * 2} 0 R`).join(' ')

	const objects: string[] = []
	objects[0] = '<< /Type /Catalog /Pages 2 0 R >>'
	objects[1] = `<< /Type /Pages /Kids [${kids}] /Count ${contents.length} >>`
	objects[2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
	contents.forEach((content, i) => {
		objects[3 + i * 2] =
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
			`/Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`
		objects[4 + i * 2] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`
	})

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
