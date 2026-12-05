import { describe, expect, it } from 'vitest'
import { startOfRun, wordsToText } from '../../src/shared/words'

const word = (text: string, index: number, glue?: boolean) => ({ text, index, glue })

describe('wordsToText', () => {
	it('joins measured words with single spaces', () => {
		expect(wordsToText([word('The', 0), word('first', 1), word('rule', 2)])).toBe('The first rule')
	})

	it('does not insert a space into a repaired ligature run', () => {
		expect(wordsToText([word('Th', 0), word('e', 1, true), word('Dutch', 2)])).toBe('The Dutch')
	})

	it('skips empty entries left by dropped symbol glyphs', () => {
		expect(wordsToText([word('', 0), word('Item', 1)])).toBe('Item')
	})
})

describe('startOfRun', () => {
	it('walks back to the start of a split ligature', () => {
		const words = [word('Th', 0), word('e', 1, true), word('Dutch', 2)]
		expect(startOfRun(words, 1)).toBe(0)
		expect(startOfRun(words, 2)).toBe(2)
	})
})
