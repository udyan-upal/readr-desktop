import { hasHole } from '@shared/text'
import type {
	DefineResponse,
	DefineSource,
	NewAnnotation,
	OutlineItem,
	PageText,
	PdfAnnotation,
	PdfNote,
	Word,
} from '@shared/types'
import { startOfRun, wordsToText } from '@shared/words'
// Bundled by Vite so the worker is served from the app origin (no CDN).
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
	type CSSProperties,
	type MouseEvent as ReactMouseEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import {
	FaBookOpen,
	FaCommentDots,
	FaNotesMedical,
	FaStrikethrough,
	FaVolumeUp,
} from 'react-icons/fa'
import { FiBookmark, FiCheck, FiLoader, FiTrash2, FiX } from 'react-icons/fi'
import { repairPageWords } from '@/lib/repairWords'

// pdf.js outline node shape (narrow subset we need).
interface RawOutlineItem {
	title: string
	dest: string | unknown[] | null
	items: RawOutlineItem[]
}

interface PdfDocLike {
	getDestination: (name: string) => Promise<unknown[] | null>
	getPageIndex: (ref: unknown) => Promise<number>
}

async function resolveOutline(doc: unknown, items: RawOutlineItem[]): Promise<OutlineItem[]> {
	const d = doc as PdfDocLike
	const out: OutlineItem[] = []
	for (const it of items) {
		let pageNumber: number | undefined
		try {
			let dest = it.dest as string | unknown[] | null
			if (typeof dest === 'string') dest = await d.getDestination(dest)
			if (Array.isArray(dest) && dest.length > 0) {
				const idx = await d.getPageIndex(dest[0])
				pageNumber = idx + 1
			}
		} catch {
			// Unresolvable destination — leave pageNumber undefined.
		}
		const children = it.items?.length ? await resolveOutline(doc, it.items) : []
		out.push({ title: it.title, pageNumber, items: children })
	}
	return out
}

interface Line {
	y: number
	bottom: number
	firstWordIndex: number
}

interface Props {
	file: File | null
	currentPage: number
	initialPage?: number
	onPageChange: (page: number) => void
	/** Scroll-driven page change: the user moved the viewport, not a nav control. */
	onVisiblePageChange?: (page: number) => void
	onPageReady: (page: PageText) => void
	onPrefetchPageReady?: (page: PageText) => void
	onLoad: (numPages: number) => void
	onOutline?: (items: OutlineItem[]) => void
	currentWordIndex: number
	/** Narration is playing or paused mid-page. */
	audioActive?: boolean
	noTextMessage?: string | null
	// Notes
	notes?: PdfNote[]
	highlightNoteId?: string | null
	onNoteAdd?: (lineY: number, wordIndex: number, text: string) => Promise<void>
	onNoteUpdate?: (noteId: string, text: string) => Promise<void>
	onNoteDelete?: (noteId: string) => Promise<void>
	// Selection annotations
	annotations?: PdfAnnotation[]
	highlightAnnotationId?: string | null
	onAnnotationCreate?: (annotation: NewAnnotation) => Promise<void>
	onAnnotationUpdate?: (annotationId: string, comment: string) => Promise<void>
	onAnnotationDelete?: (annotationId: string) => Promise<void>
	/** Explains a short selection (word or phrase) with optional surrounding context. */
	onExplainSelection?: (text: string, context: string) => Promise<DefineResponse>
	/** Starts narration at the first word of the selection. */
	onReadFrom?: (pageNumber: number, startWord: number, words: Word[]) => void
}

interface CanvasSize {
	cssW: number
	cssH: number
}

const EMPTY_WORDS: Word[] = []
const EMPTY_ANNOTATIONS: PdfAnnotation[] = []
const SCALE = 1.4
const PAGE_GAP = 18
const RENDER_AHEAD = 2
const KEEP_BEHIND = 3
/** A hair of horizontal padding keeps glyph edges inside the read-along trail. */
const WORD_PAD_X = 2
const WORD_PAD_Y = 0

const HIGHLIGHT_COLORS = [
	{ value: '#f5c84c', label: 'yellow' },
	{ value: '#7bd88f', label: 'green' },
	{ value: '#7fb3ff', label: 'blue' },
	{ value: '#ff9ec7', label: 'pink' },
] as const

const DEFAULT_HIGHLIGHT = HIGHLIGHT_COLORS[0].value

interface RectBox {
	x: number
	y: number
	w: number
	h: number
}

interface SelectionDraft {
	pageNumber: number
	startWord: number
	endWord: number
	text: string
	/** Viewport-space centre of the selection. */
	left: number
	top: number
	bottom: number
}

/** Character offsets of each measured word inside the page's text layer. */
interface PageWordAnchors {
	baseByNode: Map<Text, number>
	ranges: Array<{ start: number; end: number }>
}

type AnnotationEditor =
	| { mode: 'create'; draft: SelectionDraft }
	| { mode: 'edit'; annotation: PdfAnnotation }

interface MeaningCard {
	draft: SelectionDraft
	status: 'loading' | 'ready' | 'error'
	meaning: string | null
	source: DefineSource
	error: string | null
}

const MAX_MEANING_TEXT = 300
const MAX_MEANING_CONTEXT = 600
const MEANING_CONTEXT_WORDS = 30

const MEANING_SOURCE_LABELS: Record<DefineSource, string> = {
	'apple-intelligence': 'On-device',
	dictionary: 'Dictionary',
	none: '',
}

/** Words around a selection, so the explanation can use the sentence it sits in. */
function selectionContext(words: Word[] | undefined, start: number, end: number): string {
	if (!words?.length) return ''
	const from = Math.max(0, start - MEANING_CONTEXT_WORDS)
	const to = Math.min(words.length - 1, end + MEANING_CONTEXT_WORDS)
	return words
		.slice(from, to + 1)
		.map((word) => word.text)
		.join(' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, MAX_MEANING_CONTEXT)
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(value, max))
}

function elementFor(node: Node | null): Element | null {
	if (!node) return null
	return node instanceof Element ? node : node.parentElement
}

/** Groups a word range into one rect per visual line (splitting at column gaps). */
function buildAnnotationRects(words: Word[], start: number, end: number): RectBox[] {
	const rects: RectBox[] = []
	const from = Math.max(0, start)
	const to = Math.min(end, words.length - 1)

	for (let i = from; i <= to; i++) {
		const word = words[i]
		if (word.x == null || word.y == null || word.w == null || word.h == null) continue
		const last = rects[rects.length - 1]
		const sameLine =
			last != null &&
			Math.abs(word.y - last.y) <= Math.max(4, word.h * 0.6) &&
			word.x <= last.x + last.w + 30

		if (sameLine && last) {
			const right = Math.max(last.x + last.w, word.x + word.w)
			const bottom = Math.max(last.y + last.h, word.y + word.h)
			last.x = Math.min(last.x, word.x)
			last.y = Math.min(last.y, word.y)
			last.w = right - last.x
			last.h = bottom - last.y
		} else {
			rects.push({ x: word.x, y: word.y, w: word.w, h: word.h })
		}
	}

	return rects.map((rect) => ({
		x: rect.x - 1,
		y: rect.y - 1,
		w: rect.w + 2,
		h: rect.h + 2,
	}))
}

interface HoveredNote {
	id: string
	comment: string
	style: CSSProperties
}

const HOVER_CARD_WIDTH = 280

/** Places the note hover card under a word rect (viewport coords), or above it near the bottom. */
function hoverCardStyleFor(
	left: number,
	top: number,
	bottom: number,
	width: number,
): CSSProperties {
	const cardWidth = Math.min(HOVER_CARD_WIDTH, window.innerWidth - 24)
	const x = clamp(left + width / 2 - cardWidth / 2, 12, window.innerWidth - cardWidth - 12)
	const estimatedHeight = 120
	if (bottom + 8 + estimatedHeight <= window.innerHeight) {
		return { position: 'fixed', top: bottom + 8, left: x, width: cardWidth }
	}
	return { position: 'fixed', bottom: window.innerHeight - top + 8, left: x, width: cardWidth }
}

function popoverStyleFor(
	centerLeft: number,
	top: number,
	bottom: number,
	width = 300,
	estimatedHeight = 240,
): CSSProperties {
	const left = clamp(centerLeft - width / 2, 12, window.innerWidth - width - 12)
	const below = bottom + 12
	const top_ =
		below + estimatedHeight <= window.innerHeight ? below : Math.max(12, top - estimatedHeight - 12)
	return { position: 'fixed', top: top_, left, width }
}

