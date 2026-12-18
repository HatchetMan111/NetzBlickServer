import type { ReactNode } from 'react'
import { Icon, type IconName } from './Icons'

export function EmptyState({ icon = 'search', title, text, action }: {
  icon?: IconName
  title: string
  text: string
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name={icon} size={26} /></span>
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="spinner-wrap">
      <span className="spinner" />
      {label && <span>{label}</span>}
    </div>
  )
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="errorbox">
      <Icon name="alert" size={18} />
      <span>{message}</span>
      {onRetry && <button className="btn ghost small" onClick={onRetry}>Erneut versuchen</button>}
    </div>
  )
}
