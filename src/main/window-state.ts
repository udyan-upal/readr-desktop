import fs from 'node:fs'
import path from 'node:path'
import { type BrowserWindow, screen } from 'electron'

export interface WindowState {
	x?: number
	y?: number
	width: number
	height: number
	maximized?: boolean
}

const DEFAULT_STATE: WindowState = { width: 1280, height: 860 }

function stateFile(dataDir: string): string {
	return path.join(dataDir, 'window-state.json')
}

function isVisibleOnSomeDisplay(state: WindowState): boolean {
	const { x, y, width, height } = state
	if (x == null || y == null) return true
	return screen.getAllDisplays().some(({ workArea }) => {
		const horizontallyVisible = x + width > workArea.x && x < workArea.x + workArea.width
		const verticallyVisible = y + height > workArea.y && y < workArea.y + workArea.height
		return horizontallyVisible && verticallyVisible
	})
}

export function loadWindowState(dataDir: string): WindowState {
	try {
		const parsed = JSON.parse(fs.readFileSync(stateFile(dataDir), 'utf8')) as Partial<WindowState>
		const width = Number(parsed.width)
		const height = Number(parsed.height)
		if (!Number.isFinite(width) || !Number.isFinite(height) || width < 400 || height < 300) {
			return { ...DEFAULT_STATE }
		}
		const state: WindowState = {
			width: Math.round(width),
			height: Math.round(height),
			x: Number.isFinite(Number(parsed.x)) ? Math.round(Number(parsed.x)) : undefined,
			y: Number.isFinite(Number(parsed.y)) ? Math.round(Number(parsed.y)) : undefined,
			maximized: parsed.maximized === true,
		}
		return isVisibleOnSomeDisplay(state) ? state : { ...DEFAULT_STATE }
	} catch {
		return { ...DEFAULT_STATE }
	}
}

export function saveWindowState(dataDir: string, window: BrowserWindow): void {
	try {
		const maximized = window.isMaximized()
		const bounds = maximized ? window.getNormalBounds() : window.getBounds()
		const state: WindowState = {
			x: bounds.x,
			y: bounds.y,
			width: bounds.width,
			height: bounds.height,
			maximized,
		}
		fs.mkdirSync(dataDir, { recursive: true })
		fs.writeFileSync(stateFile(dataDir), JSON.stringify(state, null, '\t'))
	} catch {
		// Window state is a convenience; never let it break shutdown.
	}
}
