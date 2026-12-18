import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import type { Scan } from '../types'
import { riskMeta, timeAgo } from '../format'
import { StatusBadge } from '../components/Badges'
import { EmptyState, ErrorBox, Spinner } from '../components/States'
import { Icon } from '../components/Icons'
import { go } from '../useRoute'

function duration(scan: Scan): string {
  if (!scan.finished_at) return 'läuft'
  const start = new Date(scan.started_at).getTime()
  const end = new Date(scan.finished_at).getTime()
  if (Number.isNaN(start) || Number.isNaN(end)) return '–'
  const seconds = Math.max(1, Math.round((end - start) / 1000))
  if (seconds < 60) return `${seconds} s`
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

export function Scans() {
  const [scans, setScans] = useState<Scan[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = async () => {
    try {
      const data = await api.scans()
      setScans(data.scans)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Scans konnten nicht geladen werden.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const hasRunning = scans.some((scan) => scan.status === 'running')
  useEffect(() => {
    if (!hasRunning) return
    const timer = window.setInterval(load, 2500)
    return () => window.clearInterval(timer)
  }, [hasRunning])

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Scans</span>
          <h1>Jeder Lauf ein Protokoll.</h1>
          <p className="lede">Pro Ziel läuft höchstens ein Scan. Abbrechen wirkt sofort, bereits erhobene Daten bleiben erhalten.</p>
        </div>
        <div className="head-actions">
          <a className="btn primary" href="#/assets"><Icon name="plus" size={16} /> Neuen Scan starten</a>
        </div>
      </header>

      {error && <ErrorBox message={error} onRetry={load} />}
      {loading ? <Spinner label="Scans werden geladen …" /> : scans.length === 0 ? (
        <EmptyState
          icon="radar"
          title="Noch kein Scan"
          text="Starte einen Selbsttest oder lege ein privates Asset an."
          action={<a className="btn primary" href="#/assets">Zu den Assets</a>}
        />
      ) : (
        <div className="card table-card">
          <table className="table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Profil</th>
                <th>Status</th>
                <th>Fortschritt</th>
                <th>Risiko</th>
                <th>Gestartet</th>
                <th>Dauer</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {scans.map((scan) => {
                const risk = riskMeta(scan.risk)
                return (
                  <tr key={scan.id} className="clickable" onClick={() => go(`scans/${scan.id}`)}>
                    <td>
                      <div className="cell-title">
                        <span className="cell-icon"><Icon name="radar" size={16} /></span>
                        <span>
                          <strong>{scan.asset_name || 'Asset'}</strong>
                          <code>{scan.asset_target}</code>
                        </span>
                      </div>
                    </td>
                    <td>
                      {scan.profile}
                      {scan.mode === 'demo' && <span className="chip demo">Demo</span>}
                    </td>
                    <td><StatusBadge status={scan.status} /></td>
                    <td className="progress-cell">
                      {scan.status === 'running' ? (
                        <>
                          <div className="progress tiny"><span style={{ width: `${scan.progress}%` }} /></div>
                          <small className="muted">{scan.stage}</small>
                        </>
                      ) : (
                        <span className="count-row">
                          <b className="c-high">{scan.counts.high || 0}</b>
                          <b className="c-medium">{scan.counts.medium || 0}</b>
                          <b className="c-low">{scan.counts.low || 0}</b>
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={`risk-inline tone-${risk.tone}`}><i /> {scan.risk}</span>
                    </td>
                    <td className="nowrap">{timeAgo(scan.started_at)}</td>
                    <td className="nowrap muted">{duration(scan)}</td>
                    <td><Icon name="chevron" size={14} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
