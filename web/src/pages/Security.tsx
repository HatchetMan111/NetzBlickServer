import { useEffect, useState } from 'react'
import { api } from '../api'
import type { AuditEntry } from '../types'
import { fmtDate } from '../format'
import { Icon } from '../components/Icons'

const DOES = [
  'TCP-Verbindungen auf ein festes, kleines Port-Set',
  'Banner lesen, TLS aushandeln, Zertifikat auswerten',
  'Eine HTTP-Seite pro Webdienst abrufen',
  'SPF- und DMARC-Einträge öffentlicher Domains prüfen',
  'Befunde mit Beobachtung und Empfehlung belegen',
]

const NEVER = [
  'Exploits, Payloads oder Fuzzing senden',
  'Passwörter raten oder Logins versuchen',
  'Schreibende Requests, Uploads oder Änderungen',
  'UDP-Scans, SYN-Floods oder Lasttests',
  'Dienste aufzählen, die nicht im Port-Set liegen',
  'Cloud-Metadaten oder Multicast-Adressen anfassen',
]

export function Security() {
  const [entries, setEntries] = useState<AuditEntry[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    api.audit()
      .then((data) => setEntries(data.entries))
      .catch(() => setError('Audit-Protokoll konnte nicht geladen werden.'))
  }, [])

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <span className="eyebrow">Sicherheit</span>
          <h1>Die Grenzen sind Teil des Produkts.</h1>
          <p className="lede">
            NetzBlick ist bewusst kein autonomer Angreifer. Es prüft, was sichtbar ist, und hält bei allem anderen an.
          </p>
        </div>
      </header>

      <section className="grid-3">
        <div className="card principle">
          <span className="kpi-icon"><Icon name="shield" size={18} /></span>
          <h2>Scope zuerst</h2>
          <p>Private Netze sind erlaubt, öffentliche Ziele erst nach DNS- oder Datei-Nachweis. Vor jedem Scan wird erneut geprüft.</p>
        </div>
        <div className="card principle">
          <span className="kpi-icon"><Icon name="eye" size={18} /></span>
          <h2>Nur lesend</h2>
          <p>Keine Exploits, keine Logins, keine Schreibzugriffe. Jede Verbindung hat Timeouts und ein festes Port-Set.</p>
        </div>
        <div className="card principle">
          <span className="kpi-icon"><Icon name="clock" size={18} /></span>
          <h2>Ein Scan zur Zeit</h2>
          <p>Höchstens ein Lauf, abbrechbar, mit sichtbarem Protokoll. Kein Hintergrund-Dauerbetrieb.</p>
        </div>
      </section>

      <section className="grid-2">
        <div className="card">
          <div className="card-head"><h2>Das tut NetzBlick</h2></div>
          <ul className="checklist good">
            {DOES.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
        <div className="card">
          <div className="card-head"><h2>Das tut es nie</h2></div>
          <ul className="checklist bad">
            {NEVER.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><h2>Datenfluss bei KI-Berichten</h2></div>
        <div className="dataflow">
          <div><strong>1 · Auswahl</strong><p>Nur Assetname, Ziel, Ports, Dienstnamen und normalisierte Befunde.</p></div>
          <div><strong>2 · Vorschau</strong><p>Die komplette Anfrage ist vor dem Senden einsehbar – inklusive System-Prompt.</p></div>
          <div><strong>3 · Übertragung</strong><p>An OpenRouter und den gewählten Modellanbieter. Keine Rohantworten, keine Cookies, keine Zugangsdaten.</p></div>
          <div><strong>4 · Speicherung</strong><p>Der Key liegt verschlüsselt; der Bericht bleibt lokal in der Datenbank.</p></div>
        </div>
        <p className="muted">
          Wer keine Daten an Dritte geben will, lässt KI-Berichte aus. Die Befunde, die Karte und der Markdown-Export
          funktionieren vollständig ohne Key.
        </p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Audit-Protokoll</h2>
          <span className="muted">{entries.length} Einträge</span>
        </div>
        {error ? <div className="inline-empty">{error}</div> : entries.length === 0 ? (
          <div className="inline-empty">Noch keine Einträge.</div>
        ) : (
          <div className="audit-wrap">
            <table className="table compact">
              <thead><tr><th>Zeit</th><th>Aktion</th><th>Detail</th><th>Von</th></tr></thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td className="nowrap muted">{fmtDate(entry.ts)}</td>
                    <td><code>{entry.action}</code></td>
                    <td className="truncate">{entry.detail}</td>
                    <td className="muted">{entry.ip}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="footnote">
        Auch ein sauberer Scan ist kein Freibrief: Prüfe vor jedem Lauf, ob Ziel, Zeitfenster und Freigabe stimmen.
        Bei Kundenprojekten gehört die schriftliche Freigabe in die Projektakte.
      </p>
    </div>
  )
}
