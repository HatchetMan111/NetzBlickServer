import type { Asset } from '../types'
import { riskMeta, scopeLabel, timeAgo } from '../format'
import { Icon } from './Icons'

export function AssetCard({ asset }: { asset: Asset }) {
  const risk = riskMeta(asset.risk)
  const counts = asset.counts
  const total = (counts.high || 0) + (counts.medium || 0) + (counts.low || 0) + (counts.info || 0)
  return (
    <a className="asset-card" href={`#/assets/${asset.id}`}>
      <div className="asset-top">
        <span className="asset-icon">
          <Icon name={asset.kind === 'hostname' ? 'globe' : 'server'} size={19} />
        </span>
        <div className="asset-title">
          <strong>{asset.name}</strong>
          <code>{asset.target}</code>
        </div>
        <div className={`risk-pill tone-${risk.tone}`}>
          <span>{asset.risk}</span>
          <small>{risk.label}</small>
        </div>
      </div>
      <div className="asset-meta">
        <span className="chip">{scopeLabel(asset.scope)}</span>
        {asset.is_demo && <span className="chip demo">Demo</span>}
        {!asset.verified && <span className="chip warn">Unverifiziert</span>}
        <span className="muted">{asset.counts.ports || 0} Ports</span>
      </div>
      <div className="sevbar" aria-label={`${total} Befunde`}>
        {(['high', 'medium', 'low', 'info'] as const).map((sev) => {
          const value = counts[sev] || 0
          return value > 0 ? <span key={sev} className={`seg ${sev}`} style={{ flex: value }} /> : null
        })}
        {total === 0 && <span className="seg none" style={{ flex: 1 }} />}
      </div>
      <div className="asset-foot">
        <span>{asset.last_scan ? `Letzter Scan ${timeAgo(asset.last_scan.finished_at)}` : 'Noch nicht gescannt'}</span>
        <span className="counts">
          {counts.high ? <b className="c-high">{counts.high}</b> : null}
          {counts.medium ? <b className="c-medium">{counts.medium}</b> : null}
          {counts.low ? <b className="c-low">{counts.low}</b> : null}
          <Icon name="chevron" size={14} />
        </span>
      </div>
    </a>
  )
}
