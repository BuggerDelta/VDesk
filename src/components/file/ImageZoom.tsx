// 图片预览视图：缩放（25%–400%）、拖拽平移、90° 旋转、键盘 / 滚轮 / 双击
// 只负责展示与交互；object URL 由 PreviewModal 的 BlobPreview 统一解析。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react'
import { Minus, Plus, RotateCw } from 'lucide-react'
import clsx from 'clsx'
import { formatSize } from '@/core/utils/files'

/** 手动缩放范围：25% – 400% */
const MIN_ZOOM = 0.25
const MAX_ZOOM = 4
/** 按钮 / 键盘单步缩放倍率 */
const ZOOM_STEP = 1.25
/** 滚轮每格缩放倍率 */
const WHEEL_STEP = 1.12
/** 适应窗口时四周留白 */
const FIT_PADDING = 32
/** 预览区高度：不超过 76vh，同时保证 90vh 弹窗内放得下（头部 56 + 工具栏 44 + 边框） */
const VIEWPORT_HEIGHT = 'min(76vh, calc(90vh - 104px))'

const TOOL_BUTTON =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-ctrl text-muted transition hover:bg-surface hover:text-ink focus-ring disabled:cursor-not-allowed disabled:opacity-30'
const TOOL_TEXT = 'inline-flex h-8 shrink-0 items-center rounded-ctrl px-2 text-xs transition focus-ring'

interface Size {
  w: number
  h: number
}

interface Offset {
  x: number
  y: number
}

