import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import type { AssetDetail as AssetDetailData, ScanDetail } from '../types'
import { fmtDate, riskMeta, scopeLabel, timeAgo } from '../format'
import { RiskGauge } from '../components/RiskGauge'
import { StatusBadge } from '../components/Badges'
import { FindingsList } from '../components/FindingsList'
import { ErrorBox, Spinner } from '../components/States'
import { Icon } from '../components/Icons'
import { go } from '../useRoute'

const PROFILES = [
  { id: 'standard', label: 'Standard (9 Ports)' },
  { id: 'web', label: 'Web (10 Ports)' },
  { id: 'lan', label: 'LAN (23 Ports)' },
]

export function AssetDetail({ id }: { id: string }) {
  const [data, setData] = useState<AssetDetailData | null>(null)
  const [latest, setLatest] = useState<ScanDetail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [profile, setProfile] = useState('standard')

  const load = async () => {
    try {
      const detail = await api.asset(id)
      setData(detail)
      if (detail.scans[0]) {
        const scan = await api.scan(detail.scans[0].id)
        setLatest(scan)
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Asset konnte nicht geladen werden.')
    }
  }

  useEffect(() => { load() }, [id])

  useEffect(() => {
    if (latest?.scan.status !== 'running') return
    const timer = window.setInterval(load, 2000)
    return () => window.clearInterval(timer)
  }, [latest?.scan.status, id])

  if (error) return <div className="page"><ErrorBox message={error} onRetry={load} /></div>
  if (!data) return <div className="page"><Spinner label="Asset wird geladen …" /></div>

  const { asset, scans } = data
  const risk = riskMeta(latest?.scan.risk ?? asset.risk)
  const counts = latest?.scan.counts || asset.counts
  const running = scans.find((scan) => scan.status === 'running')

  const startScan = async () => {
    setBusy(true)
    setError('')
    try {
      const { scan } = await api.startScan(asset.id, profile)
      go(`scans/${scan.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Scan konnte nicht gestartet werden.')
    } finally {
      setBusy(false)
    }
  }

  const verify = async () => {
    setBusy(true)
    try {
      const result = await api.verifyAsset(asset.id)
      setError(result.verified ? '' : result.message)
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Prüfung fehlgeschlagen.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page">
      <a className="backlink" href="#/assets"><Icon name="back" size={14} /> Alle Assets</a>

      <header className="page-head">
        <div>
          <span className="eyebrow">Asset</span>
          <h1>{asset.name}</h1>
          <div className="target-line">
            <code>{asset.target}</code>
            <span className="chip">{scopeLabel(asset.scope)}</span>
            {asset.is_demo && <span className="chip demo">Demo · simuliert</span>}
            {asset.verified
              ? <span className="chip ok"><Icon name="check" size={12} /> verifiziert</span>
              : <span className="chip warn">unverifiziert</span>}
          </div>
          {asset.notes && <p className="lede">{asset.notes}</p>}
        </div>
        <div className="head-actions">
          {running ? (
            <a className="btn primary" href={`#/scans/${running.id}`}>
              <Icon name="radar" size={16} /> Laufenden Scan ansehen
            </a>
          ) : (
            <>
              <select className="select" value={profile} onChange={(e) => setProfile(e.target.value)}>
                {PROFILES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
              <button className="btn primary" onClick={startScan} disabled={busy || asset.is_demo || (asset.scope === 'public' && !asset.verified)}>
                <Icon name="play" size={16} /> Scan starten
              </button>
            </>
          )}
        </div>
      </header>

      {error && <ErrorBox message={error} />}

      {asset.scope === 'public' && !asset.verified && (
        <div className="card verify-card">
          <h2>Eigentum nachweisen</h2>
          <p>Vor dem ersten aktiven Check braucht dieses öffentliche Ziel einen Nachweis.</p>
          <div className="code-box"><span className="code-label">Token</span><code>{asset.verify_token}</code></div>
          <div className="verify-options">
            <div>
              <h4>DNS-TXT</h4>
              <p><code>_netzblick.{asset.target}</code> mit dem Token als Wert.</p>
            </div>
            <div>
              <h4>Datei</h4>
              <p><code>http://{asset.target}/.well-known/netzblick-verify.txt</code> mit dem Token als Inhalt.</p>
            </div>
          </div>
          <button className="btn" onClick={verify} disabled={busy}>
            <Icon name="refresh" size={15} /> {busy ? 'Prüfe …' : 'Nachweis prüfen'}
          </button>
        </div>
      )}

      {asset.is_demo && (
        <div className="notice demo-notice">
          <Icon name="eye" size={17} />
          <div>Dieses Asset ist ein Demo-Datensatz. Die Befunde sind fest hinterlegt, es wird nichts gesendet.</div>
        </div>
      )}

      <section className="detail-grid">
        <div className={`card gauge-card tone-${risk.tone}`}>
          <RiskGauge risk={latest?.scan.risk ?? asset.risk} size={150} caption={risk.label} />
          <div className="detail-stats">
            <div><span>Hoch</span><b className="c-high">{counts.high || 0}</b></div>
            <div><span>Mittel</span><b className="c-medium">{counts.medium || 0}</b></div>
            <div><span>Niedrig</span><b className="c-low">{counts.low || 0}</b></div>
            <div><span>Info</span><b className="c-info">{counts.info || 0}</b></div>
          </div>
          <p className="muted">
            {latest?.scan.finished_at ? `Letzte Prüfung ${timeAgo(latest.scan.finished_at)}` : 'Noch nicht geprüft'}
            {' · '}{counts.ports || 0} Dienste
          </p>
        </div>

        {latest?.scan.status === 'running' && (
          <div className="card">
            <div className="card-head"><h2>Scan läuft</h2><span className="muted">{latest.scan.progress}%</span></div>
            <div className="progress"><span style={{ width: `${latest.scan.progress}%` }} /></div>
            <p className="muted">{latest.scan.stage}</p>
            <a className="text-link" href={`#/scans/${latest.scan.id}`}>Live-Protokoll <Icon name="chevron" size={13} /></a>
          </div>
        )}

        <div className="card">
          <div className="card-head"><h2>Dienste</h2><span className="muted">{latest?.services.length || 0}</span></div>
          {latest && latest.services.length > 0 ? (
            <table className="table compact">
              <thead><tr><th>Port</th><th>Dienst</th><th>TLS</th><th>Titel</th></tr></thead>
              <tbody>
                {latest.services.map((service) => (
                  <tr key={service.id}>
                    <td><code>{service.port}/tcp</code></td>
                    <td>{service.service}</td>
                    <td>{service.tls ? <span className="chip ok">TLS</span> : <span className="muted">–</span>}</td>
                    <td className="truncate">{service.title || <span className="muted">ohne Titel</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="inline-empty">Keine offenen Dienste im geprüften Port-Set.</div>}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Befunde</h2>
          {latest && (
            <a className="text-link" href={`#/report/${latest.scan.id}`}>
              Bericht <Icon name="chevron" size={13} />
            </a>
          )}
        </div>
        <FindingsList
          findings={latest?.findings || []}
          emptyText="Keine Befunde im letzten Scan."
        />
      </section>

      <section className="card">
        <div className="card-head"><h2>Scan-Verlauf</h2></div>
        {scans.length === 0 ? <div className="inline-empty">Noch kein Scan.</div> : (
          <table className="table compact">
            <thead><tr><th>Zeit</th><th>Profil</th><th>Status</th><th>Risiko</th><th>Gefunden</th><th /></tr></thead>
            <tbody>
              {scans.map((scan) => (
                <tr key={scan.id} className="clickable" onClick={() => go(`scans/${scan.id}`)}>
                  <td>{fmtDate(scan.started_at)}</td>
                  <td>{scan.profile}{scan.mode === 'demo' ? ' · Demo' : ''}</td>
                  <td><StatusBadge status={scan.status} /></td>
                  <td>{scan.risk}</td>
                  <td>
                    <span className="count-row">
                      <b className="c-high">{scan.counts.high || 0}</b>
                      <b className="c-medium">{scan.counts.medium || 0}</b>
                      <b className="c-low">{scan.counts.low || 0}</b>
                    </span>
                  </td>
                  <td><Icon name="chevron" size={14} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}
