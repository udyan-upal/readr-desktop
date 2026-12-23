/**
 * Code points a PDF font emits when a glyph has no usable ToUnicode mapping.
 * Broken fonts in the wild leave ligatures (`fi`, `fl`, `Th`) as NUL or
 * private-use characters, so an extracted word silently loses letters:
 * "first" comes back as "\u0000rst", "The" as "\uE053" + "e".
 */
const HOLE_SOURCE = '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F\\uE000-\\uF8FF\\uFFFD]'

const HOLE_ONE = new RegExp(HOLE_SOURCE)
const HOLE_ALL = new RegExp(HOLE_SOURCE, 'g')

/** True when the text carries a control or private-use code point instead of letters. */
export function hasHole(text: string): boolean {
	return HOLE_ONE.test(text)
}

/** Unicode typographic ligatures (ﬁ ﬂ ﬀ ﬃ ﬄ ﬅ ﬆ) that TTS reads poorly. */
const UNICODE_LIGATURE = /[\uFB00-\uFB06]/
/** A PDF text item that is only a ligature glyph, split off from its word. */
const STANDALONE_LIGATURE = /^(?:ff|fi|fl|ffi|ffl)$/i

/** True when a page has holes, ligature characters, or split ligature tokens to repair. */
export function needsWordRepair(words: string[]): boolean {
	return words.some(
		(word) => hasHole(word) || UNICODE_LIGATURE.test(word) || STANDALONE_LIGATURE.test(word.trim()),
	)
}

/** Position of the first hole, or -1. */
export function holeIndex(text: string): number {
	return text.search(HOLE_ONE)
}

/** Remove every hole, leaving the readable remainder of the word. */
export function stripHoles(text: string): string {
	return text.replace(HOLE_ALL, '')
}

/** Replace every hole, e.g. with the ligature most likely to belong there. */
export function replaceHoles(text: string, replacement: string): string {
	return text.replace(HOLE_ALL, replacement)
}

const CONTROL_SOURCE = '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]'
const CONTROL_ALL = new RegExp(CONTROL_SOURCE, 'g')

/** Drop C0 controls: XML 1.0 forbids them, and one stray NUL fails a whole TTS clip. */
export function stripControl(text: string): string {
	return text.replace(CONTROL_ALL, '')
}
