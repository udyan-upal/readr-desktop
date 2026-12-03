import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type ElectronApplication, _electron as electron, expect, test } from '@playwright/test'
import { writeFixturePdf } from './fixture'

let dataDir: string
let pdfPath: string

test.beforeAll(() => {
	dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readr-desktop-e2e-'))
	pdfPath = path.join(dataDir, 'fixture.pdf')
	writeFixturePdf(pdfPath)
})

test.afterAll(() => {
	fs.rmSync(dataDir, { recursive: true, force: true })
})

async function launch(): Promise<ElectronApplication> {
	return electron.launch({
		args: ['.'],
		env: { ...process.env, READR_DATA_DIR: dataDir },
	})
}

test('upload → first page renders → note saves → data survives relaunch', async () => {
	let app = await launch()
	let page = await app.firstWindow()
	const consoleErrors: string[] = []
	page.on('console', (message) => {
		if (message.type() === 'error') consoleErrors.push(message.text())
	})

	await expect(page.getByText('Drop a PDF here')).toBeVisible()

	await page.locator('input[type=file]').setInputFiles(pdfPath)

	// pdf.js renders the first page and the text layer through the custom protocol.
	await expect(page.locator('.pdf-page-shell canvas').first()).toBeVisible()
	await expect(page.locator('.pdf-textlayer span').first()).toHaveText(/quick/)

	// The renderer must only ever talk to its own readr://app origin.
	const externalResources = await page.evaluate(() =>
		performance
			.getEntriesByType('resource')
			.map((entry) => entry.name)
			.filter((name) => !name.startsWith('readr://app/')),
	)
	expect(externalResources).toEqual([])

	// Add a note on the first text line.
	await page.locator('.note-hover-zone').first().hover()
	await page.locator('.note-add-btn').first().click()
	await page.locator('.note-editor-textarea').fill('Remember this line')
	await page.locator('.note-btn-save').click()
	await expect(page.locator('.note-marker')).toHaveCount(1)
	expect(consoleErrors).toEqual([])

	await app.close()

	// Relaunch against the same data dir: library, file and note are still there.
	app = await launch()
	page = await app.firstWindow()
	await expect(page.getByText('fixture.pdf')).toBeVisible()

	await page.getByText('fixture.pdf').click()
	await expect(page.locator('.pdf-textlayer span').first()).toHaveText(/quick/)
	await expect(page.locator('.note-marker')).toHaveCount(1)

	// Deleting from the library removes the row and the bytes on disk.
	await page.getByTitle('Back to home').click()
	await expect(page.getByText('fixture.pdf')).toBeVisible()
	await page.getByRole('button', { name: 'Delete fixture.pdf' }).click()
	await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
	await expect(page.getByText('fixture.pdf')).toHaveCount(0)

	await app.close()

	const libraryDir = path.join(dataDir, 'library')
	expect(fs.readdirSync(libraryDir).filter((name) => name.endsWith('.pdf'))).toEqual([])
})
