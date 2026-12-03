import type { AnnotationType, PdfAnnotation } from '@shared/types'
import { useState } from 'react'
import { FaHighlighter } from 'react-icons/fa'
import { FiEdit2, FiTrash2 } from 'react-icons/fi'

interface Props {
	annotations: PdfAnnotation[]
	currentPage: number
	onNavigate: (page: number, annotationId: string) => void
	onEdit: (annotationId: string, comment: string) => Promise<void>
	onDelete: (annotationId: string) => Promise<void>
}

const TYPE_LABEL: Record<AnnotationType, string> = {
	highlight: 'Highlight',
	strikethrough: 'Strike',
	comment: 'Note',
}

/** Sidebar list of selection annotations for the current PDF. */
export default function AnnotationsPanel({
	annotations,
	currentPage,
	onNavigate,
	onEdit,
	onDelete,
}: Props) {
	const [editingId, setEditingId] = useState<string | null>(null)
	const [editText, setEditText] = useState('')
	const [saving, setSaving] = useState(false)

	const grouped = annotations.reduce<Record<number, PdfAnnotation[]>>((acc, annotation) => {
		;(acc[annotation.pageNumber] ??= []).push(annotation)
		return acc
	}, {})
	const pages = Object.keys(grouped)
		.map(Number)
		.sort((a, b) => a - b)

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

	return (
		<aside className="notes-panel annotations-panel">
			<div className="notes-panel-header">
				<FaHighlighter className="notes-panel-header-icon" />
				<span>Annotations</span>
				{annotations.length > 0 && <span className="notes-panel-badge">{annotations.length}</span>}
			</div>

			{annotations.length === 0 ? (
				<div className="notes-panel-empty">
					No annotations yet. Select text in the PDF to highlight it, strike it, or add a note.
				</div>
			) : (
				<div className="notes-panel-list">
					{pages.map((page) => (
						<div key={page} className="notes-page-group">
							<button
								type="button"
								className={`notes-page-label${page === currentPage ? ' current' : ''}`}
								onClick={() => onNavigate(page, grouped[page][0].id)}
							>
								Page {page}
							</button>
							{grouped[page].map((annotation) => (
								<div key={annotation.id} className="notes-item">
									{editingId === annotation.id ? (
										<div className="notes-item-edit">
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
											className="notes-item-view"
											onClick={() => onNavigate(page, annotation.id)}
											role="button"
											tabIndex={0}
											onKeyDown={(e) => e.key === 'Enter' && onNavigate(page, annotation.id)}
										>
											<span
												className={`annotation-type-dot annotation-type-${annotation.type}`}
												aria-hidden="true"
											/>
											<div style={{ flex: 1, minWidth: 0 }}>
												<p className="notes-item-text annotation-quote">“{annotation.text}”</p>
												{annotation.comment && (
													<p className="annotation-comment-text">{annotation.comment}</p>
												)}
												<span className="annotation-meta">
													{TYPE_LABEL[annotation.type]} · Page {annotation.pageNumber}
												</span>
											</div>
											<div className="notes-item-actions">
												<button
													type="button"
													className="notes-action-btn"
													onClick={(e) => startEdit(annotation, e)}
													title="Edit note"
												>
													<FiEdit2 size={13} />
												</button>
												<button
													type="button"
													className="notes-action-btn notes-action-delete"
													onClick={(e) => {
														e.stopPropagation()
														void onDelete(annotation.id)
													}}
													title="Delete annotation"
												>
													<FiTrash2 size={13} />
												</button>
											</div>
										</div>
									)}
								</div>
							))}
						</div>
					))}
				</div>
			)}
		</aside>
	)
}
