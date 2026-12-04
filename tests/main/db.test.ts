import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/main/services/db'
import { cleanup, makeTempDir } from './helpers'

let dir: string | null = null

afterEach(() => {
	if (dir) cleanup(dir)
	dir = null
})

describe('database', () => {
	it('creates the schema and is idempotent across reopens', () => {
		dir = makeTempDir()
		const db = openDatabase(dir)

		const tables = db
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
			.all() as { name: string }[]
		expect(tables.map((t) => t.name)).toEqual(
			expect.arrayContaining([
				'pdfs',
				'reading_sessions',
				'pdf_notes',
				'pdf_annotations',
				'pdf_bookmarks',
			]),
		)
		expect(db.pragma('user_version', { simple: true })).toBe(3)
		expect(db.pragma('journal_mode', { simple: true })).toBe('wal')

		db.prepare('INSERT INTO pdfs (path, name, size, created_at) VALUES (?, ?, ?, ?)').run(
			'1-a.pdf',
			'a.pdf',
			10,
			new Date().toISOString(),
		)
		db.close()

		const reopened = openDatabase(dir)
		expect(reopened.pragma('user_version', { simple: true })).toBe(3)
		const row = reopened.prepare('SELECT name FROM pdfs WHERE path = ?').get('1-a.pdf') as {
			name: string
		}
		expect(row.name).toBe('a.pdf')
		reopened.close()
	})

	it('cascades deletes from pdfs to sessions and notes', () => {
		dir = makeTempDir()
		const db = openDatabase(dir)
		const createdAt = new Date().toISOString()

		db.prepare('INSERT INTO pdfs (path, name, size, created_at) VALUES (?, ?, ?, ?)').run(
			'2-b.pdf',
			'b.pdf',
			42,
			createdAt,
		)
		db.prepare(
			`INSERT INTO reading_sessions (pdf_path, pdf_name, current_page, word_index, voice, rate, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
		).run('2-b.pdf', 'b.pdf', 3, 12, 'en-US-EmmaNeural', '+0%', createdAt)
		db.prepare(
			`INSERT INTO pdf_notes (id, pdf_path, page_number, note_text, line_y, word_index)
			VALUES (?, ?, ?, ?, ?, ?)`,
		).run('note-1', '2-b.pdf', 1, 'hello', 120, 4)
		db.prepare(
			`INSERT INTO pdf_annotations
				(id, pdf_path, page_number, start_word, end_word, type, color, text, comment)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run('ann-1', '2-b.pdf', 1, 0, 3, 'highlight', '#f5c84c', 'hello there', null)
		db.prepare('INSERT INTO pdf_bookmarks (id, pdf_path, page_number) VALUES (?, ?, ?)').run(
			'bookmark-1',
			'2-b.pdf',
			3,
		)

		expect(db.prepare('SELECT COUNT(*) AS n FROM reading_sessions').get()).toEqual({ n: 1 })
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_notes').get()).toEqual({ n: 1 })
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_annotations').get()).toEqual({ n: 1 })
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_bookmarks').get()).toEqual({ n: 1 })

		db.prepare('DELETE FROM pdfs WHERE path = ?').run('2-b.pdf')

		expect(db.prepare('SELECT COUNT(*) AS n FROM reading_sessions').get()).toEqual({ n: 0 })
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_notes').get()).toEqual({ n: 0 })
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_annotations').get()).toEqual({ n: 0 })
		expect(db.prepare('SELECT COUNT(*) AS n FROM pdf_bookmarks').get()).toEqual({ n: 0 })
		db.close()
	})

	it('rejects notes that reference a missing pdf', () => {
		dir = makeTempDir()
		const db = openDatabase(dir)
		expect(() =>
			db
				.prepare(
					`INSERT INTO pdf_notes (id, pdf_path, page_number, note_text, line_y, word_index)
					VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.run('n', 'missing.pdf', 1, 'x', 1, 0),
		).toThrow(/FOREIGN KEY/i)
		db.close()
	})

	it('keeps the database inside the data directory', () => {
		dir = makeTempDir()
		const db = openDatabase(dir)
		db.close()
		expect(fs.existsSync(path.join(dir, 'readr.db'))).toBe(true)
	})
})
