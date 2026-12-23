import { describe, expect, it } from 'vitest'
import { repairPageWords } from '../../src/main/api/repair-words'
import { repairWords } from '../../src/main/services/textRepair'
import { hasHole, needsWordRepair } from '../../src/shared/text'

// The system word list only keeps base forms, which is what the stemmer handles.
const dictionary = new Set([
	'brief',
	'briefing',
	'conflict',
	'conflicts',
	'field',
	'fields',
	'first',
	'five',
	'flat',
	'fled',
	'flee',
	'fleeing',
	'flow',
	'flowed',
	'rifle',
	'rifles',
	'scientific',
	'stifle',
	'stifling',
	'the',
	'then',
	'there',
	'these',
	'they',
	'this',
])

describe('repairWords', () => {
	it('fills a ligature hole with the letters that spell a real word', () => {
		expect(repairWords(['con\u0000icts'], dictionary)).toEqual({
			words: ['conflicts'],
			glue: [false],
		})
		expect(repairWords(['\u0000rst', 'rule'], dictionary).words).toEqual(['first', 'rule'])
	})

	it('splits a ligature run into its word and glues the remainder back on', () => {
		const repaired = repairWords(['\uE053', 'e', 'Dutch'], dictionary)
		expect(repaired.words).toEqual(['Th', 'e', 'Dutch'])
		expect(repaired.glue).toEqual([false, true, false])
	})

	it('matches the capitalisation the surrounding text implies', () => {
		const dict = new Set(['the', 'find'])
		// After a footnote marker, a sentence starts: capitalise.
		expect(repairWords(['41', '\u0000', 'e'], dict).words).toEqual(['41', 'Th', 'e'])
		// Mid-sentence, keep it lowercase.
		expect(repairWords(['may', '\u0000', 'nd'], dict).words).toEqual(['may', 'fi', 'nd'])
	})

	it('closes a word whose ligature glyph sits between two fragments', () => {
		const dict = new Set(['different', 'conflicts', 'offer'])
		const split = repairWords(['di', '\u0000', 'erent'], dict)
		expect(split.words).toEqual(['di', 'ff', 'erent'])
		expect(split.glue).toEqual([false, true, true])
		expect(repairWords(['con', '\u0000', 'icts'], dict).words).toEqual(['con', 'fl', 'icts'])
		expect(repairWords(['o', '\u0000', 'er'], dict).words).toEqual(['o', 'ff', 'er'])
	})

	it('picks the initial ligature that spells the most words', () => {
		// "Th" fits every one of these; "Wh", "Sh", "Ch" fit none.
		const words = ['\uE053', 'ey', 'ere', 'is', 'at']
		expect(repairWords(words, dictionary).words).toEqual(['Th', 'ey', 'ere', 'is', 'at'])
	})

	it('keeps the common "Th" reading unless another clearly explains more', () => {
		const dict = new Set(['the', 'she', 'share'])
		// "Sh" fits one extra word here, which is not enough evidence to abandon "Th".
		const words = ['\uE053', 'e', '\uE053', 'are']
		expect(repairWords(words, dict).words.slice(0, 2)).toEqual(['Th', 'e'])
		// Many words only "Sh" explains do justify switching.
		const many = ['\uE053', 'are', '\uE053', 'are', '\uE053', 'are', '\uE053', 'are']
		expect(repairWords(many, dict).words[0]).toBe('Sh')
	})

	it('drops a symbol glyph that cannot start a word', () => {
		expect(repairWords(['\uF0B7', 'Item'], dictionary).words).toEqual(['', 'Item'])
	})

	it('never invents letters for icons, numbers or non-Latin text', () => {
		const dict = new Set(['shover', 'the', 'page'])
		// A bullet glyph before a capitalised word must not become "ShOver".
		expect(repairWords(['\uF0B7', 'Over'], dict).words).toEqual(['', 'Over'])
		// A glyph before a number is decoration, not a ligature.
		expect(repairWords(['\u0000', '0004'], dict).words).toEqual(['', '0004'])
		// A glyph before Bengali text stays out of the word entirely.
		expect(repairWords(['\u0000', 'রলওেয়'], dict).words).toEqual(['', 'রলওেয়'])
		// A hole inside a Bengali word is stripped, never filled with "fi".
		expect(repairWords(['ে\u0000'], dict).words[0]).toBe('ে')
	})

	it('never returns a control or private-use character', () => {
		const repaired = repairWords(['zq\u0000x', 'ok'], dictionary)
		expect(hasHole(repaired.words[0] ?? '')).toBe(false)
	})

	it('guesses ligature letters only in text the word list covers', () => {
		const english = new Set(['the', 'is', 'world'])
		const page = ['The', 'is', 'world', 'Male\u0000carum']
		// English page: a proper noun gets the likely ligature back.
		expect(repairWords(page, english).words[3]).toBe('Maleficarum')
		// German page: unknown words are stripped, never filled with "fi".
		const german = new Set(['the', 'is'])
		const germanPage = ['Stra\u0000e', 'und', 'die', 'Leute']
		expect(repairWords(germanPage, german).words[0]).toBe('Strae')
	})

	it('glues standalone ligature tokens split out of a word', () => {
		const dict = new Set([
			'different',
			'insufficient',
			'difficulty',
			'effects',
			'first',
			'the',
			'way',
		])
		const split = repairWords(
			['But', 'insu', 'ffi', 'cient.', 'For', 'di', 'ff', 'erent', 'way.'],
			dict,
		)
		expect(split.words).toEqual([
			'But',
			'insu',
			'ffi',
			'cient.',
			'For',
			'di',
			'ff',
			'erent',
			'way.',
		])
		expect(split.glue).toEqual([false, false, true, true, false, false, true, true, false])
		expect(repairWords(['di', 'ffi', 'culty', 'and', 'e', 'ff', 'ects.'], dict).glue).toEqual([
			false,
			true,
			true,
			false,
			false,
			true,
			true,
		])
		// A ligature token at the start of a word still merges with the next fragment.
		const initial = repairWords(['the', 'fi', 'rst', 'rule'], dict)
		expect(initial.words).toEqual(['the', 'fi', 'rst', 'rule'])
		expect(initial.glue).toEqual([false, false, true, false])
		// An unknown/informal word ("diffs") still glues, while a complete word
		// before an initial ligature ("the" + "fi" + "rst") does not become "thefirst".
		const diff = repairWords(['di', 'ff', 's', 'as', 'you', 'go'], dict)
		expect(diff.words).toEqual(['di', 'ff', 's', 'as', 'you', 'go'])
		expect(diff.glue).toEqual([false, true, true, false, false, false])
		const initialAfterKnown = repairWords(['the', 'fi', 'rst'], dict)
		expect(initialAfterKnown.glue).toEqual([false, false, true])
	})

	it('expands Unicode ligature characters', () => {
		const repaired = repairWords(['insu\uFB03cient', 'di\uFB00erent'], dictionary)
		expect(repaired.words).toEqual(['insufficient', 'different'])
		expect(repaired.glue).toEqual([false, false])
		expect(needsWordRepair(['di\uFB00erent'])).toBe(true)
		expect(needsWordRepair(['insu', 'ffi', 'cient'])).toBe(true)
		expect(needsWordRepair(['The', 'first', 'rule'])).toBe(false)
	})

	it('leaves clean words untouched', () => {
		const input = ['The', 'first', 'rule']
		expect(repairWords(input, dictionary)).toEqual({ words: input, glue: [false, false, false] })
	})

	it('falls back to stripping holes when no word list is available', () => {
		expect(repairWords(['con\u0000icts'], new Set()).words).toEqual(['conicts'])
	})
})

describe('POST /api/repair-words', () => {
	const ctx = { db: null as never, libraryDir: '' }
	const post = (body: unknown): Request =>
		new Request('readr://app/api/repair-words', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
		})

	it('rejects malformed bodies', async () => {
		expect((await repairPageWords(post({}), ctx)).status).toBe(400)
		expect((await repairPageWords(post({ words: 'nope' }), ctx)).status).toBe(400)
		expect((await repairPageWords(post({ words: [1, 2] }), ctx)).status).toBe(400)
	})

	it('returns one entry per word in the same order', async () => {
		const res = await repairPageWords(post({ words: ['The', 'first', 'rule'] }), ctx)
		expect(res.status).toBe(200)
		const data = (await res.json()) as { words: string[]; glue: boolean[] }
		expect(data.words).toEqual(['The', 'first', 'rule'])
		expect(data.glue).toEqual([false, false, false])
	})
})
