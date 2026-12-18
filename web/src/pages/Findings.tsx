import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import type { Asset, Finding, Severity } from '../types'
import { FindingsList } from '../components/FindingsList'
import { ErrorBox, Spinner } from '../components/States'
import { Icon } from '../components/Icons'

const FILTERS: { id: 'all' | Severity; label: string }[] = [
  { id: 'all', label: 'Alle' },
  { id: 'high', label: 'Hoch' },
  { id: 'medium', label: 'Mittel' },
  { id: 'low', label: 'Niedrig' },
  { id: 'info', label: 'Info' },
]

export function FindingsPage() {
  const [findings, setFindings] = useState<Finding[]>([])
  const [assets, setAssets] = useState<Asset[]>([])
  const [severity, setSeverity] = useState<'all' | Severity>('all')
  const [assetId, setAssetId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const result = await api.findings({
        severity: severity === 'all' ? undefined : severity,
        asset_id: assetId || undefined,
      })
      setFindings(result.findings)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Befunde konnten nicht geladen werden.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [severity, assetId])
  useEffect(() => {
    api.assets().then((data) => setAssets(data.assets)).catch(() => { /* Filter ist optional */ })
  }, [])

  const counts = { high: 0, medium: 0, low: 0, info: 0 }
  findings.forEach((finding) => { counts[finding.severity] += 1 })

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Befunde</span>
          <h1>Was auffällt. Und was du tun kannst.</h1>
          <p className="lede">Jeder Befund nennt Beobachtung und konkrete Empfehlung. Ohne Beweis keine Behauptung.</p>
        </div>
        <div className="head-actions">
          <button className="btn ghost" onClick={load}><Icon name="refresh" size={15} /> Aktualisieren</button>
        </div>
      </header>

      <div className="filterbar">
        <div className="seg-control">
          {FILTERS.map((filter) => (
            <button
              key={filter.id}
              className={severity === filter.id ? 'active' : ''}
              onClick={() => setSeverity(filter.id)}
            >
              {filter.label}
            </button>
          ))}
        </div>
        <select className="select" value={assetId} onChange={(e) => setAssetId(e.target.value)}>
          <option value="">Alle Assets</option>
          {assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
        </select>
        <span className="muted filter-count">
          {findings.length} {findings.length === 1 ? 'Befund' : 'Befunde'}
          {' · '}{counts.high} hoch, {counts.medium} mittel
        </span>
      </div>

      {error && <ErrorBox message={error} onRetry={load} />}
      {loading ? <Spinner label="Befunde werden geladen …" /> : (
        <div className="card">
          <FindingsList findings={findings} showAsset emptyText="In dieser Auswahl gibt es keine Befunde." />
        </div>
      )}
    </div>
  )
}
