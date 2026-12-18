import type {
  AIPreview, AIReport, Asset, AssetDetail, AuditEntry, Finding, GraphData,
  Overview, Scan, ScanDetail, SettingsData,
} from './types'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) }
  if (init.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json'
  const response = await fetch(path, { credentials: 'same-origin', ...init, headers })
  if (!response.ok) {
    let detail = response.statusText
    try {
      const body = await response.json()
      detail = body.detail || detail
    } catch { /* keine JSON-Antwort */ }
    throw new ApiError(response.status, detail)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export const api = {
  login: (username: string, password: string) =>
    req<{ ok: boolean }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => req<{ username: string; version: string }>('/api/auth/me'),
  changePassword: (current: string, next: string) =>
    req<{ ok: boolean }>('/api/auth/password', { method: 'POST', body: JSON.stringify({ current, new: next }) }),

  overview: () => req<Overview>('/api/overview'),
  assets: () => req<{ assets: Asset[] }>('/api/assets'),
  asset: (id: string) => req<AssetDetail>(`/api/assets/${id}`),
  createAsset: (body: { name: string; target: string; notes: string; confirm_ownership: boolean }) =>
    req<Asset>('/api/assets', { method: 'POST', body: JSON.stringify(body) }),
  selfAsset: () => req<Asset>('/api/assets/self', { method: 'POST' }),
  verifyAsset: (id: string) => req<{ verified: boolean; message: string }>(`/api/assets/${id}/verify`, { method: 'POST' }),
  deleteAsset: (id: string) => req<{ ok: boolean }>(`/api/assets/${id}`, { method: 'DELETE' }),

  startScan: (asset_id: string, profile: string) =>
    req<{ scan: Scan }>('/api/scans', { method: 'POST', body: JSON.stringify({ asset_id, profile }) }),
  scans: (assetId?: string) =>
    req<{ scans: Scan[] }>(`/api/scans${assetId ? `?asset_id=${encodeURIComponent(assetId)}` : ''}`),
  scan: (id: string) => req<ScanDetail>(`/api/scans/${id}`),
  cancelScan: (id: string) => req<{ ok: boolean }>(`/api/scans/${id}/cancel`, { method: 'POST' }),

  findings: (params: { severity?: string; asset_id?: string } = {}) => {
    const query = new URLSearchParams()
    if (params.severity) query.set('severity', params.severity)
    if (params.asset_id) query.set('asset_id', params.asset_id)
    return req<{ findings: Finding[] }>(`/api/findings${query.toString() ? `?${query}` : ''}`)
  },
  graph: () => req<GraphData>('/api/graph'),

  aiPreview: (scanId: string) => req<AIPreview>(`/api/scans/${scanId}/ai/preview`),
  aiGenerate: (scanId: string) =>
    req<{ report: AIReport }>(`/api/scans/${scanId}/ai`, { method: 'POST' }),

  settings: () => req<SettingsData>('/api/settings'),
  saveSettings: (body: { api_key?: string; model?: string; ai_enabled?: boolean }) =>
    req<SettingsData>('/api/settings', { method: 'PUT', body: JSON.stringify(body) }),
  testAI: (api_key?: string) =>
    req<{ ok: boolean; models: number; model: string }>('/api/settings/test-ai', {
      method: 'POST', body: JSON.stringify({ api_key: api_key || null }),
    }),
  audit: () => req<{ entries: AuditEntry[] }>('/api/audit?limit=150'),

  seedDemo: () => req<{ created: boolean; message?: string }>('/api/demo/seed', { method: 'POST' }),
  deleteDemo: () => req<{ removed: number }>('/api/demo', { method: 'DELETE' }),

  exportUrl: (scanId: string) => `/api/export/${scanId}.md`,
}
