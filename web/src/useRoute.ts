import { useEffect, useState } from 'react'

export function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash || '#/')
  useEffect(() => {
    const onChange = () => {
      setHash(window.location.hash || '#/')
      window.scrollTo({ top: 0 })
    }
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  const clean = hash.replace(/^#/, '')
  return { path: clean.split('/').filter(Boolean), clean }
}

export function go(target: string) {
  window.location.hash = target.startsWith('#') ? target : `#/${target.replace(/^\//, '')}`
}
