import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import type { AIPreview, Scan, ScanDetail, SettingsData } from '../types'
import { fmtDate } from '../format'
import { Modal } from '../components/Modal'
import { FindingsList } from '../components/FindingsList'
import { EmptyState, ErrorBox, Spinner } from '../components/States'
import { Icon } from '../components/Icons'

export function Report({ id }: { id?: string }) {
  const [data, setData] = useState<ScanDetail | null>(null)
  const [settings, setSettings] = useState<SettingsData | null>(null)
  const [scanList, setScanList] = useState<Scan[]>([])
  const [preview, setPreview] = useState<AIPreview | null>(null)
  const [showPreview, setShowPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const loadSettings = () => api.settings().then(setSettings).catch(() => { /* Hinweis entfällt */ })

  useEffect(() => {
    loadSettings()
    if (id) {
      api.scan(id)
        .then(setData)
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Scan konnte nicht geladen werden.'))
    } else {
      api.scans()
        .then((result) => setScanList(result.scans.filter((scan) => scan.status === 'done')))
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Scans konnten nicht geladen werden.'))
    }
  }, [id])

  const generate = async () => {
    if (!id) return
    setBusy(true)
    setError('')
    try {
      const result = await api.aiGenerate(id)
      setData((previous) => previous ? { ...previous, scan: { ...previous.scan, ai: result.report } } : previous)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'KI-Bericht konnte nicht erstellt werden.')
    } finally {
      setBusy(false)
    }
  }

  const openPreview = async () => {
    if (!id) return
    try {
      setPreview(await api.aiPreview(id))
      setShowPreview(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Vorschau konnte nicht geladen werden.')
    }
  }

  if (!id) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <span className="eyebrow">KI-Bericht</span>
            <h1>Aus Befunden wird ein Plan.</h1>
            <p className="lede">
              Die KI erklärt und priorisiert. Sie erzeugt keine Befunde und führt keine Tests aus.
              Vor dem Senden siehst du die komplette Anfrage.
            </p>
          </div>
        </header>

        {error && <ErrorBox message={error} />}

        {settings && !settings.has_key && (
          <div className="notice warn-notice">
            <Icon name="key" size={17} />
            <div>
              Noch kein OpenRouter-Key hinterlegt. <a href="#/settings">In den Einstellungen ergänzen</a> –
              ohne Key bleiben die regelbasierten Befunde nutzbar.
            </div>
          </div>
        )}

        <section>
          <div className="section-head"><h2>Fertige Scans</h2><span className="muted">{scanList.length}</span></div>
          {scanList.length === 0 ? (
            <EmptyState
              icon="sparkles"
              title="Noch kein abgeschlossener Scan"
              text="Starte zuerst einen Scan. Danach lässt sich daraus ein Bericht erzeugen."
              action={<a className="btn primary" href="#/assets">Zu den Assets</a>}
            />
          ) : (
            <div className="report-list">
              {scanList.map((scan) => (
                <a key={scan.id} className="report-item" href={`#/report/${scan.id}`}>
                  <span className="report-icon"><Icon name="sparkles" size={18} /></span>
                  <span className="report-meta">
                    <strong>{scan.asset_name || 'Asset'}</strong>
                    <small>{scan.asset_target} · {fmtDate(scan.finished_at)} · Risiko {scan.risk}/100</small>
                  </span>
                  <span className={`chip ${scan.ai ? 'ok' : ''}`}>{scan.ai ? 'Bericht vorhanden' : 'Bericht erstellen'}</span>
                  <Icon name="chevron" size={15} />
                </a>
              ))}
            </div>
          )}
        </section>
      </div>
    )
  }

  if (error && !data) return <div className="page"><ErrorBox message={error} onRetry={() => window.location.reload()} /></div>
  if (!data) return <div className="page"><Spinner label="Bericht wird geladen …" /></div>

  const { scan, asset, findings } = data
  const report = scan.ai

  return (
    <div className="page report-page">
      <a className="backlink" href={`#/scans/${scan.id}`}><Icon name="back" size={14} /> Zum Scan</a>

      <header className="page-head">
        <div>
          <span className="eyebrow">Bericht · {asset.name}</span>
          <h1>{asset.name}: was jetzt zählt.</h1>
          <p className="lede">
            <code>{asset.target}</code> · Scan vom {fmtDate(scan.started_at)} · Risiko {scan.risk}/100 ·
            {' '}{scan.counts.high || 0} hoch, {scan.counts.medium || 0} mittel
          </p>
        </div>
        <div className="head-actions">
          <button className="btn ghost" onClick={openPreview}><Icon name="eye" size={15} /> KI-Anfrage</button>
          {report && <button className="btn ghost" onClick={() => window.print()}><Icon name="printer" size={15} /> Drucken</button>}
          <a className="btn ghost" href={api.exportUrl(scan.id)} target="_blank" rel="noreferrer">
            <Icon name="download" size={15} /> Markdown
          </a>
        </div>
      </header>

      {error && <ErrorBox message={error} />}

      {settings && !settings.has_key && (
        <div className="notice warn-notice">
          <Icon name="key" size={17} />
          <div>Kein OpenRouter-Key hinterlegt. <a href="#/settings">Jetzt ergänzen</a>, sonst bleibt nur der regelbasierte Teil.</div>
        </div>
      )}

      {!report ? (
        <section className="card ai-empty">
          <span className="empty-icon"><Icon name="sparkles" size={26} /></span>
          <h2>Noch kein KI-Bericht</h2>
          <p>
            Die KI bekommt ausschließlich die normalisierten Befunde, Dienst-Ports und das Risiko – keine
            Rohantworten, keine Cookies, keine Zugangsdaten. Sie erklärt Zusammenhänge und schlägt eine Reihenfolge vor.
          </p>
          <div className="ai-empty-actions">
            <button className="btn primary" onClick={generate} disabled={busy || !settings?.has_key}>
              <Icon name="sparkles" size={15} /> {busy ? 'Erstelle Bericht …' : 'KI-Bericht erstellen'}
            </button>
            <button className="btn ghost" onClick={openPreview}><Icon name="eye" size={15} /> Anfrage vorher ansehen</button>
          </div>
        </section>
      ) : (
        <article className="report">
          <section className="card report-hero">
            <span className="report-kicker">Zusammenfassung</span>
            <p className="report-summary">{report.summary}</p>
            {report.assessment && <p className="report-assessment">{report.assessment}</p>}
          </section>

          {report.top_actions.length > 0 && (
            <section className="report-actions">
              <h2>Die nächsten Schritte</h2>
              <div className="action-grid">
                {report.top_actions.map((action, index) => (
                  <div className="action-card" key={`${action.title}-${index}`}>
                    <span className="action-index">{String(index + 1).padStart(2, '0')}</span>
                    <div className="action-body">
                      <div className="action-head">
                        <h3>{action.title}</h3>
                        <span className="effort">{action.effort}</span>
                      </div>
                      <p>{action.why}</p>
                      {action.how && <p className="action-how"><strong>So:</strong> {action.how}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {(report.quick_wins.length > 0 || report.positives.length > 0) && (
            <section className="grid-2">
              {report.quick_wins.length > 0 && (
                <div className="card">
                  <h2><Icon name="zap" size={17} /> Schnelle Gewinne</h2>
                  <ul className="checklist">
                    {report.quick_wins.map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                </div>
              )}
              {report.positives.length > 0 && (
                <div className="card">
                  <h2><Icon name="check" size={17} /> Schon gut</h2>
                  <ul className="checklist good">
                    {report.positives.map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                </div>
              )}
            </section>
          )}

          {report.raw && (
            <div className="notice">
              <Icon name="alert" size={16} />
              <div>Das Modell hat kein gültiges JSON geliefert. Der Text steht oben unverändert; die Aktionsliste fehlt.</div>
            </div>
          )}

          <p className="report-foot">
            Modell: <code>{report.model}</code> · Die KI erklärt Befunde, sie erzeugt sie nicht.
            Ein Bericht ersetzt keinen vollständigen Pentest.
          </p>
          <div className="report-actions-print">
            <button className="btn ghost" onClick={generate} disabled={busy}>
              <Icon name="refresh" size={15} /> {busy ? 'Erstelle neu …' : 'Neu erstellen'}
            </button>
          </div>
        </article>
      )}

      <section className="card">
        <div className="card-head"><h2>Befunde im Detail</h2><span className="muted">{findings.length}</span></div>
        <FindingsList findings={findings} emptyText="Keine Befunde." />
      </section>

      {showPreview && preview && (
        <Modal title="Was an OpenRouter geht" subtitle={preview.hinweis} onClose={() => setShowPreview(false)} wide>
          <div className="preview-block">
            <h4>System-Anweisung</h4>
            <pre>{preview.system}</pre>
          </div>
          <div className="preview-block">
            <h4>Payload ({preview.model})</h4>
            <pre>{JSON.stringify(preview.payload, null, 2)}</pre>
          </div>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setShowPreview(false)}>Schließen</button>
            {!report && (
              <button className="btn primary" onClick={() => { setShowPreview(false); generate() }} disabled={busy || !settings?.has_key}>
                <Icon name="sparkles" size={15} /> Bericht erstellen
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}
