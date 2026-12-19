// 复习模式：全屏翻卡复习（正面题目 + 我的答案，背面答案/解析/错误原因/反思 + 掌握度）
import { useCallback, useEffect, useRef, useState } from 'react'
import { BookX, ChevronLeft, ChevronRight, X } from 'lucide-react'
import clsx from 'clsx'
import {
  MASTERY_LABELS,
  reasonLabel,
  wrongbookService,
  type WrongCard,
} from '@/core/wrongbook'
import { EmptyState } from '@/components/common/EmptyState'
import { toast } from '@/core/store/toast'
import { formatMyAnswer, WrongQuestionView } from './WrongQuestionView'
import { setReviewModeOpen } from './reviewModeStore'

const MASTERY_ACTIVE_CLASS: Record<0 | 1 | 2, string> = {
  0: 'border-danger/50 bg-danger/10 font-medium text-danger',
  1: 'border-warning bg-warnsoft font-medium text-warning',
  2: 'border-success/50 bg-success/10 font-medium text-success',
}

const FOOTER_BUTTON =
  'flex h-9 items-center gap-1 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-40'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface WrongReviewModeProps {
  open: boolean
  cards: WrongCard[]
  startId?: string | null
  onClose: () => void
  onChanged?: () => void
}

/** 全屏复习模式：翻卡查看答案，可设置掌握度并自动进入下一张 */
export function WrongReviewMode({ open, cards, startId, onClose, onChanged }: WrongReviewModeProps) {
  const [snapshot, setSnapshot] = useState<WrongCard[]>([])
  const [index, setIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [updating, setUpdating] = useState(false)
  const startedRef = useRef(false)

  // 打开时对列表做快照：设置掌握度会更新 nextReviewAt 导致实时列表重排，快照避免当前卡跳动
  useEffect(() => {
    if (!open) {
      startedRef.current = false
      return
    }
    if (startedRef.current) return
    startedRef.current = true
    setSnapshot(cards)
    const startIndex = startId ? cards.findIndex((card) => card.item.id === startId) : -1
    setIndex(startIndex >= 0 ? startIndex : 0)
    setFlipped(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 打开期间锁定页面滚动
  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [open])

  // 通知详情等被覆盖组件临时隐藏，避免同名 aria-label 重复
  useEffect(() => {
    if (!open) return
    setReviewModeOpen(true)
    return () => setReviewModeOpen(false)
  }, [open])

  const total = snapshot.length
  const current = snapshot[index] ?? null

  const goPrev = useCallback(() => {
    setIndex((value) => Math.max(0, value - 1))
    setFlipped(false)
  }, [])

  const goNext = useCallback(() => {
    setIndex((value) => Math.min(Math.max(0, total - 1), value + 1))
    setFlipped(false)
  }, [total])

  const applyMastery = useCallback(
    async (level: 0 | 1 | 2) => {
      const card = snapshot[index]
      if (!card || updating) return
      setUpdating(true)
      try {
        await wrongbookService.setMastery([card.item.id], level)
        toast.success('掌握度已更新')
        onChanged?.()
        if (index < snapshot.length - 1) {
          setIndex(index + 1)
          setFlipped(false)
        } else {
          setFlipped(false)
        }
      } catch (error) {
        toast.error(`更新掌握度失败：${errorMessage(error)}`)
      } finally {
        setUpdating(false)
      }
    },
    [index, onChanged, snapshot, updating],
  )

  // 键盘：Esc 退出、Space 翻面、←/→ 切卡、翻面后 1/2/3 设置掌握度
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key === ' ' || event.key === 'Spacebar') {
        // 焦点在按钮上时交给按钮自身（避免翻面两次）
        if (target instanceof HTMLElement && target.tagName === 'BUTTON') return
        event.preventDefault()
        setFlipped((value) => !value)
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goPrev()
        return
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        goNext()
        return
      }
      if (flipped && (event.key === '1' || event.key === '2' || event.key === '3')) {
        event.preventDefault()
        void applyMastery((Number(event.key) - 1) as 0 | 1 | 2)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [applyMastery, flipped, goNext, goPrev, onClose, open])

  if (!open) return null

  if (!current) {
    return (
      <div data-review-mode className="fixed inset-0 z-50 flex flex-col bg-paper">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
          <button
            type="button"
            onClick={onClose}
            aria-label="退出复习"
            title="退出复习"
            className="flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring"
          >
            <X size={14} aria-hidden="true" />
            退出复习
          </button>
          <div className="min-w-0 flex-1 text-center">
            <p className="text-[13px] font-medium text-ink">复习模式</p>
            <p className="text-[11px] tabular-nums text-muted">没有可复习的错题</p>
          </div>
          <span className="w-[88px]" aria-hidden="true" />
        </header>
        <div className="flex min-h-0 flex-1 items-center justify-center px-4">
          <EmptyState
            icon={BookX}
            title="没有可复习的错题"
            description="先去试卷袋作答，把错题加入错题本再来复习吧。"
            action={{ label: '退出复习', icon: X, onClick: onClose }}
          />
        </div>
      </div>
    )
  }

  const question = current.question
  const item = current.item
  const myAnswer = formatMyAnswer(item.myAnswer, question)

  const masteryButtons = (
    <div className="flex gap-1.5" role="group" aria-label="掌握度">
      {([0, 1, 2] as const).map((level) => (
        <button
          key={level}
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            void applyMastery(level)
          }}
          aria-label={`设为${MASTERY_LABELS[level]}`}
          aria-pressed={item.mastery === level}
          disabled={updating}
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
  )

  return (
    <div data-review-mode className="fixed inset-0 z-50 flex flex-col bg-paper">
      {/* 顶部：退出 / 进度 */}
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
        <button
          type="button"
          onClick={onClose}
          aria-label="退出复习"
          title="退出复习（Esc）"
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring"
        >
          <X size={14} aria-hidden="true" />
          退出复习
        </button>
        <div className="min-w-0 flex-1 text-center">
          <p className="text-[13px] font-medium text-ink">复习模式</p>
          <p className="text-[11px] tabular-nums text-muted">
            第 {index + 1} / {total} 张
          </p>
        </div>
        <span className="w-[88px]" aria-hidden="true" />
      </header>

      {/* 卡片 */}
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4 py-6">
        <div
          data-review-card
          data-review-index={index}
          data-review-flipped={flipped ? 'true' : 'false'}
          role="group"
          aria-label={flipped ? '答案面' : '题目面'}
          onClick={() => setFlipped((value) => !value)}
          className="w-full max-w-[760px] cursor-pointer rounded-card border border-line bg-surface px-6 py-5 shadow-lg"
        >
          <div key={`${index}-${flipped ? 'back' : 'front'}`} className="animate-fade-up space-y-4">
            {flipped ? (
              <>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                  <span className="rounded bg-success/10 px-1.5 py-0.5 text-success">已显示答案</span>
                  <span>点击卡片或按空格返回题目</span>
                </div>

                <WrongQuestionView question={question} showAnswer />

                {item.reason && (
                  <div className="rounded-ctrl border border-line bg-paper px-3 py-2">
                    <p className="mb-1 text-[11px] font-medium text-muted">错误原因</p>
                    <p className="text-[13px] text-ink">{reasonLabel(item.reason)}</p>
                  </div>
                )}

                {item.note && (
                  <div className="rounded-ctrl border border-line bg-paper px-3 py-2">
                    <p className="mb-1 text-[11px] font-medium text-muted">反思笔记</p>
                    <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
                      {item.note}
                    </p>
                  </div>
                )}

                <div className="border-t border-line pt-3">
                  <p className="mb-2 text-[11px] font-medium text-muted">这道题现在掌握得如何？</p>
                  {masteryButtons}
                  <p className="mt-1.5 text-[10px] text-muted">快捷键 1 / 2 / 3</p>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                  <span className="rounded bg-accentsoft px-1.5 py-0.5 text-accent">{MASTERY_LABELS[item.mastery]}</span>
                  {current.due && (
                    <span className="rounded bg-warnsoft px-1.5 py-0.5 text-warning">今日待复习</span>
                  )}
                  <span className="ml-auto">点击卡片或按空格显示答案</span>
                </div>

                <WrongQuestionView question={question} showAnswer={false} />

                <div>
                  <p className="mb-1 text-[11px] font-medium text-muted">我的答案</p>
                  <p className="whitespace-pre-wrap break-words rounded-ctrl border border-line bg-paper px-3 py-2 text-[13px] leading-relaxed text-ink">
                    {myAnswer}
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* 底部：上一张 / 显示答案 / 下一张 */}
      <footer className="flex h-16 shrink-0 items-center gap-3 border-t border-line bg-surface px-4">
        <button type="button" onClick={goPrev} disabled={index <= 0} aria-label="上一张" className={FOOTER_BUTTON}>
          <ChevronLeft size={14} aria-hidden="true" />
          上一张
        </button>
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => setFlipped((value) => !value)}
          aria-label={flipped ? '隐藏答案' : '显示答案'}
          className="flex h-9 items-center rounded-ctrl bg-accent px-4 text-[13px] text-white transition hover:brightness-105 focus-ring"
        >
          {flipped ? '隐藏答案' : '显示答案'}
        </button>
        <div className="flex-1" />
        <button
          type="button"
          onClick={goNext}
          disabled={index >= total - 1}
          aria-label="下一张"
          className={FOOTER_BUTTON}
        >
          下一张
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </footer>
    </div>
  )
}
