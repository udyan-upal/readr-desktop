import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
	type ElectronApplication,
	_electron as electron,
	expect,
	type Page,
	test,
} from '@playwright/test'
import { writeFixturePdf } from './fixture'

let dataDir: string
let pdfPath: string
let defineBin: string

test.beforeAll(() => {
	dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readr-desktop-e2e-'))
	pdfPath = path.join(dataDir, 'fixture.pdf')
	writeFixturePdf(pdfPath)
	// Fake native helper: the real one needs Swift and Apple Intelligence, CI has neither for sure.
	defineBin = path.join(dataDir, 'fake-define.sh')
	fs.writeFileSync(
		defineBin,
		`#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' '{"meaning":"A fast reddish animal.","source":"dictionary"}'\n`,
		{ mode: 0o755 },
	)
})

test.afterAll(() => {
	fs.rmSync(dataDir, { recursive: true, force: true })
})

async function launch(): Promise<ElectronApplication> {
	return electron.launch({
		// Separate userData keeps e2e from colliding with a running `pnpm dev` instance.
		args: ['.', `--user-data-dir=${path.join(dataDir, 'user-data')}`],
		env: { ...process.env, READR_DATA_DIR: dataDir, READR_DEFINE_BIN: defineBin },
	})
}

/** Drags across the first `chars` characters of the pdf.js text layer. */
async function selectPdfText(
	page: Page,
	chars: number,
): Promise<{ left: number; top: number; width: number; height: number }> {
	const box = await page.evaluate((count) => {
		const span = document.querySelector<HTMLSpanElement>('.pdf-textlayer span')
		const node = span?.firstChild
		if (!span || !node || node.nodeType !== Node.TEXT_NODE) {
			throw new Error('No selectable pdf text layer')
		}
		const range = document.createRange()
		range.setStart(node, 0)
		range.setEnd(node, Math.min(count, node.textContent?.length ?? 0))
		const rect = range.getBoundingClientRect()
		return {
			x1: rect.left + 1,
			x2: rect.right - 1,
			y: rect.top + rect.height / 2,
			left: rect.left,
			top: rect.top,
			width: rect.width,
			height: rect.height,
		}
	}, chars)

	await page.mouse.move(box.x1, box.y)
	await page.mouse.down()
	await page.mouse.move(box.x2, box.y, { steps: 6 })
	await page.mouse.up()
	return { left: box.left, top: box.top, width: box.width, height: box.height }
}

