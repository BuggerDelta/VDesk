// 作答页左侧题号导航（只列非 material 题目；已答实心 / 未答空心 / 当前高亮 / 已标记角标）
import { Flag } from 'lucide-react'
import clsx from 'clsx'
import type { PaperItem } from '@/core/papers'

export interface AnswerNavProps {
  items: PaperItem[]
  activeId: string | null
  answeredIds: Set<string>
  flaggedIds: ReadonlySet<string>
  onJump: (questionId: string) => void
  className?: string
}

export function AnswerNav({ items, activeId, answeredIds, flaggedIds, onJump, className }: AnswerNavProps) {
  return (
    <aside
      data-answer-nav
      aria-label="题号导航"
      className={clsx(
        'hidden w-[136px] shrink-0 flex-col gap-2 overflow-y-auto border-r border-line bg-paper/70 px-3 py-4 sm:flex',
        className,
      )}
    >
      <p className="text-[12px] font-medium text-ink">答题卡</p>
      <p className="text-[11px] tabular-nums text-muted">
        已答 {answeredIds.size} / {items.length}
      </p>

      <div className="mt-1 grid grid-cols-3 gap-1.5">
        {items.map((item) => {
          const index = item.index ?? 0
          const answered = answeredIds.has(item.question.id)
          const active = activeId === item.question.id
          const flagged = flaggedIds.has(item.question.id)
          return (
            <button
              key={item.question.id}
              type="button"
              onClick={() => onJump(item.question.id)}
              data-question-id={item.question.id}
              data-flagged={flagged ? 'true' : undefined}
              aria-label={`跳到第 ${index} 题`}
              aria-current={active ? 'true' : undefined}
              title={`第 ${index} 题${answered ? '（已答）' : '（未答）'}${flagged ? '（已标记）' : ''}`}
              className={clsx(
                'relative flex h-9 items-center justify-center rounded-ctrl border text-[13px] tabular-nums transition-colors focus-ring',
                answered
                  ? 'border-accent bg-accent text-white hover:brightness-105'
                  : 'border-line bg-surface text-muted hover:border-accent hover:text-accent',
                active && 'ring-2 ring-accent ring-offset-1 ring-offset-paper',
              )}
            >
              {index}
              {flagged && (
                <span
                  aria-hidden="true"
                  className="absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-warning text-white shadow-sm"
                >
                  <Flag size={8} fill="currentColor" />
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div className="mt-2 space-y-1 border-t border-line/70 pt-2 text-[10px] text-muted">
        <p className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-accent" aria-hidden="true" />
          已答
        </p>
        <p className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm border border-line bg-surface" aria-hidden="true" />
          未答
        </p>
        <p className="flex items-center gap-1.5">
          <span
            className="inline-flex h-2.5 w-2.5 items-center justify-center rounded-full bg-warning text-white"
            aria-hidden="true"
          >
            <Flag size={7} fill="currentColor" />
          </span>
          已标记
        </p>
      </div>
    </aside>
  )
}
