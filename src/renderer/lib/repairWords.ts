import { needsWordRepair } from '@shared/text'
import type { Word } from '@shared/types'

interface RepairResponse {
	words?: string[]
	glue?: boolean[]
}

/**
 * Ask the main process to restore ligature letters a broken PDF font dropped.
 * Only pages that carry a hole pay for the round trip; a failure keeps the
 * extracted text as-is so reading never blocks on this.
 */
export async function repairPageWords(words: Word[]): Promise<Word[]> {
	if (!needsWordRepair(words.map((word) => word.text))) return words
	try {
		const res = await fetch('/api/repair-words', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ words: words.map((word) => word.text) }),
		})
		if (!res.ok) return words
		const data = (await res.json()) as RepairResponse
		if (!Array.isArray(data.words) || data.words.length !== words.length) return words
		return words.map((word, index) => {
			const glue = data.glue?.[index] === true
			return { ...word, text: data.words?.[index] ?? word.text, glue: glue || undefined }
		})
	} catch {
		return words
	}
}
