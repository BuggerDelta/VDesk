import { memo } from 'react'
import clsx from 'clsx'
import type { Question } from '@/core/types'
import type { WrongCard } from '@/core/wrongbook'
import { MASTERY_LABELS, reasonLabel } from '@/core/wrongbook'
import { splitFillAnswer, questionTypeLabel, stemPreview, typeBadgeClass } from '@/core/utils/questions'
import { fmtTimeShort } from '@/core/utils/files'

export interface WrongCardItemProps {
  card: WrongCard
  selected: boolean
  checked: boolean
  onSelect: (id: string) => void
  onToggleCheck: (id: string, checked: boolean) => void
}

const MASTERY_CLASS: Record<0 | 1 | 2, string> = {
  0: 'bg-danger/10 text-danger',
  1: 'bg-warning/10 text-warning',
  2: 'bg-success/10 text-success',
}

function formatMyAnswer(question: Question, raw?: string): string {
  const text = (raw ?? '').trim()
  if (!text) return '未作答'
  switch (question.type) {
    case 'multiple':
    case 'variant':
      return text.split(',').filter(Boolean).join('、')
    case 'judge':
      return text === 'T' ? '正确' : text === 'F' ? '错误' : text
    case 'fill':
      return splitFillAnswer(text).join(' ｜ ')
    default:
      return text
  }
}

/** 错题列表项：勾选 + 选中 + 题干/我的答案/标签/原因/掌握度/今日待复习 */
export const WrongCardItem = memo(function WrongCardItem({
  card,
  selected,
  checked,
  onSelect,
  onToggleCheck,
}: WrongCardItemProps) {
  const { item, question, due } = card
  const stem = stemPreview(question.stem, 90)
  const stemForLabel = stemPreview(question.stem, 16) || '（无题干）'
  const tags = (item.tags ?? []).slice(0, 3)
  const extraTags = (item.tags ?? []).length - tags.length

  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={selected ? 'true' : undefined}
      data-wrong-card
      data-wrong-id={item.id}
      data-mastery={item.mastery}
      data-due={due ? 'true' : 'false'}
      onClick={() => onSelect(item.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect(item.id)
        }
      }}
      className={clsx(
        'cursor-pointer rounded-card border p-2.5 transition-colors focus-ring',
        selected
          ? 'border-accent bg-accentsoft/50 shadow-sm'
          : 'border-line bg-surface hover:border-accent/50 hover:shadow-sm',
      )}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onToggleCheck(item.id, event.target.checked)}
          onClick={(event) => event.stopPropagation()}
          aria-label={`选择错题 ${stemForLabel}`}
          className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer accent-[color:var(--accent)]"
        />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span className={clsx('rounded px-1.5 py-0.5 text-[11px] font-medium', typeBadgeClass(question.type))}>
              {questionTypeLabel(question.type)}
            </span>
            <span className={clsx('rounded px-1.5 py-0.5 text-[11px] font-medium', MASTERY_CLASS[item.mastery])}>
              {MASTERY_LABELS[item.mastery]}
            </span>
            {due && (
              <span data-wrong-due className="rounded bg-warning/10 px-1.5 py-0.5 text-[11px] font-medium text-warning">
                今日待复习
              </span>
            )}
            <div className="flex-1" />
            <span className="shrink-0 text-[11px] text-muted/70">{fmtTimeShort(item.updatedAt)}</span>
          </div>

          <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink">{stem || '（无题干）'}</p>

          <p className="mt-1 truncate text-[11px] text-muted">
            我的答案：{formatMyAnswer(question, item.myAnswer)}
          </p>

          {(tags.length > 0 || item.reason) && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {item.reason && (
                <span className="rounded bg-paper px-1.5 py-0.5 text-[10px] text-muted ring-1 ring-inset ring-line">
                  {reasonLabel(item.reason)}
                </span>
              )}
              {tags.map((tag) => (
                <span key={tag} className="rounded bg-accentsoft/70 px-1.5 py-0.5 text-[10px] text-accent">
                  {tag}
                </span>
              ))}
              {extraTags > 0 && <span className="text-[10px] text-muted/70">+{extraTags}</span>}
            </div>
          )}
        </div>
      </div>
    </div>
  )
})
