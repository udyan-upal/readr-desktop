import fs from 'node:fs'
import { hasHole, holeIndex, replaceHoles, stripHoles } from '../../shared/text'

/**
 * Some library PDFs come from a conversion whose font maps ligature glyphs to
 * no character at all, so pdf.js hands back `first` as "\u0000rst" and `The` as
 * a lone private-use glyph followed by `e`. TTS then reads "rst" and "e".
 *
 * Only the ligature is missing, and only a handful exist, so we put each
 * candidate back and keep the one that spells a real word. Validation uses the
 * macOS system word list (`/usr/share/dict/words`), which lists base forms, so
 * a light suffix stemmer covers plurals and inflections.
 */

/** Fill-ins a hole may stand for, most likely first (ties are rare and "fl" wins most). */
const LIGATURES = ['fl', 'fi', 'ff', 'ffi', 'ffl']

const UNICODE_LIGATURES: Record<string, string> = {
	'\uFB00': 'ff',
	'\uFB01': 'fi',
	'\uFB02': 'fl',
	'\uFB03': 'ffi',
	'\uFB04': 'ffl',
	'\uFB05': 'st',
	'\uFB06': 'st',
}

/** Expand Unicode ligature code points into the letters TTS expects. */
export function expandLigatures(text: string): string {
	return text.replace(/[\uFB00-\uFB06]/g, (char) => UNICODE_LIGATURES[char] ?? char)
}

const LIGATURE_TOKEN = /^(?:ff|fi|fl|ffi|ffl)$/i

/** A hole-only run is a word-initial ligature glyph emitted as its own text item. */
const INITIAL_LIGATURES = ['Th', 'Wh', 'Sh', 'Ch', 'Fi', 'Fl', 'St']

/** A hole at the start of a word may be a word-initial ligature or an fi/fl one ("?rst"). */
const LEADING_LIGATURES = ['th', 'wh', 'sh', 'ch', ...LIGATURES]

/**
 * Tie-breaker for words that are real either way ("?at" -> that or flat): the
 * everyday reading wins. Kept small on purpose, it only settles ambiguity.
 */
const COMMON_WORDS = new Set(
	`the this that these those there they them then than their theirs there's that's they're
	thing things think thought three third thirty thousand thousand through throughout thus
	threat thanks thane thaw theatre theme theory therapy therefore
	first find five field fields final finally finance financial fire firm figure fill filled
	flow flower floor flesh flight flood fly file film fine finger fish fifty fight fitting
	flat flesh floor flourish`.split(/\s+/),
)

