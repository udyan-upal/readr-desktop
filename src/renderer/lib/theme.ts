export type Theme = 'light' | 'sepia' | 'dark'

export const THEMES: { value: Theme; label: string; swatch: string; ring: string }[] = [
	{ value: 'light', label: 'Light', swatch: '#f5ead8', ring: 'rgba(32,30,29,0.2)' },
	{ value: 'sepia', label: 'Sepia', swatch: '#efe0c4', ring: 'rgba(46,43,37,0.24)' },
	{ value: 'dark', label: 'Dark', swatch: '#201e1d', ring: 'rgba(249,244,237,0.28)' },
]

/** The theme already applied to the document, if any. */
export function readTheme(): Theme {
	if (typeof document === 'undefined') return 'light'
	const theme = document.documentElement.dataset.theme
	return theme === 'sepia' || theme === 'dark' ? theme : 'light'
}

/** Apply a theme for this page and remember it for the next launch. */
export function applyTheme(theme: Theme): void {
	document.documentElement.dataset.theme = theme
	try {
		localStorage.setItem('readr.theme', theme)
	} catch {
		// storage blocked — the theme still applies for this page
	}
}
