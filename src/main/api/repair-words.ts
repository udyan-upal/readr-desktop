import { repairWords } from '../services/textRepair'
import { type ApiHandler, jsonError } from './context'

const MAX_WORDS = 5000
const MAX_WORD_LENGTH = 200

interface Body {
	words?: unknown
}

/**
 * `POST /api/repair-words` — restores the ligature letters a broken PDF font
 * dropped from the extracted text ("\u0000rst" -> "first"), so the reader and
 * TTS see real words.
 */
export const repairPageWords: ApiHandler = async (req) => {
	let body: Body
	try {
		body = (await req.json()) as Body
	} catch {
		return jsonError('Invalid JSON body')
	}
	const words = body?.words
	if (!Array.isArray(words) || words.length > MAX_WORDS) {
		return jsonError('words must be an array')
	}
	if (!words.every((word) => typeof word === 'string' && word.length <= MAX_WORD_LENGTH)) {
		return jsonError('words must be short strings')
	}
	return Response.json(repairWords(words as string[]))
}
