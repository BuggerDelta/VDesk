import { useState } from 'react'
import clsx from 'clsx'
import { HelpCircle, SkipForward } from 'lucide-react'
import type { PendingAsk } from './store'

export interface AskCardProps {
  pending: PendingAsk
  onAnswer: (text: string, selected: string[]) => void
  onSkip: () => void
}

/**
 * AI 提问卡（工具 ui_ask_user）：一个问题 + 可选选项 + 可选自由输入。
 * 点选项后可再补充文字；单选选项再次点击取消。跳过等价于 CANCELLED。
 */
export function AskCard({ pending, onAnswer, onSkip }: AskCardProps) {
  const { request } = pending
  const options = request.options ?? []
  const allowText = request.allowText !== false
  const multiSelect = request.multiSelect === true
  const [selected, setSelected] = useState<string[]>([])
  const [text, setText] = useState('')

  const toggleOption = (label: string) => {
    setSelected((prev) => {
      if (multiSelect) return prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label]
      return prev[0] === label ? [] : [label]
    })
  }

  const canSubmit = selected.length > 0 || text.trim().length > 0
  const submit = () => {
    if (!canSubmit) return
    onAnswer(text.trim(), selected)
  }

  return (
    <div
      data-ai-ask
      role="dialog"
      aria-label="AI 向你提问"
      className="mx-6 mb-2 shrink-0 rounded-card border-2 border-accent/60 bg-surface p-3 shadow-sm animate-fade-up"
    >
      <div className="flex items-center gap-2 text-sm font-medium text-ink">
        <HelpCircle size={15} className="shrink-0 text-accent" />
        <span data-ai-ask-header className="min-w-0 truncate">{request.header || '需要你的选择'}</span>
        <span className="shrink-0 rounded-full bg-accentsoft px-1.5 py-0.5 text-[10px] text-accent">
          {multiSelect ? '可多选' : '单选'}
        </span>
      </div>
      <p data-ai-ask-question className="mt-1.5 text-sm leading-relaxed text-ink">
        {request.question}
      </p>
      {options.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="选项">
          {options.map((option) => {
            const active = selected.includes(option)
            return (
              <button
                key={option}
                type="button"
                data-ai-ask-option={option}
                aria-pressed={active}
                onClick={() => toggleOption(option)}
                className={clsx(
                  'rounded-ctrl border px-3 py-1.5 text-sm transition focus-ring',
                  active
                    ? 'border-accent bg-accentsoft text-ink'
                    : 'border-line bg-paper text-ink/80 hover:border-accent/50 hover:bg-paper',
                )}
              >
                {option}
              </button>
            )
          })}
        </div>
      )}
      {allowText && (
        <textarea
          data-ai-ask-input
          aria-label="自定义回复"
          rows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
          placeholder={options.length > 0 ? '也可以用自己的话补充（Enter 发送，Shift+Enter 换行）' : '输入你的回复（Enter 发送，Shift+Enter 换行）'}
          className="mt-2 w-full resize-none rounded-ctrl border border-line bg-paper px-2.5 py-2 text-sm leading-relaxed text-ink outline-none transition focus:border-accent focus-ring"
        />
      )}
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onSkip}
          aria-label="跳过问题"
          className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1.5 text-xs text-muted transition hover:bg-paper focus-ring"
        >
          <SkipForward size={12} /> 跳过
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={!canSubmit}
          aria-label="提交回复"
          className="rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          发送回复
        </button>
      </div>
    </div>
  )
}
