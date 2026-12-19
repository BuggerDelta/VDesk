import { useState } from 'react'
import { ChevronDown, Undo2 } from 'lucide-react'
import clsx from 'clsx'
import { useAssistantStore } from './store'

function timeLabel(ts: number): string {
  const date = new Date(ts)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return hh + ':' + mm
}

/** 「本次操作」区块：当前会话可撤销的 OpLog 列表，支持单条撤销与全部撤销。 */
export function OperationList() {
  const opLogs = useAssistantStore((state) => state.opLogs)
  const undoOp = useAssistantStore((state) => state.undoOp)
  const undoAllOps = useAssistantStore((state) => state.undoAllOps)
  const [expanded, setExpanded] = useState(true)

  if (opLogs.length === 0) return null

  return (
    // 「本轮修改」面板宽度与输入框对齐：max-w-[860px] 居中，两侧留与输入条一致的外边距
    <div data-ai-oplist className="mx-auto mb-2 w-[calc(100%-2rem)] max-w-[860px] shrink-0">
      <div className="overflow-hidden rounded-card border border-line bg-paper/70">
        <div className="flex items-center gap-2 px-2.5 py-1.5">
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label="切换本次操作列表"
            aria-expanded={expanded}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left focus-ring"
          >
            <ChevronDown size={13} className={clsx('shrink-0 text-muted transition', expanded && 'rotate-180')} />
            <span className="truncate text-xs font-medium text-ink">本次操作（{opLogs.length}）</span>
          </button>
          <button
            type="button"
            onClick={() => void undoAllOps()}
            aria-label="撤销本次全部操作"
            title="撤销本次全部操作"
            className="flex shrink-0 items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] text-muted transition hover:border-accent/50 hover:text-accent focus-ring"
          >
            <Undo2 size={11} /> 全部撤销
          </button>
        </div>
        {expanded && (
          <ul className="max-h-40 overflow-y-auto border-t border-line/70">
            {opLogs.map((op) => (
              <li
                key={op.id}
                data-ai-oplist-item
                data-oplog-id={op.id}
                data-oplog-tool={op.tool}
                className="flex items-center gap-2 px-2.5 py-1.5"
              >
                <span className="min-w-0 flex-1 truncate text-[11px] leading-snug text-ink/80" title={op.summary || op.tool}>
                  {op.summary || op.tool}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-muted/70">{timeLabel(op.ts)}</span>
                <button
                  type="button"
                  onClick={() => void undoOp(op.id)}
                  aria-label="撤销这一步"
                  title="撤销这一步"
                  className="shrink-0 rounded-lg p-1 text-muted transition hover:bg-accentsoft hover:text-accent focus-ring"
                >
                  <Undo2 size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
