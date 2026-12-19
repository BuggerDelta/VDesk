import { Fragment } from 'react'
import { ChevronRight, Home } from 'lucide-react'
import { useDroppable } from '@dnd-kit/core'
import clsx from 'clsx'
import type { VNode } from '@/core/types'

export interface BreadcrumbProps {
  /** 从根到当前目录的节点链（vfs.breadcrumb 的返回值，含根节点） */
  nodes: VNode[]
  /** 根节点在面包屑中的显示名（资料夹 / 试卷袋） */
  rootLabel: string
  /** 回跳：根节点传 null */
  onNavigate: (folderId: string | null) => void
  className?: string
  /** D3：开启后每一级都可作为拖拽移动的放置目标 */
  droppable?: boolean
}

/** 路径导航：末级不可点，中间层级可点击回跳；D3 起每级兼作拖拽放置目标 */
export function Breadcrumb({ nodes, rootLabel, onNavigate, className, droppable = false }: BreadcrumbProps) {
  if (nodes.length === 0) {
    return <span className="px-1.5 text-[13px] text-muted/70">…</span>
  }

  return (
    <nav
      aria-label="面包屑"
      className={clsx(
        'flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        className,
      )}
    >
      {nodes.map((node, index) => {
        const isRoot = index === 0
        const isLast = index === nodes.length - 1
        return (
          <Fragment key={node.id}>
            {index > 0 && (
              <ChevronRight size={13} className="shrink-0 text-muted/50" aria-hidden="true" />
            )}
            <Crumb
              node={node}
              isRoot={isRoot}
              isLast={isLast}
              label={isRoot ? rootLabel : node.name}
              droppable={droppable}
              onNavigate={onNavigate}
            />
          </Fragment>
        )
      })}
    </nav>
  )
}

function Crumb(props: {
  node: VNode
  isRoot: boolean
  isLast: boolean
  label: string
  droppable: boolean
  onNavigate: (folderId: string | null) => void
}) {
  const { node, isRoot, isLast, label, droppable, onNavigate } = props
  const { setNodeRef, isOver } = useDroppable({
    id: `folder:${node.id}`,
    data: { dropFolderId: isRoot ? null : node.id },
    disabled: !droppable,
  })
  const content = (
    <>
      {isRoot && <Home size={13} className="shrink-0 opacity-70" aria-hidden="true" />}
      <span className="truncate">{label}</span>
    </>
  )

  if (isLast) {
    return (
      <span
        ref={setNodeRef}
        aria-current="page"
        title={label}
        data-drop-folder={isRoot ? 'root' : node.id}
        className={clsx(
          'flex min-w-0 max-w-[220px] items-center gap-1 rounded px-1.5 text-[13px] font-medium text-ink transition-colors',
          isOver && 'bg-accentsoft ring-1 ring-accent',
        )}
      >
        {content}
      </span>
    )
  }

  return (
    <button
      ref={setNodeRef}
      type="button"
      title={`返回「${label}」`}
      data-drop-folder={isRoot ? 'root' : node.id}
      onClick={() => onNavigate(isRoot ? null : node.id)}
      className={clsx(
        'flex min-w-0 max-w-[180px] items-center gap-1 rounded px-1.5 py-0.5 text-[13px] text-muted transition-colors focus-ring',
        isOver
          ? 'bg-accentsoft text-accent ring-1 ring-accent'
          : 'hover:bg-accentsoft/60 hover:text-accent',
      )}
    >
      {content}
    </button>
  )
}
