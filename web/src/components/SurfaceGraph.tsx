import { useEffect, useMemo, useState } from 'react'
import type { GraphData, GraphNode } from '../types'
import { riskMeta } from '../format'

const W = 1000
const H = 640

interface Point { x: number; y: number; vx: number; vy: number }

function useLayout(data: GraphData) {
  return useMemo(() => {
    const points = new Map<string, Point>()
    const index = new Map<string, GraphNode>()
    data.nodes.forEach((node, i) => {
      index.set(node.id, node)
      const angle = i * 2.399963
      const radius = node.kind === 'asset' ? 90 : node.kind === 'service' ? 210 : 320
      points.set(node.id, {
        x: W / 2 + Math.cos(angle) * radius,
        y: H / 2 + Math.sin(angle) * radius,
        vx: 0, vy: 0,
      })
    })
    // Dienste und Befunde starten nahe ihrem Asset.
    for (const edge of data.edges) {
      const source = points.get(edge.source)
      const target = points.get(edge.target)
      if (source && target) {
        target.x = (target.x + source.x) / 2
        target.y = (target.y + source.y) / 2
      }
    }
    const nodes = data.nodes
    for (let iteration = 0; iteration < 320; iteration += 1) {
      for (let i = 0; i < nodes.length; i += 1) {
        const a = points.get(nodes[i].id)!
        for (let j = i + 1; j < nodes.length; j += 1) {
          const b = points.get(nodes[j].id)!
          let dx = b.x - a.x
          let dy = b.y - a.y
          let dist2 = dx * dx + dy * dy
          if (dist2 < 1) {
            dx = (Math.random() - 0.5) * 2
            dy = (Math.random() - 0.5) * 2
            dist2 = 1
          }
          const force = 2400 / dist2
          const dist = Math.sqrt(dist2)
          const fx = (dx / dist) * force
          const fy = (dy / dist) * force
          a.vx -= fx
          a.vy -= fy
          b.vx += fx
          b.vy += fy
        }
      }
      for (const edge of data.edges) {
        const a = points.get(edge.source)
        const b = points.get(edge.target)
        if (!a || !b) continue
        const target = index.get(edge.target)
        const desired = target?.kind === 'service' ? 92 : 78
        const dx = b.x - a.x
        const dy = b.y - a.y
        const dist = Math.sqrt(dx * dx + dy * dy) || 1
        const spring = (dist - desired) * 0.018
        const fx = (dx / dist) * spring
        const fy = (dy / dist) * spring
        a.vx += fx
        a.vy += fy
        b.vx -= fx
        b.vy -= fy
      }
      for (const node of nodes) {
        const point = points.get(node.id)!
        point.vx += (W / 2 - point.x) * 0.0009
        point.vy += (H / 2 - point.y) * 0.0012
        point.vx *= 0.87
        point.vy *= 0.87
        point.x = Math.max(40, Math.min(W - 40, point.x + point.vx))
        point.y = Math.max(40, Math.min(H - 40, point.y + point.vy))
      }
    }
    return points
  }, [data])
}

interface Props {
  data: GraphData
  onAssetClick?: (id: string) => void
}

export function SurfaceGraph({ data, onAssetClick }: Props) {
  const points = useLayout(data)
  const [hover, setHover] = useState<string | null>(null)
  const [animate, setAnimate] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setAnimate(true), 30)
    return () => window.clearTimeout(timer)
  }, [])

  const byId = new Map(data.nodes.map((node) => [node.id, node]))
  const hoverNode = hover ? byId.get(hover) : null
  const hoverPoint = hover ? points.get(hover) : null

  return (
    <div className="graph-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="graph-svg" role="img" aria-label="Angriffsfläche">
        {data.edges.map((edge, i) => {
          const a = points.get(edge.source)
          const b = points.get(edge.target)
          if (!a || !b) return null
          return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="graph-edge" />
        })}
        {data.nodes.map((node) => {
          const point = points.get(node.id)
          if (!point) return null
          const active = hover === node.id
          if (node.kind === 'asset') {
            const tone = riskMeta(node.risk || 0).tone
            return (
              <g
                key={node.id}
                className={`graph-node asset tone-${tone} ${active ? 'active' : ''} ${animate ? 'in' : ''}`}
                transform={`translate(${point.x},${point.y})`}
                onClick={() => onAssetClick?.(node.id.replace(/^a:/, ''))}
                onMouseEnter={() => setHover(node.id)}
                onMouseLeave={() => setHover(null)}
                role="button"
                tabIndex={0}
              >
                <circle r={active ? 30 : 26} className="asset-halo" />
                <circle r={14} className="asset-core" />
                <text y={44} textAnchor="middle" className="asset-label">
                  {node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}
                </text>
                <text y={58} textAnchor="middle" className="asset-sub">
                  {node.risk ?? 0}/100 · {node.sub}
                </text>
                <title>{`${node.label} – ${node.sub} – Risiko ${node.risk}/100`}</title>
              </g>
            )
          }
          if (node.kind === 'service') {
            return (
              <g
                key={node.id}
                className={`graph-node service ${active ? 'active' : ''}`}
                transform={`translate(${point.x},${point.y})`}
                onMouseEnter={() => setHover(node.id)}
                onMouseLeave={() => setHover(null)}
              >
                <circle r={active ? 15 : 12} className="service-core" />
                <text y={3.5} textAnchor="middle" className="service-label">{node.port}</text>
                <title>{`Port ${node.port}/tcp – ${node.sub}${node.tls ? ' – TLS' : ''}`}</title>
              </g>
            )
          }
          return (
            <g
              key={node.id}
              className={`graph-node finding sev-fill-${node.severity}`}
              transform={`translate(${point.x},${point.y})`}
              onMouseEnter={() => setHover(node.id)}
              onMouseLeave={() => setHover(null)}
            >
              <circle r={active ? 8 : 6} />
              <title>{`${node.label} (${node.severity})`}</title>
            </g>
          )
        })}
      </svg>

      {hoverNode && hoverPoint && (
        <div
          className="graph-tip"
          style={{ left: `${(hoverPoint.x / W) * 100}%`, top: `${(hoverPoint.y / H) * 100}%` }}
        >
          <strong>{hoverNode.label}</strong>
          {hoverNode.sub && <span>{hoverNode.sub}</span>}
          {hoverNode.kind === 'asset' && <span>Risiko {hoverNode.risk}/100</span>}
          {hoverNode.kind === 'service' && <span>Port {hoverNode.port}/tcp{ hoverNode.tls ? ' · TLS' : ''}</span>}
          {hoverNode.kind === 'finding' && <span>Schweregrad: {hoverNode.severity}</span>}
        </div>
      )}

      <div className="graph-legend">
        <span><i className="lg-asset" /> Asset</span>
        <span><i className="lg-service" /> Dienst</span>
        <span><i className="lg-high" /> Hoch</span>
        <span><i className="lg-medium" /> Mittel</span>
        <span><i className="lg-low" /> Niedrig</span>
      </div>
    </div>
  )
}
