import type { PdfBookmark } from '@shared/types'
import { useEffect, useRef, useState } from 'react'
import { FaBookmark, FaRegBookmark } from 'react-icons/fa'
import { FiTrash2 } from 'react-icons/fi'

interface Props {
	bookmarks: PdfBookmark[]
	currentPage: number
	onAdd: (page: number) => Promise<void>
	onDelete: (id: string) => Promise<void>
	onNavigate: (page: number) => void
}

function formatDate(value: string): string {
	const date = new Date(value)
	if (Number.isNaN(date.getTime())) return ''
	return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Header menu: bookmark the current page, or jump to a saved page. */
export default function BookmarksMenu({
	bookmarks,
	currentPage,
	onAdd,
	onDelete,
	onNavigate,
}: Props) {
	const [open, setOpen] = useState(false)
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const wrapRef = useRef<HTMLDivElement>(null)
	const current = bookmarks.find((bookmark) => bookmark.pageNumber === currentPage)

	useEffect(() => {
		if (!open) return
		const onDown = (event: MouseEvent) => {
			if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') setOpen(false)
		}
		document.addEventListener('mousedown', onDown)
		document.addEventListener('keydown', onKey)
		return () => {
			document.removeEventListener('mousedown', onDown)
			document.removeEventListener('keydown', onKey)
		}
	}, [open])

	useEffect(() => {
		if (!open) setError(null)
	}, [open])

	const toggleCurrent = async () => {
		setBusy(true)
		setError(null)
		try {
			if (current) await onDelete(current.id)
			else await onAdd(currentPage)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Could not update the bookmark.')
		} finally {
			setBusy(false)
		}
	}

	const remove = async (id: string) => {
		setBusy(true)
		setError(null)
		try {
			await onDelete(id)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Could not delete the bookmark.')
		} finally {
			setBusy(false)
		}
	}

	return (
		<div ref={wrapRef} style={{ position: 'relative' }}>
			<button
				type="button"
				className="btn-pill icon-only"
				onClick={() => setOpen((value) => !value)}
				aria-haspopup="true"
				aria-expanded={open}
				aria-label="Bookmarks"
				title="Bookmarks"
				style={{ position: 'relative' }}
			>
				<FaRegBookmark size={14} />
				{bookmarks.length > 0 && <span className="pill-badge">{bookmarks.length}</span>}
			</button>

			{open && (
				<div className="bookmarks-menu" role="menu" aria-label="Bookmarks">
					<div className="bookmarks-head">
						<span>Bookmarks</span>
						{bookmarks.length > 0 && <span className="bookmarks-total">{bookmarks.length}</span>}
					</div>

					<button
						type="button"
						className="bookmark-toggle"
						onClick={() => void toggleCurrent()}
						disabled={busy}
						role="menuitem"
					>
						{current ? <FaBookmark size={12} /> : <FaRegBookmark size={12} />}
						{current ? `Remove page ${currentPage}` : `Bookmark page ${currentPage}`}
					</button>

					{error && <div className="bookmarks-error">{error}</div>}
					<div className="bookmarks-sep" />

					{bookmarks.length === 0 ? (
						<div className="bookmarks-empty">
							No bookmarks yet. Add one to return to this page later.
						</div>
					) : (
						<div className="bookmarks-list">
							{bookmarks.map((bookmark) => {
								const active = bookmark.pageNumber === currentPage
								const date = formatDate(bookmark.createdAt)
								return (
									<div className="bookmark-row" key={bookmark.id}>
										<button
											type="button"
											className={`bookmark-jump${active ? ' current' : ''}`}
											onClick={() => {
												onNavigate(bookmark.pageNumber)
												setOpen(false)
											}}
											role="menuitem"
										>
											<span className="bookmark-page">Page {bookmark.pageNumber}</span>
											{date && <span className="bookmark-date">{date}</span>}
										</button>
										<button
											type="button"
											className="bookmark-remove"
											onClick={() => void remove(bookmark.id)}
											disabled={busy}
											title={`Delete bookmark for page ${bookmark.pageNumber}`}
											aria-label={`Delete bookmark for page ${bookmark.pageNumber}`}
										>
											<FiTrash2 size={13} />
										</button>
									</div>
								)
							})}
						</div>
					)}
				</div>
			)}
		</div>
	)
}
