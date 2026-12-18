import { riskMeta } from '../format'

interface Props {
  risk: number
  size?: number
  caption?: string
}

export function RiskGauge({ risk, size = 150, caption }: Props) {
  const meta = riskMeta(risk)
  const r = 42
  const length = Math.PI * r
  const filled = Math.max(0, Math.min(100, risk)) / 100 * length
  return (
    <div className={`gauge tone-${meta.tone}`} style={{ width: size }}>
      <svg viewBox="0 0 100 62" width="100%" aria-hidden="true">
        <path d="M 8 54 A 42 42 0 0 1 92 54" fill="none" stroke="var(--line)" strokeWidth="8" strokeLinecap="round" />
        <path
          d="M 8 54 A 42 42 0 0 1 92 54"
          fill="none"
          stroke="currentColor"
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={`${filled} ${length}`}
        />
        <text x="50" y="46" textAnchor="middle" className="gauge-value">{risk}</text>
        <text x="50" y="58" textAnchor="middle" className="gauge-scale">von 100</text>
      </svg>
      <span className="gauge-label">{caption || meta.label}</span>
    </div>
  )
}
