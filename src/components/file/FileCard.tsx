import { memo, useCallback } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import clsx from 'clsx'
import type { VNode } from '@/core/types'
import { fmtTimeShort, isImageNode } from '@/core/utils/files'
import { useBlobUrl } from '@/core/hooks/useBlobUrl'
import { FileIcon } from './FileIcon'
import { InlineRename } from './InlineRename'

export interface FileCardProps {
  node: VNode
  selected: boolean
  renaming: boolean
  /** 搜索结果所在位置（从根到父目录），用于卡片副标题 */
  path?: VNode[]
  onSelect: (node: VNode, e: ReactMouseEvent<HTMLElement>) => void
  onOpen: (node: VNode) => void
  onContextMenu: (node: VNode, e: ReactMouseEvent<HTMLElement>) => void
  onRenameCommit: (node: VNode, name: string) => void
  onRenameCancel: () => void
}

function pathLabel(path: VNode[]): string {
  return path.slice(1).map((item) => item.name).join(' / ') || '根目录'
}

/** 网格卡片：图片走 blob URL 缩略图（object-cover），其余用类型图标；D3 支持拖拽与放置 */
export const FileCard = memo(function FileCard(props: FileCardProps) {
  const { node, selected, renaming, path } = props
  const isImage = node.kind === 'file' && isImageNode(node)
  const url = useBlobUrl(isImage ? node.blobId : undefined)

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
        'group relative flex cursor-default select-none flex-col rounded-card border p-2 transition-colors focus-ring',
        isDragging && 'opacity-40',
        isOver
          ? 'border-accent bg-accentsoft/70 ring-2 ring-accent/70'
          : selected
            ? 'border-accent bg-accentsoft/50 shadow-sm'
            : 'border-line bg-surface hover:border-accent/50 hover:shadow-md',
      )}
    >
      <div className="flex h-[88px] w-full items-center justify-center overflow-hidden rounded-ctrl bg-paper">
        {isImage && url ? (
          <img
            src={url}
            alt={node.name}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="h-full w-full object-cover"
          />
        ) : isImage ? (
          <div className="relative flex h-full w-full items-center justify-center">
            <div className="absolute inset-0 animate-pulse bg-line/30" aria-hidden="true" />
            <FileIcon node={node} size={26} className="relative opacity-50" />
          </div>
        ) : (
          <FileIcon node={node} size={30} />
        )}
      </div>

      <div className="mt-2 min-w-0 px-0.5">
        {renaming ? (
          <InlineRename
            initialName={node.name}
            onCommit={(name) => props.onRenameCommit(node, name)}
            onCancel={props.onRenameCancel}
            className="text-[12px]"
          />
        ) : (
          <p className="truncate text-[12.5px] leading-5 text-ink" title={node.name}>
            {node.name}
          </p>
        )}
        {path && (
          <p className="truncate text-[10px] leading-4 text-accent/80" title={`位置：${pathLabel(path)}`}>
            位置：{pathLabel(path)}
          </p>
        )}
        <p className="truncate text-[11px] leading-4 text-muted">{fmtTimeShort(node.updatedAt)}</p>
      </div>
    </div>
  )
})
