import type {
	AnnotationType,
	DefineResponse,
	NewAnnotation,
	OpenPdfPayload,
	OutlineItem,
	PageText,
	PdfAnnotation,
	PdfBookmark,
	PdfNote,
	Word,
} from '@shared/types'
import { startOfRun, wordsToText } from '@shared/words'
import { useCallback, useEffect, useRef, useState } from 'react'
import { FaHighlighter, FaNotesMedical } from 'react-icons/fa'
import AnnotationsPanel from '@/components/AnnotationsPanel'
import BookmarksMenu from '@/components/BookmarksMenu'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import NotesPanel from '@/components/NotesPanel'
import PdfOutline from '@/components/PdfOutline'
import PdfUploader from '@/components/PdfUploader'
import PdfViewer from '@/components/PdfViewer'
import PlayerControls from '@/components/PlayerControls'
import SettingsMenu from '@/components/SettingsMenu'
import { useTtsPlayer } from '@/hooks/useTtsPlayer'
import {
	clearBookPlayback,
	readBookPlayback,
	readDefaults,
	saveBookPlayback,
	saveDefaultRate,
	saveDefaultVoice,
} from '@/lib/defaults'

function hasWordPositions(words: Word[]): boolean {
	return words.some((w) => w.x != null && w.y != null && w.w != null && w.h != null)
}

function mergeCachedPage(existing: PageText | undefined, incoming: PageText): PageText {
	if (!existing) return incoming
	if (hasWordPositions(existing.words) && !hasWordPositions(incoming.words)) return existing
	return incoming
}

interface SavedPdf {
	name: string
	path: string
	url: string
	createdAt: string
	kind?: 'pdf' | 'link'
	sourceUrl?: string | null
	lastPage: number | null
	wordIndex: number | null
	voice: string | null
	rate: string | null
}

interface RawPdfNote {
	id: string
	page_number?: number
	pageNumber?: number
	note_text?: string
	noteText?: string
	line_y?: number
	lineY?: number
	word_index?: number
	wordIndex?: number
	created_at?: string
	createdAt?: string
}

function normalizeNote(note: RawPdfNote): PdfNote {
	return {
		id: note.id,
		pageNumber: Number(note.pageNumber ?? note.page_number ?? 0),
		noteText: String(note.noteText ?? note.note_text ?? ''),
		lineY: Number(note.lineY ?? note.line_y ?? 0),
		wordIndex: Number(note.wordIndex ?? note.word_index ?? 0),
		createdAt: String(note.createdAt ?? note.created_at ?? ''),
	}
}

async function readApiError(res: Response, fallback: string): Promise<string> {
	try {
		const data = (await res.json()) as { error?: string }
		if (typeof data.error === 'string' && data.error.trim()) return data.error
	} catch {
		// Ignore parse failures and use fallback.
	}
	return fallback
}

interface RawPdfAnnotation {
	id: string
	page_number?: number
	pageNumber?: number
	start_word?: number
	startWord?: number
	end_word?: number
	endWord?: number
	type?: string
	color?: string | null
	text?: string
	comment?: string | null
	created_at?: string
	createdAt?: string
}

interface RawPdfBookmark {
	id: string
	page_number?: number
	pageNumber?: number
	created_at?: string
	createdAt?: string
}

function normalizeAnnotation(annotation: RawPdfAnnotation): PdfAnnotation {
	const type: AnnotationType =
		annotation.type === 'strikethrough' || annotation.type === 'comment'
			? annotation.type
			: 'highlight'
	return {
		id: annotation.id,
		pageNumber: Number(annotation.pageNumber ?? annotation.page_number ?? 0),
		startWord: Number(annotation.startWord ?? annotation.start_word ?? 0),
		endWord: Number(annotation.endWord ?? annotation.end_word ?? 0),
		type,
		color: annotation.color ?? null,
		text: String(annotation.text ?? ''),
		comment: annotation.comment ?? null,
		createdAt: String(annotation.createdAt ?? annotation.created_at ?? ''),
	}
}

function normalizeBookmark(bookmark: RawPdfBookmark): PdfBookmark {
	return {
		id: bookmark.id,
		pageNumber: Number(bookmark.pageNumber ?? bookmark.page_number ?? 0),
		createdAt: String(bookmark.createdAt ?? bookmark.created_at ?? ''),
	}
}

function compareAnnotations(a: PdfAnnotation, b: PdfAnnotation): number {
	return (
		a.pageNumber - b.pageNumber ||
		a.startWord - b.startWord ||
		a.createdAt.localeCompare(b.createdAt)
	)
}

