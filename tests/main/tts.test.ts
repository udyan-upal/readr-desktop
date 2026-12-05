import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
	failVoices: false,
	synthesized: [] as string[],
	boundaryText: 'Hello',
}))

vi.mock('msedge-tts', () => {
	class MsEdgeTTS {
		private voice = ''

		async setMetadata(voice: string): Promise<void> {
			if (voice === 'bad-voice') throw new Error('unknown voice')
			this.voice = voice
		}

		toStream(text: string) {
			mock.synthesized.push(`${this.voice}:${text}`)
			const audioStream = new EventEmitter()
			const metadataStream = new EventEmitter()
			setImmediate(() => {
				metadataStream.emit(
					'data',
					Buffer.from(
						JSON.stringify({
							Metadata: [
								{
									Type: 'WordBoundary',
									Data: { Offset: 10_000, Duration: 5_000, text: { Text: mock.boundaryText } },
								},
								{ Type: 'SentenceBoundary', Data: { Offset: 0, Duration: 0 } },
							],
						}),
					),
				)
				audioStream.emit('data', Buffer.from('fake-mp3'))
				audioStream.emit('end')
			})
			return { audioStream, metadataStream }
		}

		async getVoices() {
			if (mock.failVoices) throw new Error('offline')
			return [
				{
					ShortName: 'en-US-EmmaNeural',
					FriendlyName: 'Emma',
					Gender: 'Female',
					Locale: 'en-US',
				},
				{
					ShortName: 'en-GB-SoniaNeural',
					FriendlyName: 'Sonia',
					Gender: 'Female',
					Locale: 'en-GB',
				},
				{ ShortName: 'broken', FriendlyName: 'Broken', Gender: '', Locale: '' },
			]
		}

		close(): void {}
	}

	return {
		MsEdgeTTS,
		OUTPUT_FORMAT: { AUDIO_24KHZ_48KBITRATE_MONO_MP3: 'audio-24khz-48kbitrate-mono-mp3' },
	}
})

const { synthesize } = await import('../../src/main/api/tts')
const { getVoices, clearVoicesCache } = await import('../../src/main/api/voices')

const ctx = { db: null as never, libraryDir: '' }

function ttsRequest(body: unknown): Request {
	return new Request('readr://app/api/tts', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})
}

afterEach(() => {
	mock.failVoices = false
	mock.synthesized = []
	mock.boundaryText = 'Hello'
	clearVoicesCache()
})

describe('POST /api/tts', () => {
	it('returns base64 audio and ms word boundaries', async () => {
		const res = await synthesize(
			ttsRequest({ text: 'Hello world', voice: 'en-US-EmmaNeural', rate: '+0%' }),
			ctx,
		)
		expect(res.status).toBe(200)

		const data = (await res.json()) as {
			audio: string
			boundaries: Array<{ text: string; offsetMs: number; durationMs: number }>
		}
		expect(data.audio).toBe(Buffer.from('fake-mp3').toString('base64'))
		expect(data.boundaries).toEqual([{ text: 'Hello', offsetMs: 1, durationMs: 0.5 }])
		expect(mock.synthesized).toEqual(['en-US-EmmaNeural:Hello world'])
	})

	it('escapes SSML metacharacters and unescapes boundary text', async () => {
		mock.boundaryText = 'R&amp;D'
		const res = await synthesize(
			ttsRequest({ text: 'Tom & Jerry: R&D <3', voice: 'en-US-EmmaNeural', rate: '+0%' }),
			ctx,
		)
		expect(res.status).toBe(200)

		// A bare & or < invalidates the SSML document and the upstream stream dies.
		expect(mock.synthesized).toEqual(['en-US-EmmaNeural:Tom &amp; Jerry: R&amp;D &lt;3'])
		const data = (await res.json()) as {
			boundaries: Array<{ text: string; offsetMs: number; durationMs: number }>
		}
		expect(data.boundaries).toEqual([{ text: 'R&D', offsetMs: 1, durationMs: 0.5 }])
	})

	it('drops control characters that would invalidate the SSML', async () => {
		const res = await synthesize(
			ttsRequest({ text: 'con\u0000icts', voice: 'en-US-EmmaNeural', rate: '+0%' }),
			ctx,
		)
		expect(res.status).toBe(200)
		expect(mock.synthesized).toEqual(['en-US-EmmaNeural:conicts'])
	})

	it('rejects malformed bodies', async () => {
		expect((await synthesize(ttsRequest({ voice: 'en-US-EmmaNeural' }), ctx)).status).toBe(400)
		expect((await synthesize(ttsRequest({ text: 'hi' }), ctx)).status).toBe(400)
		expect((await synthesize(ttsRequest({ text: '   ', voice: 'x' }), ctx)).status).toBe(400)
	})

	it('reports an unknown voice as a 400', async () => {
		const res = await synthesize(ttsRequest({ text: 'hi', voice: 'bad-voice' }), ctx)
		expect(res.status).toBe(400)
		expect(((await res.json()) as { error: string }).error).toContain('Voice not found')
	})
})

describe('GET /api/voices', () => {
	it('maps, filters and sorts the upstream catalogue, then caches it', async () => {
		const first = (await (await getVoices()).json()) as {
			voices: Array<{ shortName: string; locale: string }>
			source: string
		}
		expect(first.source).toBe('upstream')
		expect(first.voices.map((v) => v.shortName)).toEqual(['en-GB-SoniaNeural', 'en-US-EmmaNeural'])

		const second = (await (await getVoices()).json()) as { source: string }
		expect(second.source).toBe('cache')
	})

	it('falls back to the curated list when upstream fails', async () => {
		mock.failVoices = true
		const res = await getVoices()
		expect(res.status).toBe(200)
		const data = (await res.json()) as {
			voices: Array<{ shortName: string }>
			source: string
			error: string
		}
		expect(data.source).toBe('fallback')
		expect(data.error).toContain('offline')
		expect(data.voices.some((v) => v.shortName === 'en-US-EmmaNeural')).toBe(true)
	})
})
