import '@fontsource/caprasimo/400.css'
import '@fontsource/figtree/400.css'
import '@fontsource/figtree/500.css'
import '@fontsource/figtree/600.css'
import '@fontsource/figtree/700.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './globals.css'

// Applies the saved theme before React paints, so there is no flash.
try {
	const saved = localStorage.getItem('readr.theme')
	const theme = saved === 'light' || saved === 'sepia' || saved === 'dark' ? saved : 'light'
	document.documentElement.dataset.theme = theme
} catch {
	document.documentElement.dataset.theme = 'light'
}

const container = document.getElementById('root')
if (!container) throw new Error('Missing #root element')

createRoot(container).render(
	<StrictMode>
		<App />
	</StrictMode>,
)