export default function Home() {
	const [file, setFile] = useState<File | null>(null)
	const [uploadStatus, setUploadStatus] = useState<'idle' | 'uploading' | 'done' | 'error'>('idle')
	const [pageData, setPageData] = useState<PageText | null>(null)
	const [pageCache, setPageCache] = useState<Record<number, PageText>>({})
	const [numPages, setNumPages] = useState(0)
	const [currentPage, setCurrentPage] = useState(1)
	const [outline, setOutline] = useState<OutlineItem[]>([])
	const [outlineOpen, setOutlineOpen] = useState(true)
	const [voice, setVoice] = useState(() => readDefaults().voice)
	const [rate, setRate] = useState(() => readDefaults().rate)
	const [savedPdfs, setSavedPdfs] = useState<SavedPdf[]>([])
	const [loadingSaved, setLoadingSaved] = useState(false)
	const [initialPage, setInitialPage] = useState(1)
	const [notesByPage, setNotesByPage] = useState<Record<number, PdfNote[]>>({})
	const [allNotes, setAllNotes] = useState<PdfNote[]>([])
	const [notesOpen, setNotesOpen] = useState(false)
	const [highlightNoteId, setHighlightNoteId] = useState<string | null>(null)
	const [allAnnotations, setAllAnnotations] = useState<PdfAnnotation[]>([])
	const [annotationsOpen, setAnnotationsOpen] = useState(false)
	const [highlightAnnotationId, setHighlightAnnotationId] = useState<string | null>(null)
	const [pendingAnnotationDelete, setPendingAnnotationDelete] = useState<PdfAnnotation | null>(null)
	const [deletingAnnotation, setDeletingAnnotation] = useState(false)
	const [currentPdfPath, setCurrentPdfPath] = useState<string | null>(null)
	const [deletingPath, setDeletingPath] = useState<string | null>(null)
	const [pendingDelete, setPendingDelete] = useState<SavedPdf | null>(null)
	const [bookmarks, setBookmarks] = useState<PdfBookmark[]>([])
	const [isFullscreen, setIsFullscreen] = useState(false)

	// Read restore path from URL on mount (e.g. /read/user_xxx%2Ffile.pdf)
	const [restorePath] = useState<string | null>(() => {
		if (typeof window === 'undefined') return null
		const p = window.location.pathname
		if (!p.startsWith('/read/')) return null
		const raw = p.slice('/read/'.length)
		try {
			return decodeURIComponent(raw)
		} catch {
			return raw
		}
	})
	const didRestoreRef = useRef(false)
	const restoreWordIndexRef = useRef(0) // word index to start from after reload restore

	const tts = useTtsPlayer()
	const audioActive =
		tts.isPlaying || tts.isLoading || (tts.alignedWords.length > 0 && tts.progress < 0.999)
	const audioActiveRef = useRef(audioActive)
	audioActiveRef.current = audioActive
	const { setPlaybackRate } = tts
	const pendingAutoPageRef = useRef<number | null>(null)
	const handledEndedCountRef = useRef(0)
	const handledGaplessCountRef = useRef(0)
	const prefetchKeyRef = useRef('')
	const prevPlaybackSettingsRef = useRef({ voice, rate })

	// Session tracking refs — always current so unload handlers never see stale closures
	const currentPdfPathRef = useRef<string | null>(null)
	const currentPdfNameRef = useRef<string | null>(null)
	const lastWordIndexRef = useRef(0)
	const currentPageRef = useRef(1)
	const voiceRef = useRef(voice)
	const rateRef = useRef(rate)
	const prevIsPlayingRef = useRef(false)
	const prevEndedCountRef = useRef(0)
	const pendingResumeRef = useRef<{ page: number; wordIndex: number } | null>(null)

	useEffect(() => {
		return window.readr?.onFullscreenChange(setIsFullscreen)
	}, [])

	useEffect(() => {
		currentPageRef.current = currentPage
	}, [currentPage])
	useEffect(() => {
		voiceRef.current = voice
	}, [voice])
	useEffect(() => {
		rateRef.current = rate
	}, [rate])
	useEffect(() => {
		if (tts.currentWordIndex >= 0) lastWordIndexRef.current = tts.currentWordIndex
	}, [tts.currentWordIndex])

	const saveSession = useCallback(
		(page: number, wordIndex: number, v: string, r: string): Promise<void> => {
			const path = currentPdfPathRef.current
			const name = currentPdfNameRef.current
			if (!path || !name) return Promise.resolve()
			return fetch('/api/session', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ path, name, page, wordIndex, voice: v, rate: r }),
			})
				.then(() => undefined)
				.catch(() => {})
		},
		[],
	)

	const beaconSession = useCallback(() => {
		const path = currentPdfPathRef.current
		const name = currentPdfNameRef.current
		if (!path || !name) return
		navigator.sendBeacon(
			'/api/session',
			new Blob(
				[
					JSON.stringify({
						path,
						name,
						page: currentPageRef.current,
						wordIndex: lastWordIndexRef.current,
						voice: voiceRef.current,
						rate: rateRef.current,
					}),
				],
				{ type: 'application/json' },
			),
		)
	}, [])

	useEffect(() => {
		const onHide = () => {
			if (document.visibilityState === 'hidden') beaconSession()
		}
		const onUnload = () => beaconSession()
		document.addEventListener('visibilitychange', onHide)
		window.addEventListener('beforeunload', onUnload)
		return () => {
			document.removeEventListener('visibilitychange', onHide)
			window.removeEventListener('beforeunload', onUnload)
		}
	}, [beaconSession])

	// Save on user pause/stop only — not on automatic page-end transitions
	useEffect(() => {
		const wasPlaying = prevIsPlayingRef.current
		const endedJustNow = tts.endedCount !== prevEndedCountRef.current
		prevIsPlayingRef.current = tts.isPlaying
		prevEndedCountRef.current = tts.endedCount
		if (wasPlaying && !tts.isPlaying && !endedJustNow) {
			saveSession(currentPage, lastWordIndexRef.current, voice, rate)
		}
	}, [tts.isPlaying, tts.endedCount, currentPage, voice, rate, saveSession])

	const refreshSavedList = useCallback(() => {
		fetch('/api/list-pdfs')
			.then((r) => r.json())
			.then((d) => {
				if (Array.isArray(d.files)) setSavedPdfs(d.files)
			})
			.catch(() => {})
	}, [])

	useEffect(() => {
		setLoadingSaved(true)
		fetch('/api/list-pdfs')
			.then((r) => r.json())
			.then((d) => setSavedPdfs(Array.isArray(d.files) ? d.files : []))
			.catch(() => {})
			.finally(() => setLoadingSaved(false))
	}, [])

	const handlePageReady = useCallback(
		(p: PageText) => {
			setPageData(p)
			setPageCache((prev) => ({
				...prev,
				[p.pageNumber]: mergeCachedPage(prev[p.pageNumber], p),
			}))

			// Resume: auto-start from the saved word index
			if (pendingResumeRef.current?.page === p.pageNumber && p.text.trim()) {
				const wordIndex = Math.max(
					0,
					Math.min(pendingResumeRef.current.wordIndex, p.words.length - 1),
				)
				pendingResumeRef.current = null
				// Never start mid-ligature: "e" alone would be read without its "Th".
				const start = startOfRun(p.words, wordIndex)
				const text = wordsToText(p.words.slice(start))
				void tts.play({ text, voice, rate, words: p.words, startWordIndex: start })
				return
			}

			// Continuous page advance: auto-play full page
			if (pendingAutoPageRef.current === p.pageNumber && p.text.trim()) {
				pendingAutoPageRef.current = null
				void tts.play({ text: p.text, voice, rate, words: p.words })
				return
			}

			if (tts.isPlaying) tts.updateWords(p.words)
		},
		[rate, tts, voice],
	)

	const handlePrefetchPageReady = useCallback((p: PageText) => {
		setPageCache((prev) => ({
			...prev,
			[p.pageNumber]: mergeCachedPage(prev[p.pageNumber], p),
		}))
	}, [])

	// Scroll-driven page change. While narration is active the reading position stays
	// pinned to the spoken page so the highlight never lands on the wrong words; the
	// viewer shows a "Back to audio" action and resyncs once playback is idle.
	const handleVisiblePageChange = useCallback(
		(n: number) => {
			if (tts.isPlaying || tts.isLoading || (tts.alignedWords.length > 0 && tts.progress < 0.999))
				return
			if (n === currentPage) return
			setPageData(pageCache[n] ?? null)
			setCurrentPage(n)
		},
		[currentPage, pageCache, tts],
	)

	const handleLoad = useCallback((n: number) => setNumPages(n), [])

	const handlePageChange = useCallback(
		(n: number) => {
			pendingAutoPageRef.current = null
			restoreWordIndexRef.current = 0
			tts.stop()
			setPageData(pageCache[n] ?? null)
			setCurrentPage(n)
		},
		[pageCache, tts],
	)

	const resetReader = useCallback(() => {
		pendingAutoPageRef.current = null
		pendingResumeRef.current = null
		restoreWordIndexRef.current = 0
		prefetchKeyRef.current = ''
		handledEndedCountRef.current = 0
		lastWordIndexRef.current = 0
		tts.stop()
		setPageData(null)
		setPageCache({})
		setNumPages(0)
		setCurrentPage(1)
		setOutline([])
		setInitialPage(1)
		setNotesByPage({})
		setAllNotes([])
		setHighlightNoteId(null)
		setAllAnnotations([])
		setBookmarks([])
		setAnnotationsOpen(false)
		setHighlightAnnotationId(null)
		setPendingAnnotationDelete(null)
		setCurrentPdfPath(null)
	}, [tts])

	const handleFile = useCallback(
		(f: File) => {
			resetReader()
			const defaults = readDefaults()
			setVoice(defaults.voice)
			setRate(defaults.rate)
			setPlaybackRate(defaults.rate)
			currentPdfPathRef.current = null
			setCurrentPdfPath(null)
			currentPdfNameRef.current = f.name
			setFile(f)

			setUploadStatus('uploading')
			const fd = new FormData()
			fd.append('file', f)
			fetch('/api/upload-pdf', { method: 'POST', body: fd })
				.then((r) => r.json())
				.then((d: { path?: string }) => {
					if (d.path) {
						currentPdfPathRef.current = d.path
						setCurrentPdfPath(d.path)
						window.history.replaceState(null, '', `/read/${encodeURIComponent(d.path)}`)
					}
					setUploadStatus('done')
					refreshSavedList()
				})
				.catch(() => setUploadStatus('error'))
				.finally(() => setTimeout(() => setUploadStatus('idle'), 3000))
		},
		[resetReader, refreshSavedList, setPlaybackRate],
	)

	const handleImportUrl = useCallback(
		async (url: string) => {
			const res = await fetch('/api/import-url', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ url }),
			})
			const data = (await res.json().catch(() => ({}))) as {
				path?: string
				name?: string
				error?: string
			}
			if (!res.ok || !data.path || !data.name) {
				throw new Error(data.error || `Could not import that link (${res.status})`)
			}
			refreshSavedList()

			const pdfRes = await fetch(`/api/pdf?path=${encodeURIComponent(data.path)}`)
			if (!pdfRes.ok) throw new Error('The article was saved, but could not be opened')
			const blob = await pdfRes.blob()
			const f = new File([blob], data.name, { type: 'application/pdf' })

			resetReader()
			const defaults = readDefaults()
			setVoice(defaults.voice)
			setRate(defaults.rate)
			setPlaybackRate(defaults.rate)
			currentPdfPathRef.current = data.path
			setCurrentPdfPath(data.path)
			currentPdfNameRef.current = data.name
			window.history.replaceState(null, '', `/read/${encodeURIComponent(data.path)}`)
			setFile(f)
		},
		[resetReader, refreshSavedList, setPlaybackRate],
	)

	/** Opens a PDF picked from the native panel, the menu, or Finder. */
	const handleOpenNative = useCallback(
		async (payload?: OpenPdfPayload | null) => {
			const picked = payload ?? (await window.readr?.openPdfDialog())
			if (!picked) return
			if (picked.data.byteLength > 20 * 1024 * 1024) {
				window.alert('File exceeds 20 MB limit')
				return
			}
			handleFile(new File([picked.data], picked.name, { type: 'application/pdf' }))
		},
		[handleFile],
	)

	useEffect(() => {
		return window.readr?.onOpenPdf((payload) => {
			void handleOpenNative(payload)
		})
	}, [handleOpenNative])

	const handleOpenSaved = useCallback(
		async (pdf: SavedPdf) => {
			try {
				const res = await fetch(pdf.url)
				const blob = await res.blob()
				const f = new File([blob], pdf.name, { type: 'application/pdf' })
				resetReader()
				const playback = readBookPlayback(pdf.path)
				const defaults = readDefaults()
				setVoice(playback.voice ?? defaults.voice)
				setRate(playback.rate ?? defaults.rate)
				setInitialPage(pdf.lastPage ?? 1)
				currentPdfPathRef.current = pdf.path
				setCurrentPdfPath(pdf.path)
				currentPdfNameRef.current = pdf.name
				window.history.replaceState(null, '', `/read/${encodeURIComponent(pdf.path)}`)
				setFile(f)
			} catch {
				/* ignore */
			}
		},
		[resetReader],
	)

	const handleResumeSaved = useCallback(
		async (pdf: SavedPdf) => {
			try {
				const res = await fetch(pdf.url)
				const blob = await res.blob()
				const f = new File([blob], pdf.name, { type: 'application/pdf' })
				resetReader()
				const playback = readBookPlayback(pdf.path)
				const defaults = readDefaults()
				setVoice(playback.voice ?? defaults.voice)
				setRate(playback.rate ?? defaults.rate)
				const resumePage = pdf.lastPage ?? 1
				setInitialPage(resumePage)
				pendingResumeRef.current = { page: resumePage, wordIndex: pdf.wordIndex ?? 0 }
				currentPdfPathRef.current = pdf.path
				setCurrentPdfPath(pdf.path)
				currentPdfNameRef.current = pdf.name
				window.history.replaceState(null, '', `/read/${encodeURIComponent(pdf.path)}`)
				setFile(f)
			} catch {
				/* ignore */
			}
		},
		[resetReader],
	)

	const handleBackHome = useCallback(() => {
		const wordIndex = tts.currentWordIndex >= 0 ? tts.currentWordIndex : lastWordIndexRef.current
		const saved = saveSession(currentPage, wordIndex, voice, rate)
		// Back on the library, the settings panel shows the defaults again.
		const defaults = readDefaults()
		setVoice(defaults.voice)
		setRate(defaults.rate)
		setPlaybackRate(defaults.rate)
		resetReader()
		currentPdfPathRef.current = null
		currentPdfNameRef.current = null
		setFile(null)
		window.history.replaceState(null, '', '/')
		// Reload the library once the session write lands so Resume appears immediately.
		void saved.then(refreshSavedList)
	}, [
		currentPage,
		rate,
		refreshSavedList,
		resetReader,
		saveSession,
		setPlaybackRate,
		tts.currentWordIndex,
		voice,
	])

	const handleDeleteSaved = useCallback(
		async (pdf: SavedPdf) => {
			setDeletingPath(pdf.path)
			try {
				const res = await fetch(`/api/pdf?path=${encodeURIComponent(pdf.path)}`, {
					method: 'DELETE',
				})
				if (!res.ok) throw new Error(`Delete failed (${res.status})`)
				setSavedPdfs((prev) => prev.filter((p) => p.path !== pdf.path))
				clearBookPlayback(pdf.path)
				setPendingDelete(null)
				if (currentPdfPathRef.current === pdf.path) handleBackHome()
			} catch (err) {
				window.alert(err instanceof Error ? err.message : 'Could not delete PDF.')
			} finally {
				setDeletingPath(null)
			}
		},
		[handleBackHome],
	)

	// Restore session when reloading a /read/:path URL.
	// Use handleOpenSaved (not Resume) — autoplay is blocked by browser after reload.
	// Store word index so user's manual Play starts from the right position.
	useEffect(() => {
		if (!restorePath || didRestoreRef.current) return
		if (loadingSaved) return
		const pdf = savedPdfs.find((p) => p.path === restorePath)
		if (!pdf) return
		didRestoreRef.current = true
		restoreWordIndexRef.current = pdf.wordIndex ?? 0
		void handleOpenSaved(pdf)
	}, [restorePath, loadingSaved, savedPdfs, handleOpenSaved])

	const onPlay = useCallback(() => {
		if (!pageData || !pageData.text.trim()) return
		if (tts.alignedWords.length > 0) {
			tts.resume()
			return
		}
		const startWordIndex = restoreWordIndexRef.current
		restoreWordIndexRef.current = 0
		if (startWordIndex > 0) {
			const text = pageData.words
				.slice(startWordIndex)
				.map((w) => w.text)
				.join(' ')
				.trim()
			void tts.play({
				text: text || pageData.text,
				voice,
				rate,
				words: pageData.words,
				startWordIndex,
			})
		} else {
			void tts.play({ text: pageData.text, voice, rate, words: pageData.words })
		}
	}, [pageData, voice, rate, tts])

	const handleReadFromSelection = useCallback(
		(pageNumber: number, startWord: number, words: Word[]) => {
			const text = words
				.slice(startWord)
				.map((w) => w.text)
				.join(' ')
				.trim()
			if (!text) return

			restoreWordIndexRef.current = 0
			pendingAutoPageRef.current = null
			const pageText: PageText = {
				pageNumber,
				text: words.map((w) => w.text).join(' '),
				words,
			}
			setPageCache((prev) => ({ ...prev, [pageNumber]: pageText }))
			if (pageNumber !== currentPage) {
				setCurrentPage(pageNumber)
				setPageData(pageText)
			}
			void tts.play({ text, voice, rate, words, startWordIndex: startWord })
		},
		[currentPage, rate, tts, voice],
	)

	const handleVoiceChange = useCallback((nextVoice: string) => {
		setVoice(nextVoice)
		// Inside a book this is that book's choice; on the library it is the default.
		const path = currentPdfPathRef.current
		if (path) saveBookPlayback(path, { voice: nextVoice })
		else saveDefaultVoice(nextVoice)
	}, [])

	const handleRateChange = useCallback(
		(nextRate: string) => {
			setRate(nextRate)
			setPlaybackRate(nextRate)
			const path = currentPdfPathRef.current
			if (path) saveBookPlayback(path, { rate: nextRate })
			else saveDefaultRate(nextRate)
		},
		[setPlaybackRate],
	)

	useEffect(() => {
		setPlaybackRate(rate)
	}, [rate, setPlaybackRate])

	// Restart from current word when voice changes. Speed changes use audio.playbackRate.
	useEffect(() => {
		const prev = prevPlaybackSettingsRef.current
		const changed = prev.voice !== voice
		prevPlaybackSettingsRef.current = { voice, rate }
		if (!changed) return
		prefetchKeyRef.current = ''
		// hasAudio: either actively playing, or paused mid-playback (alignedWords populated)
		const hasAudio = tts.isPlaying || tts.alignedWords.length > 0
		if (!hasAudio || !pageData || !pageData.words.length) return
		const startWordIndex = Math.max(0, Math.min(tts.currentWordIndex, pageData.words.length - 1))
		const text = pageData.words
			.slice(startWordIndex)
			.map((w) => w.text)
			.join(' ')
			.trim()
		if (!text) return
		void tts.play({ text, voice, rate, words: pageData.words, startWordIndex })
	}, [pageData, rate, tts, voice])

	// Prefetch next page at 60% progress
	useEffect(() => {
		if (!tts.isPlaying || tts.progress < 0.6) return
		const nextPage = currentPage + 1
		if (nextPage > numPages) return
		const next = pageCache[nextPage]
		if (!next || !next.text.trim()) return
		const k = `${nextPage}|${voice}|${next.text.length}|${next.text.slice(0, 32)}|${next.text.slice(-32)}`
		if (prefetchKeyRef.current === k) return
		prefetchKeyRef.current = k
		void tts.prefetch({ text: next.text, voice, rate: rateRef.current, words: next.words })
	}, [currentPage, numPages, pageCache, tts, voice])

	// Auto-advance to next page when audio ends.
	// If gaplessEndedCount also incremented, the standby element already started playing —
	// just update page state; do NOT call tts.play again or it will interrupt the audio.
	useEffect(() => {
		if (tts.endedCount === 0) return
		if (tts.endedCount === handledEndedCountRef.current) return
		handledEndedCountRef.current = tts.endedCount

		const wasGapless = tts.gaplessEndedCount > handledGaplessCountRef.current
		handledGaplessCountRef.current = tts.gaplessEndedCount

		const nextPage = currentPage + 1
		if (nextPage > numPages) return
		const next = pageCache[nextPage]
		setCurrentPage(nextPage)
		setPageData(next ?? null)

		if (wasGapless) {
			// Audio already running via ping-pong swap — page state updated, nothing else to do.
			pendingAutoPageRef.current = null
			return
		}

		if (next?.text.trim()) {
			pendingAutoPageRef.current = null
			void tts.play({ text: next.text, voice, rate, words: next.words })
			return
		}
		pendingAutoPageRef.current = nextPage
	}, [currentPage, numPages, pageCache, rate, tts, voice])

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const t = e.target as HTMLElement | null
			if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
			if (e.code === 'Space') {
				e.preventDefault()
				if (tts.isPlaying) tts.pause()
				else if (tts.alignedWords.length) tts.resume()
				else onPlay()
			} else if (e.code === 'ArrowRight') {
				handlePageChange(Math.min(numPages, currentPage + 1))
			} else if (e.code === 'ArrowLeft') {
				handlePageChange(Math.max(1, currentPage - 1))
			}
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [tts, onPlay, handlePageChange, numPages, currentPage])

	const fetchNotesForPage = useCallback(async (path: string, page: number) => {
		const res = await fetch(`/api/notes?path=${encodeURIComponent(path)}&page=${page}`)
		if (!res.ok) throw new Error('Failed to load notes')
		const data = (await res.json()) as { notes?: RawPdfNote[] }
		const normalized = Array.isArray(data.notes) ? data.notes.map(normalizeNote) : []
		setNotesByPage((prev) => ({ ...prev, [page]: normalized }))
	}, [])

	const fetchAllNotes = useCallback(async (path: string) => {
		const res = await fetch(`/api/notes?path=${encodeURIComponent(path)}`)
		if (!res.ok) return
		const data = (await res.json()) as { notes?: RawPdfNote[] }
		const normalized = Array.isArray(data.notes) ? data.notes.map(normalizeNote) : []
		setAllNotes(normalized)
	}, [])

	useEffect(() => {
		if (!currentPdfPath) return
		fetchNotesForPage(currentPdfPath, currentPage).catch((err) => {
			// biome-ignore lint/suspicious/noConsole: client diagnostic; swap for logger when a browser-safe one exists
			console.warn('[notes] fetch failed', err)
		})
	}, [currentPage, currentPdfPath, fetchNotesForPage])

	useEffect(() => {
		if (!currentPdfPath) {
			setAllNotes([])
			return
		}
		fetchAllNotes(currentPdfPath).catch(() => {})
	}, [currentPdfPath, fetchAllNotes])

	const handleAddNote = useCallback(
		async (lineY: number, wordIndex: number, text: string) => {
			if (!currentPdfPath) throw new Error('Missing PDF path')
			const res = await fetch('/api/notes', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					path: currentPdfPath,
					pageNumber: currentPage,
					noteText: text,
					lineY,
					wordIndex,
				}),
			})
			if (!res.ok) throw new Error(await readApiError(res, 'Failed to save note'))
			const data = (await res.json()) as { note?: RawPdfNote }
			if (!data.note) return
			const note = normalizeNote(data.note)
			setNotesByPage((prev) => {
				const nextPageNotes = [
					...(prev[currentPage] ?? []).filter((n) => n.id !== note.id),
					note,
				].sort((a, b) => a.lineY - b.lineY)
				return { ...prev, [currentPage]: nextPageNotes }
			})
			setAllNotes((prev) =>
				[...prev.filter((n) => n.id !== note.id), note].sort((a, b) =>
					a.pageNumber !== b.pageNumber ? a.pageNumber - b.pageNumber : a.lineY - b.lineY,
				),
			)
		},
		[currentPage, currentPdfPath],
	)

	const handleUpdateNote = useCallback(
		async (noteId: string, text: string) => {
			const res = await fetch(`/api/notes?id=${encodeURIComponent(noteId)}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ noteText: text }),
			})
			if (!res.ok) throw new Error(await readApiError(res, 'Failed to update note'))
			const data = (await res.json()) as { note?: RawPdfNote }
			const updated = data.note ? normalizeNote(data.note) : null
			setNotesByPage((prev) => ({
				...prev,
				[currentPage]: (prev[currentPage] ?? []).map((n) => {
					if (n.id !== noteId) return n
					return updated ?? { ...n, noteText: text }
				}),
			}))
			setAllNotes((prev) =>
				prev.map((n) => {
					if (n.id !== noteId) return n
					return updated ?? { ...n, noteText: text }
				}),
			)
		},
		[currentPage],
	)

	const handleDeleteNote = useCallback(
		async (noteId: string) => {
			const res = await fetch(`/api/notes?id=${encodeURIComponent(noteId)}`, {
				method: 'DELETE',
			})
			if (!res.ok) throw new Error(await readApiError(res, 'Failed to delete note'))
			setNotesByPage((prev) => ({
				...prev,
				[currentPage]: (prev[currentPage] ?? []).filter((n) => n.id !== noteId),
			}))
			setAllNotes((prev) => prev.filter((n) => n.id !== noteId))
		},
		[currentPage],
	)

	const fetchAllAnnotations = useCallback(async (path: string) => {
		const res = await fetch(`/api/annotations?path=${encodeURIComponent(path)}`)
		if (!res.ok) return
		const data = (await res.json()) as { annotations?: RawPdfAnnotation[] }
		const normalized = Array.isArray(data.annotations)
			? data.annotations.map(normalizeAnnotation).sort(compareAnnotations)
			: []
		setAllAnnotations(normalized)
	}, [])

	useEffect(() => {
		if (!currentPdfPath) {
			setAllAnnotations([])
			return
		}
		fetchAllAnnotations(currentPdfPath).catch(() => {})
	}, [currentPdfPath, fetchAllAnnotations])

	const fetchBookmarks = useCallback(async (path: string) => {
		const res = await fetch(`/api/bookmarks?path=${encodeURIComponent(path)}`)
		if (!res.ok) return
		const data = (await res.json()) as { bookmarks?: RawPdfBookmark[] }
		const normalized = Array.isArray(data.bookmarks)
			? data.bookmarks.map(normalizeBookmark).sort((a, b) => a.pageNumber - b.pageNumber)
			: []
		setBookmarks(normalized)
	}, [])

	useEffect(() => {
		if (!currentPdfPath) {
			setBookmarks([])
			return
		}
		fetchBookmarks(currentPdfPath).catch(() => {})
	}, [currentPdfPath, fetchBookmarks])

	const handleCreateBookmark = useCallback(
		async (pageNumber: number) => {
			if (!currentPdfPath) throw new Error('Missing PDF path')
			const res = await fetch('/api/bookmarks', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ path: currentPdfPath, pageNumber }),
			})
			if (!res.ok) throw new Error(await readApiError(res, 'Failed to save bookmark'))
			const data = (await res.json()) as { bookmark?: RawPdfBookmark }
			if (!data.bookmark) return
			const bookmark = normalizeBookmark(data.bookmark)
			setBookmarks((prev) =>
				[
					...prev.filter(
						(item) => item.id !== bookmark.id && item.pageNumber !== bookmark.pageNumber,
					),
					bookmark,
				].sort((a, b) => a.pageNumber - b.pageNumber),
			)
		},
		[currentPdfPath],
	)

	const handleDeleteBookmark = useCallback(async (id: string) => {
		const res = await fetch(`/api/bookmarks?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
		if (!res.ok) throw new Error(await readApiError(res, 'Failed to delete bookmark'))
		setBookmarks((prev) => prev.filter((bookmark) => bookmark.id !== id))
	}, [])

	const handleCreateAnnotation = useCallback(
		async (draft: NewAnnotation) => {
			if (!currentPdfPath) throw new Error('Missing PDF path')
			const res = await fetch('/api/annotations', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ path: currentPdfPath, ...draft }),
			})
			if (!res.ok) throw new Error(await readApiError(res, 'Failed to save annotation'))
			const data = (await res.json()) as { annotation?: RawPdfAnnotation }
			if (!data.annotation) return
			const annotation = normalizeAnnotation(data.annotation)
			setAllAnnotations((prev) =>
				[...prev.filter((a) => a.id !== annotation.id), annotation].sort(compareAnnotations),
			)
		},
		[currentPdfPath],
	)

	const handleUpdateAnnotation = useCallback(async (annotationId: string, comment: string) => {
		const res = await fetch(`/api/annotations?id=${encodeURIComponent(annotationId)}`, {
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ comment }),
		})
		if (!res.ok) throw new Error(await readApiError(res, 'Failed to update annotation'))
		const data = (await res.json()) as { annotation?: RawPdfAnnotation }
		if (!data.annotation) return
		const updated = normalizeAnnotation(data.annotation)
		setAllAnnotations((prev) => prev.map((a) => (a.id === annotationId ? updated : a)))
	}, [])

	const handleDeleteAnnotation = useCallback(async (annotationId: string) => {
		const res = await fetch(`/api/annotations?id=${encodeURIComponent(annotationId)}`, {
			method: 'DELETE',
		})
		if (!res.ok) throw new Error(await readApiError(res, 'Failed to delete annotation'))
		setAllAnnotations((prev) => prev.filter((a) => a.id !== annotationId))
	}, [])

	const handleExplainSelection = useCallback(
		async (text: string, context: string): Promise<DefineResponse> => {
			const res = await fetch('/api/define', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text, context }),
			})
			if (!res.ok) throw new Error(await readApiError(res, 'Could not explain the selection'))
			return (await res.json()) as DefineResponse
		},
		[],
	)

	const handleConfirmDeleteAnnotation = useCallback(async () => {
		if (!pendingAnnotationDelete) return
		setDeletingAnnotation(true)
		try {
			await handleDeleteAnnotation(pendingAnnotationDelete.id)
			setPendingAnnotationDelete(null)
		} catch (err) {
			window.alert(err instanceof Error ? err.message : 'Could not delete annotation.')
		} finally {
			setDeletingAnnotation(false)
		}
	}, [pendingAnnotationDelete, handleDeleteAnnotation])

	const handleNavigateAnnotation = useCallback(
		(page: number, annotationId: string) => {
			handlePageChange(page)
			setHighlightAnnotationId(annotationId)
			setTimeout(() => setHighlightAnnotationId(null), 1800)
		},
		[handlePageChange],
	)

	if (!file) {
		return (
			<main
				style={{
					minHeight: '100vh',
					background: 'var(--bg)',
					display: 'flex',
					flexDirection: 'column',
				}}
			>
				{/* Header */}
				<header
					className="app-titlebar"
					style={{
						borderBottom: '1px solid var(--border)',
						background: 'var(--bg)',
						padding: isFullscreen ? '0 24px' : '0 24px 0 92px',
						height: 59,
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'flex-end',
					}}
				>
					<div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
						<SettingsMenu
							voice={voice}
							onVoiceChange={handleVoiceChange}
							rate={rate}
							onRateChange={handleRateChange}
							hint="Defaults for every book"
						/>
					</div>
				</header>

				{/* Hero + upload */}
				<div
					style={{
						flex: 1,
						display: 'flex',
						flexDirection: 'column',
						alignItems: 'center',
						padding: '64px 24px 48px',
						maxWidth: 600,
						margin: '0 auto',
						width: '100%',
					}}
				>
					<h1
						style={{
							fontFamily: 'var(--font-display)',
							fontSize: 30,
							fontWeight: 400,
							letterSpacing: '0.01em',
							color: 'var(--text-1)',
							margin: '0 0 8px',
							textAlign: 'center',
						}}
					>
						Open a PDF or link
					</h1>
					<p
						style={{
							fontSize: 14,
							color: 'var(--text-3)',
							margin: '0 0 36px',
							textAlign: 'center',
						}}
					>
						Drop a PDF, paste a link, or click below
					</p>
					<PdfUploader onFile={handleFile} onImportUrl={handleImportUrl} />

					{/* Library */}
					{(loadingSaved || savedPdfs.length > 0) && (
						<div style={{ width: '100%', marginTop: 48 }}>
							<div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
								<span
									style={{
										fontSize: 10,
										fontWeight: 700,
										letterSpacing: '0.12em',
										textTransform: 'uppercase',
										color: 'var(--text-3)',
									}}
								>
									Your Library
								</span>
								<div style={{ flex: 1, height: 1, background: 'var(--border-subtle)' }} />
							</div>

							{loadingSaved ? (
								<div style={{ fontSize: 13, color: 'var(--text-3)', padding: '12px 0' }}>
									Loading…
								</div>
							) : (
								<ul
									style={{
										listStyle: 'none',
										margin: 0,
										padding: 0,
										display: 'flex',
										flexDirection: 'column',
										gap: 8,
									}}
								>
									{savedPdfs.map((pdf) => (
										<li
											key={pdf.path}
											style={{
												display: 'flex',
												alignItems: 'center',
												gap: 12,
												padding: '10px 12px 10px 14px',
												borderRadius: 18,
												border: '1px solid var(--border)',
												background: 'var(--surface)',
												cursor: 'pointer',
												transition: 'border-color 0.15s, background 0.15s',
											}}
											onMouseEnter={(e) => {
												;(e.currentTarget as HTMLLIElement).style.borderColor = 'var(--accent)'
												;(e.currentTarget as HTMLLIElement).style.background = 'var(--soft)'
											}}
											onMouseLeave={(e) => {
												;(e.currentTarget as HTMLLIElement).style.borderColor = 'var(--border)'
												;(e.currentTarget as HTMLLIElement).style.background = 'var(--surface)'
											}}
											onClick={() => void handleOpenSaved(pdf)}
										>
											<div
												style={{
													width: 38,
													height: 38,
													borderRadius: 12,
													background: 'var(--accent-s)',
													display: 'flex',
													alignItems: 'center',
													justifyContent: 'center',
													flexShrink: 0,
												}}
											>
												{pdf.kind === 'link' ? (
													<svg
														width="16"
														height="16"
														viewBox="0 0 24 24"
														fill="none"
														stroke="var(--accent)"
														strokeWidth="1.9"
														strokeLinecap="round"
														strokeLinejoin="round"
														aria-hidden="true"
													>
														<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
														<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
													</svg>
												) : (
													<svg width="16" height="18" viewBox="0 0 24 24" fill="none">
														<path
															d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"
															stroke="var(--accent)"
															strokeWidth="2"
															strokeLinecap="round"
															strokeLinejoin="round"
														/>
														<path
															d="M14 2v6h6M16 13H8M16 17H8M10 9H8"
															stroke="var(--accent)"
															strokeWidth="1.5"
															strokeLinecap="round"
														/>
													</svg>
												)}
											</div>
											<div style={{ flex: 1, minWidth: 0 }}>
												<div
													style={{
														fontSize: 14,
														fontWeight: 600,
														color: 'var(--text-1)',
														overflow: 'hidden',
														textOverflow: 'ellipsis',
														whiteSpace: 'nowrap',
													}}
													title={pdf.kind === 'link' && pdf.sourceUrl ? pdf.sourceUrl : pdf.name}
												>
													{pdf.name}
												</div>
												<div className="library-item-meta">
													<span
														className={`library-type-badge library-type-${pdf.kind === 'link' ? 'link' : 'pdf'}`}
													>
														{pdf.kind === 'link' ? 'Link' : 'PDF'}
													</span>
													{pdf.lastPage && (
														<>
															<span className="library-meta-dot" aria-hidden="true">
																·
															</span>
															<span>Last read: page {pdf.lastPage}</span>
														</>
													)}
												</div>
											</div>
											<button
												type="button"
												aria-label={`Delete ${pdf.name}`}
												title="Delete"
												disabled={deletingPath === pdf.path}
												onClick={(e) => {
													e.stopPropagation()
													setPendingDelete(pdf)
												}}
												style={{
													flexShrink: 0,
													width: 30,
													height: 30,
													display: 'flex',
													alignItems: 'center',
													justifyContent: 'center',
													padding: 0,
													borderRadius: 8,
													border: 'none',
													background: 'transparent',
													color: 'var(--text-3)',
													cursor: deletingPath === pdf.path ? 'default' : 'pointer',
													opacity: deletingPath === pdf.path ? 0.5 : 1,
													transition: 'color 0.15s, background 0.15s',
												}}
												onMouseEnter={(e) => {
													if (deletingPath === pdf.path) return
													e.currentTarget.style.color = 'var(--danger)'
													e.currentTarget.style.background = 'var(--surface-2)'
												}}
												onMouseLeave={(e) => {
													e.currentTarget.style.color = 'var(--text-3)'
													e.currentTarget.style.background = 'transparent'
												}}
											>
												<svg
													width="15"
													height="15"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													strokeWidth="1.9"
													strokeLinecap="round"
													strokeLinejoin="round"
													aria-hidden="true"
												>
													<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" />
												</svg>
											</button>
											{pdf.lastPage != null && (
												<button
													type="button"
													onClick={(e) => {
														e.stopPropagation()
														void handleResumeSaved(pdf)
													}}
													className="btn-primary"
													style={{ flexShrink: 0, padding: '7px 14px', fontSize: 12 }}
												>
													Resume
												</button>
											)}
										</li>
									))}
								</ul>
							)}
						</div>
					)}
				</div>

				<ConfirmDialog
					open={pendingDelete !== null}
					title="Delete this document?"
					body={
						<>
							<span style={{ color: 'var(--text-1)', fontWeight: 600 }}>{pendingDelete?.name}</span>{' '}
							will be removed from your library, together with its notes and saved reading position.
							This cannot be undone.
						</>
					}
					confirmLabel="Delete"
					busy={deletingPath !== null}
					onConfirm={() => {
						if (pendingDelete) void handleDeleteSaved(pendingDelete)
					}}
					onCancel={() => {
						if (deletingPath === null) setPendingDelete(null)
					}}
				/>
			</main>
		)
	}

	const noTextMessage =
		pageData && pageData.words.length === 0
			? 'No text on this page (scanned/image PDFs are not supported — no OCR).'
			: null

	return (
		<main
			style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}
		>
			{/* Reader header */}
			<header
				className="app-titlebar"
				style={{
					borderBottom: '1px solid var(--border)',
					background: 'var(--bg)',
					padding: isFullscreen ? '0 20px' : '0 20px 0 92px',
					height: 59,
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'space-between',
					gap: 16,
					flexShrink: 0,
				}}
			>
				{/* Left: back to the library, then the current document */}
				<div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
					<button
						type="button"
						className="btn-pill icon-only"
						onClick={handleBackHome}
						aria-label="Back to library"
						title="Back to library"
						style={{ marginLeft: -6 }}
					>
						<svg
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2.2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M15 18l-6-6 6-6" />
						</svg>
					</button>
					<span className="doc-title" title={file.name}>
						{file.name.replace(/\.pdf$/i, '')}
					</span>
					{outline.length > 0 && !outlineOpen && (
						<button
							type="button"
							className="btn-pill"
							onClick={() => setOutlineOpen((o) => !o)}
							title="Show sections"
						>
							<svg
								width="15"
								height="15"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2.2"
								strokeLinecap="round"
								aria-hidden="true"
							>
								<path d="M4 7h16M4 12h16M4 17h16" />
							</svg>
							Sections
						</button>
					)}
				</div>

				{/* Right: status + actions */}
				<div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
					{uploadStatus === 'uploading' && (
						<span
							style={{
								fontSize: 12,
								color: 'var(--text-3)',
								display: 'flex',
								alignItems: 'center',
								gap: 5,
							}}
						>
							<span
								style={{
									width: 6,
									height: 6,
									borderRadius: '50%',
									background: 'var(--accent)',
									display: 'inline-block',
									animation: 'pulse 1.2s ease infinite',
								}}
							/>
							Saving
						</span>
					)}
					{uploadStatus === 'done' && (
						<span style={{ fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>Saved</span>
					)}
					{uploadStatus === 'error' && (
						<span style={{ fontSize: 12, color: 'var(--danger)' }}>Save failed</span>
					)}

					{currentPdfPath && (
						<BookmarksMenu
							bookmarks={bookmarks}
							currentPage={currentPage}
							onAdd={handleCreateBookmark}
							onDelete={handleDeleteBookmark}
							onNavigate={handlePageChange}
						/>
					)}

					{currentPdfPath && (
						<button
							type="button"
							onClick={() => {
								setAnnotationsOpen((o) => !o)
								setNotesOpen(false)
							}}
							className={`btn-pill icon-only${annotationsOpen ? ' active' : ''}`}
							aria-label="Toggle annotations"
							title="Annotations"
							style={{ position: 'relative' }}
						>
							<FaHighlighter size={13} />
							{allAnnotations.length > 0 && (
								<span
									style={{
										position: 'absolute',
										top: -4,
										right: -4,
										minWidth: 15,
										height: 15,
										padding: '0 4px',
										borderRadius: 99,
										background: 'var(--accent)',
										color: 'var(--on-accent)',
										fontSize: 9.5,
										fontWeight: 700,
										lineHeight: '15px',
										textAlign: 'center',
									}}
								>
									{allAnnotations.length}
								</span>
							)}
						</button>
					)}

					{currentPdfPath && (allNotes.length > 0 || notesOpen) && (
						<button
							type="button"
							onClick={() => {
								setNotesOpen((o) => !o)
								setAnnotationsOpen(false)
							}}
							className={`btn-pill icon-only${notesOpen ? ' active' : ''}`}
							aria-label="Toggle line notes"
							title="Line notes"
							style={{ position: 'relative' }}
						>
							<FaNotesMedical size={14} />
							{allNotes.length > 0 && (
								<span
									style={{
										position: 'absolute',
										top: -4,
										right: -4,
										minWidth: 15,
										height: 15,
										padding: '0 4px',
										borderRadius: 99,
										background: 'var(--accent)',
										color: 'var(--on-accent)',
										fontSize: 9.5,
										fontWeight: 700,
										lineHeight: '15px',
										textAlign: 'center',
									}}
								>
									{allNotes.length}
								</span>
							)}
						</button>
					)}

					<SettingsMenu
						voice={voice}
						onVoiceChange={handleVoiceChange}
						rate={rate}
						onRateChange={handleRateChange}
					/>
				</div>
			</header>

			<div className="flex-1 min-h-0 flex">
				{outlineOpen && outline.length > 0 && (
					<PdfOutline
						items={outline}
						currentPage={currentPage}
						onNavigate={handlePageChange}
						onCollapse={() => setOutlineOpen(false)}
					/>
				)}
				<div className="flex-1 min-w-0">
					<PdfViewer
						file={file}
						currentPage={currentPage}
						initialPage={initialPage}
						onPageChange={handlePageChange}
						onVisiblePageChange={handleVisiblePageChange}
						onPageReady={handlePageReady}
						onPrefetchPageReady={handlePrefetchPageReady}
						onLoad={handleLoad}
						onOutline={setOutline}
						currentWordIndex={tts.currentWordIndex}
						audioActive={audioActive}
						noTextMessage={noTextMessage}
						notes={currentPdfPath ? (notesByPage[currentPage] ?? []) : []}
						highlightNoteId={highlightNoteId}
						onNoteAdd={currentPdfPath ? handleAddNote : undefined}
						onNoteUpdate={currentPdfPath ? handleUpdateNote : undefined}
						onNoteDelete={currentPdfPath ? handleDeleteNote : undefined}
						annotations={currentPdfPath ? allAnnotations : []}
						highlightAnnotationId={highlightAnnotationId}
						onAnnotationCreate={currentPdfPath ? handleCreateAnnotation : undefined}
						onAnnotationUpdate={currentPdfPath ? handleUpdateAnnotation : undefined}
						onAnnotationDelete={currentPdfPath ? handleDeleteAnnotation : undefined}
						onExplainSelection={currentPdfPath ? handleExplainSelection : undefined}
						onReadFrom={handleReadFromSelection}
					/>
				</div>
				{notesOpen && currentPdfPath && (
					<NotesPanel
						notes={allNotes}
						currentPage={currentPage}
						onNavigate={(page, noteId) => {
							handlePageChange(page)
							setHighlightNoteId(noteId)
							setTimeout(() => setHighlightNoteId(null), 1800)
						}}
						onEdit={handleUpdateNote}
						onDelete={handleDeleteNote}
					/>
				)}
				{annotationsOpen && currentPdfPath && (
					<AnnotationsPanel
						annotations={allAnnotations}
						currentPage={currentPage}
						activeId={highlightAnnotationId}
						onNavigate={handleNavigateAnnotation}
						onEdit={handleUpdateAnnotation}
						onDelete={async (annotationId) => {
							const found = allAnnotations.find((a) => a.id === annotationId)
							if (found) setPendingAnnotationDelete(found)
						}}
						onCollapse={() => setAnnotationsOpen(false)}
					/>
				)}
			</div>
			<ConfirmDialog
				open={pendingAnnotationDelete !== null}
				title="Delete this annotation?"
				body={
					<>
						<span style={{ color: 'var(--text-1)', fontWeight: 600 }}>
							“{pendingAnnotationDelete?.text}”
						</span>{' '}
						on page {pendingAnnotationDelete?.pageNumber} will be removed. This cannot be undone.
					</>
				}
				confirmLabel="Delete"
				busy={deletingAnnotation}
				onConfirm={() => void handleConfirmDeleteAnnotation()}
				onCancel={() => {
					if (!deletingAnnotation) setPendingAnnotationDelete(null)
				}}
			/>
			<PlayerControls
				voice={voice}
				onVoiceChange={handleVoiceChange}
				rate={rate}
				onRateChange={handleRateChange}
				isPlaying={tts.isPlaying}
				isLoading={tts.isLoading}
				onPlay={onPlay}
				onPause={tts.pause}
				onStop={tts.stop}
				progress={tts.progress}
				error={tts.error}
				onRetry={tts.retry}
			/>
		</main>
	)
}
