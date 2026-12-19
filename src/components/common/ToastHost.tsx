import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import clsx from 'clsx'
import { useToastStore, type ToastItem } from '@/core/store/toast'

const ICONS = {
  info: Info,
  success: CheckCircle2,
  error: AlertCircle,
} as const

const ICON_COLORS = {
  info: 'text-blue',
  success: 'text-success',
  error: 'text-danger',
} as const

export function ToastHost() {
  const items = useToastStore((s) => s.items)
  const dismiss = useToastStore((s) => s.dismiss)

  if (items.length === 0) return null

  return (
    <div
      aria-live="polite"
      data-no-print
      className="pointer-events-none fixed bottom-5 right-5 z-[90] flex w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-2"
    >
      {items.map((item) => (
        <ToastCard key={item.id} item={item} onDismiss={() => dismiss(item.id)} />
      ))}
    </div>
  )
}

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: () => void }) {
  const Icon = ICONS[item.kind]
  return (
    <div className="pointer-events-auto flex items-start gap-2.5 rounded-card border border-line bg-surface px-3.5 py-2.5 shadow-lg animate-fade-up">
      <Icon size={16} className={clsx('mt-0.5 shrink-0', ICON_COLORS[item.kind])} />
      <p className="min-w-0 flex-1 text-sm leading-snug text-ink">{item.message}</p>
      {item.action && (
        <button
          type="button"
          onClick={() => {
            void item.action?.onClick()
            if (item.action?.closeOnClick !== false) onDismiss()
          }}
          className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-accent transition hover:bg-accentsoft focus-ring"
        >
          {item.action.label}
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label="关闭提示"
        className="shrink-0 rounded-lg p-1 text-muted/70 transition hover:bg-paper hover:text-ink focus-ring"
      >
        <X size={13} />
      </button>
    </div>
  )
}