test('upload → render → notes and annotations survive relaunch', async () => {
	let app = await launch()
	let page = await app.firstWindow()
	const consoleErrors: string[] = []
	page.on('console', (message) => {
		if (message.type() === 'error') consoleErrors.push(message.text())
	})

	// The dev binary is Electron.app; the app menu must still carry the product name.
	expect(await app.evaluate(({ app: electronApp }) => electronApp.getName())).toBe('readr')
	expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items[0]?.label)).toBe('readr')

	await expect(page.getByText('Drop a PDF here')).toBeVisible()

	await page.locator('input[type=file]').setInputFiles(pdfPath)

	// pdf.js renders the first page and the text layer through the custom protocol.
	await expect(page.locator('.pdf-page-shell canvas').first()).toBeVisible()
	await expect(page.locator('.pdf-textlayer span').first()).toHaveText(/quick/)
	// The old per-line add-note button is gone; notes come from a text selection.
	await expect(page.locator('.note-add-btn')).toHaveCount(0)

	// The renderer must only ever talk to its own readr://app origin.
	const externalResources = await page.evaluate(() =>
		performance
			.getEntriesByType('resource')
			.map((entry) => entry.name)
			.filter((name) => !name.startsWith('readr://app/')),
	)
	expect(externalResources).toEqual([])

	// Select text, then highlight it.
	await selectPdfText(page, 12)
	await expect(page.locator('.annotation-toolbar')).toBeVisible()
	await expect(page.locator('.annotation-toolbar').getByTitle('Read aloud from here')).toBeVisible()
	await page.locator('.annotation-color').first().click()
	await expect(page.locator('.pdf-annotation-highlight').first()).toBeVisible()

	// Re-selecting the annotated range marks its colour active; clicking it removes
	// the highlight, so the same gesture undoes the annotation.
	await selectPdfText(page, 12)
	await expect(page.locator('.annotation-color.is-active')).toHaveCount(1)
	await page.locator('.annotation-color.is-active').click()
	await expect(page.locator('.pdf-annotation-highlight')).toHaveCount(0)

	// Strike behaves as a toggle too.
	await selectPdfText(page, 24)
	await page.locator('.annotation-toolbar').getByTitle('Strike through').click()
	await expect(page.locator('.pdf-annotation-strikethrough').first()).toBeVisible()
	await selectPdfText(page, 24)
	await page.locator('.annotation-toolbar').getByTitle('Remove strikethrough').click()
	await expect(page.locator('.pdf-annotation-strikethrough')).toHaveCount(0)

	// Put the highlight back for the persistence checks below.
	await selectPdfText(page, 12)
	await page.locator('.annotation-color').first().click()
	await expect(page.locator('.pdf-annotation-highlight').first()).toBeVisible()

	// Select text again and attach a comment annotation.
	await selectPdfText(page, 24)
	await page.locator('.annotation-toolbar').getByTitle('Add note').click()
	await page.locator('.annotation-comment-popover .note-editor-textarea').fill('Important passage')
	await page.locator('.annotation-comment-popover .note-btn-save').click()
	await expect(page.locator('.pdf-annotation-marker')).toHaveCount(1)

	// The annotation panel lists it.
	await page.getByRole('button', { name: 'Toggle annotations' }).click()
	await expect(page.getByText('Important passage')).toBeVisible()

	expect(consoleErrors).toEqual([])

	await app.close()

	// Relaunch against the same data dir: library, file and annotations are still there.
	app = await launch()
	page = await app.firstWindow()
	await expect(page.getByText('fixture.pdf')).toBeVisible()

	await page.getByText('fixture.pdf').click()
	await expect(page.locator('.pdf-textlayer span').first()).toHaveText(/quick/)
	await expect(page.locator('.pdf-annotation-highlight').first()).toBeVisible()
	await expect(page.locator('.pdf-annotation-marker')).toHaveCount(1)

	// Annotations persist. Edit the comment from the marker, then delete via the panel.
	await page.locator('.pdf-annotation-marker').click()
	const commentPopover = page.locator('.annotation-comment-popover')
	await expect(commentPopover.locator('textarea')).toHaveValue('Important passage')
	await commentPopover.locator('textarea').fill('Revised note')
	await commentPopover.locator('.note-btn-save').click()
	await expect(page.locator('.annotation-comment-popover')).toHaveCount(0)

	await page.getByRole('button', { name: 'Toggle annotations' }).click()
	await expect(page.getByText('Revised note')).toBeVisible()
	const annotationItem = page.locator('.notes-item').filter({ hasText: 'Revised note' })
	await annotationItem.getByTitle('Delete annotation').click()
	await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
	await expect(page.getByText('Revised note')).toHaveCount(0)
	await expect(page.locator('.pdf-annotation-marker')).toHaveCount(0)

	// Deleting from the library removes the row and the bytes on disk.
	await page.getByTitle('Back to library').click()
	await expect(page.getByText('fixture.pdf')).toBeVisible()
	// Returning home refreshes the saved session so Resume appears without a reload.
	await expect(page.getByText('Last read: page 1')).toBeVisible()
	await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible()
	await page.getByRole('button', { name: 'Delete fixture.pdf' }).click()
	await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
	await expect(page.getByText('fixture.pdf')).toHaveCount(0)

	await app.close()

	const libraryDir = path.join(dataDir, 'library')
	expect(fs.readdirSync(libraryDir).filter((name) => name.endsWith('.pdf'))).toEqual([])
})

