import type { Voice } from '@shared/types'

export const VOICES: Voice[] = [
	{
		shortName: 'en-US-AriaNeural',
		friendlyName: 'Aria — English (US)',
		gender: 'Female',
		locale: 'en-US',
	},
	{
		shortName: 'en-US-GuyNeural',
		friendlyName: 'Guy — English (US)',
		gender: 'Male',
		locale: 'en-US',
	},
	{
		shortName: 'en-US-JennyNeural',
		friendlyName: 'Jenny — English (US)',
		gender: 'Female',
		locale: 'en-US',
	},
	{
		shortName: 'en-US-DavisNeural',
		friendlyName: 'Davis — English (US)',
		gender: 'Male',
		locale: 'en-US',
	},
	{
		shortName: 'en-US-EmmaNeural',
		friendlyName: 'Emma — English (US)',
		gender: 'Female',
		locale: 'en-US',
	},
	{
		shortName: 'en-US-AvaNeural',
		friendlyName: 'Ava — English (US)',
		gender: 'Female',
		locale: 'en-US',
	},
	{
		shortName: 'en-US-ChristopherNeural',
		friendlyName: 'Christopher — English (US)',
		gender: 'Male',
		locale: 'en-US',
	},
	{
		shortName: 'en-US-BrianNeural',
		friendlyName: 'Brian — English (US)',
		gender: 'Male',
		locale: 'en-US',
	},
	{
		shortName: 'en-GB-SoniaNeural',
		friendlyName: 'Sonia — English (UK)',
		gender: 'Female',
		locale: 'en-GB',
	},
	{
		shortName: 'en-GB-RyanNeural',
		friendlyName: 'Ryan — English (UK)',
		gender: 'Male',
		locale: 'en-GB',
	},
	{
		shortName: 'en-AU-NatashaNeural',
		friendlyName: 'Natasha — English (AU)',
		gender: 'Female',
		locale: 'en-AU',
	},
	{
		shortName: 'en-IN-NeerjaNeural',
		friendlyName: 'Neerja — English (India)',
		gender: 'Female',
		locale: 'en-IN',
	},
	{
		shortName: 'bn-BD-NabanitaNeural',
		friendlyName: 'Nabanita — বাংলা (BD)',
		gender: 'Female',
		locale: 'bn-BD',
	},
	{
		shortName: 'bn-BD-PradeepNeural',
		friendlyName: 'Pradeep — বাংলা (BD)',
		gender: 'Male',
		locale: 'bn-BD',
	},
	{
		shortName: 'bn-IN-TanishaaNeural',
		friendlyName: 'Tanishaa — বাংলা (IN)',
		gender: 'Female',
		locale: 'bn-IN',
	},
	{
		shortName: 'hi-IN-SwaraNeural',
		friendlyName: 'Swara — हिन्दी',
		gender: 'Female',
		locale: 'hi-IN',
	},
	{
		shortName: 'fr-FR-DeniseNeural',
		friendlyName: 'Denise — Français',
		gender: 'Female',
		locale: 'fr-FR',
	},
	{
		shortName: 'de-DE-KatjaNeural',
		friendlyName: 'Katja — Deutsch',
		gender: 'Female',
		locale: 'de-DE',
	},
	{
		shortName: 'es-ES-ElviraNeural',
		friendlyName: 'Elvira — Español',
		gender: 'Female',
		locale: 'es-ES',
	},
	{
		shortName: 'ja-JP-NanamiNeural',
		friendlyName: 'Nanami — 日本語',
		gender: 'Female',
		locale: 'ja-JP',
	},
	{
		shortName: 'zh-CN-XiaoxiaoNeural',
		friendlyName: 'Xiaoxiao — 中文',
		gender: 'Female',
		locale: 'zh-CN',
	},
	{
		shortName: 'ko-KR-SunHiNeural',
		friendlyName: 'SunHi — 한국어',
		gender: 'Female',
		locale: 'ko-KR',
	},
]

/** The three voices offered in the compact player. */
export const READER_VOICES = [
	{ label: 'Ava', value: 'en-US-AvaNeural' },
	{ label: 'Chris', value: 'en-US-ChristopherNeural' },
	{ label: 'Emma', value: 'en-US-EmmaNeural' },
]

export const DEFAULT_VOICE = 'en-US-EmmaNeural'
