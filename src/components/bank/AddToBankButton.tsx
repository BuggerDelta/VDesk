// 一键入库按钮：把题目（大题连同子项）存入题库，并提示「已入库」
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { BookPlus, Check, Loader2 } from 'lucide-react'
import clsx from 'clsx'
import type { Question } from '@/core/types'
import { bankRepo } from '@/core/db/repos'
import { addQuestionToBank } from '@/core/bank'
import { toast } from '@/core/store/toast'

export interface AddToBankButtonProps {
  question: Question
  /** 入库来源说明（默认「手动入库」） */
  source?: string
  /** sm 用于卡片 / 答题页，md 用于编辑器底部 */
  size?: 'sm' | 'md'
  className?: string
  label?: string
  /** 入库成功（非重复）后的回调 */
  onAdded?: () => void
}

/** 是否已入库（按来源题 id 判重） */
export function useBankedItem(questionId: string) {
  return useLiveQuery(() => bankRepo.findByOrigin(questionId), [questionId])
}

/**
 * 加入题库按钮：
 * - 已入库时展示只读的「已入库」状态（data-bank-state="added"）
 * - 点击调用 addQuestionToBank，后端按 originQuestionId 判重；重复时 toast 提示
 * - 答题 / 结果 / 试卷卡片均可挂载，视觉与现有 smallButton 一致
 */
export function AddToBankButton({
  question,
  source = '手动入库',
  size = 'sm',
  className,
  label = '加入题库',
  onAdded,
}: AddToBankButtonProps) {
  const existing = useBankedItem(question.id)
  const [busy, setBusy] = useState(false)
  const added = !!existing
  const bankState = added ? 'added' : busy ? 'saving' : 'idle'

  async function handleClick(event: React.MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (added || busy) return
    setBusy(true)
    try {
      const result = await addQuestionToBank(question, { source })
      if (result.duplicate) {
        toast.info('该题已在题库中，无需重复入库')
      } else {
        toast.success('已加入题库')
        onAdded?.()
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      toast.error(`加入题库失败：${message}`)
    } finally {
      setBusy(false)
    }
  }

  const sizeClass =
    size === 'md'
      ? 'h-8 gap-1.5 rounded-ctrl px-2.5 text-[12px]'
      : 'h-7 gap-1 rounded-ctrl px-2 text-[11px]'

  return (
    <button
      type="button"
      data-add-to-bank
      data-question-id={question.id}
      data-bank-state={bankState}
      data-bank-duplicate={added ? 'true' : undefined}
      aria-label={added ? '已加入题库' : label}
      title={added ? `已在题库中${existing?.source ? `（${existing.source}）` : ''}` : label}
      aria-disabled={added || busy}
      disabled={busy}
      onClick={handleClick}
      className={clsx(
        'inline-flex shrink-0 items-center border transition-colors focus-ring',
        sizeClass,
        added
          ? 'cursor-default border-success/40 bg-successsoft text-success'
          : 'border-line bg-surface text-muted hover:border-accent hover:text-accent disabled:cursor-wait disabled:opacity-60',
        className,
      )}
    >
      {busy ? (
        <Loader2 size={size === 'md' ? 14 : 12} className="animate-spin" aria-hidden="true" />
      ) : added ? (
        <Check size={size === 'md' ? 14 : 12} aria-hidden="true" />
      ) : (
        <BookPlus size={size === 'md' ? 14 : 12} aria-hidden="true" />
      )}
      {added ? '已入库' : label}
    </button>
  )
}
