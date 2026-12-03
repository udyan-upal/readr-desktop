import type { Voice } from '@shared/types'
import { MsEdgeTTS } from 'msedge-tts'
import { FALLBACK_VOICES } from '../services/voices-fallback'

// Cache upstream response per app run — the list is large (~400 voices) and
// doesn't change often, so refetch every ~24h.
let cache: { voices: Voice[]; ts: number } | null = null
const TTL_MS = 24 * 60 * 60 * 1000

function mapUpstream(v: {
	ShortName: string
	FriendlyName: string
	Gender: string
	Locale: string
	Status?: string
}): Voice {
	return {
		shortName: v.ShortName,
		friendlyName: v.FriendlyName,
		gender: v.Gender,
		locale: v.Locale,
	}
}

export async function getVoices(): Promise<Response> {
	const now = Date.now()
	if (cache && now - cache.ts < TTL_MS) {
		return Response.json({ voices: cache.voices, source: 'cache' })
	}

	const tts = new MsEdgeTTS()
	try {
		const upstream = await tts.getVoices()
		const voices = upstream
			.map(mapUpstream)
			.filter((v) => v.shortName && v.locale)
			.sort((a, b) => a.locale.localeCompare(b.locale) || a.shortName.localeCompare(b.shortName))
		cache = { voices, ts: now }
		return Response.json({ voices, source: 'upstream' })
	} catch (err) {
		// Fall back to the curated static list so the UI is never empty.
		return Response.json({
			voices: FALLBACK_VOICES,
			source: 'fallback',
			error: (err as Error).message,
		})
	} finally {
		try {
			tts.close()
		} catch {
			// best effort
		}
	}
}

/** Test hook: forget the cached catalogue. */
export function clearVoicesCache(): void {
	cache = null
}