interface DragState {
  startX: number
  startY: number
  baseX: number
  baseY: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export interface ImageZoomProps {
  /** 图片 object URL */
  url: string
  /** 图片说明（无障碍） */
  alt: string
  /** 文件大小（字节），展示在工具栏右侧 */
  size?: number
  /** 图片解码失败时上抛给预览容器，切换为错误态 */
  onError?: () => void
}

export function ImageZoom({ url, alt, size, onError }: ImageZoomProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const [viewport, setViewport] = useState<Size>({ w: 0, h: 0 })
  const [natural, setNatural] = useState<Size | null>(null)
  /** null = 适应窗口；数值 = 用户指定的缩放比例 */
  const [zoom, setZoom] = useState<number | null>(null)
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 })
  const [rotation, setRotation] = useState(0)
  const [dragging, setDragging] = useState(false)

  const rotated = rotation % 180 !== 0
  const baseW = natural ? (rotated ? natural.h : natural.w) : 0
  const baseH = natural ? (rotated ? natural.w : natural.h) : 0

  /** 适应窗口：最多 100%，避免小图被放大到模糊 */
  const fitScale = useMemo(() => {
    if (!natural || viewport.w <= 0 || viewport.h <= 0 || baseW <= 0 || baseH <= 0) return 1
    const ratio = Math.min((viewport.w - FIT_PADDING) / baseW, (viewport.h - FIT_PADDING) / baseH)
    return clamp(ratio, 0.02, 1)
  }, [natural, viewport, baseW, baseH])

  const scale = zoom ?? fitScale
  const scaleRef = useRef(scale)
  scaleRef.current = scale

  const scaledW = baseW * scale
  const scaledH = baseH * scale
  const canPan = scaledW > viewport.w + 1 || scaledH > viewport.h + 1

  /** 把平移量限制在图片边界内（图片小于视口时自动回中） */
  const clampOffset = useCallback(
    (next: Offset, atScale: number): Offset => {
      const maxX = Math.max(0, (baseW * atScale - viewport.w) / 2)
      const maxY = Math.max(0, (baseH * atScale - viewport.h) / 2)
      return { x: clamp(next.x, -maxX, maxX), y: clamp(next.y, -maxY, maxY) }
    },
    [baseW, baseH, viewport.w, viewport.h],
  )

  // 量取视口尺寸（弹窗尺寸 / 窗口尺寸变化时重算适应窗口）
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const measure = () => setViewport({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // 视口 / 旋转 / 缩放变化后重新收敛平移量
  useEffect(() => {
    setOffset((prev) => clampOffset(prev, scale))
  }, [clampOffset, scale])

  const applyFit = useCallback(() => {
    setZoom(null)
    setOffset({ x: 0, y: 0 })
  }, [])

  const applyActual = useCallback(() => {
    setZoom(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  /** 以视口中心为锚点缩放（按钮 / 键盘） */
  const zoomByFactor = useCallback(
    (factor: number) => {
      const prev = scaleRef.current
      const next = clamp(prev * factor, MIN_ZOOM, MAX_ZOOM)
      if (Math.abs(next - prev) < 1e-4) return
      const k = next / prev
      setZoom(next)
      setOffset((previous) => clampOffset({ x: previous.x * k, y: previous.y * k }, next))
    },
    [clampOffset],
  )

  // 滚轮缩放：以光标所在位置为锚点（原生监听以阻止页面滚动）
  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const cursorX = e.clientX - rect.left - rect.width / 2
      const cursorY = e.clientY - rect.top - rect.height / 2
      const prev = scaleRef.current
      const factor = e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP
      const next = clamp(prev * factor, MIN_ZOOM, MAX_ZOOM)
      if (Math.abs(next - prev) < 1e-4) return
      const k = next / prev
      setZoom(next)
      setOffset((previous) =>
        clampOffset(
          { x: cursorX - k * (cursorX - previous.x), y: cursorY - k * (cursorY - previous.y) },
          next,
        ),
      )
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [clampOffset])

  // 键盘：+ / - 缩放，0 适应窗口，1 实际大小（Esc 由弹窗统一处理）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const target = e.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault()
        zoomByFactor(ZOOM_STEP)
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault()
        zoomByFactor(1 / ZOOM_STEP)
      } else if (e.key === '0') {
        e.preventDefault()
        applyFit()
      } else if (e.key === '1') {
        e.preventDefault()
        applyActual()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoomByFactor, applyFit, applyActual])

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !canPan) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { startX: e.clientX, startY: e.clientY, baseX: offset.x, baseY: offset.y }
    setDragging(true)
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    setOffset(
      clampOffset(
        { x: drag.baseX + (e.clientX - drag.startX), y: drag.baseY + (e.clientY - drag.startY) },
        scale,
      ),
    )
  }

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    setDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }

  /** 双击在「适应窗口 / 100%」之间切换 */
  const onDoubleClick = () => {
    if (!natural) return
    if (zoom === null) applyActual()
    else applyFit()
  }

  const onImgLoad = (e: ReactSyntheticEvent<HTMLImageElement>) => {
    setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
  }

  const onRotate = () => {
    setRotation((r) => (r + 90) % 360)
    setOffset({ x: 0, y: 0 })
  }

  const percent = Math.round(scale * 100)
  const isFit = zoom === null
  const isActual = zoom === 1
  const transform = `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`

  return (
    <div className="flex flex-col">
      {/* 工具栏：缩放 / 适应窗口 / 100% / 旋转 + 原始尺寸 */}
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-paper/70 px-2.5">
        <button
          type="button"
          onClick={() => zoomByFactor(1 / ZOOM_STEP)}
          disabled={scale <= MIN_ZOOM + 1e-6}
          aria-label="缩小"
          title="缩小（-）"
          className={TOOL_BUTTON}
        >
          <Minus size={15} />
        </button>
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          title="当前缩放比例"
          className="min-w-[3.25rem] text-center font-mono text-xs tabular-nums text-ink"
        >
          {percent}%
        </span>
        <button
          type="button"
          onClick={() => zoomByFactor(ZOOM_STEP)}
          disabled={scale >= MAX_ZOOM - 1e-6}
          aria-label="放大"
          title="放大（+）"
          className={TOOL_BUTTON}
        >
          <Plus size={15} />
        </button>
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />
        <button
          type="button"
          onClick={applyFit}
          aria-pressed={isFit}
          title="适应窗口（0）"
          className={clsx(TOOL_TEXT, isFit ? 'bg-accentsoft text-accent' : 'text-muted hover:text-ink')}
        >
          适应窗口
        </button>
        <button
          type="button"
          onClick={applyActual}
          aria-pressed={isActual}
          title="实际大小 100%（1）"
          className={clsx(TOOL_TEXT, isActual ? 'bg-accentsoft text-accent' : 'text-muted hover:text-ink')}
        >
          100%
        </button>
        <button
          type="button"
          onClick={onRotate}
          aria-label="旋转 90 度"
          title="顺时针旋转 90°"
          className={TOOL_BUTTON}
        >
          <RotateCw size={15} />
        </button>
        <div className="flex-1" />
        <span className="hidden shrink-0 text-[11px] tabular-nums text-muted sm:inline" aria-label="图片原始尺寸">
          {natural ? `${natural.w} × ${natural.h}` : '—'} · {formatSize(size)}
        </span>
      </div>

      {/* 预览区：不超出 76vh；滚轮缩放 / 拖拽平移 / 双击切换 */}
      <div
        ref={viewportRef}
        role="group"
        aria-label="图片预览区域：滚轮缩放，拖拽平移，双击切换适应窗口与实际大小"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={onDoubleClick}
        style={{
          height: VIEWPORT_HEIGHT,
          // 图片区域的浅棋盘底，透明 / 浅色图片也能看清边界
          backgroundColor: 'var(--paper)',
          backgroundImage: 'repeating-conic-gradient(var(--line) 0% 25%, transparent 0% 50%)',
          backgroundSize: '18px 18px',
        }}
        className={clsx(
          'relative select-none overflow-hidden touch-none',
          canPan && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        )}
      >
        <div className="flex h-full w-full items-center justify-center">
          <div
            className="will-change-transform"
            style={{
              transform,
              transformOrigin: 'center center',
              transition: dragging ? 'none' : 'transform 150ms ease-out',
            }}
          >
            <img
              src={url}
              alt={alt}
              draggable={false}
              onLoad={onImgLoad}
              onError={onError}
              style={{ opacity: natural ? 1 : 0 }}
              className="block max-w-none select-none"
            />
          </div>
        </div>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-2 left-3 rounded bg-surface/90 px-1.5 py-0.5 text-[10px] text-muted"
        >
          滚轮缩放 · 双击切换适应 / 100% · 拖拽平移
        </span>
      </div>
    </div>
  )
}
