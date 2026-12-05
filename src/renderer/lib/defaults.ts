import { DEFAULT_RATE, SPEEDS } from './playback'
import { DEFAULT_VOICE, READER_VOICES } from './voices'

export interface PlaybackSettings {
	voice: string
	rate: string
}

const VOICE_KEY = 'readr.defaultVoice'
const RATE_KEY = 'readr.defaultRate'
const BOOK_PREFIX = 'readr.book.'

function read(key: string): string | null {
	if (typeof localStorage === 'undefined') return null
	try {
		return localStorage.getItem(key)
	} catch {
		return null
	}
}

function write(key: string, value: string): void {
	try {
		localStorage.setItem(key, value)
	} catch {
		// storage blocked — the choice still applies for this session
	}
}

function remove(key: string): void {
	try {
		localStorage.removeItem(key)
	} catch {
		// nothing to clean up
	}
}

/** Only the three reader voices are offered; an older stored choice falls back. */
function isReaderVoice(voice: string | null | undefined): voice is string {
	return READER_VOICES.some((candidate) => candidate.value === voice)
}

function isSpeed(rate: string | null | undefined): rate is string {
	return SPEEDS.some((speed) => speed.value === rate)
}

/** Playback defaults set on the library screen; every book starts from these. */
export function readDefaults(): PlaybackSettings {
	const voice = read(VOICE_KEY)
	const rate = read(RATE_KEY)
	return {
		voice: isReaderVoice(voice) ? voice : DEFAULT_VOICE,
		rate: isSpeed(rate) ? rate : DEFAULT_RATE,
	}
}

export function saveDefaultVoice(voice: string): void {
	write(VOICE_KEY, voice)
}

export function saveDefaultRate(rate: string): void {
	write(RATE_KEY, rate)
}

/** A book only diverges from the defaults once the reader changes voice or speed. */
export function readBookPlayback(path: string): Partial<PlaybackSettings> {
	const raw = read(`${BOOK_PREFIX}${path}`)
	if (!raw) return {}
	try {
		const parsed = JSON.parse(raw) as Partial<PlaybackSettings>
		return {
			voice: isReaderVoice(parsed.voice) ? parsed.voice : undefined,
			rate: isSpeed(parsed.rate) ? parsed.rate : undefined,
		}
	} catch {
		return {}
	}
}

export function saveBookPlayback(path: string, playback: Partial<PlaybackSettings>): void {
	write(`${BOOK_PREFIX}${path}`, JSON.stringify({ ...readBookPlayback(path), ...playback }))
}

export function clearBookPlayback(path: string): void {
	remove(`${BOOK_PREFIX}${path}`)
}