test('bookmarks remember a page and jump back to it', async () => {
	const bookmarkPdf = path.join(dataDir, 'bookmarked.pdf')
	writeFixturePdf(bookmarkPdf, ['First page text.', 'Second page text.'])

	const app = await launch()
	const page = await app.firstWindow()

	await expect(page.getByText('Drop a PDF here')).toBeVisible()
	await page.locator('input[type=file]').setInputFiles(bookmarkPdf)
	await expect(
		page.locator('.pdf-page-shell[data-page="1"] .pdf-textlayer span').first(),
	).toHaveText(/First/)

	// Move to the second page and bookmark it.
	await page.locator('.reader-pagebar').getByRole('button', { name: 'Next' }).click()
	await expect(
		page.locator('.pdf-page-shell[data-page="2"] .pdf-textlayer span').first(),
	).toHaveText(/Second/)

	await page.getByRole('button', { name: 'Bookmarks' }).click()
	await page.getByRole('menuitem', { name: 'Bookmark page 2' }).click()
	await expect(page.getByRole('menuitem', { name: /^Page 2/ })).toBeVisible()

	// Walk away, then use the bookmark to return to page 2.
	await page.locator('.reader-pagebar').getByRole('button', { name: 'Prev' }).click()
	await expect(
		page.locator('.pdf-page-shell[data-page="1"] .pdf-textlayer span').first(),
	).toHaveText(/First/)

	await page.getByRole('button', { name: 'Bookmarks' }).click()
	await page.getByRole('menuitem', { name: /^Page 2/ }).click()
	await expect(page.locator('.reader-page-input')).toHaveValue('2')

	// Deleting the bookmark empties the menu.
	await page.getByRole('button', { name: 'Bookmarks' }).click()
	await page.getByRole('button', { name: 'Delete bookmark for page 2' }).click()
	await expect(page.getByText('No bookmarks yet.')).toBeVisible()

	await app.close()
})

test('means explains a selection and saves it as a note', async () => {
	const app = await launch()
	const page = await app.firstWindow()
	const consoleErrors: string[] = []
	page.on('console', (message) => {
		if (message.type() === 'error') consoleErrors.push(message.text())
	})

	await expect(page.getByText('Drop a PDF here')).toBeVisible()
	await page.locator('input[type=file]').setInputFiles(pdfPath)
	await expect(page.locator('.pdf-textlayer span').first()).toHaveText(/quick/)

	// The card shows the helper's explanation and source; Escape dismisses it.
	await selectPdfText(page, 15)
	await page.locator('.annotation-toolbar').getByTitle('Explain meaning').click()
	const card = page.locator('.meaning-popover')
	await expect(card).toContainText('A fast reddish animal.')
	await expect(card).toContainText('Dictionary')
	await page.keyboard.press('Escape')
	await expect(card).toHaveCount(0)

	// Save the explanation as a note anchored to the same selection.
	const selected = await selectPdfText(page, 15)
	await page.locator('.annotation-toolbar').getByTitle('Explain meaning').click()
	await expect(card).toContainText('A fast reddish animal.')
	await card.getByRole('button', { name: 'Save as note' }).click()
	await expect(card).toHaveCount(0)
	await expect(page.locator('.pdf-annotation-marker')).toHaveCount(1)

	// The note highlight covers the selected words, not the whole line.
	const noteBox = await page.locator('.pdf-annotation-comment').first().boundingBox()
	if (!noteBox) throw new Error('saved note has no box')
	expect(noteBox.width).toBeLessThanOrEqual(selected.width + 12)
	expect(noteBox.height).toBeLessThanOrEqual(selected.height + 12)

	// Hovering the noted text shows the note without clicking the margin marker.
	const noted = await page.locator('.pdf-annotation-comment').first().boundingBox()
	if (!noted) throw new Error('noted text has no box')
	await page.mouse.move(noted.x + noted.width / 2, noted.y + noted.height / 2)
	const hoverCard = page.locator('.annotation-hover-card')
	await expect(hoverCard).toContainText('A fast reddish animal.')
	await page.mouse.move(2, 2)
	await expect(hoverCard).toHaveCount(0)

	await page.getByRole('button', { name: 'Toggle annotations' }).click()
	await expect(page.getByText('A fast reddish animal.')).toBeVisible()

	const externalResources = await page.evaluate(() =>
		performance
			.getEntriesByType('resource')
			.map((entry) => entry.name)
			.filter((name) => !name.startsWith('readr://app/')),
	)
	expect(externalResources).toEqual([])
	expect(consoleErrors).toEqual([])

	await app.close()
})
