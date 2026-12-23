import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import initSql from './migrations/0001_init.sql?raw'
import annotationsSql from './migrations/0002_annotations.sql?raw'
import bookmarksSql from './migrations/0003_bookmarks.sql?raw'
import librarySourcesSql from './migrations/0004_library_sources.sql?raw'

export type Db = Database.Database

interface Migration {
	version: number
	sql: string
}

const MIGRATIONS: Migration[] = [
	{ version: 1, sql: initSql },
	{ version: 2, sql: annotationsSql },
	{ version: 3, sql: bookmarksSql },
	{ version: 4, sql: librarySourcesSql },
]

function currentVersion(db: Db): number {
	return db.pragma('user_version', { simple: true }) as number
}

/** Applies pending migrations. Safe to call repeatedly; version lives in `PRAGMA user_version`. */
export function migrate(db: Db): void {
	for (const migration of MIGRATIONS) {
		if (migration.version <= currentVersion(db)) continue
		db.transaction(() => {
			db.exec(migration.sql)
			db.pragma(`user_version = ${migration.version}`)
		})()
	}
}

/** Opens (creating if needed) the app database inside `dataDir`, migrated and ready. */
export function openDatabase(dataDir: string): Db {
	fs.mkdirSync(dataDir, { recursive: true })
	const db = new Database(path.join(dataDir, 'readr.db'))
	db.pragma('journal_mode = WAL')
	db.pragma('foreign_keys = ON')
	migrate(db)
	return db
}
