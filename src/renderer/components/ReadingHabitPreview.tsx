import { FiClock } from 'react-icons/fi'

/** Static design preview for the reading-habit analytics feature. No data wiring yet. */
const SAMPLE_DAYS = [
	{ label: 'M', height: 34 },
	{ label: 'T', height: 58 },
	{ label: 'W', height: 42 },
	{ label: 'T', height: 76 },
	{ label: 'F', height: 64 },
	{ label: 'S', height: 88 },
	{ label: 'S', height: 46 },
]

const SAMPLE_GOAL_DAYS = 7
const SAMPLE_GOAL_MET = 5

export default function ReadingHabitPreview() {
	return (
		<section className="habit-card" aria-label="Reading habit preview">
			<div className="habit-card-head">
				<h2 className="habit-card-title">Reading habit</h2>
				<span className="habit-preview-chip">Preview</span>
			</div>

			<div className="habit-metrics">
				<div className="habit-metric">
					<span className="habit-metric-value">4h 18m</span>
					<span className="habit-metric-label">this week</span>
				</div>
				<div className="habit-metric-rule" aria-hidden="true" />
				<div className="habit-metric">
					<span className="habit-metric-value">6 days</span>
					<span className="habit-metric-label">current streak</span>
				</div>
			</div>

			<div className="habit-chart" role="img" aria-label="Sample weekly reading rhythm">
				{SAMPLE_DAYS.map((day, index) => (
					<div className="habit-chart-col" key={`${day.label}-${index}`}>
						<span
							className="habit-chart-bar"
							style={{
								height: `${day.height}%`,
								opacity: day.height >= 76 ? 1 : 0.42,
							}}
						/>
						<span className="habit-chart-day">{day.label}</span>
					</div>
				))}
			</div>

			<div className="habit-goal">
				<span className="habit-goal-label">Weekly goal</span>
				<span className="habit-goal-dots" aria-hidden="true">
					{Array.from({ length: SAMPLE_GOAL_DAYS }, (_, index) => (
						<span
							key={`goal-${index}`}
							className={`habit-goal-dot${index < SAMPLE_GOAL_MET ? ' is-met' : ''}`}
						/>
					))}
				</span>
				<span className="habit-goal-value">
					{SAMPLE_GOAL_MET} of {SAMPLE_GOAL_DAYS} days
				</span>
			</div>

			<p className="habit-note">
				<FiClock size={12} aria-hidden="true" />
				Longest session: Tuesday evening
			</p>
		</section>
	)
}
