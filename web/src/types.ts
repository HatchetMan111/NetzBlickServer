export type Severity = 'high' | 'medium' | 'low' | 'info'
export type ScanStatus = 'running' | 'done' | 'failed' | 'cancelled'

export interface Counts {
  high: number
  medium: number
  low: number
  info: number
  ports: number
}

export interface LastScan {
  id: string
  status: ScanStatus
  finished_at: string | null
  risk: number
}

export interface Verification {
  token: string
  dns_name: string
  http_url: string
  note: string
}

export interface Asset {
  id: string
  name: string
  target: string
  kind: 'ip' | 'hostname'
  scope: 'localhost' | 'private' | 'public'
  verified: boolean
  verify_token?: string
  notes: string
  is_demo: boolean
  created_at: string
  risk: number
  counts: Partial<Counts>
  last_scan: LastScan | null
  verification?: Verification | null
}

export interface LogEntry {
  t: string
  m: string
}

export interface AIAction {
  title: string
  why: string
  how: string
  effort: string
}

export interface AIReport {
  summary: string
  assessment: string
  top_actions: AIAction[]
  quick_wins: string[]
  positives: string[]
  parsed: boolean
  model: string
  raw?: boolean
}

export interface Scan {
  id: string
  asset_id: string
  profile: string
  mode: 'live' | 'demo'
  status: ScanStatus
  progress: number
  stage: string
  started_at: string
  finished_at: string | null
  error: string
  risk: number
  counts: Partial<Counts>
  log: LogEntry[]
  ai?: AIReport | null
  asset_name?: string
  asset_target?: string
}

export interface Cert {
  subject?: string
  issuer?: string
  not_after?: string
  san?: string[]
  self_signed?: boolean
}

export interface Service {
  id: string
  scan_id: string
  asset_id: string
  port: number
  proto: string
  state: string
  service: string
  banner: string
  title: string
  tls: boolean
  cert: Cert
}

export interface Finding {
  id: string
  scan_id: string
  asset_id: string
  severity: Severity
  category: string
  title: string
  evidence: string
  remediation: string
  created_at: string
  asset_name?: string
  asset_target?: string
}

export interface Overview {
  assets: Asset[]
  totals: Counts & { open: number }
  max_risk: number
  last_scan_at: string | null
  demo_count: number
  active_scan: { id: string; asset_id: string } | null
  version: string
}

export interface GraphNode {
  id: string
  kind: 'asset' | 'service' | 'finding'
  label: string
  sub?: string
  risk?: number
  scope?: string
  demo?: boolean
  port?: number
  tls?: boolean
  severity?: Severity
}

export interface GraphData {
  nodes: GraphNode[]
  edges: { source: string; target: string }[]
}

export interface SettingsData {
  has_key: boolean
  key_hint: string
  key_source: 'ui' | 'env' | 'none'
  model: string
  ai_enabled: boolean
  demo_count: number
  version: string
}

export interface AuditEntry {
  id: number
  ts: string
  action: string
  detail: string
  ip: string
}

export interface ScanDetail {
  scan: Scan
  asset: Asset
  services: Service[]
  findings: Finding[]
}

export interface AIPreview {
  model: string
  system: string
  payload: Record<string, unknown>
  hinweis: string
}

export interface AssetDetail {
  asset: Asset
  scans: Scan[]
}
