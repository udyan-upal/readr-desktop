import type { AnnotationType, PdfAnnotation } from '@shared/types'
import { useMemo, useState } from 'react'
import { FaCommentDots, FaHighlighter, FaStrikethrough } from 'react-icons/fa'
import { FiChevronDown, FiChevronRight, FiEdit2, FiSearch, FiTrash2, FiX } from 'react-icons/fi'

interface Props {
	annotations: PdfAnnotation[]
	currentPage: number
	/** Annotation briefly highlighted by the viewer after navigating to it. */
	activeId?: string | null
	onNavigate: (page: number, annotationId: string) => void
	onEdit: (annotationId: string, comment: string) => Promise<void>
	onDelete: (annotationId: string) => Promise<void>
	onCollapse?: () => void
}

type TypeFilter = 'all' | AnnotationType

const TYPE_LABEL: Record<AnnotationType, string> = {
	highlight: 'Highlight',
	strikethrough: 'Strike',
	comment: 'Note',
}

const TYPE_ICON = {
	highlight: FaHighlighter,
	strikethrough: FaStrikethrough,
	comment: FaCommentDots,
} as const

const FILTERS: Array<{ value: TypeFilter; label: string }> = [
	{ value: 'all', label: 'All' },
	{ value: 'comment', label: 'Notes' },
	{ value: 'highlight', label: 'Highlights' },
	{ value: 'strikethrough', label: 'Strikes' },
]

