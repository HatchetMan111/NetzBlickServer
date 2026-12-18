import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import type { GraphData } from '../types'
import { SurfaceGraph } from '../components/SurfaceGraph'
import { EmptyState, ErrorBox, Spinner } from '../components/States'
import { Icon } from '../components/Icons'
import { go } from '../useRoute'

export function GraphPage() {
  const [data, setData] = useState<GraphData | null>(null)
  const [error, setError] = useState('')

  const load = async () => {
    try {
      setData(await api.graph())
      setError('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Karte konnte nicht geladen werden.')
    }
  }

  useEffect(() => { load() }, [])

  if (error) return <div className="page"><ErrorBox message={error} onRetry={load} /></div>
  if (!data) return <div className="page"><Spinner label="Karte wird aufgebaut …" /></div>

  const assets = data.nodes.filter((node) => node.kind === 'asset').length
  const services = data.nodes.filter((node) => node.kind === 'service').length
  const findings = data.nodes.filter((node) => node.kind === 'finding').length

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Angriffsfläche</span>
          <h1>Was von außen sichtbar ist.</h1>
          <p className="lede">
            Jeder Punkt ist ein Asset, ein erreichbarer Dienst oder ein Befund. Je größer der Ring, desto höher das Risiko.
          </p>
        </div>
        <div className="head-actions">
          <button className="btn ghost" onClick={load}><Icon name="refresh" size={15} /> Neu aufbauen</button>
        </div>
      </header>

      {data.nodes.length === 0 ? (
        <EmptyState
          icon="graph"
          title="Noch keine Karte"
          text="Sobald ein Scan abgeschlossen ist, erscheint hier die Angriffsfläche."
          action={<a className="btn primary" href="#/assets">Assets anlegen</a>}
        />
      ) : (
        <>
          <div className="graph-stats">
            <div><strong>{assets}</strong><span>Assets</span></div>
            <div><strong>{services}</strong><span>Dienste</span></div>
            <div><strong>{findings}</strong><span>Befunde (max. 5 je Asset)</span></div>
          </div>
          <div className="card graph-card">
            <SurfaceGraph data={data} onAssetClick={(id) => go(`assets/${id}`)} />
          </div>
          <div className="graph-notes">
            <div>
              <h3>So liest du die Karte</h3>
              <p>Klicke ein Asset an, um Details zu öffnen. Große Ringe mit warmer Farbe bedeuten höheres Risiko.</p>
            </div>
            <div>
              <h3>Was fehlt</h3>
              <p>Die Karte zeigt nur, was die lesenden Checks gesehen haben. Nicht sichtbare Dienste und Logikfehler bleiben außen vor.</p>
            </div>
            <div>
              <h3>Kein Angriff</h3>
              <p>Es wurden keine Exploits ausgeführt. Ein Befund ist ein Hinweis, kein Nachweis einer ausnutzbaren Lücke.</p>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
