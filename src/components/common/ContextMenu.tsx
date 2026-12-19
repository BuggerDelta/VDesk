import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LucideIcon } from 'lucide-react'
import clsx from 'clsx'

export interface ContextMenuItem {
  label: string
  icon?: LucideIcon
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  separatorBefore?: boolean
  onClick: () => void | Promise<void>
}

export interface ContextMenuProps {
  x: number
  y: number
  items: ContextMenuItem[]
  onClose: () => void
}

/** 右键菜单：跟随光标、超出视口自动翻转、Esc / 点击外部 / 滚动关闭 */
export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const margin = 8
    let nx = x
    let ny = y
    if (nx + rect.width > window.innerWidth - margin) nx = Math.max(margin, window.innerWidth - rect.width - margin)
    if (ny + rect.height > window.innerHeight - margin) ny = Math.max(margin, window.innerHeight - rect.height - margin)
    setPos({ x: nx, y: ny })
  }, [x, y])

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onClose)
    window.addEventListener('scroll', onClose, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [onClose])

  return createPortal(
    <div
      ref={ref}
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      className="fixed z-[80] min-w-[184px] rounded-ctrl border border-line bg-surface p-1 shadow-xl animate-fade-up"
    >
      {items.map((item, i) => (
        <Fragment key={item.label + i}>
          {item.separatorBefore && <div className="my-1 h-px bg-line" />}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              onClose()
              void item.onClick()
            }}
            className={clsx(
              'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition focus-ring',
              item.disabled
                ? 'cursor-not-allowed text-muted/40'
                : item.danger
                  ? 'text-danger hover:bg-danger/10'
                  : 'text-ink hover:bg-paper',
            )}
          >
            {item.icon && <item.icon size={14} className="shrink-0" />}
            <span className="flex-1">{item.label}</span>
            {item.shortcut && <span className="text-[11px] text-muted/60">{item.shortcut}</span>}
          </button>
        </Fragment>
      ))}
    </div>,
    document.body,
  )
}
