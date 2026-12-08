import { useEffect, useRef } from 'react'

// The demo draws 60 lines over a full-screen canvas; 30 keeps the same dense
// teal weave readable inside the ~26px-tall player strip.
const LINE_COUNT = 30
const SEGMENT_COUNT = 80
const TRAIL_ALPHA = 0.1
// Chunked TTS reports "not playing" for a moment between clips. Keep the wave
// lit through those short gaps so it does not blink at every clip hand-off.
const HOLD_MS = 200

interface Props {
	active: boolean
}

/**
 * The "Sonic Waveform" demo canvas: layered accent-coloured sine lines with a
 * fading trail. Adapted to fill its container instead of the window and to stay
 * mounted while the player is visible, so clip hand-offs never blink.
 */
export default function SonicWaveform({ active }: Props) {
	const canvasRef = useRef<HTMLCanvasElement>(null)
	const activeRef = useRef(active)
	const lastActiveRef = useRef(active ? performance.now() : 0)
	const reducedRef = useRef(false)
	const startRef = useRef<() => void>(() => {})
	const paintStaticRef = useRef<(on: boolean) => void>(() => {})

	useEffect(() => {
		activeRef.current = active
		if (active) {
			lastActiveRef.current = performance.now()
			startRef.current()
		}
		if (reducedRef.current) paintStaticRef.current(active)
	}, [active])

	useEffect(() => {
		const canvas = canvasRef.current
		if (!canvas) return

		const ctx = canvas.getContext('2d')
		if (!ctx) return

		let frame = 0
		let running = false
		let time = 0
		let width = 1
		let height = 1
		let accentRgb = '198, 113, 57'
		const mouse = { x: Number.NEGATIVE_INFINITY, y: Number.NEGATIVE_INFINITY }
		const stash = document.createElement('canvas')
		const stashCtx = stash.getContext('2d')

		const resize = () => {
			const rect = canvas.getBoundingClientRect()
			const dpr = Math.min(window.devicePixelRatio || 1, 2)
			const nextWidth = Math.max(1, rect.width)
			const nextHeight = Math.max(1, rect.height)
			const nextW = Math.round(nextWidth * dpr)
			const nextH = Math.round(nextHeight * dpr)
			width = nextWidth
			height = nextHeight
			if (canvas.width === nextW && canvas.height === nextH) {
				ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
				return
			}

			// Changing the backing store clears the canvas. Carry the previous frame
			// over so a layout change does not flash an empty strip.
			if (stashCtx && canvas.width > 1 && canvas.height > 1) {
				stash.width = canvas.width
				stash.height = canvas.height
				stashCtx.drawImage(canvas, 0, 0)
			}

			canvas.width = nextW
			canvas.height = nextH
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

			if (stashCtx && stash.width > 1 && stash.height > 1) {
				ctx.drawImage(stash, 0, 0, stash.width, stash.height, 0, 0, width, height)
			}
		}

		const fade = (alpha: number) => {
			ctx.globalCompositeOperation = 'destination-out'
			ctx.globalAlpha = alpha
			ctx.fillRect(0, 0, width, height)
			ctx.globalCompositeOperation = 'source-over'
			ctx.globalAlpha = 1
		}

		// Same shape as the demo, but amplitudes are relative to the strip so the
		// wave stays legible when the canvas is a few dozen pixels tall.
		const draw = () => {
			// Fade the previous frame to transparent, so the pill's own background
			// shows through and no coloured box is painted behind the wave.
			fade(TRAIL_ALPHA)

			const center = height / 2
			const noiseAmp = height * 0.16
			const spikeAmp = height * 0.38
			// Soft-limit the displacement so peaks round off inside the strip
			// instead of being cut flat by its top and bottom edges.
			const maxOffset = height * 0.42

			for (let i = 0; i < LINE_COUNT; i++) {
				ctx.beginPath()
				const progress = i / LINE_COUNT
				const colorIntensity = Math.sin(progress * Math.PI)
				ctx.strokeStyle = `rgba(${accentRgb}, ${colorIntensity * 0.5})`
				ctx.lineWidth = 1

				for (let j = 0; j < SEGMENT_COUNT + 1; j++) {
					const x = (j / SEGMENT_COUNT) * width

					// Mouse influence, relative to the canvas instead of the window.
					const distToMouse = Math.hypot(x - mouse.x, center - mouse.y)
					const mouseEffect = Math.max(0, 1 - distToMouse / 400)

					const noise = Math.sin(j * 0.1 + time + i * 0.2) * noiseAmp
					const spike = Math.cos(j * 0.2 + time + i * 0.1) * Math.sin(j * 0.05 + time) * spikeAmp
					const raw = noise + spike * (1 + mouseEffect * 2)
					const y = center + Math.tanh(raw / maxOffset) * maxOffset

					if (j === 0) ctx.moveTo(x, y)
					else ctx.lineTo(x, y)
				}
				ctx.stroke()
			}

			time += 0.02
		}

		const clear = () => {
			ctx.clearRect(0, 0, width, height)
		}

		const paintStatic = (on: boolean) => {
			// Paused: keep the last frame on screen, just stop advancing it.
			if (!on) return
			clear()
			draw()
		}

		const refreshAccent = () => {
			const styles = getComputedStyle(canvas)
			accentRgb = styles.getPropertyValue('--accent-rgb').trim() || accentRgb
			if (reducedRef.current) paintStatic(activeRef.current)
		}

		const loop = (now: number) => {
			// Remember the last frame that was actually playing; the hold below is
			// measured from that, not from when playback started.
			if (activeRef.current) lastActiveRef.current = now
			const lit = activeRef.current || now - lastActiveRef.current < HOLD_MS
			if (!lit) {
				// Paused: freeze on the last frame instead of fading it away.
				running = false
				return
			}
			draw()
			frame = requestAnimationFrame(loop)
		}

		const start = () => {
			if (running) return
			running = true
			frame = requestAnimationFrame(loop)
		}

		startRef.current = start
		paintStaticRef.current = paintStatic

		const onResize = () => {
			resize()
			// Resizing the backing store clears it: repaint immediately instead of
			// flashing an empty strip for a frame.
			if (reducedRef.current) paintStatic(activeRef.current)
			else if (activeRef.current || performance.now() - lastActiveRef.current < HOLD_MS) draw()
		}

		const onMouseMove = (event: MouseEvent) => {
			const rect = canvas.getBoundingClientRect()
			mouse.x = event.clientX - rect.left
			mouse.y = event.clientY - rect.top
		}

		reducedRef.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches

		const observer = new ResizeObserver(onResize)
		observer.observe(canvas)
		const themeObserver = new MutationObserver(refreshAccent)
		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ['data-theme', 'class'],
		})
		window.addEventListener('mousemove', onMouseMove)

		refreshAccent()
		resize()
		// Seed a frame immediately so the wave is visible as soon as a document
		// opens, even before playback starts. It stays still until audio plays.
		paintStatic(true)
		if (!reducedRef.current && activeRef.current) start()

		return () => {
			running = false
			cancelAnimationFrame(frame)
			observer.disconnect()
			themeObserver.disconnect()
			window.removeEventListener('mousemove', onMouseMove)
			startRef.current = () => {}
			paintStaticRef.current = () => {}
		}
	}, [])

	return <canvas ref={canvasRef} className="read-sonic" aria-hidden="true" />
}
