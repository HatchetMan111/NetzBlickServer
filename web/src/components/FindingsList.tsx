import type { Finding } from '../types'
import { fmtDate } from '../format'
import { SeverityBadge } from './Badges'
import { Icon } from './Icons'

interface Props {
  findings: Finding[]
  showAsset?: boolean
  emptyText?: string
}

export function FindingsList({ findings, showAsset = false, emptyText = 'Keine Befunde in dieser Auswahl.' }: Props) {
  if (findings.length === 0) {
    return <div className="inline-empty">{emptyText}</div>
  }
  return (
    <div className="findings">
      {findings.map((finding) => (
        <details key={finding.id} className={`finding sev-edge-${finding.severity}`}>
          <summary>
            <SeverityBadge severity={finding.severity} />
            <span className="finding-title">{finding.title}</span>
            {showAsset && finding.asset_name && (
              <span className="finding-asset">{finding.asset_name}</span>
            )}
            <span className="finding-date">{fmtDate(finding.created_at)}</span>
            <Icon name="chevron" size={15} className="finding-chevron" />
          </summary>
          <div className="finding-body">
            <div>
              <h4>Beobachtung</h4>
              <p>{finding.evidence}</p>
            </div>
            <div>
              <h4>Empfehlung</h4>
              <p>{finding.remediation}</p>
            </div>
            {showAsset && finding.asset_id && (
              <a className="text-link" href={`#/assets/${finding.asset_id}`}>
                Asset öffnen <Icon name="chevron" size={13} />
              </a>
            )}
          </div>
        </details>
      ))}
    </div>
  )
}
