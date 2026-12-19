import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'

export interface MarqueeRect {
  left: number
  top: number
  width: number
  height: number
}

export interface UseMarqueeSelectionOptions {
  /** 内容区滚动容器（选框绘制在其中，命中 [data-node-id] 元素） */
  containerRef: RefObject<HTMLElement | null>
  /** 实时回调：命中的节点 id 列表；append = 按住 Ctrl/Cmd 追加 */
  onSelect: (ids: string[], append: boolean) => void
  itemSelector?: string
  /** 超过该位移（px）才视为框选，否则交给普通点击 */
  threshold?: number
  enabled?: boolean
}

export interface MarqueeSelection {
  /** 相对滚动内容坐标的选框（null = 未框选） */
  rect: MarqueeRect | null
  /** 是否处于框选中（超过阈值后为 true） */
  active: boolean
  /** 绑定到内容区的 onPointerDown */
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  /** 框选结束后吃掉紧随其后的 click，避免把刚框选的选择清空 */
  consumeClick: () => boolean
}

const IGNORE_SELECTOR =
  'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="checkbox"], [data-no-marquee]'

/**
 * 框选多选：在内容区空白处按下并拖拽，绘制半透明选框；
 * 实时命中 [data-node-id] 元素并按矩形相交选中，Ctrl/Cmd 追加。
 */
export function useMarqueeSelection(options: UseMarqueeSelectionOptions): MarqueeSelection {
  const {
    containerRef,
    onSelect,
    itemSelector = '[data-node-id]',
    threshold = 4,
    enabled = true,
  } = options

  const [rect, setRect] = useState<MarqueeRect | null>(null)
  const [active, setActive] = useState(false)
  const sessionRef = useRef<{
    startX: number
    startY: number
    append: boolean
    started: boolean
    pointerId: number
  } | null>(null)
  const suppressClickRef = useRef(false)
  const cleanupRef = useRef<(() => void) | null>(null)

  const clearBodySelectionLock = useCallback(() => {
    document.body.style.userSelect = ''
  }, [])

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || event.button !== 0) return
      if (sessionRef.current) return
      const container = containerRef.current
      if (!container) return
      const target = event.target as HTMLElement | null
      if (!target) return
      // 从条目 / 交互控件上按下时不启动框选（条目按下交给 dnd-kit 拖拽）
      if (target.closest(itemSelector)) return
      if (target.closest(IGNORE_SELECTOR)) return

      const bounds = container.getBoundingClientRect()
      // 排除滚动条区域
      if (event.clientX < bounds.left || event.clientY < bounds.top) return
      if (event.clientX > bounds.left + container.clientWidth) return
      if (event.clientY > bounds.top + container.clientHeight) return

      sessionRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        append: event.ctrlKey || event.metaKey,
        started: false,
        pointerId: event.pointerId,
      }

      const handleMove = (moveEvent: PointerEvent) => {
        const session = sessionRef.current
        if (!session || moveEvent.pointerId !== session.pointerId) return
        const dx = moveEvent.clientX - session.startX
        const dy = moveEvent.clientY - session.startY
        if (!session.started) {
          if (Math.hypot(dx, dy) < threshold) return
          session.started = true
          setActive(true)
          document.body.style.userSelect = 'none'
        }
        const currentContainer = containerRef.current
        if (!currentContainer) return
        const currentBounds = currentContainer.getBoundingClientRect()
        const clientLeft = Math.min(session.startX, moveEvent.clientX)
        const clientTop = Math.min(session.startY, moveEvent.clientY)
        const width = Math.abs(dx)
        const height = Math.abs(dy)
        setRect({
          left: clientLeft - currentBounds.left + currentContainer.scrollLeft,
          top: clientTop - currentBounds.top + currentContainer.scrollTop,
          width,
          height,
        })
        const hits: string[] = []
        currentContainer.querySelectorAll<HTMLElement>(itemSelector).forEach((el) => {
          const elRect = el.getBoundingClientRect()
          const intersects =
            elRect.left < clientLeft + width &&
            elRect.right > clientLeft &&
            elRect.top < clientTop + height &&
            elRect.bottom > clientTop
          if (!intersects) return
          const id = el.dataset.nodeId
          if (id) hits.push(id)
        })
        onSelect(hits, session.append)
      }

      const handleUp = (upEvent: PointerEvent) => {
        const session = sessionRef.current
        cleanup()
        sessionRef.current = null
        setRect(null)
        setActive(false)
        clearBodySelectionLock()
        if (session?.started || upEvent.type === 'pointercancel') {
          // 框选结束后的 click 不应清空选择；稍后再释放标记
          suppressClickRef.current = true
          window.setTimeout(() => {
            suppressClickRef.current = false
          }, 80)
        }
      }

      const cleanup = () => {
        window.removeEventListener('pointermove', handleMove)
        window.removeEventListener('pointerup', handleUp)
        window.removeEventListener('pointercancel', handleUp)
        cleanupRef.current = null
      }

      cleanupRef.current = cleanup
      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', handleUp)
      window.addEventListener('pointercancel', handleUp)
    },
    [clearBodySelectionLock, containerRef, enabled, itemSelector, onSelect, threshold],
  )

  const consumeClick = useCallback(() => {
    if (!suppressClickRef.current) return false
    suppressClickRef.current = false
    return true
  }, [])

  // 卸载时清掉监听与 body 样式
  useEffect(() => {
    return () => {
      cleanupRef.current?.()
      clearBodySelectionLock()
    }
  }, [clearBodySelectionLock])

  return { rect, active, onPointerDown, consumeClick }
}
