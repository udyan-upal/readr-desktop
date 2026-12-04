#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'node_modules/electron/dist/Electron.app')
const cacheRoot = path.join(root, 'node_modules/.cache/readr-electron')
// The folder name drives the Dock tooltip on macOS; keep it readr.app.
const target = path.join(cacheRoot, 'readr.app')
const executable = path.join(target, 'Contents/MacOS/Electron')
const icon = path.join(root, 'build/icon.icns')
const plist = path.join(target, 'Contents/Info.plist')
const marker = path.join(cacheRoot, 'prepared.json')

function electronVersion() {
	try {
		const pkg = JSON.parse(
			fs.readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8'),
		)
		return pkg.version ?? 'unknown'
	} catch {
		return 'unknown'
	}
}

function upToDate() {
	if (!fs.existsSync(executable) || !fs.existsSync(marker)) return false
	try {
		const saved = JSON.parse(fs.readFileSync(marker, 'utf8'))
		return saved.version === electronVersion() && saved.iconMtimeMs === fs.statSync(icon).mtimeMs
	} catch {
		return false
	}
}

function prepare() {
	fs.rmSync(cacheRoot, { recursive: true, force: true })
	fs.mkdirSync(cacheRoot, { recursive: true })

	try {
		execFileSync('cp', ['-cR', source, target])
	} catch {
		execFileSync('cp', ['-R', source, target])
	}

	fs.copyFileSync(icon, path.join(target, 'Contents/Resources/readr.icns'))
	for (const [key, value] of [
		['CFBundleName', 'readr'],
		['CFBundleDisplayName', 'readr'],
		['CFBundleIdentifier', 'app.readr.desktop'],
		['CFBundleIconFile', 'readr.icns'],
	]) {
		execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist])
	}

	execFileSync('codesign', ['--force', '--deep', '--sign', '-', target], { stdio: 'ignore' })
	fs.writeFileSync(
		marker,
		JSON.stringify({ version: electronVersion(), iconMtimeMs: fs.statSync(icon).mtimeMs }),
	)
}

// macOS is the only supported target. Print the binary so the scripts can set
// ELECTRON_EXEC_PATH; print nothing to fall back to the stock Electron.app.
if (process.platform === 'darwin') {
	try {
		if (!upToDate()) {
			process.stderr.write('readr: preparing the development app bundle…\n')
			prepare()
		}
		process.stdout.write(executable)
	} catch (error) {
		process.stderr.write(
			'readr: could not brand the development Electron.app; using the stock bundle.\n',
		)
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
	}
}
