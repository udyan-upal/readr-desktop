import { type FormEvent, useCallback, useRef, useState } from 'react'
import { FiLink } from 'react-icons/fi'

interface Props {
	onFile: (file: File) => void
	onImportUrl?: (url: string) => Promise<void>
}

const MAX_SIZE = 20 * 1024 * 1024

function normalizeUrlInput(raw: string): string | null {
	const trimmed = raw.trim()
	if (!trimmed) return null
	const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
	try {
		const url = new URL(candidate)
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
		if (!url.hostname) return null
		return url.toString()
	} catch {
		return null
	}
}

export default function PdfUploader({ onFile, onImportUrl }: Props) {
	const inputRef = useRef<HTMLInputElement>(null)
	const [dragging, setDragging] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [url, setUrl] = useState('')
	const [importing, setImporting] = useState(false)
	const [linkError, setLinkError] = useState<string | null>(null)

	const validate = useCallback((file: File): string | null => {
		if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'))
			return 'Only PDF files are supported'
		if (file.size > MAX_SIZE) return 'File exceeds 20 MB limit'
		return null
	}, [])

	const handle = useCallback(
		(file: File) => {
			const err = validate(file)
			if (err) {
				setError(err)
				return
			}
			setError(null)
			onFile(file)
		},
		[onFile, validate],
	)

	const handleLinkSubmit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		if (!onImportUrl || importing) return
		const normalized = normalizeUrlInput(url)
		if (!normalized) {
			setLinkError('Enter a valid http or https link')
			return
		}
		setLinkError(null)
		setImporting(true)
		try {
			await onImportUrl(normalized)
			setUrl('')
		} catch (err) {
			setLinkError(err instanceof Error ? err.message : 'Could not import that link')
		} finally {
			setImporting(false)
		}
	}

	return (
		<div className="uploader">
			<div
				onDragOver={(e) => {
					e.preventDefault()
					setDragging(true)
				}}
				onDragLeave={() => setDragging(false)}
				onDrop={(e) => {
					e.preventDefault()
					setDragging(false)
					const f = e.dataTransfer.files[0]
					if (f) handle(f)
				}}
				onClick={() => inputRef.current?.click()}
				className={`uploader-drop${dragging ? ' is-dragging' : ''}`}
				role="button"
				tabIndex={0}
				onKeyDown={(e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault()
						inputRef.current?.click()
					}
				}}
			>
				<div className="uploader-drop-icon" aria-hidden="true">
					<svg width="22" height="22" fill="none" viewBox="0 0 24 24">
						<path
							d="M12 16V8m0 0-3 3m3-3 3 3"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
						<rect
							x="3"
							y="3"
							width="18"
							height="18"
							rx="4"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeDasharray="3 2"
						/>
					</svg>
				</div>
				<div className="uploader-drop-copy">
					<p className="uploader-drop-title">{dragging ? 'Release to open' : 'Drop a PDF here'}</p>
					<p className="uploader-drop-hint">
						{dragging ? 'PDF only · max 20 MB' : 'or click to browse · PDF only · max 20 MB'}
					</p>
				</div>

				<input
					ref={inputRef}
					type="file"
					accept="application/pdf,.pdf"
					className="hidden"
					onChange={(e) => {
						const f = e.target.files?.[0]
						if (f) handle(f)
						e.target.value = ''
					}}
				/>
			</div>

			{error && <p className="uploader-error">{error}</p>}

			{onImportUrl && (
				<div className="link-import">
					<form className="link-import-form" onSubmit={(e) => void handleLinkSubmit(e)}>
						<label className="link-import-field">
							<FiLink size={15} aria-hidden="true" />
							<input
								type="url"
								inputMode="url"
								value={url}
								onChange={(event) => {
									setUrl(event.target.value)
									if (linkError) setLinkError(null)
								}}
								placeholder="Paste an article link…"
								aria-label="Article link"
								disabled={importing}
								autoComplete="off"
								spellCheck={false}
							/>
						</label>
						<button
							type="submit"
							className="btn-primary link-import-btn"
							disabled={importing || !url.trim()}
						>
							{importing ? (
								<>
									<span className="link-import-spinner" aria-hidden="true" />
									Importing…
								</>
							) : (
								'Read link'
							)}
						</button>
					</form>
					{linkError && (
						<p className="link-import-error" role="alert">
							{linkError}
						</p>
					)}
				</div>
			)}
		</div>
	)
}
