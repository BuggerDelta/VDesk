// 工具条下拉菜单：排序 / 筛选等。
// 触发器 + 锚定面板（portal 到 body，跟随按钮下方，超出视口自动上翻）。
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import clsx from 'clsx'

export interface DropdownMenuItem {
  key: string
  label: string
  icon?: LucideIcon
  checked?: boolean
  disabled?: boolean
  danger?: boolean
  /** 在该项前画一条分隔线 */
  separatorBefore?: boolean
  /** 右侧灰色提示（快捷键 / 当前值等） */
  hint?: string
  /** 点击后是否关闭菜单，默认 true；多选筛选可设为 false */
  closeOnSelect?: boolean
  onSelect: () => void
}

export interface DropdownMenuProps {
  label: string
  icon?: LucideIcon
  items: DropdownMenuItem[]
  align?: 'left' | 'right'
  width?: number
  variant?: 'icon' | 'button'
  buttonText?: string
  active?: boolean
  className?: string
}

const PANEL_MARGIN = 8

/** 下拉菜单：点击外部 / Esc / 滚动 / 窗口尺寸变化关闭，支持 ↑↓ / Home / End / Enter */
export function DropdownMenu(props: DropdownMenuProps) {
  const {
    label,
    icon: Icon,
    items,
    align = 'left',
    width = 220,
    variant = 'button',
    buttonText,
    active = false,
    className,
  } = props

  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [pos, setPos] = useState({ left: PANEL_MARGIN, top: PANEL_MARGIN })
  const menuId = useId()
  const hasIcons = items.some((item) => !!item.icon)

  const close = useCallback((restoreFocus = false) => {
    setOpen(false)
    setActiveIndex(-1)
    if (restoreFocus) triggerRef.current?.focus()
  }, [])

  const openMenu = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger || items.length === 0) return
    const rect = trigger.getBoundingClientRect()
    const left = align === 'right' ? rect.right - width : rect.left
    setActiveIndex(-1)
    setPos({
      left: Math.min(Math.max(PANEL_MARGIN, left), Math.max(PANEL_MARGIN, window.innerWidth - width - PANEL_MARGIN)),
      top: rect.bottom + 6,
    })
    setOpen(true)
  }, [align, items.length, width])

  // 打开后：面板聚焦（接收键盘事件）、自动上翻 / 左右收进视口
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => panelRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const trigger = triggerRef.current
    if (!panel || !trigger) return
    const triggerRect = trigger.getBoundingClientRect()
    const panelRect = panel.getBoundingClientRect()
    let top = triggerRect.bottom + 6
    if (top + panelRect.height > window.innerHeight - PANEL_MARGIN) {
      top = Math.max(PANEL_MARGIN, triggerRect.top - panelRect.height - 6)
    }
    let left = align === 'right' ? triggerRect.right - panelRect.width : triggerRect.left
    left = Math.min(Math.max(PANEL_MARGIN, left), window.innerWidth - panelRect.width - PANEL_MARGIN)
    setPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }))
  }, [open, align, width, items.length])

  // 点击外部 / Esc / 滚动 / resize 关闭
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (panelRef.current?.contains(target)) return
      if (triggerRef.current?.contains(target)) return
      close(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && panelRef.current?.contains(target)) return
      close(false)
    }
    const onResize = () => close(false)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, close])

  const enabledIndexes = items.map((item, index) => (item.disabled ? -1 : index)).filter((index) => index >= 0)

  const moveActive = (direction: 1 | -1) => {
    if (enabledIndexes.length === 0) return
    const current = enabledIndexes.indexOf(activeIndex)
    const nextPos =
      current < 0
        ? direction === 1
          ? 0
          : enabledIndexes.length - 1
        : (current + direction + enabledIndexes.length) % enabledIndexes.length
    setActiveIndex(enabledIndexes[nextPos])
  }

  const selectItem = (item: DropdownMenuItem) => {
    if (item.disabled) return
    item.onSelect()
    if (item.closeOnSelect === false) {
      panelRef.current?.focus()
      return
    }
    close(true)
  }

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveActive(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const target = event.key === 'Home' ? enabledIndexes[0] : enabledIndexes[enabledIndexes.length - 1]
      setActiveIndex(target ?? -1)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const item = activeIndex >= 0 ? items[activeIndex] : undefined
      if (item && !item.disabled) {
        event.preventDefault()
        selectItem(item)
      }
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      close(true)
    }
  }

  const triggerClass = clsx(
    'transition-colors focus-ring',
    variant === 'icon'
      ? 'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-ctrl'
      : 'flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border px-2.5 text-[13px]',
    variant === 'button' &&
      (active || open
        ? 'border-accent/50 bg-accentsoft text-accent'
        : 'border-line bg-surface text-ink hover:border-accent hover:text-accent'),
    variant === 'icon' &&
      (active || open ? 'bg-accentsoft text-accent' : 'text-muted hover:bg-paper hover:text-ink'),
  )

  return (
    <div className={clsx('inline-flex', className)} data-dropdown-menu={label}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          if (open) close(false)
          else openMenu()
        }}
        className={triggerClass}
      >
        {Icon && <Icon size={variant === 'icon' ? 15 : 14} className="shrink-0" aria-hidden="true" />}
        {variant === 'button' && (
          <>
            <span className="max-w-[168px] truncate">{buttonText ?? label}</span>
            <ChevronDown size={13} className="shrink-0 text-muted" aria-hidden="true" />
            {active && <span aria-hidden="true" className="ml-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
          </>
        )}
        {variant === 'icon' && active && (
          <span aria-hidden="true" className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" />
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={menuId}
            role="menu"
            aria-label={label}
            tabIndex={-1}
            aria-activedescendant={activeIndex >= 0 ? `${menuId}-item-${activeIndex}` : undefined}
            style={{ left: pos.left, top: pos.top, width }}
            onKeyDown={onPanelKeyDown}
            className="fixed z-[75] max-h-[min(70vh,420px)] animate-fade-up overflow-y-auto overscroll-contain rounded-ctrl border border-line bg-surface p-1 shadow-xl outline-none"
          >
            {items.length === 0 && <p className="px-2.5 py-2 text-xs text-muted">暂无选项</p>}
            {items.map((item, index) => {
              const ItemIcon = item.icon
              const isActive = activeIndex === index
              return (
                <Fragment key={item.key}>
                  {item.separatorBefore && <div role="separator" className="my-1 h-px bg-line" />}
                  <button
                    type="button"
                    id={`${menuId}-item-${index}`}
                    role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
                    aria-checked={item.checked === undefined ? undefined : item.checked}
                    aria-disabled={item.disabled || undefined}
                    disabled={item.disabled}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => selectItem(item)}
                    className={clsx(
                      'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors focus-ring',
                      item.disabled
                        ? 'cursor-not-allowed text-muted/40'
                        : item.danger
                          ? 'text-danger hover:bg-danger/10'
                          : 'text-ink hover:bg-paper',
                      isActive && !item.disabled && (item.danger ? 'bg-danger/10' : 'bg-paper'),
                    )}
                  >
                    {hasIcons &&
                      (ItemIcon ? (
                        <ItemIcon size={14} className="shrink-0" aria-hidden="true" />
                      ) : (
                        <span aria-hidden="true" className="w-3.5 shrink-0" />
                      ))}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.hint && <span className="shrink-0 text-[11px] text-muted/70">{item.hint}</span>}
                    {item.checked !== undefined && (
                      <Check
                        size={14}
                        aria-hidden="true"
                        className={clsx('shrink-0', item.checked ? 'text-accent' : 'text-transparent')}
                      />
                    )}
                  </button>
                </Fragment>
              )
            })}
          </div>,
          document.body,
        )}
    </div>
  )
}
