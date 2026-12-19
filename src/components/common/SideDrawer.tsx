import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import clsx from 'clsx'

/** 手机端侧栏抽屉的滑出方向：左侧全高面板 / 底部约 85% 高面板 */
export type SideDrawerPlacement = 'left' | 'bottom'

export interface SideDrawerProps {
  /** 是否打开；false 时组件不渲染任何 DOM（桌面端因此完全不受影响） */
  open: boolean
  onClose: () => void
  /** 面板标题（同时作为 aria-label 兜底） */
  title?: string
  ariaLabel?: string
  placement?: SideDrawerPlacement
  /** 面板头部右侧的自定义操作按钮（如「新建」） */
  headerAction?: ReactNode
  children: ReactNode
  /** 正文容器类名（默认 min-h-0 flex-1 overflow-y-auto） */
  contentClassName?: string
  /** 面板附加类名 */
  panelClassName?: string
}

/**
 * 共享手机端抽屉：<768px 的「可展开 / 收起侧边栏」。
 *
 * - 遮罩 + 左侧（或底部）滑出面板，默认完全覆盖视口；md 以上一律隐藏。
 * - 遮罩点击 / Esc / 关闭按钮均可关闭；打开时锁 body 滚动；role=dialog + aria-modal。
 * - 入場动画 200ms，prefers-reduced-motion 下由 motion-reduce 关闭。
 * - 通过 createPortal 挂到 body，避免页面内 animate-fade-up 的 transform 成为 fixed 包含块。
 */
export function SideDrawer(props: SideDrawerProps) {
  const {
    open,
    onClose,
    title,
    ariaLabel,
    placement = 'left',
    headerAction,
    children,
    contentClassName,
    panelClassName,
  } = props
  const panelRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  const [entered, setEntered] = useState(false)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) {
      setEntered(false)
      return
    }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    // 下一帧再切到展开位置，保证 CSS transition 生效
    const frame = window.requestAnimationFrame(() => setEntered(true))
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        closeRef.current()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    panelRef.current?.focus()
    return () => {
      window.cancelAnimationFrame(frame)
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!open) return null

  const isBottom = placement === 'bottom'

  return createPortal(
    <div data-side-drawer={placement} className="fixed inset-0 z-40 md:hidden">
      <div
        data-side-drawer-backdrop
        aria-hidden="true"
        onPointerDown={onClose}
        className={clsx(
          'absolute inset-0 bg-ink/40 backdrop-blur-[1px] transition-opacity duration-200 motion-reduce:transition-none',
          entered ? 'opacity-100' : 'opacity-0',
        )}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel ?? title ?? '侧边栏'}
        tabIndex={-1}
        data-side-drawer-panel
        className={clsx(
          'absolute flex flex-col border-line bg-paper shadow-2xl outline-none transition-transform duration-200 ease-out motion-reduce:transition-none',
          isBottom
            ? 'inset-x-0 bottom-0 h-[85vh] rounded-t-card border-t'
            : 'inset-y-0 left-0 w-[86vw] max-w-[320px] border-r',
          isBottom
            ? entered
              ? 'translate-y-0'
              : 'translate-y-full'
            : entered
              ? 'translate-x-0'
              : '-translate-x-full',
          panelClassName,
        )}
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{title}</span>
          {headerAction}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            title="关闭"
            className="focus-ring flex h-10 w-10 shrink-0 items-center justify-center rounded-ctrl text-muted transition hover:bg-desk/40 hover:text-ink"
          >
            <X size={18} strokeWidth={1.8} />
          </button>
        </div>
        <div className={contentClassName ?? 'min-h-0 flex-1 overflow-y-auto overflow-x-hidden'}>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  )
}
