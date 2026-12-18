import type { ReactNode } from 'react'
import { Icon, type IconName } from './Icons'

const NAV: { path: string; label: string; icon: IconName }[] = [
  { path: '', label: 'Übersicht', icon: 'overview' },
  { path: 'assets', label: 'Assets', icon: 'server' },
  { path: 'scans', label: 'Scans', icon: 'radar' },
  { path: 'findings', label: 'Befunde', icon: 'alert' },
  { path: 'graph', label: 'Angriffsfläche', icon: 'graph' },
  { path: 'report', label: 'KI-Bericht', icon: 'sparkles' },
  { path: 'security', label: 'Sicherheit', icon: 'shield' },
  { path: 'settings', label: 'Einstellungen', icon: 'settings' },
]

interface Props {
  path: string[]
  user: string
  version: string
  demoCount: number
  onLogout: () => void
  children: ReactNode
}

export function Layout({ path, user, version, demoCount, onLogout, children }: Props) {
  const current = path[0] || ''
  return (
    <div className="shell">
      <aside className="sidebar">
        <a className="brand" href="#/">
          <span className="brand-mark">
            <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
              <circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".35" />
              <circle cx="16" cy="16" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".7" />
              <circle cx="16" cy="16" r="2.2" fill="currentColor" />
              <path d="M16 16 25 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <circle cx="25" cy="9" r="2" fill="#f5b544" />
            </svg>
          </span>
          <span>
            <strong>NetzBlick</strong>
            <small>Infrastruktur-Analyse</small>
          </span>
        </a>

        <nav className="nav" aria-label="Hauptnavigation">
          {NAV.map((item) => (
            <a
              key={item.path || 'overview'}
              href={`#/${item.path}`}
              className={`nav-item ${current === item.path ? 'active' : ''}`}
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
            </a>
          ))}
        </nav>

        {demoCount > 0 && (
          <a className="demo-chip" href="#/settings">
            <span className="dot" />
            Demo-Daten aktiv
          </a>
        )}

        <div className="sidebar-foot">
          <div className="readonly-badge">
            <Icon name="lock" size={14} />
            Rein lesend
          </div>
          <div className="userbox">
            <span className="avatar">{user.slice(0, 1).toUpperCase()}</span>
            <span className="username">{user}</span>
            <button className="icon-btn" onClick={onLogout} title="Abmelden" aria-label="Abmelden">
              <Icon name="logout" size={16} />
            </button>
          </div>
          <span className="version">v{version} · kein Pentest-Ersatz</span>
        </div>
      </aside>

      <main className="content">{children}</main>
    </div>
  )
}
