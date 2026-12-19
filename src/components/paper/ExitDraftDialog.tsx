// 中途退出三选一确认弹窗（保存草稿并退出 / 不保存并退出 / 取消）
// 使用 role=alertdialog + data-exit-draft，Esc = 取消；遮罩覆盖全屏，确认期间无法误触继续答题
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Loader2 } from 'lucide-react'
import clsx from 'clsx'

export interface ExitDraftDialogProps {
  open: boolean
  /** 已作答题数，用于说明文案 */
  answeredCount?: number
  /** 正在处理（保存 / 丢弃）时禁用全部按钮 */
  busy?: boolean
  onSave: () => void | Promise<void>
  onDiscard: () => void | Promise<void>
  onCancel: () => void
}

export function ExitDraftDialog({
  open,
  answeredCount = 0,
  busy = false,
  onSave,
  onDiscard,
  onCancel,
}: ExitDraftDialogProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!busy) onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    const timer = window.setTimeout(() => cancelRef.current?.focus(), 30)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.clearTimeout(timer)
    }
  }, [open, busy, onCancel])

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/45 p-4 backdrop-blur-[1px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel()
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="exit-draft-title"
        aria-describedby="exit-draft-desc"
        data-exit-draft
        tabIndex={-1}
        className="w-full max-w-[420px] overflow-hidden rounded-card border border-line bg-surface shadow-2xl outline-none animate-fade-up"
      >
        <div className="border-b border-line px-5 py-4">
          <h2 id="exit-draft-title" className="text-base font-semibold text-ink">
            退出作答？
          </h2>
          <p id="exit-draft-desc" className="mt-1 text-xs leading-relaxed text-muted">
            本次作答尚未交卷{answeredCount > 0 ? `，已作答 ${answeredCount} 题` : ''}。请选择退出前如何处理当前草稿：
          </p>
        </div>

        <div className="space-y-2 px-5 py-4">
          <button
            type="button"
            data-exit-save
            disabled={busy}
            onClick={() => void onSave()}
            className="flex w-full flex-col items-start gap-0.5 rounded-ctrl border border-accent/30 bg-accentsoft/60 px-3 py-2 text-left transition hover:border-accent focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="flex items-center gap-1.5 text-[13px] font-medium text-accent">
              {busy && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
              保存草稿并退出
            </span>
            <span className="text-[11px] leading-relaxed text-muted">保留当前作答，下次进入可以继续作答。</span>
          </button>

          <button
            type="button"
            data-exit-discard
            disabled={busy}
            onClick={() => void onDiscard()}
            className="flex w-full flex-col items-start gap-0.5 rounded-ctrl border border-line bg-paper px-3 py-2 text-left transition hover:border-danger focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="text-[13px] font-medium text-danger">不保存并退出</span>
            <span className="text-[11px] leading-relaxed text-muted">丢弃本次作答，下次进入为空白的新作答。</span>
          </button>

          <button
            ref={cancelRef}
            type="button"
            data-exit-cancel
            disabled={busy}
            onClick={onCancel}
            className={clsx(
              'w-full rounded-ctrl border border-line bg-surface px-3 py-2 text-[13px] text-ink transition hover:bg-paper focus-ring',
              'disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            取消
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
