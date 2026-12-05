import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import { writeFixturePdf } from './fixture'

let dataDir: string
let pdfPath: string

test.beforeAll(() => {
	dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readr-page-jump-'))
	pdfPath = path.join(dataDir, 'long.pdf')
	writeFixturePdf(
		pdfPath,
		Array.from({ length: 40 }, (_, i) => `Page ${i + 1} of the long fixture document.`),
	)
})

test.afterAll(() => {
	fs.rmSync(dataDir, { recursive: true, force: true })
})

test('typing a page number jumps after a pause, and Enter jumps at once', async () => {
	const app = await electron.launch({
		args: ['.', `--user-data-dir=${path.join(dataDir, 'user-data')}`],
		// ELECTRON_RENDERER_URL is inherited when a dev server is running (local);
		// CI has none and uses the freshly built renderer.
		env: { ...process.env, READR_DATA_DIR: dataDir },
	})
	const page = await app.firstWindow()
	await expect(page.getByText('Drop a PDF here')).toBeVisible()
	await page.locator('input[type=file]').setInputFiles(pdfPath)
	await expect(page.locator('.pdf-page-shell canvas').first()).toBeVisible()

	const input = page.locator('.reader-page-input')
	expect(await input.inputValue()).toBe('1')

	const visible = (target: number) =>
		page.evaluate((n) => {
			const scroll = document.querySelector('.reader-scroll-area')
			const shell = document.querySelector(`.pdf-page-shell[data-page="${n}"]`)
			if (!scroll || !shell) return false
			const a = scroll.getBoundingClientRect()
			const b = shell.getBoundingClientRect()
			return b.top < a.bottom && b.bottom > a.top
		}, target)

	// Fast typing must replace the selected page number, not append to it.
	await input.click()
	await page.keyboard.type('20')
	expect(await input.inputValue()).toBe('20')

	// No Enter: the one-second pause does the jump.
	await page.waitForTimeout(1400)
	expect(await input.inputValue()).toBe('20')
	expect(await visible(20)).toBe(true)

	// The settled number stays selected, so the next digits replace it…
	await page.keyboard.type('35')
	expect(await input.inputValue()).toBe('35')
	// …and Enter lands immediately.
	await page.keyboard.press('Enter')
	await page.waitForTimeout(400)
	expect(await input.inputValue()).toBe('35')
	expect(await visible(35)).toBe(true)

	// Pausing between digits resets the timer: 3 → wait → 0 must settle on 30, not 3.
	await input.click()
	await page.keyboard.type('3')
	await page.waitForTimeout(400)
	await page.keyboard.type('0')
	await page.waitForTimeout(1400)
	expect(await input.inputValue()).toBe('30')
	expect(await visible(30)).toBe(true)

	await app.close()
})
