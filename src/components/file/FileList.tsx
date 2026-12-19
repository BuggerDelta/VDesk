import { memo, useCallback } from 'react'
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import clsx from 'clsx'
import type { VNode } from '@/core/types'
import { fmtTime, formatSize, typeLabel } from '@/core/utils/files'
import { FileIcon } from './FileIcon'
import { InlineRename } from './InlineRename'

export interface FileListProps {
  nodes: VNode[]
  selectedIds: ReadonlySet<string>
  renamingId: string | null
  /** 搜索结果所在位置（从根到父目录） */
  paths?: ReadonlyMap<string, VNode[]>
  /** 搜索结果模式显示「位置」列 */
  showLocation?: boolean
  /** 滚动容器（内容区）；大目录时用于虚拟滚动 */
  scrollRef?: RefObject<HTMLDivElement | null>
  onItemClick: (node: VNode, e: ReactMouseEvent<HTMLElement>) => void
  onItemDoubleClick: (node: VNode) => void
  onItemContextMenu: (node: VNode, e: ReactMouseEvent<HTMLElement>) => void
  onRenameCommit: (node: VNode, name: string) => void
  onRenameCancel: () => void
}

/** 节点数超过该值时启用虚拟滚动（小目录保持完整 DOM，避免布局/测试回归） */
export const LIST_VIRTUAL_THRESHOLD = 120
const ROW_HEIGHT = 40

const BASE_GRID = 'grid items-center gap-3 px-4'
const COLS_DEFAULT = 'grid-cols-[minmax(0,1fr)] md:grid-cols-[minmax(0,1fr)_96px_76px_128px]'
const COLS_WITH_LOCATION = 'grid-cols-[minmax(0,1fr)] md:grid-cols-[minmax(0,1fr)_132px_96px_76px_120px]'

function pathLabel(path: VNode[]): string {
  return path.slice(1).map((item) => item.name).join(' / ') || '根目录'
}

function rowProps(props: FileListProps, node: VNode, showLocation: boolean) {
  return {
    node,
    selected: props.selectedIds.has(node.id),
    renaming: props.renamingId === node.id,
    path: props.paths?.get(node.id),
    showLocation,
    onSelect: props.onItemClick,
    onOpen: props.onItemDoubleClick,
    onContextMenu: props.onItemContextMenu,
    onRenameCommit: props.onRenameCommit,
    onRenameCancel: props.onRenameCancel,
  } satisfies FileRowProps
}

/** 列表视图：表头 名称/（位置）/类型/大小/修改时间；行选中浅底 + 左侧强调，双击打开 */
export function FileList(props: FileListProps) {
  const { nodes, showLocation = false, scrollRef } = props
  const cols = showLocation ? COLS_WITH_LOCATION : COLS_DEFAULT
  const virtual = nodes.length > LIST_VIRTUAL_THRESHOLD && !!scrollRef

  return (
    <div
      role="listbox"
      aria-multiselectable="true"
      aria-label="文件列表"
      data-virtualized={virtual ? 'true' : 'false'}
      data-virtual-total={virtual ? nodes.length : undefined}
      className="min-h-full"
    >
      <div
        aria-hidden="true"
        className={clsx(
          BASE_GRID,
          cols,
          'sticky top-0 z-10 h-8 border-b border-line bg-paper/95 text-[11px] font-medium text-muted backdrop-blur',
        )}
      >
        <span>名称</span>
        {showLocation && <span className="hidden md:block">位置</span>}
        <span className="hidden md:block">类型</span>
        <span className="hidden text-right md:block">大小</span>
        <span className="hidden text-right md:block">修改时间</span>
      </div>

      {virtual && scrollRef ? (
        <VirtualRows {...props} showLocation={showLocation} scrollRef={scrollRef} />
      ) : (
        nodes.map((node) => <FileRow key={node.id} {...rowProps(props, node, showLocation)} />)
      )}
    </div>
  )
}

