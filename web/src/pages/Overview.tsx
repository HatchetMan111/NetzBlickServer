import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import type { Finding, Overview as OverviewData } from '../types'
import { riskMeta, timeAgo } from '../format'
import { AssetCard } from '../components/AssetCard'
import { FindingsList } from '../components/FindingsList'
import { RiskGauge } from '../components/RiskGauge'
import { ErrorBox, Spinner } from '../components/States'
import { Icon } from '../components/Icons'
import { go } from '../useRoute'

const SEVERITIES = [
  { key: 'high', label: 'Hoch' },
  { key: 'medium', label: 'Mittel' },
  { key: 'low', label: 'Niedrig' },
  { key: 'info', label: 'Info' },
] as const

export function Overview() {
  const [data, setData] = useState<OverviewData | null>(null)
  const [findings, setFindings] = useState<Finding[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async () => {
    setError('')
    try {
      const [overview, urgent] = await Promise.all([
        api.overview(),
        api.findings({ severity: 'high,medium' }),
      ])
      setData(overview)
      setFindings(urgent.findings.slice(0, 5))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Übersicht konnte nicht geladen werden.')
    }
  }

  useEffect(() => { load() }, [])

  const startSelfTest = async () => {
    setBusy(true)
    setError('')
    try {
      const asset = await api.selfAsset()
      const { scan } = await api.startScan(asset.id, 'standard')
      go(`scans/${scan.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Selbsttest konnte nicht gestartet werden.')
    } finally {
      setBusy(false)
    }
  }

  const showDemo = async () => {
    setBusy(true)
    try {
      if (!data?.demo_count) await api.seedDemo()
      go('assets')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Demo konnte nicht geladen werden.')
    } finally {
      setBusy(false)
    }
  }

  if (!data && !error) return <div className="page"><Spinner label="Übersicht wird geladen …" /></div>
  if (!data) return <div className="page"><ErrorBox message={error} onRetry={load} /></div>

  const risk = riskMeta(data.max_risk)
  const openCount = data.totals.high + data.totals.medium
  const totalFindings = data.totals.high + data.totals.medium + data.totals.low + data.totals.info
  const maxSeverity = Math.max(1, ...SEVERITIES.map((s) => data.totals[s.key]))

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Übersicht</span>
          <h1>Deine Angriffsfläche. <em>Verständlich.</em></h1>
          <p className="lede">
            NetzBlick prüft nur, was du freigibst – lesend, mit Timeouts und ohne Exploits.
            Aus Befunden werden klare nächste Schritte.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn primary" onClick={startSelfTest} disabled={busy}>
            <Icon name="play" size={16} /> Selbsttest starten
          </button>
          <button className="btn ghost" onClick={showDemo} disabled={busy}>
            <Icon name="eye" size={16} /> Demo ansehen
          </button>
        </div>
      </header>

      {error && <ErrorBox message={error} />}

      {data.demo_count > 0 && (
        <div className="notice demo-notice">
          <Icon name="eye" size={17} />
          <div>
            <strong>Demo-Daten aktiv.</strong> {data.demo_count} Assets sind simuliert und werden nie gescannt.
            <a href="#/settings"> Demo entfernen</a>
          </div>
        </div>
      )}

      <section className="kpis">
        <div className={`kpi gauge-card tone-${risk.tone}`}>
          <RiskGauge risk={data.max_risk} size={148} caption={`${risk.label} im Vergleich`} />
          <div className="kpi-text">
            <span className="kpi-label">Höchstes Risiko</span>
            <strong>{data.max_risk}/100</strong>
            <small>über alle Assets</small>
          </div>
        </div>
        <div className="kpi">
          <span className="kpi-icon"><Icon name="server" size={18} /></span>
          <span className="kpi-label">Assets</span>
          <strong>{data.assets.length}</strong>
          <small>{data.totals.ports} geprüfte Dienste</small>
        </div>
        <div className="kpi">
          <span className="kpi-icon warn"><Icon name="alert" size={18} /></span>
          <span className="kpi-label">Handlungsbedarf</span>
          <strong>{openCount}</strong>
          <small>{data.totals.high} hoch · {data.totals.medium} mittel</small>
        </div>
        <div className="kpi">
          <span className="kpi-icon"><Icon name="clock" size={18} /></span>
          <span className="kpi-label">Letzter Scan</span>
          <strong className="small-strong">{timeAgo(data.last_scan_at)}</strong>
          <small>{totalFindings} Befunde insgesamt</small>
        </div>
      </section>

      <section className="grid-2">
        <div className="card">
          <div className="card-head">
            <h2>Befunde nach Schweregrad</h2>
            <span className="muted">{totalFindings} gesamt</span>
          </div>
          <div className="severity-bars">
            {SEVERITIES.map((severity) => {
              const value = data.totals[severity.key]
              return (
                <div key={severity.key} className="severity-row">
                  <span className={`sev-dot ${severity.key}`} />
                  <span className="severity-name">{severity.label}</span>
                  <div className="bar-track">
                    <span className={`bar-fill ${severity.key}`} style={{ width: `${(value / maxSeverity) * 100}%` }} />
                  </div>
                  <strong>{value}</strong>
                </div>
              )
            })}
          </div>
          <div className="card-foot">
            <span className="muted">Risiko entsteht aus Schweregrad und Erreichbarkeit – nicht aus ausgenutzten Lücken.</span>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>Was zuerst?</h2>
            <a className="text-link" href="#/findings">Alle Befunde <Icon name="chevron" size={13} /></a>
          </div>
          <FindingsList
            findings={findings}
            showAsset
            emptyText="Keine hohen oder mittleren Befunde. Sehr gut."
          />
        </div>
      </section>

      <section>
        <div className="section-head">
          <h2>Assets</h2>
          <a className="text-link" href="#/assets">Verwalten <Icon name="chevron" size={13} /></a>
        </div>
        <div className="asset-grid">
          {data.assets.map((asset) => <AssetCard key={asset.id} asset={asset} />)}
        </div>
      </section>

      <p className="footnote">
        Der Selbsttest prüft ausschließlich <code>127.0.0.1</code> – also den NetzBlick-Container selbst.
        Für eigene Geräte Assets anlegen; öffentliche Ziele erst nach Eigentumsnachweis.
      </p>
    </div>
  )
}
