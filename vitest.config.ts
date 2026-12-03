import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	resolve: {
		alias: {
			'@': resolve(__dirname, 'src/renderer'),
			'@shared': resolve(__dirname, 'src/shared'),
		},
	},
	test: {
		include: ['tests/main/**/*.test.ts'],
		environment: 'node',
		testTimeout: 20_000,
	},
})
