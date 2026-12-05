export interface Speed {
	label: string
	value: string
}

export const SPEEDS: Speed[] = [
	{ label: '0.5×', value: '-50%' },
	{ label: '1×', value: '+0%' },
	{ label: '1.25×', value: '+25%' },
	{ label: '1.5×', value: '+50%' },
	{ label: '2×', value: '+100%' },
]

export const DEFAULT_RATE = '+0%'

export function speedLabel(rate: string): string {
	return SPEEDS.find((speed) => speed.value === rate)?.label ?? '1×'
}

/** Next speed in the list, wrapping around — used by the player's quick control. */
export function nextSpeed(rate: string): string {
	const index = SPEEDS.findIndex((speed) => speed.value === rate)
	return SPEEDS[(index + 1) % SPEEDS.length].value
}