// PDF.js is imported dynamically — it's a client-only lib w/ a worker.
export default function PdfViewer({
	file,
	currentPage,
	initialPage,
	onPageChange,
	onVisiblePageChange,
	onPageReady,
	onPrefetchPageReady,
	onLoad,
	onOutline,
	currentWordIndex,
	audioActive = false,
	noTextMessage,
	notes,
	highlightNoteId,
	onNoteAdd,
	onNoteUpdate,
	onNoteDelete,
	annotations,
	highlightAnnotationId,
	onAnnotationCreate,
	onAnnotationUpdate,
	onAnnotationDelete,
	onExplainSelection,
	onReadFrom,
}: Props) {
	const [numPages, setNumPages] = useState(0)
	const [pageDraft, setPageDraft] = useState<string | null>(null)
	const cancelPageEditRef = useRef(false)
	const pageInputRef = useRef<HTMLInputElement | null>(null)

	const commitPageDraft = useCallback(
		(value: string | null) => {
			setPageDraft(null)
			if (value === null || value === '') return
			const parsed = Number.parseInt(value, 10)
			if (!Number.isFinite(parsed)) return
			const target = Math.min(Math.max(parsed, 1), numPages || 1)
			if (target !== currentPage) onPageChange(target)
		},
		[currentPage, numPages, onPageChange],
	)

	// Typing a page number jumps there after a short pause; Enter or blur land sooner.
	useEffect(() => {
		if (!pageDraft || !Number.isFinite(Number.parseInt(pageDraft, 10))) return
		const timer = window.setTimeout(() => {
			commitPageDraft(pageDraft)
			// Keep the settled number selected so the next digits replace it.
			requestAnimationFrame(() => pageInputRef.current?.select())
		}, 1000)
		return () => window.clearTimeout(timer)
	}, [pageDraft, commitPageDraft])
	const [loading, setLoading] = useState(false)
	const [sizes, setSizes] = useState<Record<number, CanvasSize>>({})
	const [wordsByPage, setWordsByPage] = useState<Record<number, Word[]>>({})
	const [rendered, setRendered] = useState<Record<number, boolean>>({})

	const pdfRef = useRef<unknown>(null)
	const scrollRef = useRef<HTMLDivElement>(null)
	const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map())
	const renderedRef = useRef<Set<number>>(new Set())
	const renderingRef = useRef<Set<number>>(new Set())
	const renderCancelsRef = useRef<Map<number, { cancelled: boolean }>>(new Map())
	const wordsRef = useRef<Record<number, Word[]>>({})
	const wordAnchorsRef = useRef<Record<number, PageWordAnchors>>({})
	const lastScrolledRef = useRef(-1)
	const reportedPageRef = useRef(0)
	const sentPageRef = useRef(0)
	const suppressReportUntilRef = useRef(0)
	const scrollRafRef = useRef(0)
	const followRef = useRef(true)
	const audioActiveRef = useRef(audioActive)
	const programmaticScrollUntilRef = useRef(0)
	const [showFollow, setShowFollow] = useState(false)
	const [showScrollTop, setShowScrollTop] = useState(false)

	const currentPageRef = useRef(currentPage)
	const onPageReadyRef = useRef(onPageReady)
	const onPrefetchPageReadyRef = useRef(onPrefetchPageReady)
	const onVisiblePageChangeRef = useRef(onVisiblePageChange)

	useEffect(() => {
		currentPageRef.current = currentPage
		onPageReadyRef.current = onPageReady
		onPrefetchPageReadyRef.current = onPrefetchPageReady
		onVisiblePageChangeRef.current = onVisiblePageChange
	}, [currentPage, onPageReady, onPrefetchPageReady, onVisiblePageChange])

	useEffect(() => {
		audioActiveRef.current = audioActive
		if (!audioActive) {
			followRef.current = true
			setShowFollow(false)
		}
	}, [audioActive])

	/** Floating affordances: back to spoken word, and back to top. */
	const refreshFloating = useCallback(() => {
		const scrollEl = scrollRef.current
		if (!scrollEl) return
		setShowScrollTop(scrollEl.scrollTop > 360)
		if (!audioActiveRef.current) {
			setShowFollow(false)
			return
		}
		const el = pageElsRef.current
			.get(currentPageRef.current)
			?.querySelector('.pdf-highlight.visible')
		if (!el) {
			setShowFollow(false)
			return
		}
		const containerRect = scrollEl.getBoundingClientRect()
		const rect = el.getBoundingClientRect()
		const visible = rect.bottom > containerRect.top + 20 && rect.top < containerRect.bottom - 100
		setShowFollow(!visible)
	}, [])

	const pageWords = wordsByPage[currentPage] ?? EMPTY_WORDS
	const activeSize = sizes[currentPage] ?? { cssW: 0, cssH: 0 }

	const annotationItemsByPage = useMemo(() => {
		const map: Record<number, Array<{ annotation: PdfAnnotation; rects: RectBox[] }>> = {}
		for (const annotation of annotations ?? []) {
			const words = wordsByPage[annotation.pageNumber]
			if (!words?.length) continue
			const rects = buildAnnotationRects(words, annotation.startWord, annotation.endWord)
			if (!rects.length) continue
			;(map[annotation.pageNumber] ??= []).push({ annotation, rects })
		}
		return map
	}, [annotations, wordsByPage])

	// Note state
	const [editingLine, setEditingLine] = useState<Line | null>(null)
	const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
	const [noteText, setNoteText] = useState('')
	const [noteError, setNoteError] = useState<string | null>(null)
	const [isSavingNote, setIsSavingNote] = useState(false)
	const noteTextareaRef = useRef<HTMLTextAreaElement>(null)
	const pageContainerRef = useRef<HTMLDivElement>(null)
	const [popoverFixedStyle, setPopoverFixedStyle] = useState<CSSProperties>({})

	// Selection annotation state
	const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(null)
	const overlappingAnnotations = useMemo(() => {
		if (!selectionDraft) return EMPTY_ANNOTATIONS
		return (annotations ?? []).filter(
			(annotation) =>
				annotation.pageNumber === selectionDraft.pageNumber &&
				annotation.startWord <= selectionDraft.endWord &&
				annotation.endWord >= selectionDraft.startWord,
		)
	}, [annotations, selectionDraft])
	const [annotationEditor, setAnnotationEditor] = useState<AnnotationEditor | null>(null)
	const [annotationText, setAnnotationText] = useState('')
	const [annotationError, setAnnotationError] = useState<string | null>(null)
	const [savingAnnotation, setSavingAnnotation] = useState(false)
	const [annotationPopoverStyle, setAnnotationPopoverStyle] = useState<CSSProperties>({})
	const annotationTextareaRef = useRef<HTMLTextAreaElement>(null)

	// Meaning card state
	const [meaningCard, setMeaningCard] = useState<MeaningCard | null>(null)
	const [meaningPopoverStyle, setMeaningPopoverStyle] = useState<CSSProperties>({})
	const meaningRequestRef = useRef(0)

	// Hovered note annotation: shows its note text without clicking the margin marker
	const [hoveredNote, setHoveredNote] = useState<HoveredNote | null>(null)

	const updateHoveredNote = useCallback(
		(event: ReactMouseEvent<HTMLDivElement>, page: number) => {
			if (event.buttons !== 0 || selectionDraft || annotationEditor || meaningCard) {
				setHoveredNote((current) => (current ? null : current))
				return
			}
			const bounds = event.currentTarget.getBoundingClientRect()
			const x = event.clientX - bounds.left
			const y = event.clientY - bounds.top
			let next: HoveredNote | null = null
			for (const { annotation, rects } of annotationItemsByPage[page] ?? []) {
				const comment = annotation.comment?.trim()
				if (annotation.type !== 'comment' || !comment) continue
				const rect = rects.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)
				if (!rect) continue
				next = {
					id: annotation.id,
					comment,
					style: hoverCardStyleFor(
						bounds.left + rect.x,
						bounds.top + rect.y,
						bounds.top + rect.y + rect.h,
						rect.w,
					),
				}
				break
			}
			setHoveredNote((current) => (current?.id === next?.id ? current : next))
		},
		[annotationItemsByPage, selectionDraft, annotationEditor, meaningCard],
	)

	// A scroll or window blur moves the text away from the card, so drop it.
	useEffect(() => {
		if (!hoveredNote) return
		const clear = () => setHoveredNote(null)
		window.addEventListener('scroll', clear, true)
		window.addEventListener('blur', clear)
		return () => {
			window.removeEventListener('scroll', clear, true)
			window.removeEventListener('blur', clear)
		}
	}, [hoveredNote])

	/** Closes the meaning card and drops any in-flight response. */
	const dismissMeaning = useCallback(() => {
		meaningRequestRef.current += 1
		setMeaningCard(null)
	}, [])

	useEffect(() => {
		setEditingLine(null)
		setEditingNoteId(null)
		setNoteText('')
		setNoteError(null)
		setIsSavingNote(false)
	}, [pageWords])

	const cancelNote = useCallback(() => {
		setEditingLine(null)
		setEditingNoteId(null)
		setNoteText('')
		setNoteError(null)
		setIsSavingNote(false)
	}, [])

	// Anchor the note popover to the active page.
	useEffect(() => {
		pageContainerRef.current = pageElsRef.current.get(currentPage) ?? null
	}, [currentPage, rendered])

	useEffect(() => {
		if (!editingLine || !pageContainerRef.current) return
		const rect = pageContainerRef.current.getBoundingClientRect()
		const topInPdf = Math.min(editingLine.y, Math.max(0, activeSize.cssH - 210))
		const top = rect.top + topInPdf
		const popoverW = 280
		const gap = 14
		if (rect.right + popoverW + gap <= window.innerWidth) {
			setPopoverFixedStyle({ position: 'fixed', top, left: rect.right + gap, width: popoverW })
		} else {
			setPopoverFixedStyle({
				position: 'fixed',
				top,
				right: window.innerWidth - rect.right + 10,
				width: Math.min(popoverW, rect.width - 20),
			})
		}
	}, [editingLine, activeSize.cssH])

	const openExistingNote = useCallback((note: PdfNote) => {
		setEditingLine({ y: note.lineY, bottom: note.lineY + 20, firstWordIndex: note.wordIndex })
		setEditingNoteId(note.id)
		setNoteText(note.noteText)
		setNoteError(null)
		setTimeout(() => noteTextareaRef.current?.focus(), 50)
	}, [])

	const handleSaveNote = useCallback(async () => {
		const text = noteText.trim()
		if (!editingLine || !text || isSavingNote) return
		setIsSavingNote(true)
		setNoteError(null)
		try {
			if (editingNoteId && onNoteUpdate) {
				await onNoteUpdate(editingNoteId, text)
			} else if (onNoteAdd) {
				await onNoteAdd(editingLine.y, editingLine.firstWordIndex, text)
			}
			cancelNote()
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Failed to save note'
			setNoteError(message)
		} finally {
			setIsSavingNote(false)
		}
	}, [editingLine, editingNoteId, noteText, onNoteAdd, onNoteUpdate, cancelNote, isSavingNote])

	const handleDeleteNote = useCallback(async () => {
		if (!editingNoteId || !onNoteDelete || isSavingNote) return
		setIsSavingNote(true)
		setNoteError(null)
		try {
			await onNoteDelete(editingNoteId)
			cancelNote()
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Failed to delete note'
			setNoteError(message)
		} finally {
			setIsSavingNote(false)
		}
	}, [editingNoteId, onNoteDelete, cancelNote, isSavingNote])

	const closeAnnotationEditor = useCallback(() => {
		setAnnotationEditor(null)
		setAnnotationText('')
		setAnnotationError(null)
		setSavingAnnotation(false)
		window.getSelection()?.removeAllRanges()
	}, [])

	/** Turns a text selection in the pdf.js text layer into word-index anchors. */
	const captureSelection = useCallback(() => {
		const selection = window.getSelection()
		if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
			setSelectionDraft(null)
			return
		}
		if (elementFor(selection.anchorNode)?.closest('.note-editor-popover')) {
			setSelectionDraft(null)
			return
		}

		const range = selection.getRangeAt(0)
		const text = selection.toString().replace(/\s+/g, ' ').trim()
		const anchorEl = elementFor(selection.anchorNode)
		const focusEl = elementFor(selection.focusNode)
		if (!text || !anchorEl || !focusEl) {
			setSelectionDraft(null)
			return
		}
		if (!anchorEl.closest('.pdf-textlayer')) {
			setSelectionDraft(null)
			return
		}

		const pageEl = anchorEl.closest<HTMLElement>('.pdf-page-shell')
		const focusPageEl = focusEl.closest<HTMLElement>('.pdf-page-shell')
		if (!pageEl || pageEl !== focusPageEl) {
			setSelectionDraft(null)
			return
		}

		const pageNumber = Number(pageEl.dataset.page)
		const words = wordsRef.current[pageNumber]
		const anchors = wordAnchorsRef.current[pageNumber]
		if (!words?.length || !anchors?.baseByNode.size) {
			setSelectionDraft(null)
			return
		}

		// Map the selection to character offsets inside the text layer, then to
		// words. Rect intersection is unreliable on pdf.js spans — a single word's
		// rect can touch words on other lines and widen a saved annotation.
		const startBase =
			range.startContainer.nodeType === Node.TEXT_NODE
				? anchors.baseByNode.get(range.startContainer as Text)
				: undefined
		const endBase =
			range.endContainer.nodeType === Node.TEXT_NODE
				? anchors.baseByNode.get(range.endContainer as Text)
				: undefined
		if (startBase == null || endBase == null) {
			setSelectionDraft(null)
			return
		}

		const from = Math.min(startBase + range.startOffset, endBase + range.endOffset)
		const to = Math.max(startBase + range.startOffset, endBase + range.endOffset)
		let start = Number.POSITIVE_INFINITY
		let end = -1
		for (let i = 0; i < anchors.ranges.length; i++) {
			const word = anchors.ranges[i]
			if (word.end <= from || word.start >= to) continue
			if (i < start) start = i
			if (i > end) end = i
		}

		if (end < 0) {
			setSelectionDraft(null)
			return
		}

		// The DOM selection carries the broken font's code points; use the repaired
		// words so "Means", notes and annotations get readable text.
		const selected = hasHole(text)
			? wordsToText(words.slice(startOfRun(words, start), end + 1))
			: text

		const bounding = range.getBoundingClientRect()
		setSelectionDraft({
			pageNumber,
			startWord: start,
			endWord: end,
			text: selected || text,
			left: clamp(bounding.left + bounding.width / 2, 150, window.innerWidth - 150),
			top: bounding.top,
			bottom: bounding.bottom,
		})
		setAnnotationError(null)
	}, [])

	useEffect(() => {
		const onMouseUp = (event: MouseEvent) => {
			const target = event.target instanceof Element ? event.target : null
			if (
				target?.closest(
					'.annotation-toolbar, .note-editor-popover, .notes-panel, .annotations-panel, .reader-pagebar',
				)
			) {
				return
			}
			// Let the browser finish the selection before reading it.
			window.setTimeout(captureSelection, 0)
		}
		const onMouseDown = (event: MouseEvent) => {
			const target = event.target instanceof Element ? event.target : null
			if (!target?.closest('.meaning-popover')) dismissMeaning()
			if (target?.closest('.annotation-toolbar, .note-editor-popover')) return
			setSelectionDraft(null)
		}
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return
			dismissMeaning()
			window.getSelection()?.removeAllRanges()
			setSelectionDraft(null)
			setAnnotationEditor(null)
			setAnnotationText('')
			setAnnotationError(null)
		}
		document.addEventListener('mouseup', onMouseUp)
		document.addEventListener('mousedown', onMouseDown)
		document.addEventListener('keydown', onKeyDown)
		return () => {
			document.removeEventListener('mouseup', onMouseUp)
			document.removeEventListener('mousedown', onMouseDown)
			document.removeEventListener('keydown', onKeyDown)
		}
	}, [captureSelection, dismissMeaning])

	const removeSelectionAnnotations = useCallback(async () => {
		if (!onAnnotationDelete) return
		const targets = overlappingAnnotations.filter((annotation) => annotation.type !== 'comment')
		if (targets.length === 0) return
		setSavingAnnotation(true)
		setAnnotationError(null)
		try {
			await Promise.all(targets.map((annotation) => onAnnotationDelete(annotation.id)))
			setSelectionDraft(null)
			window.getSelection()?.removeAllRanges()
		} catch (err) {
			setAnnotationError(err instanceof Error ? err.message : 'Could not remove the annotation.')
		} finally {
			setSavingAnnotation(false)
		}
	}, [onAnnotationDelete, overlappingAnnotations])

	const submitAnnotation = useCallback(
		async (type: 'highlight' | 'strikethrough', color: string | null) => {
			if (!selectionDraft) return

			// The same colour, or Strike on a struck range, removes the annotation.
			const matching = overlappingAnnotations.filter(
				(annotation) =>
					annotation.type === type &&
					(type === 'strikethrough' || (annotation.color ?? DEFAULT_HIGHLIGHT) === color),
			)
			if (matching.length > 0) {
				if (!onAnnotationDelete) return
				setSavingAnnotation(true)
				setAnnotationError(null)
				try {
					await Promise.all(matching.map((annotation) => onAnnotationDelete(annotation.id)))
					setSelectionDraft(null)
					window.getSelection()?.removeAllRanges()
				} catch (err) {
					setAnnotationError(
						err instanceof Error ? err.message : 'Could not remove the annotation.',
					)
				} finally {
					setSavingAnnotation(false)
				}
				return
			}

			if (!onAnnotationCreate) return
			setSavingAnnotation(true)
			setAnnotationError(null)
			try {
				await onAnnotationCreate({
					pageNumber: selectionDraft.pageNumber,
					startWord: selectionDraft.startWord,
					endWord: selectionDraft.endWord,
					type,
					color,
					text: selectionDraft.text,
					comment: null,
				})
				setSelectionDraft(null)
				window.getSelection()?.removeAllRanges()
			} catch (err) {
				setAnnotationError(err instanceof Error ? err.message : 'Could not save the annotation.')
			} finally {
				setSavingAnnotation(false)
			}
		},
		[selectionDraft, onAnnotationCreate, onAnnotationDelete, overlappingAnnotations],
	)

	const openCommentForSelection = useCallback(() => {
		if (!selectionDraft) return
		setAnnotationEditor({ mode: 'create', draft: selectionDraft })
		setAnnotationText('')
		setAnnotationError(null)
		setAnnotationPopoverStyle(
			popoverStyleFor(selectionDraft.left, selectionDraft.top, selectionDraft.bottom),
		)
		setSelectionDraft(null)
		window.setTimeout(() => annotationTextareaRef.current?.focus(), 50)
	}, [selectionDraft])

	const readFromSelection = useCallback(() => {
		if (!selectionDraft || !onReadFrom) return
		const words = wordsByPage[selectionDraft.pageNumber]
		if (!words?.length) return
		onReadFrom(selectionDraft.pageNumber, selectionDraft.startWord, words)
		setSelectionDraft(null)
		window.getSelection()?.removeAllRanges()
	}, [selectionDraft, onReadFrom, wordsByPage])

	const openMeaningForSelection = useCallback(async () => {
		if (!selectionDraft || !onExplainSelection) return
		const draft = selectionDraft
		const requestId = meaningRequestRef.current + 1
		meaningRequestRef.current = requestId
		setMeaningCard({ draft, status: 'loading', meaning: null, source: 'none', error: null })
		setMeaningPopoverStyle(popoverStyleFor(draft.left, draft.top, draft.bottom, 340, 300))
		setSelectionDraft(null)
		const context = selectionContext(
			wordsRef.current[draft.pageNumber],
			draft.startWord,
			draft.endWord,
		)
		try {
			const result = await onExplainSelection(draft.text, context)
			if (meaningRequestRef.current !== requestId) return
			setMeaningCard({
				draft,
				status: 'ready',
				meaning: result.meaning,
				source: result.source,
				error: null,
			})
		} catch (err) {
			if (meaningRequestRef.current !== requestId) return
			setMeaningCard({
				draft,
				status: 'error',
				meaning: null,
				source: 'none',
				error: err instanceof Error ? err.message : 'Could not explain the selection.',
			})
		}
	}, [selectionDraft, onExplainSelection])

	const saveMeaningAsNote = useCallback(async () => {
		if (!meaningCard?.meaning || !onAnnotationCreate) return
		const { draft, meaning } = meaningCard
		setSavingAnnotation(true)
		setMeaningCard((card) => (card ? { ...card, error: null } : card))
		try {
			await onAnnotationCreate({
				pageNumber: draft.pageNumber,
				startWord: draft.startWord,
				endWord: draft.endWord,
				type: 'comment',
				color: DEFAULT_HIGHLIGHT,
				text: draft.text,
				comment: meaning,
			})
			dismissMeaning()
			window.getSelection()?.removeAllRanges()
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Could not save the note.'
			setMeaningCard((card) => (card ? { ...card, error: message } : card))
		} finally {
			setSavingAnnotation(false)
		}
	}, [meaningCard, onAnnotationCreate, dismissMeaning])

	const openAnnotationEditor = useCallback(
		(annotation: PdfAnnotation, event: React.MouseEvent<HTMLButtonElement>) => {
			const rect = event.currentTarget.getBoundingClientRect()
			setAnnotationEditor({ mode: 'edit', annotation })
			setAnnotationText(annotation.comment ?? '')
			setAnnotationError(null)
			setSelectionDraft(null)
			setAnnotationPopoverStyle(popoverStyleFor(rect.left + rect.width / 2, rect.top, rect.bottom))
			window.setTimeout(() => annotationTextareaRef.current?.focus(), 50)
		},
		[],
	)

	const saveAnnotationComment = useCallback(async () => {
		if (!annotationEditor) return
		setSavingAnnotation(true)
		setAnnotationError(null)
		try {
			if (annotationEditor.mode === 'create') {
				if (!onAnnotationCreate) return
				const draft = annotationEditor.draft
				await onAnnotationCreate({
					pageNumber: draft.pageNumber,
					startWord: draft.startWord,
					endWord: draft.endWord,
					type: 'comment',
					color: DEFAULT_HIGHLIGHT,
					text: draft.text,
					comment: annotationText.trim() || null,
				})
			} else {
				if (!onAnnotationUpdate) return
				await onAnnotationUpdate(annotationEditor.annotation.id, annotationText.trim())
			}
			setAnnotationEditor(null)
			setAnnotationText('')
			window.getSelection()?.removeAllRanges()
		} catch (err) {
			setAnnotationError(err instanceof Error ? err.message : 'Could not save the annotation.')
		} finally {
			setSavingAnnotation(false)
		}
	}, [annotationEditor, annotationText, onAnnotationCreate, onAnnotationUpdate])

	const deleteEditedAnnotation = useCallback(async () => {
		if (annotationEditor?.mode !== 'edit' || !onAnnotationDelete) return
		setSavingAnnotation(true)
		setAnnotationError(null)
		try {
			await onAnnotationDelete(annotationEditor.annotation.id)
			setAnnotationEditor(null)
			setAnnotationText('')
		} catch (err) {
			setAnnotationError(err instanceof Error ? err.message : 'Could not delete the annotation.')
		} finally {
			setSavingAnnotation(false)
		}
	}, [annotationEditor, onAnnotationDelete])

	// Page navigation invalidates the viewport-anchored selection UI.
	useEffect(() => {
		setSelectionDraft(null)
		setAnnotationEditor(null)
		setAnnotationText('')
		setAnnotationError(null)
		dismissMeaning()
	}, [currentPage, dismissMeaning])

	// Reveal an annotation picked from the side panel.
	useEffect(() => {
		if (!highlightAnnotationId) return
		const el = pageElsRef.current
			.get(currentPage)
			?.querySelector<HTMLElement>(`[data-annotation-id="${highlightAnnotationId}"]`)
		el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
	}, [highlightAnnotationId, currentPage, rendered])

	/** Renders one page's canvas and text layer, then measures word rectangles. */
	const renderPage = useCallback(async (pageNumber: number) => {
		if (renderedRef.current.has(pageNumber) || renderingRef.current.has(pageNumber)) return
		const doc = pdfRef.current as { getPage: (n: number) => Promise<unknown> } | null
		const shell = pageElsRef.current.get(pageNumber)
		if (!doc || !shell) return

		const canvas = shell.querySelector('canvas')
		const tlContainer = shell.querySelector<HTMLDivElement>('.pdf-textlayer')
		if (!canvas || !tlContainer) return

		renderingRef.current.add(pageNumber)
		const token = { cancelled: false }
		renderCancelsRef.current.set(pageNumber, token)

		try {
			const pdfjs = await import('pdfjs-dist')
			const page = (await doc.getPage(pageNumber)) as {
				getViewport: (args: { scale: number }) => {
					width: number
					height: number
					transform: number[]
				}
				getTextContent: () => Promise<unknown>
				render: (args: { canvasContext: CanvasRenderingContext2D; viewport: unknown }) => {
					promise: Promise<void>
					cancel: () => void
				}
			}
			if (token.cancelled) return

			const dpr = window.devicePixelRatio || 1
			const cssViewport = page.getViewport({ scale: SCALE })
			const renderViewport = page.getViewport({ scale: SCALE * dpr })

			canvas.width = renderViewport.width
			canvas.height = renderViewport.height
			canvas.style.width = `${cssViewport.width}px`
			canvas.style.height = `${cssViewport.height}px`
			const ctx = canvas.getContext('2d')!
			const task = page.render({ canvasContext: ctx, viewport: renderViewport })
			try {
				await task.promise
			} catch {
				/* cancelled */
			}
			if (token.cancelled) return

			tlContainer.innerHTML = ''
			tlContainer.style.width = `${cssViewport.width}px`
			tlContainer.style.height = `${cssViewport.height}px`
			tlContainer.style.setProperty('--scale-factor', String(SCALE))

			const textContent = await page.getTextContent()
			if (token.cancelled) return

			const textLayer = new pdfjs.TextLayer({
				textContentSource: textContent as never,
				container: tlContainer,
				viewport: cssViewport as never,
			})
			await textLayer.render()
			if (token.cancelled) return

			// Measure per-word rects via DOM Range — matches pdf.js font metrics.
			const containerRect = tlContainer.getBoundingClientRect()
			const spans = tlContainer.querySelectorAll<HTMLSpanElement>('span')
			const words: Word[] = []
			const anchors: PageWordAnchors = { baseByNode: new Map(), ranges: [] }
			let offsetBase = 0

			for (const span of spans) {
				const node = span.firstChild
				if (!node || node.nodeType !== Node.TEXT_NODE) continue
				const text = node.textContent ?? ''
				anchors.baseByNode.set(node as Text, offsetBase)
				const spanBase = offsetBase
				offsetBase += text.length
				if (!text.trim()) continue

				let i = 0
				while (i < text.length) {
					while (i < text.length && /\s/.test(text[i])) i++
					if (i >= text.length) break
					const start = i
					while (i < text.length && !/\s/.test(text[i])) i++
					const end = i
					const tokenText = text.slice(start, end)

					const range = document.createRange()
					range.setStart(node, start)
					range.setEnd(node, end)
					const rect = range.getBoundingClientRect()

					words.push({
						text: tokenText,
						index: words.length,
						x: rect.left - containerRect.left,
						y: rect.top - containerRect.top,
						w: rect.width,
						h: rect.height,
					})
					anchors.ranges.push({ start: spanBase + start, end: spanBase + end })
				}
			}

			if (Math.abs(pageNumber - currentPageRef.current) > RENDER_AHEAD + KEEP_BEHIND) {
				canvas.width = 0
				canvas.height = 0
				tlContainer.innerHTML = ''
				return
			}

			// Broken fonts drop ligature letters; restore them before anything reads the page.
			const pageWords = await repairPageWords(words)
			if (token.cancelled) return

			wordsRef.current = { ...wordsRef.current, [pageNumber]: pageWords }
			wordAnchorsRef.current = { ...wordAnchorsRef.current, [pageNumber]: anchors }
			setWordsByPage(wordsRef.current)
			renderedRef.current.add(pageNumber)
			setRendered((prev) => ({ ...prev, [pageNumber]: true }))

			const payload: PageText = {
				pageNumber,
				text: wordsToText(pageWords),
				words: pageWords,
			}
			if (pageNumber === currentPageRef.current) {
				lastScrolledRef.current = -1
				onPageReadyRef.current(payload)
			} else if (pageNumber === currentPageRef.current + 1) {
				onPrefetchPageReadyRef.current?.(payload)
			}
		} catch (err) {
			// biome-ignore lint/suspicious/noConsole: client diagnostic; swap for logger when a browser-safe one exists
			console.error('[PdfViewer] render error', err)
		} finally {
			renderingRef.current.delete(pageNumber)
			if (renderCancelsRef.current.get(pageNumber) === token) {
				renderCancelsRef.current.delete(pageNumber)
			}
		}
	}, [])

	const ensureWindow = useCallback(
		(pageNumber: number) => {
			for (
				let p = Math.max(1, pageNumber - 1);
				p <= Math.min(numPages, pageNumber + RENDER_AHEAD);
				p++
			) {
				if (!renderedRef.current.has(p)) void renderPage(p)
			}
			// Free canvases far from the viewport so large PDFs stay cheap.
			if (renderedRef.current.size > 6) {
				for (const p of Array.from(renderedRef.current)) {
					if (p === currentPageRef.current) continue
					if (p >= pageNumber - KEEP_BEHIND && p <= pageNumber + RENDER_AHEAD + 1) continue
					const shell = pageElsRef.current.get(p)
					const canvas = shell?.querySelector('canvas')
					const tl = shell?.querySelector<HTMLDivElement>('.pdf-textlayer')
					if (canvas) {
						canvas.width = 0
						canvas.height = 0
					}
					if (tl) tl.innerHTML = ''
					renderedRef.current.delete(p)
					setRendered((prev) => {
						if (!prev[p]) return prev
						const next = { ...prev }
						delete next[p]
						return next
					})
				}
			}
		},
		[numPages, renderPage],
	)

	const handleScroll = useCallback(() => {
		if (scrollRafRef.current) return
		scrollRafRef.current = requestAnimationFrame(() => {
			scrollRafRef.current = 0
			const scrollEl = scrollRef.current
			if (!scrollEl) return
			// Viewport-anchored selection UI does not follow the page while scrolling.
			setSelectionDraft((draft) => (draft ? null : draft))
			const anchor = scrollEl.getBoundingClientRect().top + scrollEl.clientHeight * 0.33
			const programmatic = Date.now() < programmaticScrollUntilRef.current
			setShowScrollTop(scrollEl.scrollTop > 360)

			let visible = reportedPageRef.current || 1
			for (const [p, el] of pageElsRef.current) {
				const rect = el.getBoundingClientRect()
				if (rect.top <= anchor && rect.bottom > anchor) {
					visible = p
					break
				}
			}

			ensureWindow(visible)
			if (audioActiveRef.current && currentPageRef.current !== visible) {
				// Keep the spoken page rendered while the reader browses elsewhere.
				if (!renderedRef.current.has(currentPageRef.current)) {
					void renderPage(currentPageRef.current)
				}
			}
			if (!programmatic && audioActiveRef.current) {
				// Browsing away from the spoken text pauses auto-follow until the
				// reader taps "Back to audio".
				followRef.current = false
			}
			refreshFloating()
			if (visible === reportedPageRef.current) return
			reportedPageRef.current = visible
			if (Date.now() < suppressReportUntilRef.current) return
			sentPageRef.current = visible
			onVisiblePageChangeRef.current?.(visible)
		})
	}, [ensureWindow, refreshFloating, renderPage])

	// A wheel/touch/drag means the reader is browsing away deliberately; stop
	// auto-following the spoken word immediately, before the scroll handler runs.
	useEffect(() => {
		const el = scrollRef.current
		if (!el) return
		const onUserScroll = () => {
			if (!audioActiveRef.current) return
			followRef.current = false
			refreshFloating()
		}
		el.addEventListener('wheel', onUserScroll, { passive: true })
		el.addEventListener('touchmove', onUserScroll, { passive: true })
		el.addEventListener('pointerdown', onUserScroll)
		return () => {
			el.removeEventListener('wheel', onUserScroll)
			el.removeEventListener('touchmove', onUserScroll)
			el.removeEventListener('pointerdown', onUserScroll)
		}
	}, [refreshFloating])

	// Load PDF, size every page up front, then let the scroll window render them.
	useEffect(() => {
		if (!file) {
			pdfRef.current = null
			setNumPages(0)
			setSizes({})
			setWordsByPage({})
			setRendered({})
			wordsRef.current = {}
			wordAnchorsRef.current = {}
			renderedRef.current.clear()
			renderingRef.current.clear()
			pageElsRef.current.clear()
			return
		}
		let cancelled = false
		setLoading(true)
		setWordsByPage({})
		setRendered({})
		wordsRef.current = {}
		renderedRef.current.clear()
		pageElsRef.current.clear()

		;(async () => {
			const pdfjs = await import('pdfjs-dist')
			pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

			const buf = await file.arrayBuffer()
			const doc = await pdfjs.getDocument({ data: buf }).promise
			if (cancelled) return
			pdfRef.current = doc
			setNumPages(doc.numPages)
			onLoad(doc.numPages)

			const nextSizes: Record<number, CanvasSize> = {}
			for (let p = 1; p <= doc.numPages; p++) {
				const page = await doc.getPage(p)
				const viewport = page.getViewport({ scale: SCALE })
				nextSizes[p] = { cssW: viewport.width, cssH: viewport.height }
			}
			if (cancelled) return
			setSizes(nextSizes)
			setLoading(false)

			const startPage = initialPage && initialPage > 1 ? Math.min(initialPage, doc.numPages) : 1
			onPageChange(startPage)

			// Resolve PDF outline (bookmarks) → page numbers.
			if (onOutline) {
				try {
					const raw = await (
						doc as unknown as {
							getOutline: () => Promise<RawOutlineItem[] | null>
						}
					).getOutline()
					if (!cancelled) {
						const resolved = raw ? await resolveOutline(doc, raw) : []
						onOutline(resolved)
					}
				} catch (err) {
					// biome-ignore lint/suspicious/noConsole: client diagnostic; swap for logger when a browser-safe one exists
					console.warn('[PdfViewer] outline fetch failed', err)
					onOutline([])
				}
			}
		})().catch((err) => {
			// biome-ignore lint/suspicious/noConsole: client diagnostic; swap for logger when a browser-safe one exists
			console.error('[PdfViewer] load error', err)
			setLoading(false)
		})

		return () => {
			cancelled = true
			for (const token of renderCancelsRef.current.values()) token.cancelled = true
			renderCancelsRef.current.clear()
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [file])

	// Scroll the viewport when navigation comes from outside (TOC, page controls, TTS).
	useEffect(() => {
		if (!numPages || !sizes[currentPage]) return
		if (reportedPageRef.current === currentPage) return
		const scrollEl = scrollRef.current
		const el = pageElsRef.current.get(currentPage)
		if (!scrollEl || !el) return
		const previous = reportedPageRef.current
		reportedPageRef.current = currentPage
		sentPageRef.current = currentPage
		suppressReportUntilRef.current = Date.now() + 900
		programmaticScrollUntilRef.current = Date.now() + 900
		if (audioActiveRef.current) followRef.current = true
		const top =
			scrollEl.scrollTop +
			el.getBoundingClientRect().top -
			scrollEl.getBoundingClientRect().top -
			12
		// Long jumps land instantly. A smooth scroll can still be in flight when the
		// programmatic-scroll window ends, and the page the viewport happens to be on
		// then would overwrite the page the reader asked for.
		const distance = Math.abs(currentPage - (previous || currentPage))
		scrollEl.scrollTo({ top: Math.max(0, top), behavior: distance > 2 ? 'auto' : 'smooth' })
	}, [currentPage, numPages, sizes])

	// Render the window around the active page and report cached words to the app.
	useEffect(() => {
		if (!numPages || !sizes[currentPage]) return
		ensureWindow(currentPage)
	}, [currentPage, numPages, sizes, ensureWindow])

	useEffect(() => {
		const w = wordsByPage[currentPage]
		if (!w) return
		onPageReadyRef.current({
			pageNumber: currentPage,
			text: w.map((x) => x.text).join(' '),
			words: w,
		})
	}, [currentPage, wordsByPage])

	useEffect(() => {
		const w = wordsByPage[currentPage + 1]
		if (!w) return
		onPrefetchPageReadyRef.current?.({
			pageNumber: currentPage + 1,
			text: w.map((x) => x.text).join(' '),
			words: w,
		})
	}, [currentPage, wordsByPage])

	// Auto-scroll the container to keep the active word centered, unless the reader
	// has scrolled away. "Back to audio" turns following back on.
	useEffect(() => {
		if (!audioActive || !followRef.current) return
		if (currentWordIndex < 0 || currentWordIndex === lastScrolledRef.current) return
		const active = pageElsRef.current.get(currentPage)?.querySelector('.pdf-highlight')
		if (active) {
			programmaticScrollUntilRef.current = Date.now() + 900
			active.scrollIntoView({ behavior: 'smooth', block: 'center' })
			lastScrolledRef.current = currentWordIndex
		}
	}, [audioActive, currentWordIndex, currentPage, rendered])

	useEffect(() => {
		refreshFloating()
	}, [refreshFloating, audioActive, currentWordIndex, rendered])

	// When narration goes idle, resync the reading position with what is on screen.
	useEffect(() => {
		if (audioActive) return
		const scrollEl = scrollRef.current
		if (!scrollEl) return
		const anchor = scrollEl.getBoundingClientRect().top + scrollEl.clientHeight * 0.33
		for (const [p, el] of pageElsRef.current) {
			const rect = el.getBoundingClientRect()
			if (rect.top <= anchor && rect.bottom > anchor) {
				sentPageRef.current = p
				reportedPageRef.current = p
				onVisiblePageChangeRef.current?.(p)
				return
			}
		}
	}, [audioActive])

	const returnToAudio = useCallback(() => {
		followRef.current = true
		const el = pageElsRef.current
			.get(currentPageRef.current)
			?.querySelector('.pdf-highlight.visible')
		if (el) {
			programmaticScrollUntilRef.current = Date.now() + 1200
			el.scrollIntoView({ behavior: 'smooth', block: 'center' })
		}
		setShowFollow(false)
	}, [])

	const scrollToTop = useCallback(() => {
		followRef.current = false
		programmaticScrollUntilRef.current = Date.now() + 900
		scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
	}, [])

	const activeWord =
		currentWordIndex >= 0 && currentWordIndex < pageWords.length
			? pageWords[currentWordIndex]
			: null
	const highlightVisible =
		!!activeWord &&
		activeWord.x != null &&
		activeWord.y != null &&
		activeWord.w != null &&
		activeWord.h != null

	const notesEnabled = !!onNoteAdd

	const toolbarStyle: CSSProperties | undefined = selectionDraft
		? {
				left: selectionDraft.left,
				top: selectionDraft.top > 72 ? selectionDraft.top - 8 : selectionDraft.bottom + 8,
				transform: selectionDraft.top > 72 ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
			}
		: undefined

	const activeHighlightColors = new Set(
		overlappingAnnotations
			.filter((annotation) => annotation.type === 'highlight')
			.map((annotation) => annotation.color ?? DEFAULT_HIGHLIGHT),
	)
	const selectionStruck = overlappingAnnotations.some(
		(annotation) => annotation.type === 'strikethrough',
	)
	const removableAnnotations = overlappingAnnotations.filter(
		(annotation) => annotation.type !== 'comment',
	)

	return (
		<div className="flex flex-col h-full">
			<div className="reader-pagebar">
				<button
					type="button"
					onClick={() => onPageChange(Math.max(1, currentPage - 1))}
					disabled={currentPage <= 1}
					className="btn-pill"
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M19 12H5M11 18l-6-6 6-6" />
					</svg>
					Prev
				</button>
				<div className="reader-page-count">
					<span>Page</span>
					<input
						type="text"
						inputMode="numeric"
						pattern="[0-9]*"
						aria-label="Page number"
						ref={pageInputRef}
						value={pageDraft ?? String(currentPage)}
						onFocus={(event) => {
							// The field already shows the current page; select it synchronously
							// so the first keystroke replaces it (a deferred select can land
							// after typing and swallow digits).
							cancelPageEditRef.current = false
							setPageDraft(String(currentPage))
							event.currentTarget.select()
						}}
						onChange={(event) => setPageDraft(event.target.value.replace(/[^0-9]/g, ''))}
						onKeyDown={(event) => {
							if (event.key === 'Enter') event.currentTarget.blur()
							else if (event.key === 'Escape') {
								cancelPageEditRef.current = true
								event.currentTarget.blur()
							}
						}}
						onBlur={(event) => {
							const cancelled = cancelPageEditRef.current
							cancelPageEditRef.current = false
							if (cancelled) {
								setPageDraft(null)
								return
							}
							// Read the field itself: it is exactly what the reader typed.
							commitPageDraft(event.currentTarget.value)
						}}
						className="reader-page-input"
					/>
					<span className="reader-page-total">/ {numPages || '—'}</span>
				</div>
				<button
					type="button"
					onClick={() => onPageChange(Math.min(numPages, currentPage + 1))}
					disabled={currentPage >= numPages}
					className="btn-pill"
				>
					Next
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M5 12h14M13 6l6 6-6 6" />
					</svg>
				</button>
			</div>

			<div
				ref={scrollRef}
				onScroll={handleScroll}
				className="reader-scroll-area relative flex-1 overflow-auto px-6 pt-6"
				style={{ background: 'var(--bg)' }}
			>
				{loading && (
					<div
						className="absolute inset-0 z-10 flex items-center justify-center"
						style={{ color: 'var(--text-3)', background: 'var(--bg)' }}
					>
						Loading PDF…
					</div>
				)}

				<div className="pdf-pages mx-auto">
					{Array.from({ length: numPages }, (_, i) => i + 1).map((p) => {
						const size = sizes[p]
						const isActive = p === currentPage
						const words = isActive ? pageWords : (wordsByPage[p] ?? [])
						const annotationItems = annotationItemsByPage[p] ?? []
						return (
							<div
								key={p}
								ref={(el) => {
									if (el) pageElsRef.current.set(p, el)
									else pageElsRef.current.delete(p)
									if (isActive) pageContainerRef.current = el
								}}
								data-page={p}
								className="pdf-page-shell"
								style={{
									width: size?.cssW || 620,
									height: size?.cssH || 840,
									marginBottom: PAGE_GAP,
								}}
							>
								<div
									className="relative shadow-lg rounded"
									onMouseMove={(event) => updateHoveredNote(event, p)}
									onMouseLeave={() => setHoveredNote(null)}
									style={{
										width: size?.cssW,
										height: size?.cssH,
										background: 'var(--surface)',
									}}
								>
									<canvas className="block rounded" />
									<div
										className="pdf-textlayer"
										aria-hidden="true"
										style={{ width: size?.cssW, height: size?.cssH }}
									/>

									{isActive && rendered[p] && (
										<div className="pdf-overlay" style={{ width: size?.cssW, height: size?.cssH }}>
											{words.map((word, i) => {
												if (word.x == null || word.y == null || word.w == null || word.h == null)
													return null
												const done = currentWordIndex >= 0 && i < currentWordIndex
												return (
													<span
														key={i}
														className={`pdf-word${done ? ' done' : ''}`}
														style={{
															left: word.x - WORD_PAD_X,
															top: word.y - WORD_PAD_Y,
															width: word.w + WORD_PAD_X * 2,
															height: word.h + WORD_PAD_Y * 2,
														}}
													/>
												)
											})}
											<div
												className={`pdf-highlight${highlightVisible ? ' visible' : ''}`}
												style={
													highlightVisible && activeWord
														? {
																left: (activeWord.x ?? 0) - WORD_PAD_X,
																top: (activeWord.y ?? 0) - WORD_PAD_Y,
																width: (activeWord.w ?? 0) + WORD_PAD_X * 2,
																height: (activeWord.h ?? 0) + WORD_PAD_Y * 2,
															}
														: undefined
												}
											/>
										</div>
									)}

									{/* Selection annotations (any rendered page) */}
									{rendered[p] && size && annotationItems.length > 0 && (
										<div
											className="pdf-annotation-layer"
											style={{ width: size.cssW, height: size.cssH }}
										>
											{annotationItems.map(({ annotation, rects }) => {
												const flash = highlightAnnotationId === annotation.id
												const last = rects[rects.length - 1]
												return (
													<div key={annotation.id}>
														{rects.map((rect, i) => (
															<span
																key={i}
																data-annotation-id={annotation.id}
																className={`pdf-annotation pdf-annotation-${annotation.type}${flash ? ' pdf-annotation-flash' : ''}`}
																style={{
																	left: rect.x,
																	top: rect.y,
																	width: rect.w,
																	height: rect.h,
																	background:
																		annotation.type === 'strikethrough'
																			? undefined
																			: (annotation.color ?? DEFAULT_HIGHLIGHT),
																}}
															>
																{annotation.type === 'strikethrough' && (
																	<span className="pdf-annotation-strike" />
																)}
															</span>
														))}
														{annotation.type === 'comment' && last && (
															<button
																type="button"
																className={`pdf-annotation-marker${flash ? ' is-flash' : ''}`}
																style={{
																	left: (size.cssW ?? 0) + 4,
																	top: last.y + last.h / 2 - 10,
																}}
																title={annotation.comment ?? 'Annotation note'}
																aria-label="Open annotation note"
																onClick={(event) => openAnnotationEditor(annotation, event)}
															>
																<FaCommentDots size={11} />
															</button>
														)}
													</div>
												)
											})}
										</div>
									)}

									{/* Notes interaction layer (active page only) */}
									{isActive && rendered[p] && notesEnabled && size && size.cssW > 0 && (
										<div
											className="absolute inset-0 pdf-notes-layer"
											style={{ width: size.cssW, height: size.cssH }}
										>
											{(notes ?? []).map((note) => (
												<button
													key={note.id}
													className={`note-marker${highlightNoteId === note.id ? ' note-marker-highlight' : ''}`}
													style={{ top: note.lineY }}
													onClick={() => openExistingNote(note)}
													title={note.noteText}
												>
													<FaNotesMedical className="note-marker-icon" />
												</button>
											))}

											{editingLine && (
												<div className="note-editor-popover" style={popoverFixedStyle}>
													<div className="note-editor-header">
														{editingNoteId ? 'Edit note' : 'Add note'}
													</div>
													<textarea
														ref={noteTextareaRef}
														value={noteText}
														onChange={(e) => setNoteText(e.target.value)}
														placeholder="Type your note…"
														className="note-editor-textarea"
														disabled={isSavingNote}
														onKeyDown={(e) => {
															if ((e.metaKey || e.ctrlKey) && e.key === 'Enter')
																void handleSaveNote()
															if (e.key === 'Escape') cancelNote()
														}}
													/>
													{noteError && <div className="note-editor-error">{noteError}</div>}
													<div className="note-editor-actions">
														{editingNoteId && (
															<button
																className="note-btn note-btn-delete note-btn-icon"
																onClick={() => void handleDeleteNote()}
																disabled={isSavingNote}
																title="Delete note"
																aria-label="Delete note"
															>
																<FiTrash2 size={13} />
															</button>
														)}
														<button
															className="note-btn note-btn-cancel note-btn-icon"
															onClick={cancelNote}
															disabled={isSavingNote}
															title="Cancel"
															aria-label="Cancel"
														>
															<FiX size={14} />
														</button>
														<button
															className="note-btn note-btn-save note-btn-icon"
															onClick={() => void handleSaveNote()}
															disabled={!noteText.trim() || isSavingNote}
															title={isSavingNote ? 'Saving…' : 'Save'}
															aria-label={isSavingNote ? 'Saving' : 'Save'}
														>
															{isSavingNote ? (
																<FiLoader className="note-btn-spin" size={14} />
															) : (
																<FiCheck size={14} />
															)}
														</button>
													</div>
													<div className="note-editor-hint">⌘↵ to save · Esc to cancel</div>
												</div>
											)}
										</div>
									)}

									{isActive && rendered[p] && !loading && words.length === 0 && noTextMessage && (
										<div
											className="absolute inset-0 flex items-center justify-center p-6 text-center"
											style={{
												color: 'var(--text-3)',
												background: 'color-mix(in srgb, var(--surface) 78%, transparent)',
											}}
										>
											{noTextMessage}
										</div>
									)}

									{!rendered[p] && <div className="pdf-page-placeholder" />}
								</div>
							</div>
						)
					})}
				</div>
			</div>

			{selectionDraft && (
				<div
					className="annotation-toolbar"
					style={toolbarStyle}
					role="toolbar"
					aria-label="Annotate selection"
					onMouseDown={(event) => event.preventDefault()}
				>
					<span className="annotation-tool-label">Highlight</span>
					{HIGHLIGHT_COLORS.map((color) => {
						const active = activeHighlightColors.has(color.value)
						return (
							<button
								key={color.value}
								type="button"
								className={`annotation-color${active ? ' is-active' : ''}`}
								style={{ background: color.value }}
								title={active ? `Remove ${color.label} highlight` : `Highlight in ${color.label}`}
								aria-label={
									active ? `Remove ${color.label} highlight` : `Highlight in ${color.label}`
								}
								aria-pressed={active}
								disabled={savingAnnotation}
								onClick={() => void submitAnnotation('highlight', color.value)}
							/>
						)
					})}
					<span className="annotation-sep" aria-hidden="true" />
					<button
						type="button"
						className={`annotation-tool-btn${selectionStruck ? ' is-active' : ''}`}
						title={selectionStruck ? 'Remove strikethrough' : 'Strike through'}
						aria-pressed={selectionStruck}
						disabled={savingAnnotation}
						onClick={() => void submitAnnotation('strikethrough', null)}
					>
						<FaStrikethrough size={11} /> Strike
					</button>
					<button
						type="button"
						className="annotation-tool-btn"
						title="Add note"
						disabled={savingAnnotation}
						onClick={openCommentForSelection}
					>
						<FaCommentDots size={11} /> Note
					</button>
					{onExplainSelection && (
						<button
							type="button"
							className="annotation-tool-btn"
							title={
								selectionDraft.text.length > MAX_MEANING_TEXT
									? 'Select a shorter phrase to explain'
									: 'Explain meaning'
							}
							disabled={savingAnnotation || selectionDraft.text.length > MAX_MEANING_TEXT}
							onClick={() => void openMeaningForSelection()}
						>
							<FaBookOpen size={11} /> Means
						</button>
					)}
					{onReadFrom && (
						<button
							type="button"
							className="annotation-tool-btn"
							title="Read aloud from here"
							aria-label="Read aloud from here"
							disabled={savingAnnotation}
							onClick={readFromSelection}
						>
							<FaVolumeUp size={11} /> Read
						</button>
					)}
					{removableAnnotations.length > 0 && (
						<>
							<span className="annotation-sep" aria-hidden="true" />
							<button
								type="button"
								className="annotation-tool-btn annotation-remove"
								title="Remove annotation under selection"
								disabled={savingAnnotation}
								onClick={() => void removeSelectionAnnotations()}
							>
								<FiTrash2 size={11} /> Remove
							</button>
						</>
					)}
					{annotationError && !annotationEditor && (
						<span className="annotation-error">{annotationError}</span>
					)}
				</div>
			)}

			{annotationEditor && (
				<div
					className="note-editor-popover annotation-comment-popover"
					style={annotationPopoverStyle}
					onMouseDown={(event) => event.stopPropagation()}
				>
					<div className="note-editor-header">
						{annotationEditor.mode === 'create' ? 'Add note' : 'Edit note'}
					</div>
					<textarea
						ref={annotationTextareaRef}
						value={annotationText}
						onChange={(event) => setAnnotationText(event.target.value)}
						placeholder="Type your note…"
						className="note-editor-textarea"
						disabled={savingAnnotation}
						onKeyDown={(event) => {
							if ((event.metaKey || event.ctrlKey) && event.key === 'Enter')
								void saveAnnotationComment()
							if (event.key === 'Escape') closeAnnotationEditor()
						}}
					/>
					{annotationError && <div className="note-editor-error">{annotationError}</div>}
					<div className="note-editor-actions">
						{annotationEditor.mode === 'edit' && (
							<button
								type="button"
								className="note-btn note-btn-delete note-btn-icon"
								onClick={() => void deleteEditedAnnotation()}
								disabled={savingAnnotation}
								title="Delete annotation"
								aria-label="Delete annotation"
							>
								<FiTrash2 size={13} />
							</button>
						)}
						<button
							type="button"
							className="note-btn note-btn-cancel note-btn-icon"
							onClick={closeAnnotationEditor}
							disabled={savingAnnotation}
							title="Cancel"
							aria-label="Cancel"
						>
							<FiX size={14} />
						</button>
						<button
							type="button"
							className="note-btn note-btn-save note-btn-icon"
							onClick={() => void saveAnnotationComment()}
							disabled={
								savingAnnotation || (annotationEditor.mode === 'create' && !annotationText.trim())
							}
							title={savingAnnotation ? 'Saving…' : 'Save'}
							aria-label={savingAnnotation ? 'Saving' : 'Save'}
						>
							{savingAnnotation ? (
								<FiLoader className="note-btn-spin" size={14} />
							) : (
								<FiCheck size={14} />
							)}
						</button>
					</div>
					<div className="note-editor-hint">⌘↵ to save · Esc to cancel</div>
				</div>
			)}

			{meaningCard && (
				<div
					className="note-editor-popover meaning-popover"
					style={meaningPopoverStyle}
					role="dialog"
					aria-label="Meaning"
					onMouseDown={(event) => event.stopPropagation()}
				>
					<div className="meaning-top">
						<span className="meaning-kicker">
							<FaBookOpen size={10} aria-hidden="true" /> Meaning
						</span>
						<button
							type="button"
							className="meaning-dismiss"
							onClick={dismissMeaning}
							title="Close meaning"
							aria-label="Close meaning"
						>
							<FiX size={14} />
						</button>
					</div>
					<div className="meaning-term-wrap">
						<div className="meaning-term" title={meaningCard.draft.text}>
							{meaningCard.draft.text}
						</div>
					</div>
					<div className="meaning-content">
						{meaningCard.status === 'loading' && (
							<div className="meaning-loading" role="status" aria-live="polite">
								<div className="meaning-skeleton" aria-hidden="true">
									<span className="meaning-skeleton-line" />
									<span className="meaning-skeleton-line" />
									<span className="meaning-skeleton-line is-short" />
								</div>
								<span className="meaning-loading-label">Looking it up…</span>
							</div>
						)}
						{meaningCard.status === 'ready' && (
							<p className="meaning-text">{meaningCard.meaning ?? 'No explanation found.'}</p>
						)}
						{meaningCard.status === 'ready' &&
							meaningCard.meaning &&
							MEANING_SOURCE_LABELS[meaningCard.source] && (
								<div className="meaning-source-row">
									<span className="meaning-source-dot" aria-hidden="true" />
									<span className="meaning-source">
										{MEANING_SOURCE_LABELS[meaningCard.source]}
									</span>
								</div>
							)}
						{meaningCard.error && (
							<div className="meaning-error" role="alert">
								{meaningCard.error}
							</div>
						)}
					</div>
					<div className="meaning-actions">
						<button
							type="button"
							className="meaning-btn meaning-btn-ghost"
							onClick={dismissMeaning}
							disabled={savingAnnotation}
						>
							Close
						</button>
						<button
							type="button"
							className="meaning-btn meaning-btn-primary"
							onClick={() => void saveMeaningAsNote()}
							disabled={
								savingAnnotation ||
								meaningCard.status !== 'ready' ||
								!meaningCard.meaning ||
								!onAnnotationCreate
							}
						>
							{savingAnnotation ? (
								<FiLoader className="note-btn-spin" size={13} />
							) : (
								<FiBookmark size={13} />
							)}
							{savingAnnotation ? 'Saving…' : 'Save as note'}
						</button>
					</div>
				</div>
			)}

			{hoveredNote && (
				<div className="annotation-hover-card" role="tooltip" style={hoveredNote.style}>
					<div className="note-editor-header">Note</div>
					<p className="annotation-hover-text">{hoveredNote.comment}</p>
				</div>
			)}

			<div className="reader-float-stack">
				{showFollow && (
					<button
						type="button"
						className="follow-audio-btn"
						onClick={returnToAudio}
						title="Return to the spoken text"
					>
						<svg
							width="13"
							height="13"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M9 10 5 6l4-4M5 6h9a5 5 0 0 1 0 10h-3M5 21h14" />
						</svg>
						Back to audio
					</button>
				)}
				{showScrollTop && (
					<button
						type="button"
						className="scroll-top-btn"
						onClick={scrollToTop}
						title="Back to top"
						aria-label="Back to top"
					>
						<svg
							width="14"
							height="14"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2.4"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="M12 19V5M5 12l7-7 7 7" />
						</svg>
					</button>
				)}
			</div>
		</div>
	)
}
