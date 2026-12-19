// 错题详情：掌握度 / 我的答案 / 题目与答案 / 错误原因 / 反思笔记（自动保存）/ 标签 / 复习信息 / 删除
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Check, Loader2, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { WrongReason } from '@/core/types'
import {
  MASTERY_LABELS,
  WRONG_REASONS,
  reasonLabel,
  wrongbookService,
  type WrongCard,
} from '@/core/wrongbook'
import { fmtTime } from '@/core/utils/files'
import { questionTypeLabel, typeBadgeClass } from '@/core/utils/questions'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { TagInput } from '@/components/common/TagInput'
import { toast } from '@/core/store/toast'
import { formatMyAnswer, WrongQuestionView } from './WrongQuestionView'
import { AddToPlanButton } from '@/modules/vdesk/study/AddToPlanButton'
import { previewText } from '@/modules/vdesk/study/useStudyDesk'
import { isReviewModeOpen, subscribeReviewMode } from './reviewModeStore'

type NoteStatus = 'idle' | 'saving' | 'saved' | 'error'

const NOTE_DEBOUNCE_MS = 600

const MASTERY_BADGE_CLASS: Record<0 | 1 | 2, string> = {
  0: 'border-danger/30 bg-danger/10 text-danger',
  1: 'border-warning/40 bg-warnsoft text-warning',
  2: 'border-success/30 bg-success/10 text-success',
}

const MASTERY_ACTIVE_CLASS: Record<0 | 1 | 2, string> = {
  0: 'border-danger/50 bg-danger/10 font-medium text-danger',
  1: 'border-warning bg-warnsoft font-medium text-warning',
  2: 'border-success/50 bg-success/10 font-medium text-success',
}

const selectClass =
  'h-9 w-full rounded-ctrl border border-line bg-paper px-2.5 text-[13px] text-ink outline-none transition-colors focus:border-accent focus:bg-surface focus-ring'
const textareaClass =
  'w-full resize-y rounded-ctrl border border-line bg-paper px-3 py-2.5 text-[13px] leading-relaxed text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface WrongDetailProps {
  card: WrongCard
  onChanged?: () => void
  onRemove?: (id: string) => void
}

