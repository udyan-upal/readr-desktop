import { useEffect, useRef, useState } from 'react'
import { SPEEDS } from '@/lib/playback'
import { applyTheme, readTheme, THEMES, type Theme } from '@/lib/theme'
import { READER_VOICES } from '@/lib/voices'

interface Props {
	voice: string
	onVoiceChange: (voice: string) => void
	rate: string
	onRateChange: (rate: string) => void
	/** Explains what the panel changes; on the library it sets defaults for every book. */
	hint?: string
}

/**
 * Reader settings: voice, playback speed and theme in one place. Anchored to
 * the gear in the reader header, which is only rendered while a book is open.
 */
export default function SettingsMenu({ voice, onVoiceChange, rate, onRateChange, hint }: Props) {
	const [open, setOpen] = useState(false)
	const [theme, setTheme] = useState<Theme>('light')
	const wrapRef = useRef<HTMLDivElement>(null)

	useEffect(() => setTheme(readTheme()), [])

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

	const chooseTheme = (next: Theme) => {
		applyTheme(next)
		setTheme(next)
	}

	return (
		<div className="settings-wrap" ref={wrapRef}>
			<button
				type="button"
				className={`btn-pill icon-only${open ? ' active' : ''}`}
				onClick={() => setOpen((value) => !value)}
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label="Reader settings"
				title="Settings"
			>
				<svg
					width="15"
					height="15"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<circle cx="12" cy="12" r="3" />
					<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
				</svg>
			</button>

			{open && (
				<div className="settings-popover" role="dialog" aria-label="Reader settings">
					<div className="settings-title">Reader settings</div>
					{hint && <div className="settings-hint">{hint}</div>}

					<section className="settings-section">
						<label className="settings-heading" htmlFor="settings-voice">
							Voice
						</label>
						<div className="settings-select-wrap">
							<select
								id="settings-voice"
								className="settings-select"
								value={voice}
								onChange={(event) => onVoiceChange(event.target.value)}
							>
								{READER_VOICES.map((candidate) => (
									<option key={candidate.value} value={candidate.value}>
										{candidate.label}
									</option>
								))}
							</select>
							<svg
								className="settings-chevron"
								width="12"
								height="12"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2.4"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="m6 9 6 6 6-6" />
							</svg>
						</div>
					</section>

					<section className="settings-section">
						<div className="settings-heading">Playback speed</div>
						<div className="settings-segment">
							{SPEEDS.map((speed) => {
								const active = speed.value === rate
								return (
									<button
										key={speed.value}
										type="button"
										className={`settings-option${active ? ' is-active' : ''}`}
										onClick={() => onRateChange(speed.value)}
										aria-pressed={active}
									>
										{speed.label}
									</button>
								)
							})}
						</div>
					</section>

					<section className="settings-section">
						<div className="settings-heading">Theme</div>
						<div className="settings-segment">
							{THEMES.map((option) => {
								const active = option.value === theme
								return (
									<button
										key={option.value}
										type="button"
										className={`settings-option settings-theme${active ? ' is-active' : ''}`}
										onClick={() => chooseTheme(option.value)}
										aria-pressed={active}
									>
										<span
											className="settings-swatch"
											style={{
												background: option.swatch,
												boxShadow: `inset 0 0 0 1px ${option.ring}`,
											}}
											aria-hidden="true"
										/>
										{option.label}
									</button>
								)
							})}
						</div>
					</section>
				</div>
			)}
		</div>
	)
}
