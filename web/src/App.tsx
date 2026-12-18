import { useEffect, useState, type ReactElement } from 'react'
import { api } from './api'
import { Layout } from './components/Layout'
import { Spinner } from './components/States'
import { useRoute } from './useRoute'
import { Login } from './pages/Login'
import { Overview } from './pages/Overview'
import { Assets } from './pages/Assets'
import { AssetDetail } from './pages/AssetDetail'
import { Scans } from './pages/Scans'
import { ScanView } from './pages/ScanView'
import { FindingsPage } from './pages/Findings'
import { GraphPage } from './pages/GraphPage'
import { Report } from './pages/Report'
import { Security } from './pages/Security'
import { Settings } from './pages/Settings'

export default function App() {
  const { path } = useRoute()
  const [user, setUser] = useState<string | null>(null)
  const [checking, setChecking] = useState(true)
  const [meta, setMeta] = useState({ demoCount: 0, version: '1.0.0' })

  useEffect(() => {
    api.me()
      .then((me) => setUser(me.username))
      .catch(() => setUser(null))
      .finally(() => setChecking(false))
  }, [])

  useEffect(() => {
    const onUnauthorized = () => setUser(null)
    window.addEventListener('nb-unauthorized', onUnauthorized)
    return () => window.removeEventListener('nb-unauthorized', onUnauthorized)
  }, [])

  useEffect(() => {
    if (!user) return
    api.settings()
      .then((settings) => setMeta({ demoCount: settings.demo_count, version: settings.version }))
      .catch(() => { /* Metadaten sind nicht kritisch */ })
  }, [user, path.join('/')])

  if (checking) {
    return <div className="boot"><Spinner label="NetzBlick wird geladen …" /></div>
  }

  if (!user) {
    return <Login onSuccess={(name) => { setUser(name); window.location.hash = '#/' }} />
  }

  const logout = async () => {
    try { await api.logout() } catch { /* Sitzung war schon weg */ }
    setUser(null)
  }

  const [head, second] = path
  let page: ReactElement

  if (!head) page = <Overview />
  else if (head === 'assets' && second) page = <AssetDetail id={second} />
  else if (head === 'assets') page = <Assets />
  else if (head === 'scans' && second) page = <ScanView id={second} />
  else if (head === 'scans') page = <Scans />
  else if (head === 'findings') page = <FindingsPage />
  else if (head === 'graph') page = <GraphPage />
  else if (head === 'report' && second) page = <Report id={second} />
  else if (head === 'report') page = <Report />
  else if (head === 'security') page = <Security />
  else if (head === 'settings') page = <Settings />
  else page = <NotFound />

  return (
    <Layout path={path} user={user} version={meta.version} demoCount={meta.demoCount} onLogout={logout}>
      {page}
    </Layout>
  )
}

function NotFound() {
  return (
    <div className="page">
      <div className="empty">
        <h3>Seite nicht gefunden</h3>
        <p>Diese Ansicht gibt es nicht (mehr).</p>
        <a className="btn" href="#/">Zur Übersicht</a>
      </div>
    </div>
  )
}
