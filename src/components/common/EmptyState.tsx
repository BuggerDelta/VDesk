import type { LucideIcon } from 'lucide-react'
import clsx from 'clsx'

export interface EmptyStateAction {
  label: string
  onClick: () => void
  icon?: LucideIcon
  primary?: boolean
}

export interface EmptyStateProps {
  icon: LucideIcon
  title: string
  description?: string
  action?: EmptyStateAction
  secondaryAction?: EmptyStateAction
  className?: string
}

/** 空状态：插画（线性图标）+ 说明 + 主动作 */
export function EmptyState(props: EmptyStateProps) {
  const { icon: Icon, title, description, action, secondaryAction, className } = props
  return (
    <div className={clsx('flex flex-col items-center justify-center px-6 py-16 text-center', className)}>
      <div className="mb-3 text-muted/70" aria-hidden="true">
        <Icon size={22} strokeWidth={1.6} />
      </div>
      <h3 className="text-sm font-medium text-ink">{title}</h3>
      {description && <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-muted">{description}</p>}
      {(action || secondaryAction) && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {action && (
            <EmptyActionButton action={action} />
          )}
          {secondaryAction && <EmptyActionButton action={secondaryAction} />}
        </div>
      )}
    </div>
  )
}

function EmptyActionButton({ action }: { action: EmptyStateAction }) {
  const Icon = action.icon
  return (
    <button
      type="button"
      onClick={action.onClick}
      className={clsx(
        'flex items-center gap-1.5 rounded-ctrl px-3.5 py-2 text-sm transition focus-ring',
        action.primary
          ? 'bg-accent text-white hover:brightness-105'
          : 'border border-line bg-surface text-ink hover:border-accent hover:text-accent',
      )}
    >
      {Icon && <Icon size={15} />}
      {action.label}
    </button>
  )
}
