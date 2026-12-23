import { type FormEvent, useCallback, useRef, useState } from 'react'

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
		<div className="w-full max-w-lg mx-auto">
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
				className="group cursor-pointer"
				style={{
					borderRadius: 24,
					border: `1.5px dashed ${dragging ? 'var(--accent)' : 'var(--border)'}`,
					background: dragging ? 'var(--soft)' : 'var(--surface)',
					padding: '52px 32px',
					textAlign: 'center',
					transition: 'border-color 0.2s, background 0.2s, box-shadow 0.2s',
					boxShadow: dragging ? '0 0 0 4px var(--soft)' : 'var(--shadow-sm)',
				}}
				onMouseEnter={(e) => {
					if (!dragging) (e.currentTarget as HTMLDivElement).style.borderColor = 'var(--accent)'
				}}
				onMouseLeave={(e) => {
					if (!dragging) (e.currentTarget as HTMLDivElement).style.borderColor = 'var(--border)'
				}}
			>
				{/* Icon */}
				<div
					className="mx-auto mb-4 flex items-center justify-center"
					style={{
						width: 56,
						height: 56,
						borderRadius: 18,
						background: dragging ? 'var(--accent)' : 'var(--accent-s)',
						transition: 'background 0.2s',
					}}
				>
					<svg width="26" height="26" fill="none" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M12 16V8m0 0-3 3m3-3 3 3"
							stroke={dragging ? 'var(--on-accent)' : 'var(--accent)'}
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
							stroke={dragging ? 'var(--on-accent)' : 'var(--accent)'}
							strokeWidth="1.5"
							strokeDasharray="3 2"
						/>
					</svg>
				</div>

				<p
					style={{
						fontFamily: 'var(--font-display)',
						fontWeight: 400,
						fontSize: 20,
						color: 'var(--text-1)',
						marginBottom: 7,
					}}
				>
					{dragging ? 'Release to open' : 'Drop a PDF here'}
				</p>
				<p style={{ fontSize: 13, color: 'var(--text-3)', marginBottom: 2 }}>
					{dragging ? 'PDF only · max 20 MB' : 'or click to browse · PDF only · max 20 MB'}
				</p>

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

			{error && (
				<p className="mt-3 text-center text-sm" style={{ color: 'var(--danger)' }}>
					{error}
				</p>
			)}

			{onImportUrl && (
				<div className="link-import">
					<div className="link-import-divider" aria-hidden="true">
						<span>or paste a link</span>
					</div>
					<form className="link-import-form" onSubmit={(e) => void handleLinkSubmit(e)}>
						<label className="link-import-field">
							<svg
								width="15"
								height="15"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.8"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
								<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
							</svg>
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
					{linkError ? (
						<p className="link-import-error" role="alert">
							{linkError}
						</p>
					) : (
						<p className="link-import-hint">
							We’ll pull out the article’s main text and open it like a PDF.
						</p>
					)}
				</div>
			)}
		</div>
	)
}
