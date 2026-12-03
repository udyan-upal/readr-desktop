import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

const rendererAlias = {
	'@': resolve(__dirname, 'src/renderer'),
	'@shared': resolve(__dirname, 'src/shared'),
}

export default defineConfig({
	main: {
		plugins: [externalizeDepsPlugin()],
		resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
	},
	preload: {
		plugins: [externalizeDepsPlugin()],
	},
	renderer: {
		// A fixed port keeps the dev HMR socket reachable from the readr:// origin.
		server: { port: 5173, strictPort: true, hmr: { host: 'localhost', port: 5173 } },
		resolve: { alias: rendererAlias },
		plugins: [react()],
	},
})
