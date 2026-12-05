import { stripControl } from '@shared/text'
import type { WordBoundary } from '@shared/types'
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'
import { type ApiHandler, jsonError } from './context'

interface Body {
	text?: string
	voice?: string
	rate?: string // e.g. "+0%", "+50%", "-25%"
}

// Microsoft returns offsets in HNS (100-nanosecond ticks).
const HNS_PER_MS = 10_000

// msedge-tts pastes the text straight into an SSML document. A bare `&` or `<`
// (common in scanned/old print: "&c.", "R&D", "A < B") makes the document
// invalid, and the service closes the socket before any audio arrives.
const SSML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

const SSML_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
}

function escapeSsml(text: string): string {
	return stripControl(text).replace(/[&<>]/g, (ch) => SSML_ESCAPES[ch])
}

function unescapeSsml(text: string): string {
	return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => SSML_ENTITIES[name])
}

/**
 * `POST /api/tts` — synthesizes one short clip with word boundaries.
 * msedge-tts opens a raw WebSocket, so this only runs in the main process.
 */
export const synthesize: ApiHandler = async (req) => {
	let body: Body
	try {
		body = (await req.json()) as Body
	} catch {
		return jsonError('Invalid JSON body')
	}

	const { text, voice, rate } = body
	if (!text?.trim()) return jsonError('text is required')
	if (!voice) return jsonError('voice is required')

	const tts = new MsEdgeTTS()

	try {
		await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
			wordBoundaryEnabled: true,
			sentenceBoundaryEnabled: false,
		})
	} catch (err) {
		return jsonError(`Voice not found or setup failed: ${(err as Error).message}`)
	}

	const boundaries: WordBoundary[] = []
	const audioChunks: Buffer[] = []

	try {
		const { audioStream, metadataStream } = tts.toStream(escapeSsml(text), {
			rate: rate ?? '+0%',
		})

		metadataStream?.on('data', (chunk: Buffer) => {
			try {
				const obj = JSON.parse(chunk.toString()) as {
					Metadata?: Array<{
						Type: string
						Data: {
							Offset: number
							Duration: number
							text?: { Text?: string }
						}
					}>
				}
				if (!Array.isArray(obj.Metadata)) return
				for (const m of obj.Metadata) {
					if (m.Type !== 'WordBoundary') continue
					boundaries.push({
						text: unescapeSsml(m.Data.text?.Text ?? ''),
						offsetMs: m.Data.Offset / HNS_PER_MS,
						durationMs: m.Data.Duration / HNS_PER_MS,
					})
				}
			} catch {
				// Ignore parse errors on individual chunks.
			}
		})

		await new Promise<void>((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error('TTS timeout after 60s')), 60_000)
			audioStream.on('data', (c: Buffer) => audioChunks.push(c))
			audioStream.on('end', () => {
				clearTimeout(timeout)
				resolve()
			})
			audioStream.on('close', () => {
				clearTimeout(timeout)
				resolve()
			})
			audioStream.on('error', (err: Error) => {
				clearTimeout(timeout)
				reject(err)
			})
		})
	} catch (err) {
		return jsonError(`Synthesis failed: ${(err as Error).message}`, 500)
	} finally {
		try {
			tts.close()
		} catch {
			// best effort
		}
	}

	if (audioChunks.length === 0) return jsonError('No audio produced', 500)

	const audio = Buffer.concat(audioChunks).toString('base64')
	return Response.json({ audio, boundaries })
}
