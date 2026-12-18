import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../api'
import type { SettingsData } from '../types'
import { ErrorBox, Spinner } from '../components/States'
import { Icon } from '../components/Icons'

const SUGGESTIONS = [
  'openrouter/auto',
  'anthropic/claude-3.5-haiku',
  'openai/gpt-4o-mini',
  'google/gemini-2.0-flash-001',
  'meta-llama/llama-3.3-70b-instruct',
]

export function Settings() {
  const [settings, setSettings] = useState<SettingsData | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [model, setModel] = useState('openrouter/auto')
  const [aiEnabled, setAiEnabled] = useState(true)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [testResult, setTestResult] = useState('')
  const [currentPw, setCurrentPw] = useState('')
  const [newPw, setNewPw] = useState('')

  const apply = (data: SettingsData) => {
    setSettings(data)
    setModel(data.model)
    setAiEnabled(data.ai_enabled)
  }

  useEffect(() => {
    api.settings()
      .then(apply)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Einstellungen konnten nicht geladen werden.'))
  }, [])

  if (!settings) return <div className="page"><Spinner label="Einstellungen werden geladen …" /></div>

  const saveKey = async () => {
    setBusy(true)
    setMessage('')
    setError('')
    try {
      const body: { api_key?: string; model?: string } = { model }
      if (keyInput.trim()) body.api_key = keyInput.trim()
      const data = await api.saveSettings(body)
      apply(data)
      setKeyInput('')
      setMessage('Einstellungen gespeichert.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Speichern fehlgeschlagen.')
    } finally {
      setBusy(false)
    }
  }

  const removeKey = async () => {
    if (!window.confirm('OpenRouter-Key aus NetzBlick entfernen? Ein Key aus der Umgebungsvariable bleibt aktiv.')) return
    setBusy(true)
    try {
      apply(await api.saveSettings({ api_key: '' }))
      setMessage('Key entfernt.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Key konnte nicht entfernt werden.')
    } finally {
      setBusy(false)
    }
  }

  const test = async () => {
    setBusy(true)
    setTestResult('')
    setError('')
    try {
      const result = await api.testAI(keyInput.trim() || undefined)
      setTestResult(`Verbindung ok · ${result.models} Modelle sichtbar · Standard: ${result.model}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Test fehlgeschlagen.')
    } finally {
      setBusy(false)
    }
  }

  const toggleAi = async (next: boolean) => {
    setAiEnabled(next)
    try {
      apply(await api.saveSettings({ ai_enabled: next }))
    } catch (err) {
      setAiEnabled(!next)
      setError(err instanceof ApiError ? err.message : 'Umschalten fehlgeschlagen.')
    }
  }

  const removeDemo = async () => {
    if (!window.confirm('Alle Demo-Daten löschen? Echte Assets bleiben erhalten.')) return
    setBusy(true)
    try {
      const result = await api.deleteDemo()
      apply(await api.settings())
      setMessage(`${result.removed} Demo-Assets entfernt.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Demo konnte nicht entfernt werden.')
    } finally {
      setBusy(false)
    }
  }

  const changePassword = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    setError('')
    try {
      await api.changePassword(currentPw, newPw)
      setMessage('Passwort geändert. Bitte neu anmelden …')
      window.setTimeout(() => window.location.reload(), 900)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Passwort konnte nicht geändert werden.')
    } finally {
      setBusy(false)
    }
  }

  const source = settings.key_source === 'ui' ? 'in NetzBlick gespeichert'
    : settings.key_source === 'env' ? 'aus OPENROUTER_API_KEY'
      : 'nicht hinterlegt'

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Einstellungen</span>
          <h1>Deine Regeln, dein Schlüssel.</h1>
          <p className="lede">Der Key wird verschlüsselt gespeichert und nie an die Oberfläche zurückgegeben.</p>
        </div>
      </header>

      {error && <ErrorBox message={error} />}
      {message && <div className="notice ok-notice"><Icon name="check" size={16} /><div>{message}</div></div>}

      <section className="card">
        <div className="card-head">
          <h2><Icon name="sparkles" size={18} /> OpenRouter</h2>
          <span className={`chip ${settings.has_key ? 'ok' : 'warn'}`}>{source}</span>
        </div>
        <p className="muted">
          Ohne Key bleiben alle Befunde, die Karte und der Export nutzbar – nur der KI-Bericht entfällt.
        </p>
        <div className="form-row">
          <label>
            <span>API-Key {settings.key_hint && <small>gespeichert: {settings.key_hint}</small>}</span>
            <input
              type="password"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder={settings.has_key ? 'Leer lassen, um den gespeicherten Key zu behalten' : 'sk-or-…'}
              autoComplete="off"
            />
          </label>
          <label>
            <span>Modell</span>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              list="model-suggestions"
              placeholder="openrouter/auto"
            />
            <datalist id="model-suggestions">
              {SUGGESTIONS.map((item) => <option key={item} value={item} />)}
            </datalist>
          </label>
        </div>
        <div className="settings-actions">
          <button className="btn primary" onClick={saveKey} disabled={busy}>
            <Icon name="check" size={15} /> Speichern
          </button>
          <button className="btn ghost" onClick={test} disabled={busy}>
            <Icon name="refresh" size={15} /> Verbindung testen
          </button>
          {settings.key_source === 'ui' && (
            <button className="btn danger ghost" onClick={removeKey} disabled={busy}>Key entfernen</button>
          )}
        </div>
        {testResult && <div className="form-info">{testResult}</div>}

        <div className="switchline">
          <div>
            <strong>KI-Berichte erlauben</strong>
            <p className="muted">Wenn aus, wird nichts an OpenRouter gesendet.</p>
          </div>
          <button
            className={`switch ${aiEnabled ? 'on' : ''}`}
            onClick={() => toggleAi(!aiEnabled)}
            role="switch"
            aria-checked={aiEnabled}
            aria-label="KI-Berichte erlauben"
          >
            <span />
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Demo-Daten</h2>
          <span className="muted">{settings.demo_count} Assets</span>
        </div>
        <p className="muted">
          Demo-Assets sind fest hinterlegt und werden nie gescannt. Sie eignen sich zum Zeigen der Oberfläche.
        </p>
        {settings.demo_count > 0
          ? <button className="btn ghost" onClick={removeDemo} disabled={busy}><Icon name="trash" size={15} /> Demo-Daten löschen</button>
          : <button className="btn ghost" onClick={async () => { await api.seedDemo(); apply(await api.settings()) }} disabled={busy}>Demo erneut laden</button>}
      </section>

      <section className="card">
        <div className="card-head"><h2><Icon name="lock" size={18} /> Passwort</h2></div>
        <form onSubmit={changePassword} className="form-row">
          <label>
            <span>Aktuelles Passwort</span>
            <input type="password" value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} autoComplete="current-password" required />
          </label>
          <label>
            <span>Neues Passwort <small>mind. 10 Zeichen</small></span>
            <input type="password" value={newPw} onChange={(e) => setNewPw(e.target.value)} autoComplete="new-password" required />
          </label>
          <div className="settings-actions full">
            <button className="btn" type="submit" disabled={busy}>Passwort ändern</button>
          </div>
        </form>
        <p className="muted">Nach der Änderung werden alle Sitzungen beendet.</p>
      </section>

      <section className="card about">
        <div className="card-head"><h2>Über NetzBlick</h2><span className="chip">v{settings.version}</span></div>
        <p>
          Selbst gehostete, rein lesende Infrastruktur-Analyse mit OpenRouter-Erklärung. Kein Pentest,
          keine Ausnutzung, keine Cloud außer dem ausdrücklich aktivierten KI-Bericht.
        </p>
        <p className="muted">
          Projekt: <code>HatchetMan111/NetzBlickServer</code> · Daten: <code>/var/lib/netzblick</code> ·
          Konfiguration: <code>/etc/netzblick/netzblick.env</code>
        </p>
      </section>
    </div>
  )
}
