import type { Severity } from './types'

export const SEVERITY_LABEL: Record<Severity, string> = {
  high: 'Hoch',
  medium: 'Mittel',
  low: 'Niedrig',
  info: 'Info',
}

export const SEVERITY_ORDER: Severity[] = ['high', 'medium', 'low', 'info']

export function riskMeta(risk: number): { label: string; tone: 'ok' | 'low' | 'medium' | 'high' } {
  if (risk >= 60) return { label: 'hoch', tone: 'high' }
  if (risk >= 30) return { label: 'erhöht', tone: 'medium' }
  if (risk >= 10) return { label: 'moderat', tone: 'low' }
  return { label: 'niedrig', tone: 'ok' }
}

export function scopeLabel(scope: string): string {
  if (scope === 'localhost') return 'Lokal'
  if (scope === 'public') return 'Öffentlich'
  return 'Privatnetz'
}

export function statusLabel(status: string): string {
  if (status === 'running') return 'Läuft'
  if (status === 'done') return 'Fertig'
  if (status === 'failed') return 'Fehler'
  if (status === 'cancelled') return 'Abgebrochen'
  return status
}

export function fmtDate(value?: string | null): string {
  if (!value) return '–'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '–'
  return date.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function timeAgo(value?: string | null): string {
  if (!value) return 'noch nie'
  const date = new Date(value)
  const diff = Date.now() - date.getTime()
  if (Number.isNaN(diff)) return '–'
  const minutes = Math.round(diff / 60000)
  if (minutes < 1) return 'gerade eben'
  if (minutes < 60) return `vor ${minutes} Min.`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `vor ${hours} Std.`
  const days = Math.round(hours / 24)
  if (days < 14) return `vor ${days} ${days === 1 ? 'Tag' : 'Tagen'}`
  return fmtDate(value)
}

export function countSum(counts: { high?: number; medium?: number; low?: number; info?: number }): number {
  return (counts.high || 0) + (counts.medium || 0) + (counts.low || 0) + (counts.info || 0)
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}
