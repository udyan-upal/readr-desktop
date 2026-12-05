export interface Word {
	text: string
	index: number
	/** No space belongs before this word: it continues a split ligature run ("Th" + "e"). */
	glue?: boolean
	offsetMs?: number
	durationMs?: number
	// CSS-space canvas coords (optional — absent for scanned/no-position items).
	x?: number
	y?: number
	w?: number
	h?: number
}

export interface WordBoundary {
	text: string
	offsetMs: number
	durationMs: number
}

export interface PageText {
	pageNumber: number
	text: string
	words: Word[]
}

export interface Voice {
	shortName: string
	friendlyName: string
	gender: string // "Male" | "Female" | "Neutral" — widened for upstream variants
	locale: string
}

export interface TtsResponse {
	audio: string
	boundaries: WordBoundary[]
}

export interface OutlineItem {
	title: string
	pageNumber?: number
	items: OutlineItem[]
}

export interface PdfNote {
	id: string
	pageNumber: number
	noteText: string
	lineY: number
	wordIndex: number
	createdAt: string
}

export type AnnotationType = 'highlight' | 'strikethrough' | 'comment'

/** Selection annotation as stored in SQLite (snake_case). */
export interface PdfAnnotationRow {
	id: string
	pdf_path: string
	page_number: number
	start_word: number
	end_word: number
	type: AnnotationType
	color: string | null
	text: string
	comment: string | null
	created_at: string
	updated_at: string
}

/** Selection annotation in the renderer. Anchors are word indices on a page. */
export interface PdfAnnotation {
	id: string
	pageNumber: number
	startWord: number
	endWord: number
	type: AnnotationType
	color: string | null
	text: string
	comment: string | null
	createdAt: string
}

export interface NewAnnotation {
	pageNumber: number
	startWord: number
	endWord: number
	type: AnnotationType
	color?: string | null
	text: string
	comment?: string | null
}

/** Reading bookmark as stored in SQLite (snake_case). */
export interface PdfBookmarkRow {
	id: string
	pdf_path: string
	page_number: number
	created_at: string
}

/** Reading bookmark in the renderer: a page to return to. */
export interface PdfBookmark {
	id: string
	pageNumber: number
	createdAt: string
}

/** PDF bytes handed from the main process (menu, open panel, Finder) to the renderer. */
export interface OpenPdfPayload {
	name: string
	data: ArrayBuffer
}

/** Parsed PDF note row as stored in SQLite (snake_case). */
export interface PdfNoteRow {
	id: string
	pdf_path: string
	page_number: number
	note_text: string
	line_y: number
	word_index: number
	created_at: string
}

export interface ReadingSessionRow {
	pdf_path: string
	pdf_name: string
	current_page: number
	word_index: number
	voice: string | null
	rate: string | null
	updated_at: string
}

/** Where a selection explanation came from. */
export type DefineSource = 'apple-intelligence' | 'dictionary' | 'none'

/** `POST /api/define` response. */
export interface DefineResponse {
	meaning: string | null
	source: DefineSource
}
