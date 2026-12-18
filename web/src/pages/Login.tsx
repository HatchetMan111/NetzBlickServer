import { useState, type FormEvent } from 'react'
import { api, ApiError } from '../api'
import { Icon } from '../components/Icons'

export function Login({ onSuccess }: { onSuccess: (username: string) => void }) {
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.login(username.trim(), password)
      onSuccess(username.trim())
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Anmeldung fehlgeschlagen.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-page">
      <div className="login-glow" aria-hidden="true" />
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark big">
            <svg viewBox="0 0 32 32" width="38" height="38" aria-hidden="true">
              <circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".35" />
              <circle cx="16" cy="16" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".7" />
              <circle cx="16" cy="16" r="2.2" fill="currentColor" />
              <path d="M16 16 25 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <circle cx="25" cy="9" r="2" fill="#f5b544" />
            </svg>
          </span>
          <div>
            <h1>NetzBlick</h1>
            <p>Sichere Infrastruktur-Analyse</p>
          </div>
        </div>

        <form onSubmit={submit} className="login-form">
          <label>
            <span>Benutzer</span>
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
          </label>
          <label>
            <span>Passwort</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus
              required
            />
          </label>
          {error && <div className="form-error"><Icon name="alert" size={15} /> {error}</div>}
          <button className="btn primary wide" type="submit" disabled={busy}>
            {busy ? 'Anmelden …' : 'Anmelden'}
          </button>
        </form>

        <div className="login-foot">
          <span><Icon name="lock" size={13} /> Nur lesende Prüfungen</span>
          <span>Passwort vergessen? <code>initial-admin-password.txt</code> im Datenverzeichnis.</span>
        </div>
      </div>
    </div>
  )
}
