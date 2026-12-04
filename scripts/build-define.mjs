// Builds the native meaning helper as a universal (arm64 + x86_64) macOS binary.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'native', 'readr-define', 'main.swift')
const outDir = path.join(root, 'native', 'build')
const output = path.join(outDir, 'readr-define')
const MIN_MACOS = '13.0'

function upToDate() {
	if (!fs.existsSync(output)) return false
	return fs.statSync(output).mtimeMs >= fs.statSync(source).mtimeMs
}

if (process.platform !== 'darwin') {
	process.stderr.write('readr-define: skipped (macOS only)\n')
	process.exit(0)
}

if (upToDate() && !process.argv.includes('--force')) process.exit(0)

fs.mkdirSync(outDir, { recursive: true })
const slices = []
for (const arch of ['arm64', 'x86_64']) {
	const slice = path.join(outDir, `readr-define-${arch}`)
	execFileSync(
		'xcrun',
		['swiftc', '-O', '-target', `${arch}-apple-macos${MIN_MACOS}`, source, '-o', slice],
		{ stdio: 'inherit' },
	)
	slices.push(slice)
}
execFileSync('xcrun', ['lipo', '-create', ...slices, '-output', output], { stdio: 'inherit' })
for (const slice of slices) fs.rmSync(slice)
execFileSync('codesign', ['--force', '--sign', '-', output], { stdio: 'inherit' })
process.stdout.write(`readr-define: built ${path.relative(root, output)}\n`)
