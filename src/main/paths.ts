import path from 'node:path'
import { app } from 'electron'

export const DATA_DIR_ENV = 'READR_DATA_DIR'
export const DB_FILENAME = 'readr.db'
export const LIBRARY_DIRNAME = 'library'

/** `~/.readr-desktop`, or `READR_DATA_DIR` for tests/dev overrides. */
export function resolveDataDir(): string {
	const override = process.env[DATA_DIR_ENV]
	if (override?.trim()) return path.resolve(override)
	return path.join(app.getPath('home'), '.readr-desktop')
}

export function resolveLibraryDir(dataDir: string): string {
	return path.join(dataDir, LIBRARY_DIRNAME)
}