/** 错题详情（右栏）：反思笔记 600ms 自动保存，其余修改立即写库 */
export function WrongDetail({ card, onChanged, onRemove }: WrongDetailProps) {
  const item = card.item
  const question = card.question
  const cardId = item.id

  const [note, setNote] = useState(item.note ?? '')
  const [noteStatus, setNoteStatus] = useState<NoteStatus>('idle')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [masterySaving, setMasterySaving] = useState(false)
  /** 全屏复习打开时详情被遮住，临时不可见，避免同名 aria-label 重复命中 */
  const reviewOpen = useSyncExternalStore(subscribeReviewMode, isReviewModeOpen)

  const noteTimerRef = useRef<number | null>(null)
  const noteRef = useRef(note)
  noteRef.current = note
  const activeCardIdRef = useRef(cardId)
  activeCardIdRef.current = cardId
  const pendingNoteCardIdRef = useRef<string | null>(null)

  const saveNote = useCallback(
    async (targetId: string, value: string) => {
      if (targetId === activeCardIdRef.current) setNoteStatus('saving')
      try {
        await wrongbookService.updateWrongItem(targetId, { note: value })
        if (targetId === activeCardIdRef.current) setNoteStatus('saved')
        onChanged?.()
      } catch (error) {
        if (targetId === activeCardIdRef.current) {
          setNoteStatus('error')
          toast.error(`笔记保存失败：${errorMessage(error)}`)
        }
      }
    },
    [onChanged],
  )

  const scheduleNoteSave = useCallback(
    (targetId: string, value: string) => {
      if (noteTimerRef.current !== null) window.clearTimeout(noteTimerRef.current)
      pendingNoteCardIdRef.current = targetId
      setNoteStatus('saving')
      noteTimerRef.current = window.setTimeout(() => {
        noteTimerRef.current = null
        pendingNoteCardIdRef.current = null
        void saveNote(targetId, value)
      }, NOTE_DEBOUNCE_MS)
    },
    [saveNote],
  )

  // 切换卡片 / 卸载前：先把上一张卡未落盘的笔记立即保存
  useEffect(() => {
    return () => {
      if (noteTimerRef.current !== null) {
        window.clearTimeout(noteTimerRef.current)
        noteTimerRef.current = null
        const pendingId = pendingNoteCardIdRef.current
        pendingNoteCardIdRef.current = null
        if (pendingId) {
          void wrongbookService.updateWrongItem(pendingId, { note: noteRef.current }).catch(() => undefined)
        }
      }
    }
  }, [cardId])

  // 切换卡片时重置本地笔记与保存状态
  useEffect(() => {
    setNote(item.note ?? '')
    setNoteStatus('idle')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId])

  async function handleReasonChange(value: string) {
    const reason = value === '' ? null : (value as WrongReason)
    try {
      await wrongbookService.updateWrongItem(item.id, { reason })
      toast.success('已保存错误原因')
      onChanged?.()
    } catch (error) {
      toast.error(`保存错误原因失败：${errorMessage(error)}`)
    }
  }

  async function handleTagsChange(tags: string[]) {
    try {
      await wrongbookService.updateWrongItem(item.id, { tags })
      onChanged?.()
    } catch (error) {
      toast.error(`标签保存失败：${errorMessage(error)}`)
    }
  }

  async function handleMastery(next: 0 | 1 | 2) {
    if (masterySaving) return
    setMasterySaving(true)
    try {
      await wrongbookService.setMastery([item.id], next)
      toast.success('掌握度已更新')
      onChanged?.()
    } catch (error) {
      toast.error(`更新掌握度失败：${errorMessage(error)}`)
    } finally {
      setMasterySaving(false)
    }
  }

  async function confirmDelete() {
    if (deleting) return
    setDeleting(true)
    try {
      await wrongbookService.removeWrongItems([item.id])
      toast.success('已删除错题')
      setDeleteOpen(false)
      onRemove?.(item.id)
    } catch (error) {
      toast.error(`删除失败：${errorMessage(error)}`)
    } finally {
      setDeleting(false)
    }
  }

  const noteStatusNode =
    noteStatus === 'saving' ? (
      <>
        <Loader2 size={11} className="animate-spin" aria-hidden="true" />
        保存中…
      </>
    ) : noteStatus === 'saved' ? (
      <>
        <Check size={11} aria-hidden="true" />
        已保存
      </>
    ) : noteStatus === 'error' ? (
      <>
        <span>保存失败</span>
        <button
          type="button"
          onClick={() => void saveNote(item.id, noteRef.current)}
          aria-label="重试保存笔记"
          className="underline underline-offset-2 transition hover:text-ink focus-ring"
        >
          重试
        </button>
      </>
    ) : (
      '自动保存'
    )

  return (
    <>
      <div
        data-wrong-detail
        data-wrong-detail-id={item.id}
        aria-hidden={reviewOpen || undefined}
        style={reviewOpen ? { visibility: 'hidden' } : undefined}
        className="flex min-h-0 flex-col overflow-y-auto bg-paper"
      >
        <div className="space-y-4 px-4 py-4">
          {/* 顶部徽章 + 删除 */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={clsx(
                'rounded-full border px-2 py-0.5 text-[11px] font-medium',
                MASTERY_BADGE_CLASS[item.mastery],
              )}
            >
              {MASTERY_LABELS[item.mastery]}
            </span>
            <span className={clsx('rounded px-1.5 py-0.5 text-[11px]', typeBadgeClass(question.type))}>
              {questionTypeLabel(question.type)}
            </span>
            {item.reason && (
              <span className="rounded bg-paper px-1.5 py-0.5 text-[11px] text-muted">
                {reasonLabel(item.reason)}
              </span>
            )}
            {card.due && (
              <span className="rounded bg-warnsoft px-1.5 py-0.5 text-[11px] text-warning">今日待复习</span>
            )}
            <div className="flex-1" />
            <AddToPlanButton kind="wrong" sourceId={item.id} title={previewText(question.stem ?? '', 30)} className="h-7 text-[12px]" />
            <button
              type="button"
              onClick={() => setDeleteOpen(true)}
              aria-label="删除错题"
              title="删除错题"
              className="flex h-7 items-center gap-1 rounded-ctrl border border-danger/40 bg-surface px-2 text-[12px] text-danger transition-colors hover:bg-danger/10 focus-ring"
            >
              <Trash2 size={13} aria-hidden="true" />
              删除
            </button>
          </div>

          {/* 我的答案 */}
          <section>
            <SectionLabel>我的答案</SectionLabel>
            <p className="whitespace-pre-wrap break-words rounded-ctrl border border-line bg-surface px-3 py-2 text-[13px] leading-relaxed text-ink">
              {formatMyAnswer(item.myAnswer, question)}
            </p>
          </section>

          {/* 题目 + 正确答案 + 解析 */}
          <section>
            <SectionLabel>题目</SectionLabel>
            <div className="rounded-ctrl border border-line bg-surface px-3 py-3">
              <WrongQuestionView question={question} showAnswer />
            </div>
          </section>

          {/* 错误原因 */}
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-muted">错误原因</span>
            <select
              aria-label="错误原因"
              value={item.reason ?? ''}
              onChange={(event) => void handleReasonChange(event.target.value)}
              className={selectClass}
            >
              <option value="">未标注</option>
              {WRONG_REASONS.map((reason) => (
                <option key={reason.value} value={reason.value}>
                  {reason.label}
                </option>
              ))}
            </select>
          </label>

          {/* 反思笔记 */}
          <section>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <span className="text-[11px] font-medium text-muted">反思笔记</span>
              <span
                data-note-status
                role="status"
                aria-live="polite"
                className={clsx(
                  'flex items-center gap-1 text-[11px]',
                  noteStatus === 'error'
                    ? 'text-danger'
                    : noteStatus === 'saved'
                      ? 'text-success'
                      : 'text-muted',
                )}
              >
                {noteStatusNode}
              </span>
            </div>
            <textarea
              aria-label="反思笔记"
              rows={5}
              value={note}
              onChange={(event) => {
                const value = event.target.value
                setNote(value)
                scheduleNoteSave(item.id, value)
              }}
              placeholder="记录错因、正确思路、易错点…"
              className={textareaClass}
            />
            <p className="mt-1 text-[11px] text-muted">支持 BBCode，富文本在 D7 升级</p>
          </section>

          {/* 知识点标签 */}
          <section>
            <SectionLabel>知识点标签</SectionLabel>
            <TagInput
              value={item.tags}
              onChange={(next) => void handleTagsChange(next)}
              ariaLabel="添加错题标签"
              placeholder="输入知识点后按 Enter"
              maxTags={20}
            />
          </section>

          {/* 掌握度 */}
          <section>
            <SectionLabel>掌握度</SectionLabel>
            <div className="flex gap-1.5" role="group" aria-label="掌握度">
              {([0, 1, 2] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => void handleMastery(level)}
                  aria-label={`设为${MASTERY_LABELS[level]}`}
                  aria-pressed={item.mastery === level}
                  disabled={masterySaving}
                  className={clsx(
                    'h-9 flex-1 rounded-ctrl border text-[12px] transition-colors focus-ring disabled:cursor-not-allowed disabled:opacity-60',
                    item.mastery === level
                      ? MASTERY_ACTIVE_CLASS[level]
                      : 'border-line bg-surface text-muted hover:border-accent hover:text-accent',
                  )}
                >
                  {MASTERY_LABELS[level]}
                </button>
              ))}
            </div>
          </section>

          {/* 复习信息 */}
          <section>
            <SectionLabel>复习信息</SectionLabel>
            <div className="grid grid-cols-3 gap-2 rounded-ctrl border border-line bg-surface px-3 py-2 text-center">
              <div>
                <p className="text-[10px] text-muted">复习次数</p>
                <p className="text-[13px] tabular-nums text-ink">{item.reviewCount} 次</p>
              </div>
              <div>
                <p className="text-[10px] text-muted">上次复习</p>
                <p className="text-[12px] tabular-nums text-ink">
                  {item.lastReviewedAt ? fmtTime(item.lastReviewedAt) : '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-muted">下次复习</p>
                <p className="text-[12px] tabular-nums text-ink">
                  {item.nextReviewAt ? fmtTime(item.nextReviewAt) : '—'}
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title="删除这道错题？"
        message="删除后不可恢复。"
        confirmLabel="删除"
        cancelLabel="取消"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteOpen(false)}
      />
    </>
  )
}

function SectionLabel({ children }: { children: string }) {
  return <p className="mb-1 text-[11px] font-medium text-muted">{children}</p>
}
