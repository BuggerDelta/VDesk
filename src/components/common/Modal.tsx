import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import clsx from 'clsx'

export interface ModalProps {
  open: boolean
  onClose: () => void
  title?: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** 最大宽度（px），默认 560 */
  width?: number
  closeOnOverlay?: boolean
  className?: string
  /** 正文容器追加类名（内边距等）。默认不加，保持旧弹层布局不变 */
  bodyClassName?: string
}

/** 通用弹层：遮罩点击 / Esc 关闭，焦点进入容器，滚动锁定 */
export function Modal(props: ModalProps) {
  const { open, onClose, title, description, children, footer, width = 560, closeOnOverlay = true, bodyClassName } = props
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const timer = window.setTimeout(() => panelRef.current?.focus(), 30)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
      window.clearTimeout(timer)
    }
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/40 p-6 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (closeOnOverlay && e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        tabIndex={-1}
        style={{ maxWidth: width }}
        className={clsx(
          'flex max-h-[90vh] w-full flex-col overflow-hidden rounded-card border border-line bg-surface shadow-2xl outline-none animate-fade-up',
          props.className,
        )}
      >
        {(title || description) && (
          <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
            <div className="min-w-0 flex-1">
              {title && <h2 className="truncate text-base font-semibold">{title}</h2>}
              {description && <p className="mt-1 text-xs leading-relaxed text-muted">{description}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="rounded-lg p-1.5 text-muted transition hover:bg-paper hover:text-ink focus-ring"
            >
              <X size={16} />
            </button>
          </header>
        )}
        <div className={clsx('min-h-0 flex-1 overflow-auto', bodyClassName)}>{children}</div>
        {footer && (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line bg-paper/60 px-5 py-3">
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  )
}
