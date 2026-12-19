import { memo, useEffect, useLayoutEffect, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { VNode } from '@/core/types'
import { FileCard } from './FileCard'

export interface FileGridProps {
  nodes: VNode[]
  selectedIds: ReadonlySet<string>
  renamingId: string | null
  /** 搜索结果所在位置（从根到父目录） */
  paths?: ReadonlyMap<string, VNode[]>
  /** 滚动容器（内容区）；大目录时用于虚拟滚动 */
  scrollRef?: RefObject<HTMLDivElement | null>
  onItemClick: (node: VNode, e: ReactMouseEvent<HTMLElement>) => void
  onItemDoubleClick: (node: VNode) => void
  onItemContextMenu: (node: VNode, e: ReactMouseEvent<HTMLElement>) => void
  onRenameCommit: (node: VNode, name: string) => void
  onRenameCancel: () => void
}

/** 节点数超过该值时启用虚拟滚动（小目录保持完整 DOM，避免布局/测试回归） */
export const VIRTUAL_THRESHOLD = 120
const CARD_MIN_WIDTH = 132
const GRID_GAP = 12
const GRID_PAD = 16
const ROW_ESTIMATE = 160

/** 网格视图：自适应列宽；点击空白由父级内容区统一处理 */
export const FileGrid = memo(function FileGrid(props: FileGridProps) {
  const { nodes, selectedIds, renamingId, paths, scrollRef } = props

  if (nodes.length > VIRTUAL_THRESHOLD && scrollRef) {
    return <VirtualFileGrid {...props} scrollRef={scrollRef} />
  }

  return (
    <div
      role="listbox"
      aria-multiselectable="true"
      aria-label="文件网格"
      data-virtualized="false"
      className="grid min-h-full grid-cols-[repeat(auto-fill,minmax(132px,1fr))] content-start gap-3 p-4"
    >
      {nodes.map((node) => (
        <FileCard
          key={node.id}
          node={node}
          selected={selectedIds.has(node.id)}
          renaming={renamingId === node.id}
          path={paths?.get(node.id)}
          onSelect={props.onItemClick}
          onOpen={props.onItemDoubleClick}
          onContextMenu={props.onItemContextMenu}
          onRenameCommit={props.onRenameCommit}
          onRenameCancel={props.onRenameCancel}
        />
      ))}
    </div>
  )
})

/** 大目录网格：按行虚拟滚动，只渲染视口附近的行；列数随容器宽度自适应 */
function VirtualFileGrid(props: FileGridProps & { scrollRef: RefObject<HTMLDivElement | null> }) {
  const { nodes, selectedIds, renamingId, paths, scrollRef } = props
  const [columns, setColumns] = useState(4)

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const update = () => {
      const usable = el.clientWidth - GRID_PAD * 2
      setColumns(Math.max(1, Math.floor((usable + GRID_GAP) / (CARD_MIN_WIDTH + GRID_GAP))))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [scrollRef])

  const rowCount = Math.ceil(nodes.length / columns)
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE,
    overscan: 3,
    paddingStart: GRID_PAD,
    paddingEnd: GRID_PAD,
  })

  useEffect(() => {
    virtualizer.measure()
  }, [columns, virtualizer])

  return (
    <div
      role="listbox"
      aria-multiselectable="true"
      aria-label="文件网格"
      data-virtualized="true"
      data-virtual-columns={columns}
      data-virtual-total={nodes.length}
      className="relative"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((row) => {
        const start = row.index * columns
        const rowNodes = nodes.slice(start, start + columns)
        return (
          <div
            key={row.index}
            ref={virtualizer.measureElement}
            data-index={row.index}
            data-virtual-row={row.index}
            className="absolute left-4 right-4 grid gap-3 pb-3"
            style={{
              top: 0,
              transform: `translateY(${row.start}px)`,
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            }}
          >
            {rowNodes.map((node) => (
              <FileCard
                key={node.id}
                node={node}
                selected={selectedIds.has(node.id)}
                renaming={renamingId === node.id}
                path={paths?.get(node.id)}
                onSelect={props.onItemClick}
                onOpen={props.onItemDoubleClick}
                onContextMenu={props.onItemContextMenu}
                onRenameCommit={props.onRenameCommit}
                onRenameCancel={props.onRenameCancel}
              />
            ))}
          </div>
        )
      })}
    </div>
  )
}
