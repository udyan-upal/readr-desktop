import type { Word } from '@shared/types'

/** Join measured words back into text, honouring ligature runs that lost their space. */
export function wordsToText(words: Word[]): string {
	let text = ''
	for (const word of words) {
		if (!word.text) continue
		if (text && !word.glue) text += ' '
		text += word.text
	}
	return text
}

/** The word a run starts at: a resumed chunk must not begin mid-ligature ("e" of "The"). */
export function startOfRun(words: Word[], index: number): number {
	let start = Math.max(0, Math.min(index, words.length - 1))
	while (start > 0 && words[start]?.glue) start--
	return start
}