/** 大目录行虚拟滚动：行高固定 40px，只渲染视口内的行 */
function VirtualRows(
  props: FileListProps & { showLocation: boolean; scrollRef: RefObject<HTMLDivElement | null> },
) {
  const { nodes, showLocation, scrollRef } = props
  const virtualizer = useVirtualizer({
    count: nodes.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  })

  return (
    <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((row) => {
        const node = nodes[row.index]
        if (!node) return null
        return (
          <div
            key={node.id}
            data-virtual-row={row.index}
            className="absolute left-0 right-0 top-0"
            style={{ transform: `translateY(${row.start}px)` }}
          >
            <FileRow {...rowProps(props, node, showLocation)} />
          </div>
        )
      })}
    </div>
  )
}

interface FileRowProps {
  node: VNode
  selected: boolean
  renaming: boolean
  path?: VNode[]
  showLocation: boolean
  onSelect: (node: VNode, e: ReactMouseEvent<HTMLElement>) => void
  onOpen: (node: VNode) => void
  onContextMenu: (node: VNode, e: ReactMouseEvent<HTMLElement>) => void
  onRenameCommit: (node: VNode, name: string) => void
  onRenameCancel: () => void
}

const FileRow = memo(function FileRow(props: FileRowProps) {
  const { node, selected, renaming, path, showLocation } = props
  const { setNodeRef: setDragRef, listeners, isDragging } = useDraggable({
    id: node.id,
    data: { node },
    disabled: renaming,
  })
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `folder:${node.id}`,
    data: { dropFolderId: node.kind === 'folder' ? node.id : undefined },
    disabled: node.kind !== 'folder',
  })
  const setRefs = useCallback(
    (element: HTMLElement | null) => {
      setDragRef(element)
      setDropRef(element)
    },
    [setDragRef, setDropRef],
  )

  return (
    <div
      ref={setRefs}
      {...listeners}
      role="option"
      aria-selected={selected}
      tabIndex={0}
      data-node-id={node.id}
      data-drop-folder={node.kind === 'folder' ? node.id : undefined}
      data-dragging={isDragging ? 'true' : undefined}
      onClick={(e) => props.onSelect(node, e)}
      onDoubleClick={() => props.onOpen(node)}
      onContextMenu={(e) => props.onContextMenu(node, e)}
      className={clsx(
        BASE_GRID,
        showLocation ? COLS_WITH_LOCATION : COLS_DEFAULT,
        'group relative h-10 cursor-default select-none border-b border-line/60 text-[13px] text-ink transition-colors focus-ring',
        isDragging && 'opacity-40',
        isOver
          ? 'bg-accentsoft ring-2 ring-inset ring-accent'
          : selected
            ? 'bg-accentsoft'
            : 'hover:bg-accentsoft/40',
      )}
    >
      {selected && (
        <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[3px] rounded-r bg-accent" />
      )}

      <div className="flex min-w-0 items-center gap-2">
        <FileIcon node={node} size={17} className="shrink-0" />
        {renaming ? (
          <InlineRename
            initialName={node.name}
            onCommit={(name) => props.onRenameCommit(node, name)}
            onCancel={props.onRenameCancel}
          />
        ) : (
          <span className="truncate" title={node.name}>
            {node.name}
          </span>
        )}
      </div>

      {showLocation && (
        <span className="hidden truncate text-xs text-muted md:block" title={path ? pathLabel(path) : '根目录'}>
          {path ? pathLabel(path) : '根目录'}
        </span>
      )}

      <span className="hidden truncate text-xs text-muted md:block">{typeLabel(node)}</span>
      <span className="hidden text-right text-xs tabular-nums text-muted md:block">
        {node.kind === 'folder' ? '—' : formatSize(node.size)}
      </span>
      <span className="hidden text-right text-xs tabular-nums text-muted md:block">{fmtTime(node.updatedAt)}</span>
    </div>
  )
})