function commonBonus(candidate: string): number {
	const word = candidate.toLowerCase().replace(/[^a-z']/g, '')
	return COMMON_WORDS.has(word) ? 4 : 0
}

/** Proper nouns and dictionary misses: "fi" is the ligature they hide most often. */
const FALLBACK = 'fi'

/** A word with more holes than this is mangled beyond guessing; strip them instead. */
const MAX_HOLES = 2

export interface RepairedWords {
	words: string[]
	/** The word continues the previous one, so no space belongs before it. */
	glue: boolean[]
}

let dictionary: Set<string> | null = null

function dictionaryPath(): string {
	return process.env.READR_WORDS_FILE ?? '/usr/share/dict/words'
}

/** The macOS word list, loaded once. Missing file degrades to stripping holes. */
export function loadDictionary(): Set<string> {
	if (dictionary) return dictionary
	const words = new Set<string>()
	try {
		for (const line of fs.readFileSync(dictionaryPath(), 'utf8').split('\n')) {
			const word = line.trim().toLowerCase()
			if (word) words.add(word)
		}
	} catch {
		// No system dictionary: repair still removes the unreadable code points.
	}
	dictionary = words
	return words
}

function isDoubled(stem: string): boolean {
	const last = stem.at(-1)
	return stem.length > 2 && last !== undefined && last === stem.at(-2)
}

/** Forms to try when the list only knows the base word ("conflicts" -> "conflict"). */
function lookupForms(word: string): string[] {
	const forms = [word]
	if (word.endsWith('ies') || word.endsWith('ied')) forms.push(`${word.slice(0, -3)}y`)
	if (word.endsWith('es')) forms.push(word.slice(0, -2), word.slice(0, -1))
	if (word.endsWith('s')) forms.push(word.slice(0, -1))
	if (word.endsWith('ed')) {
		const base = word.slice(0, -2)
		forms.push(base, `${base}e`, word.slice(0, -1))
		if (isDoubled(base)) forms.push(base.slice(0, -1))
	}
	if (word.endsWith('ing')) {
		const base = word.slice(0, -3)
		forms.push(base, `${base}e`)
		if (isDoubled(base)) forms.push(base.slice(0, -1))
	}
	if (word.endsWith('ly')) forms.push(word.slice(0, -2), `${word.slice(0, -2)}e`)
	if (word.endsWith('er')) {
		const base = word.slice(0, -2)
		forms.push(base, word.slice(0, -1), `${base}e`)
	}
	if (word.endsWith('est')) {
		const base = word.slice(0, -3)
		forms.push(base, `${base}e`)
	}
	return forms
}

/** 2 = the list has the exact word, 1 = only a base form, 0 = not a word. */
function knownScore(candidate: string, words: Set<string>): number {
	const parts = candidate
		.toLowerCase()
		.split(/[^a-z]+/)
		.filter(Boolean)
	if (!parts.length) return 0
	let score = 2
	for (const part of parts) {
		if (part.length <= 1) continue
		if (words.has(part)) continue
		if (lookupForms(part).some((form) => form !== part && words.has(form))) {
			score = 1
			continue
		}
		return 0
	}
	return score
}

/**
 * A word a reader expects to see: Latin letters, simple punctuation, and never
 * a capital letter part-way through (which is what "Sh" + "Over" would produce).
 */
function isPlausibleWord(text: string): boolean {
	if (!/^[A-Za-z][A-Za-z'’.,;:!?()\-–—"“”]*$/.test(text)) return false
	return !/[a-z][A-Z]/.test(text)
}

/** True when a token reads as a complete word on its own, not a word fragment. */
function isKnownWholeWord(word: string, words: Set<string>): boolean {
	const clean = word.toLowerCase().replace(/[^a-z]/g, '')
	if (!clean) return false
	if (words.has(clean)) return true
	if (clean.length <= 2) return false
	return lookupForms(clean).some((form) => form !== clean && words.has(form))
}

/** Exact word-list hit; a merged ligature must spell a real word, not a stem guess. */
function isExactWord(candidate: string, words: Set<string>): boolean {
	const parts = candidate
		.toLowerCase()
		.split(/[^a-z]+/)
		.filter(Boolean)
	return parts.length > 0 && parts.every((part) => words.has(part))
}

/** Non-ASCII characters a Latin-script page still uses (quotes and dashes). */
const LATIN_PUNCTUATION = '‘’“”–—…'
const NON_LATIN = new RegExp(`[^\\x20-\\x7E${LATIN_PUNCTUATION}]`)

/** True when the word is plain Latin script, so a Latin ligature could belong there. */
function isLatinWord(text: string): boolean {
	return !NON_LATIN.test(text)
}

/** Every way of filling up to MAX_HOLES holes, best ligature order first. */
function fillHoles(word: string, depth = 0): string[] {
	const index = holeIndex(word)
	if (index < 0) return [word]
	if (depth >= MAX_HOLES) return [stripHoles(word)]
	const head = word.slice(0, index)
	const tail = word.slice(index + 1)
	const options = index === 0 ? LEADING_LIGATURES : LIGATURES
	return options.flatMap((ligature) => fillHoles(`${head}${ligature}${tail}`, depth + 1))
}

function repairWord(word: string, words: Set<string>, english: boolean): string {
	const candidates = fillHoles(word)
	let best = ''
	let bestScore = 0
	for (const candidate of candidates) {
		if (!isPlausibleWord(candidate)) continue
		const base = knownScore(candidate, words)
		const score = base > 0 ? base + commonBonus(candidate) : 0
		if (score > bestScore) {
			best = candidate
			bestScore = score
		}
	}
	if (best) return best
	const stripped = stripHoles(word)
	// Guessing letters only makes sense in English-looking, Latin-script text;
	// otherwise both word and page checks fail and the word is just stripped.
	if (!english || knownScore(stripped, words) > 0 || !isLatinWord(stripped)) return stripped
	return replaceHoles(word, FALLBACK)
}

/** "Th" is by far the most common word-initial ligature; other readings must clearly win. */
const PREFERRED_INITIAL = 'Th'

/** Pick the letters a standalone ligature glyph stands for, by how many words it spells. */
function pickInitial(holes: number[], words: string[], dictionary: Set<string>): string | null {
	const scores = new Map<string, number>()
	for (const ligature of INITIAL_LIGATURES) {
		let score = 0
		for (const index of holes) {
			const next = words[index + 1]
			if (!next || hasHole(next) || !/^[A-Za-z]/.test(next)) continue
			const merged = `${ligature}${next}`
			if (isPlausibleWord(merged) && isExactWord(merged, dictionary)) score++
		}
		scores.set(ligature, score)
	}

	let best: string | null = null
	let bestScore = 0
	for (const [ligature, score] of scores) {
		if (score > bestScore) {
			best = ligature
			bestScore = score
		}
	}
	if (!best) return null

	// A permissions page full of titles ("She ...", "Che ...") can out-vote the
	// ordinary text, so stay with "Th" unless another reading explains far more.
	const preferred = scores.get(PREFERRED_INITIAL) ?? 0
	const margin = Math.max(2, Math.ceil(preferred / 2))
	if (best !== PREFERRED_INITIAL && preferred > 0 && bestScore <= preferred + margin) {
		return PREFERRED_INITIAL
	}
	return best
}

/** Capitalise a run only where the page had one: sentence starts and footnote markers. */
function wantsCapital(before: string | undefined): boolean {
	if (!before) return true
	return /[.!?…:;"”’)\]0-9]$/.test(before)
}

/** Missing letters are only worth guessing on pages the dictionary actually covers. */
function looksEnglish(words: string[], dictionary: Set<string>): boolean {
	const clean = words.filter((word) => word && !hasHole(word))
	if (!clean.length) return true
	let known = 0
	for (const word of clean) if (knownScore(word, dictionary) > 0) known++
	return known / clean.length >= 0.5
}

/**
 * Restore the letters broken fonts dropped. Word count and order are preserved:
 * a ligature run keeps its entry for its own rectangle and glues to the word
 * after it, so highlight and annotation indices stay stable.
 */
export function repairWords(input: string[], dictionaryWords = loadDictionary()): RepairedWords {
	const words = input.map(expandLigatures)
	const glue = input.map(() => false)
	if (!dictionaryWords.size) return { words: words.map(stripHoles), glue }
	const english = looksEnglish(input, dictionaryWords)

	const holes = words.flatMap((word, index) => (word && !stripHoles(word) ? [index] : []))
	if (holes.length) {
		// A ligature glyph can also be its own item inside a word ("di" + glyph +
		// "erent"), so try closing that word first: it needs no guessing about which
		// ligature starts a word, only which one spells a real one.
		const insideWord = new Set<number>()
		for (const index of holes) {
			const before = words[index - 1]
			const after = words[index + 1]
			if (!before || !after || !/[A-Za-z]$/.test(before) || !/^[a-z]/.test(after)) continue
			const ligature = LIGATURES.find((candidate) => {
				const merged = `${before}${candidate}${after}`
				return isPlausibleWord(merged) && knownScore(merged, dictionaryWords) > 0
			})
			if (!ligature) continue
			words[index] = ligature
			glue[index] = true
			glue[index + 1] = true
			insideWord.add(index)
		}

		const initial = pickInitial(
			holes.filter((index) => !insideWord.has(index)),
			words,
			dictionaryWords,
		)
		for (const index of holes) {
			if (insideWord.has(index)) continue
			const next = index + 1
			if (initial && next < words.length && words[next] && !hasHole(words[next])) {
				words[index] = wantsCapital(words[index - 1]) ? initial : initial.toLowerCase()
				glue[next] = true
			} else {
				// A symbol or icon glyph with nothing to attach to: drop it from the read text.
				words[index] = ''
			}
		}
	}

	// Some fonts emit the ligature as its own visible text item ("insu" + "ffi" +
	// "cient") instead of a hole. Glue those fragments back into one spoken word.
	for (let index = 0; index < words.length; index++) {
		if (glue[index]) continue
		const token = words[index]
		if (!token || !LIGATURE_TOKEN.test(token)) continue
		const ligature = token.toLowerCase()
		const before = words[index - 1]
		const after = words[index + 1]

		if (before && after && /[A-Za-z]$/.test(before) && /^[a-z]/.test(after)) {
			const merged = `${before}${ligature}${after}`
			const known = knownScore(merged, dictionaryWords) > 0
			if (isPlausibleWord(merged) && (known || !isKnownWholeWord(before, dictionaryWords))) {
				glue[index] = true
				glue[index + 1] = true
				continue
			}
		}

		if (after && /^[A-Za-z]/.test(after) && !hasHole(after)) {
			const merged = `${ligature}${after}`
			if (isPlausibleWord(merged) && knownScore(merged, dictionaryWords) > 0) {
				words[index] = wantsCapital(before)
					? `${ligature[0].toUpperCase()}${ligature.slice(1)}`
					: ligature
				glue[index + 1] = true
			}
		}
	}

	for (let index = 0; index < words.length; index++) {
		if (words[index] && hasHole(words[index])) {
			words[index] = repairWord(words[index], dictionaryWords, english)
		}
	}
	return { words, glue }
}
