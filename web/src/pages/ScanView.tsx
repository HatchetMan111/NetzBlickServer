import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api'
import type { ScanDetail } from '../types'
import { fmtDate, riskMeta } from '../format'
import { StatusBadge } from '../components/Badges'
import { RiskGauge } from '../components/RiskGauge'
import { FindingsList } from '../components/FindingsList'
import { ErrorBox, Spinner } from '../components/States'
import { Icon } from '../components/Icons'

export function ScanView({ id }: { id: string }) {
  const [data, setData] = useState<ScanDetail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)

  const load = async () => {
    try {
      const detail = await api.scan(id)
      setData(detail)
      setError('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Scan konnte nicht geladen werden.')
    }
  }

  useEffect(() => { load() }, [id])

  const status = data?.scan.status
  useEffect(() => {
    if (status !== 'running') return
    const timer = window.setInterval(load, 900)
    return () => window.clearInterval(timer)
  }, [status, id])

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [data?.scan.log.length])

  if (error) return <div className="page"><ErrorBox message={error} onRetry={load} /></div>
  if (!data) return <div className="page"><Spinner label="Scan wird geladen …" /></div>

  const { scan, asset, services, findings } = data
  const risk = riskMeta(scan.risk)
  const running = scan.status === 'running'

  const cancel = async () => {
    if (!window.confirm('Scan wirklich abbrechen? Bereits erhobene Daten bleiben gespeichert.')) return
    setBusy(true)
    try {
      await api.cancelScan(scan.id)
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Abbruch fehlgeschlagen.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <a className="backlink" href={`#/assets/${asset.id}`}><Icon name="back" size={14} /> {asset.name}</a>

      <header className="page-head">
        <div>
          <span className="eyebrow">Scan · {scan.profile}</span>
          <h1>{running ? 'Scan läuft.' : scan.status === 'done' ? 'Scan abgeschlossen.' : 'Scan beendet.'}</h1>
          <div className="target-line">
            <code>{asset.target}</code>
            <StatusBadge status={scan.status} />
            {scan.mode === 'demo' && <span className="chip demo">Demo</span>}
          </div>
          <p className="lede">Gestartet {fmtDate(scan.started_at)}{scan.finished_at ? ` · beendet ${fmtDate(scan.finished_at)}` : ''}</p>
        </div>
        <div className="head-actions">
          {running && (
            <button className="btn danger" onClick={cancel} disabled={busy}>
              <Icon name="stop" size={15} /> {busy ? 'Brich ab …' : 'Abbrechen'}
            </button>
          )}
          {scan.status === 'done' && (
            <>
              <a className="btn ghost" href={api.exportUrl(scan.id)} target="_blank" rel="noreferrer">
                <Icon name="download" size={15} /> Markdown
              </a>
              <a className="btn primary" href={`#/report/${scan.id}`}>
                <Icon name="sparkles" size={15} /> KI-Bericht
              </a>
            </>
          )}
        </div>
      </header>

      {running && (
        <div className="card scan-live">
          <div className="scan-progress-head">
            <span>{scan.stage}</span>
            <strong>{scan.progress}%</strong>
          </div>
          <div className="progress"><span style={{ width: `${scan.progress}%` }} /></div>
          <div className="console" ref={logRef}>
            {scan.log.map((entry, index) => (
              <div key={index}><span className="console-time">{entry.t}</span>{entry.m}</div>
            ))}
          </div>
        </div>
      )}

      {scan.status === 'failed' && (
        <div className="errorbox"><Icon name="alert" size={18} /><span>{scan.error || 'Der Scan ist fehlgeschlagen.'}</span></div>
      )}

      {scan.status === 'cancelled' && (
        <div className="notice">
          <Icon name="stop" size={16} />
          <div>Der Scan wurde abgebrochen. Bereits erhobene Daten sind unten sichtbar.</div>
        </div>
      )}

      {scan.status !== 'running' && (
        <>
          <section className="detail-grid">
            <div className={`card gauge-card tone-${risk.tone}`}>
              <RiskGauge risk={scan.risk} size={150} caption={risk.label} />
              <div className="detail-stats">
                <div><span>Hoch</span><b className="c-high">{scan.counts.high || 0}</b></div>
                <div><span>Mittel</span><b className="c-medium">{scan.counts.medium || 0}</b></div>
                <div><span>Niedrig</span><b className="c-low">{scan.counts.low || 0}</b></div>
                <div><span>Info</span><b className="c-info">{scan.counts.info || 0}</b></div>
              </div>
              <p className="muted">{services.length} erreichbare Dienste im geprüften Port-Set</p>
            </div>

            <div className="card">
              <div className="card-head"><h2>Dienste</h2><span className="muted">{services.length}</span></div>
              {services.length === 0 ? (
                <div className="inline-empty">Keine offenen Dienste gefunden.</div>
              ) : (
                <table className="table compact">
                  <thead><tr><th>Port</th><th>Dienst</th><th>TLS</th><th>Titel</th></tr></thead>
                  <tbody>
                    {services.map((service) => (
                      <tr key={service.id}>
                        <td><code>{service.port}/tcp</code></td>
                        <td>{service.service}</td>
                        <td>{service.tls ? <span className="chip ok">TLS</span> : <span className="muted">–</span>}</td>
                        <td className="truncate">{service.title || <span className="muted">ohne Titel</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          {scan.ai?.summary && (
            <section className="card ai-teaser">
              <div className="card-head">
                <h2><Icon name="sparkles" size={17} /> KI-Einschätzung</h2>
                <a className="text-link" href={`#/report/${scan.id}`}>Vollständig <Icon name="chevron" size={13} /></a>
              </div>
              <p>{scan.ai.summary}</p>
              <span className="muted">Modell: {scan.ai.model}</span>
            </section>
          )}

          <section className="card">
            <div className="card-head">
              <h2>Befunde</h2>
              <span className="muted">{findings.length}</span>
            </div>
            <FindingsList findings={findings} emptyText="Keine Befunde – im geprüften Set war nichts auffällig." />
          </section>

          {scan.status === 'done' && (
            <section className="card log-card">
              <div className="card-head"><h2>Protokoll</h2><span className="muted">{scan.log.length} Zeilen</span></div>
              <div className="console static">
                {scan.log.map((entry, index) => (
                  <div key={index}><span className="console-time">{entry.t}</span>{entry.m}</div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
