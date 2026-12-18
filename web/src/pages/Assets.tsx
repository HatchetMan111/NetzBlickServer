import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../api'
import type { Asset } from '../types'
import { riskMeta, scopeLabel, timeAgo } from '../format'
import { Icon } from '../components/Icons'
import { Modal } from '../components/Modal'
import { ErrorBox, Spinner, EmptyState } from '../components/States'
import { go } from '../useRoute'

export function Assets() {
  const [assets, setAssets] = useState<Asset[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState({ name: '', target: '', notes: '', confirm: false })
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<Asset | null>(null)
  const [verifyMsg, setVerifyMsg] = useState('')

  const load = async () => {
    setError('')
    try {
      const data = await api.assets()
      setAssets(data.assets)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Assets konnten nicht geladen werden.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const closeModal = () => {
    setShowAdd(false)
    setCreated(null)
    setVerifyMsg('')
    setFormError('')
    setForm({ name: '', target: '', notes: '', confirm: false })
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setFormError('')
    try {
      const asset = await api.createAsset({
        name: form.name.trim(),
        target: form.target.trim(),
        notes: form.notes.trim(),
        confirm_ownership: form.confirm,
      })
      if (asset.verification) {
        setCreated(asset)
        setVerifyMsg('')
      } else {
        closeModal()
        await load()
      }
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Asset konnte nicht angelegt werden.')
    } finally {
      setBusy(false)
    }
  }

  const verify = async () => {
    if (!created) return
    setBusy(true)
    try {
      const result = await api.verifyAsset(created.id)
      setVerifyMsg(result.message)
      if (result.verified) {
        setCreated({ ...created, verified: true })
        await load()
      }
    } catch (err) {
      setVerifyMsg(err instanceof ApiError ? err.message : 'Prüfung fehlgeschlagen.')
    } finally {
      setBusy(false)
    }
  }

  const scan = async (asset: Asset) => {
    setError('')
    try {
      const { scan: started } = await api.startScan(asset.id, 'standard')
      go(`scans/${started.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Scan konnte nicht gestartet werden.')
    }
  }

  const remove = async (asset: Asset) => {
    if (!window.confirm(`„${asset.name}“ und alle zugehörigen Scans löschen?`)) return
    try {
      await api.deleteAsset(asset.id)
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Asset konnte nicht gelöscht werden.')
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Assets</span>
          <h1>Was du prüfen lässt.</h1>
          <p className="lede">Jedes Ziel wird vor dem Scan erneut gegen den Scope geprüft. Demo-Assets bleiben simuliert.</p>
        </div>
        <div className="head-actions">
          <button className="btn primary" onClick={() => setShowAdd(true)}>
            <Icon name="plus" size={16} /> Asset hinzufügen
          </button>
        </div>
      </header>

      <div className="notice">
        <Icon name="shield" size={17} />
        <div>
          <strong>Scope-Regel:</strong> Private Adressen sind sofort nutzbar. Öffentliche Ziele brauchen einen
          DNS-TXT- oder Datei-Nachweis. NetzBlick blockiert Cloud-Metadaten und Multicast-Adressen.
        </div>
      </div>

      {error && <ErrorBox message={error} onRetry={load} />}
      {loading ? <Spinner label="Assets werden geladen …" /> : assets.length === 0 ? (
        <EmptyState
          icon="server"
          title="Noch kein Asset"
          text="Lege deinen Router, NAS oder eine eigene Domain an – oder starte den Selbsttest gegen diesen Container."
          action={<button className="btn primary" onClick={() => setShowAdd(true)}><Icon name="plus" size={15} /> Erstes Asset anlegen</button>}
        />
      ) : (
        <div className="card table-card">
          <table className="table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Umgebung</th>
                <th>Risiko</th>
                <th>Befunde</th>
                <th>Letzter Scan</th>
                <th><span className="sr-only">Aktionen</span></th>
              </tr>
            </thead>
            <tbody>
              {assets.map((asset) => {
                const risk = riskMeta(asset.risk)
                const counts = asset.counts
                return (
                  <tr key={asset.id} className="clickable" onClick={() => go(`assets/${asset.id}`)}>
                    <td>
                      <div className="cell-title">
                        <span className="cell-icon"><Icon name={asset.kind === 'hostname' ? 'globe' : 'server'} size={16} /></span>
                        <span>
                          <strong>{asset.name}</strong>
                          <code>{asset.target}</code>
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="chip">{scopeLabel(asset.scope)}</span>
                      {asset.is_demo && <span className="chip demo">Demo</span>}
                      {!asset.verified && <span className="chip warn">Unverifiziert</span>}
                    </td>
                    <td>
                      <span className={`risk-inline tone-${risk.tone}`}>
                        <i /> {asset.risk}
                      </span>
                    </td>
                    <td>
                      <span className="count-row">
                        {counts.high ? <b className="c-high" title="Hoch">{counts.high}</b> : null}
                        {counts.medium ? <b className="c-medium" title="Mittel">{counts.medium}</b> : null}
                        {counts.low ? <b className="c-low" title="Niedrig">{counts.low}</b> : null}
                        {counts.info ? <b className="c-info" title="Info">{counts.info}</b> : null}
                        {!counts.high && !counts.medium && !counts.low && !counts.info && <span className="muted">–</span>}
                      </span>
                    </td>
                    <td className="nowrap">{timeAgo(asset.last_scan?.finished_at)}</td>
                    <td className="actions-cell">
                      <button
                        className="icon-btn"
                        title={asset.is_demo ? 'Demo-Assets sind simuliert' : 'Scan starten'}
                        disabled={asset.is_demo}
                        onClick={(event) => { event.stopPropagation(); scan(asset) }}
                      >
                        <Icon name="play" size={15} />
                      </button>
                      <button
                        className="icon-btn danger"
                        title="Löschen"
                        onClick={(event) => { event.stopPropagation(); remove(asset) }}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {showAdd && (
        <Modal
          title={created ? 'Eigentum nachweisen' : 'Asset hinzufügen'}
          subtitle={created ? `Für ${created.target} fehlt noch der Nachweis.` : 'Nur eigene Systeme oder Ziele mit schriftlicher Freigabe.'}
          onClose={closeModal}
          wide
        >
          {created ? (
            <div className="verify-flow">
              <p>
                Lege <strong>eine</strong> der beiden Varianten an und prüfe danach. Ohne Nachweis bleibt das Ziel gesperrt.
              </p>
              <div className="code-box">
                <span className="code-label">Token</span>
                <code>{created.verification?.token}</code>
              </div>
              <div className="verify-options">
                <div>
                  <h4>Variante A: DNS-TXT</h4>
                  <p>Eintrag <code>{created.verification?.dns_name}</code> mit dem Token als Wert.</p>
                </div>
                <div>
                  <h4>Variante B: Datei</h4>
                  <p>Datei unter <code>{created.verification?.http_url}</code> mit dem Token als Inhalt.</p>
                </div>
              </div>
              {verifyMsg && <div className="form-info">{verifyMsg}</div>}
              <div className="modal-actions">
                <button className="btn ghost" onClick={closeModal}>Später</button>
                <button className="btn primary" onClick={verify} disabled={busy}>
                  <Icon name="refresh" size={15} /> {busy ? 'Prüfe …' : 'Nachweis prüfen'}
                </button>
                {created.verified && <button className="btn" onClick={() => { closeModal(); load() }}>Fertig</button>}
              </div>
            </div>
          ) : (
            <form onSubmit={submit} className="form">
              <div className="form-row">
                <label>
                  <span>Name</span>
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="NAS, Router, Team-Wiki"
                    required
                    autoFocus
                  />
                </label>
                <label>
                  <span>Ziel (IP oder Hostname)</span>
                  <input
                    value={form.target}
                    onChange={(e) => setForm({ ...form, target: e.target.value })}
                    placeholder="192.168.178.20 oder wiki.example.org"
                    required
                  />
                </label>
              </div>
              <label>
                <span>Notiz <small>optional</small></span>
                <input
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Wofür wird das Gerät genutzt?"
                />
              </label>
              <label className="checkline">
                <input
                  type="checkbox"
                  checked={form.confirm}
                  onChange={(e) => setForm({ ...form, confirm: e.target.checked })}
                />
                <span>
                  Das Ziel gehört mir oder ich habe eine schriftliche Freigabe des Eigentümers.
                  Mir ist bewusst, dass auch lesende Scans Dienste belasten können.
                </span>
              </label>
              <div className="hint">
                <Icon name="lock" size={14} />
                Private Bereiche (10/8, 172.16/12, 192.168/16, localhost) sind direkt nutzbar.
                Öffentliche Adressen benötigen einen Nachweis.
              </div>
              {formError && <div className="form-error"><Icon name="alert" size={15} /> {formError}</div>}
              <div className="modal-actions">
                <button type="button" className="btn ghost" onClick={closeModal}>Abbrechen</button>
                <button type="submit" className="btn primary" disabled={busy}>
                  {busy ? 'Lege an …' : 'Asset anlegen'}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}
    </div>
  )
}