/** Sidebar list of selection annotations for the current PDF. */
export default function AnnotationsPanel({
	annotations,
	currentPage,
	activeId,
	onNavigate,
	onEdit,
	onDelete,
	onCollapse,
}: Props) {
	const [editingId, setEditingId] = useState<string | null>(null)
	const [editText, setEditText] = useState('')
	const [saving, setSaving] = useState(false)
	const [query, setQuery] = useState('')
	const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
	const [collapsedPages, setCollapsedPages] = useState<Set<number>>(() => new Set())

	const normalizedQuery = query.trim().toLowerCase()
	const searching = normalizedQuery.length > 0 || typeFilter !== 'all'

	const filtered = useMemo(() => {
		return annotations.filter((annotation) => {
			if (typeFilter !== 'all' && annotation.type !== typeFilter) return false
			if (!normalizedQuery) return true
			const haystack = [
				annotation.text,
				annotation.comment ?? '',
				TYPE_LABEL[annotation.type],
				`page ${annotation.pageNumber}`,
			]
				.join(' ')
				.toLowerCase()
			return haystack.includes(normalizedQuery)
		})
	}, [annotations, normalizedQuery, typeFilter])

	const grouped = useMemo(() => {
		const groups: Record<number, PdfAnnotation[]> = {}
		for (const annotation of filtered) {
			;(groups[annotation.pageNumber] ??= []).push(annotation)
		}
		return groups
	}, [filtered])
	const pages = Object.keys(grouped)
		.map(Number)
		.sort((a, b) => a - b)

	const togglePage = (page: number) => {
		setCollapsedPages((previous) => {
			const next = new Set(previous)
			if (next.has(page)) next.delete(page)
			else next.add(page)
			return next
		})
	}

	const clearFilters = () => {
		setQuery('')
		setTypeFilter('all')
	}

	const startEdit = (annotation: PdfAnnotation, event: React.MouseEvent) => {
		event.stopPropagation()
		setEditingId(annotation.id)
		setEditText(annotation.comment ?? '')
	}

	const saveEdit = async (annotationId: string) => {
		setSaving(true)
		try {
			await onEdit(annotationId, editText.trim())
			setEditingId(null)
		} finally {
			setSaving(false)
		}
	}

	const badgeText =
		filtered.length === annotations.length
			? String(annotations.length)
			: `${filtered.length}/${annotations.length}`

	return (
		<aside className="notes-panel annotations-panel" aria-label="Annotations">
			<div className="notes-panel-header">
				<span className="notes-panel-heading">
					<span className="notes-panel-icon-box">
						<FaHighlighter size={11} aria-hidden="true" />
					</span>
					<span>Annotations</span>
				</span>
				{annotations.length > 0 && <span className="notes-panel-badge">{badgeText}</span>}
				{onCollapse && (
					<button
						type="button"
						className="notes-panel-collapse"
						onClick={onCollapse}
						title="Minimize annotations"
						aria-label="Minimize annotations"
					>
						<FiChevronRight size={15} />
					</button>
				)}
			</div>

			{annotations.length === 0 ? (
				<div className="notes-panel-empty annotations-empty">
					<span className="annotations-empty-icon" aria-hidden="true">
						<FaHighlighter size={18} />
					</span>
					<p className="annotations-empty-title">No annotations yet</p>
					<p className="annotations-empty-text">
						Select text in the PDF to highlight it, strike it through, or add a note.
					</p>
				</div>
			) : (
				<>
					<div className="annotations-controls">
						<label className="annotations-search">
							<FiSearch size={13} className="annotations-search-icon" aria-hidden="true" />
							<input
								type="search"
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === 'Escape' && query) {
										event.stopPropagation()
										setQuery('')
									}
								}}
								placeholder="Search annotations…"
								aria-label="Search annotations"
							/>
							{query && (
								<button
									type="button"
									className="annotations-search-clear"
									onClick={() => setQuery('')}
									aria-label="Clear search"
								>
									<FiX size={12} />
								</button>
							)}
						</label>
						<div className="annotations-filters" role="group" aria-label="Filter annotations">
							{FILTERS.map((filter) => (
								<button
									key={filter.value}
									type="button"
									className={`annotations-filter${typeFilter === filter.value ? ' is-active' : ''}`}
									aria-pressed={typeFilter === filter.value}
									onClick={() => setTypeFilter(filter.value)}
								>
									{filter.label}
								</button>
							))}
						</div>
					</div>

					{pages.length === 0 ? (
						<div className="notes-panel-empty annotations-empty annotations-empty-search">
							<span className="annotations-empty-icon" aria-hidden="true">
								<FiSearch size={17} />
							</span>
							<p className="annotations-empty-title">No matches</p>
							<p className="annotations-empty-text">
								Try a different word or clear the type filter.
							</p>
							<button type="button" className="annotations-clear-btn" onClick={clearFilters}>
								Clear filters
							</button>
						</div>
					) : (
						<div className="notes-panel-list annotations-list">
							{pages.map((page) => {
								const items = grouped[page]
								const collapsed = !searching && collapsedPages.has(page)
								return (
									<section
										key={page}
										className={`annotations-page-group${page === currentPage ? ' is-current' : ''}`}
									>
										<div className="annotations-page-head">
											<button
												type="button"
												className="annotations-page-toggle"
												onClick={() => togglePage(page)}
												aria-expanded={!collapsed}
												aria-label={`${collapsed ? 'Expand' : 'Collapse'} page ${page}`}
											>
												{collapsed ? <FiChevronRight size={13} /> : <FiChevronDown size={13} />}
											</button>
											<button
												type="button"
												className={`annotations-page-label${page === currentPage ? ' current' : ''}`}
												onClick={() => onNavigate(page, items[0].id)}
												title={`Jump to page ${page}`}
											>
												{page === currentPage && (
													<span className="annotations-current-dot" aria-hidden="true" />
												)}
												Page {page}
											</button>
											<span className="annotations-page-count">{items.length}</span>
										</div>
										{!collapsed && (
											<div className="annotations-page-items">
												{items.map((annotation) => {
													const TypeIcon = TYPE_ICON[annotation.type]
													const active = activeId === annotation.id
													return (
														<div
															key={annotation.id}
															className={`notes-item annotations-item${active ? ' is-active' : ''}`}
														>
															{editingId === annotation.id ? (
																<div className="notes-item-edit">
																	<p className="annotation-edit-quote" title={annotation.text}>
																		“{annotation.text}”
																	</p>
																	<textarea
																		className="notes-item-textarea"
																		value={editText}
																		onChange={(e) => setEditText(e.target.value)}
																		placeholder="Add a note to this annotation…"
																		disabled={saving}
																		autoFocus
																		onKeyDown={(e) => {
																			if ((e.metaKey || e.ctrlKey) && e.key === 'Enter')
																				void saveEdit(annotation.id)
																			if (e.key === 'Escape') setEditingId(null)
																		}}
																	/>
																	<div className="notes-item-edit-actions">
																		<button
																			type="button"
																			className="notes-save-btn"
																			onClick={() => void saveEdit(annotation.id)}
																			disabled={saving}
																		>
																			Save
																		</button>
																		<button
																			type="button"
																			className="notes-cancel-btn"
																			onClick={() => setEditingId(null)}
																			disabled={saving}
																		>
																			Cancel
																		</button>
																	</div>
																</div>
															) : (
																<div
																	className={`notes-item-view annotation-card${active ? ' is-active' : ''}`}
																	onClick={() => onNavigate(page, annotation.id)}
																	role="button"
																	tabIndex={0}
																	onKeyDown={(e) => {
																		if (e.key === 'Enter' && e.target === e.currentTarget)
																			onNavigate(page, annotation.id)
																	}}
																>
																	<div className="annotation-card-main">
																		<span
																			className={`annotation-type-icon annotation-type-icon-${annotation.type}`}
																			title={TYPE_LABEL[annotation.type]}
																			aria-label={TYPE_LABEL[annotation.type]}
																			role="img"
																		>
																			<TypeIcon size={11} aria-hidden="true" />
																		</span>
																		<p
																			className="notes-item-text annotation-quote annotation-card-quote"
																			title={annotation.text}
																		>
																			“{annotation.text}”
																		</p>
																		<div className="notes-item-actions annotation-card-actions">
																			<button
																				type="button"
																				className="notes-action-btn"
																				onClick={(e) => startEdit(annotation, e)}
																				title="Edit note"
																				aria-label="Edit note"
																			>
																				<FiEdit2 size={12} />
																			</button>
																			<button
																				type="button"
																				className="notes-action-btn notes-action-delete"
																				onClick={(e) => {
																					e.stopPropagation()
																					void onDelete(annotation.id)
																				}}
																				title="Delete annotation"
																				aria-label="Delete annotation"
																			>
																				<FiTrash2 size={12} />
																			</button>
																		</div>
																	</div>
																	{annotation.comment && (
																		<p
																			className="annotation-comment-text annotation-card-comment"
																			title={annotation.comment}
																		>
																			{annotation.comment}
																		</p>
																	)}
																</div>
															)}
														</div>
													)
												})}
											</div>
										)}
									</section>
								)
							})}
						</div>
					)}
				</>
			)}
		</aside>
	)
}
