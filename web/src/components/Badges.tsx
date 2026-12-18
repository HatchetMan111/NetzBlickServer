import { SEVERITY_LABEL } from '../format'
import type { Severity } from '../types'

export function SeverityBadge({ severity, plain = false }: { severity: Severity; plain?: boolean }) {
  return <span className={`sev sev-${severity} ${plain ? 'plain' : ''}`}>{SEVERITY_LABEL[severity]}</span>
}

export function StatusBadge({ status }: { status: string }) {
  const label = status === 'running' ? 'Läuft' : status === 'done' ? 'Fertig'
    : status === 'failed' ? 'Fehler' : status === 'cancelled' ? 'Abgebrochen' : status
  return <span className={`status status-${status}`}>{label}</span>
}
