import fs from 'node:fs/promises'
import path from 'node:path'
import type { OpenPdfPayload } from '@shared/types'
import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell } from 'electron'
import { installMenu } from './menu'
import { resolveDataDir, resolveDefineBinary, resolveLibraryDir } from './paths'
import { installProtocolHandler, registerPrivilegedScheme } from './protocol'
import { createRouter } from './router'
import { createArticleImporter } from './services/article'
import { openDatabase } from './services/db'
import { createDefineRunner } from './services/define'
import { loadWindowState, saveWindowState, type WindowState } from './window-state'

registerPrivilegedScheme()
// The dev binary is Electron.app, so name the process before the app menu is built.
app.setName('readr')

let mainWindow: BrowserWindow | null = null
let pendingPdfPath: string | null = null
let dataDir = ''
let windowState: WindowState = { width: 1280, height: 860 }

if (!app.requestSingleInstanceLock()) {
	app.quit()
} else {
	start()
}

function start(): void {
	const devServerUrl = process.env.ELECTRON_RENDERER_URL
	dataDir = resolveDataDir()
	windowState = loadWindowState(dataDir)

	const libraryDir = resolveLibraryDir(dataDir)
	const db = openDatabase(dataDir)
	const ctx = {
		db,
		libraryDir,
		define: createDefineRunner(resolveDefineBinary()),
		article: createArticleImporter(),
	}

	const router = createRouter({
		ctx,
		rendererDir: path.join(__dirname, '../renderer'),
		devServerUrl,
	})

	app.on('second-instance', () => {
		if (!mainWindow) return
		if (mainWindow.isMinimized()) mainWindow.restore()
		mainWindow.focus()
	})

	// macOS delivers Finder "Open With" here, sometimes before `whenReady`.
	app.on('open-file', (event, filePath) => {
		event.preventDefault()
		if (!app.isReady() || !mainWindow) {
			pendingPdfPath = filePath
			return
		}
		void deliverPdfFile(filePath)
	})

	app.whenReady().then(() => {
		// Packaged builds get their icon from the bundle; in dev the Dock would show Electron's.
		if (process.platform === 'darwin' && !app.isPackaged) {
			const icon = nativeImage.createFromPath(path.join(app.getAppPath(), 'build/icon.png'))
			if (!icon.isEmpty()) app.dock?.setIcon(icon)
		}

		installProtocolHandler(router)
		installMenu({
			openPdf: () => {
				void openPdfFromDialog()
			},
		})

		ipcMain.handle('dialog:open-pdf', async () => {
			const picked = await pickPdfFile()
			if (!picked) return null
			return readPdfPayload(picked)
		})

		createWindow()
		openArgvPdf()

		app.on('activate', () => {
			if (BrowserWindow.getAllWindows().length === 0) createWindow()
		})
	})

	app.on('window-all-closed', () => {
		if (process.platform !== 'darwin') app.quit()
	})

	app.on('before-quit', () => {
		if (mainWindow) saveWindowState(dataDir, mainWindow)
	})
}

function createWindow(): void {
	windowState = loadWindowState(dataDir)
	const window = new BrowserWindow({
		width: windowState.width,
		height: windowState.height,
		x: windowState.x,
		y: windowState.y,
		minWidth: 860,
		minHeight: 600,
		show: false,
		backgroundColor: '#f5ead8',
		title: 'readr',
		titleBarStyle: 'hiddenInset',
		trafficLightPosition: { x: 20, y: 22 },
		webPreferences: {
			preload: path.join(__dirname, '../preload/index.js'),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			webSecurity: true,
		},
	})
	mainWindow = window

	const sendFullscreenState = () => {
		if (window.isDestroyed()) return
		window.webContents.send('window:fullscreen', window.isFullScreen())
	}
	// Fullscreen hides the traffic lights, so the renderer drops their reserved space.
	window.on('enter-full-screen', sendFullscreenState)
	window.on('leave-full-screen', sendFullscreenState)
	window.webContents.once('did-finish-load', sendFullscreenState)

	if (windowState.maximized) window.maximize()

	window.once('ready-to-show', () => window.show())
	window.on('close', () => saveWindowState(dataDir, window))
	window.on('closed', () => {
		if (mainWindow === window) mainWindow = null
	})

	// Never let the renderer navigate away from the app; web links go to the browser.
	window.webContents.on('will-navigate', (event, url) => {
		if (url.startsWith('readr://app/')) return
		event.preventDefault()
		if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
	})
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
		return { action: 'deny' }
	})

	void window.loadURL('readr://app/')

	if (pendingPdfPath) {
		const filePath = pendingPdfPath
		pendingPdfPath = null
		void deliverPdfFile(filePath)
	}
}

async function pickPdfFile(): Promise<string | null> {
	const window = BrowserWindow.getFocusedWindow() ?? mainWindow
	const options = {
		title: 'Open PDF',
		properties: ['openFile' as const],
		filters: [{ name: 'PDF documents', extensions: ['pdf'] }],
	}
	const result = window
		? await dialog.showOpenDialog(window, options)
		: await dialog.showOpenDialog(options)
	if (result.canceled || !result.filePaths[0]) return null
	return result.filePaths[0]
}

async function readPdfPayload(filePath: string): Promise<OpenPdfPayload> {
	const buffer = await fs.readFile(filePath)
	const bytes = buffer.buffer.slice(
		buffer.byteOffset,
		buffer.byteOffset + buffer.byteLength,
	) as ArrayBuffer
	return { name: path.basename(filePath), data: bytes }
}

async function deliverPdfFile(filePath: string): Promise<void> {
	const payload = await readPdfPayload(filePath)
	if (!mainWindow) createWindow()
	const window = mainWindow
	if (!window) return
	const send = () => window.webContents.send('pdf:open', payload)
	if (window.webContents.isLoadingMainFrame()) {
		window.webContents.once('did-finish-load', send)
	} else {
		send()
	}
}

async function openPdfFromDialog(): Promise<void> {
	const picked = await pickPdfFile()
	if (picked) await deliverPdfFile(picked)
}

/** `open -a readr file.pdf` and CLI launches pass the file as an argument. */
function openArgvPdf(): void {
	const fromArgv = process.argv.find((arg) => arg.toLowerCase().endsWith('.pdf'))
	if (fromArgv) void deliverPdfFile(fromArgv)
}
