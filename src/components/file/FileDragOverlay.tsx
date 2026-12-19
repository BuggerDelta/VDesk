import type { VNode } from '@/core/types'
import { FileIcon } from './FileIcon'

export interface FileDragOverlayProps {
  /** 被拖拽的节点（用于图标） */
  node: VNode
  /** 本次拖拽的节点数量（多选时 > 1） */
  count: number
}

/** 内部拖拽时跟随光标的浮层：显示「移动 N 项」 */
export function FileDragOverlay({ node, count }: FileDragOverlayProps) {
  return (
    <div className="pointer-events-none flex max-w-[260px] items-center gap-2 rounded-ctrl border border-accent bg-surface px-3 py-2 shadow-xl">
      <FileIcon node={node} size={18} className="shrink-0" />
      <span className="truncate text-[13px] font-medium text-ink">
        {count > 1 ? `移动 ${count} 项` : '移动 1 项'}
      </span>
    </div>
  )
}
