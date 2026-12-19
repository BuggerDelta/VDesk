import { useEffect, useMemo, useRef, useState } from 'react'
import { Brain, ChevronDown, ChevronRight } from 'lucide-react'
import clsx from 'clsx'
import type { ChatMessage } from '@/core/types'
import { ToolCallCard } from './ToolCallCard'

/** 思考收起态摘要长度（约 40 字） */
const THOUGHT_PREVIEW_CHARS = 40

function uniqueToolNames(messages: ChatMessage[]): string[] {
  const names: string[] = []
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (!names.includes(call.name)) names.push(call.name)
    }
  }
  return names
}

/** 单条思考：默认收起为一行摘要，点击 / 回车展开完整内容。 */
function ThoughtRow({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const textRef = useRef<HTMLSpanElement>(null)
  // 展开完整思考后，把父级「处理过程」滚动区跟到最下方（需求：思考过程自动滚动至最底部）
  useEffect(() => {
    if (!expanded) return
    const scroller = textRef.current?.closest('[data-ai-process-scroll]')
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  }, [expanded])
  const normalized = text.replace(/\s+/g, ' ').trim()
  const truncated = normalized.length > THOUGHT_PREVIEW_CHARS
  const preview = truncated ? normalized.slice(0, THOUGHT_PREVIEW_CHARS) + '…' : normalized
  const toggle = () => setExpanded((value) => !value)

  return (
    <div data-ai-thought data-ai-thought-expanded={expanded ? 'on' : 'off'} className="mt-1 flex items-start gap-1.5">
      <Brain size={12} className="mt-[3px] shrink-0 text-accent/70" />
      <p
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-label={expanded ? '收起完整思考' : '展开完整思考'}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            toggle()
          }
        }}
        title={expanded ? '收起思考' : '展开完整思考'}
        className={clsx(
          'min-w-0 flex-1 cursor-pointer whitespace-pre-wrap break-words rounded-sm text-xs leading-relaxed text-muted/90 transition hover:text-ink/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/40',
          !expanded && 'line-clamp-1',
        )}
      >
        <span className="text-[11px] text-muted/70">思考 · </span>
        <span ref={textRef} data-ai-thought-text>{expanded ? text : preview}</span>
      </p>
    </div>
  )
}

export interface ProcessPanelProps {
  /** 同一轮对话内连续的 assistant 消息（每轮 = 一次思考 + 工具调用） */
  messages: ChatMessage[]
}

/**
 * 「处理过程」折叠面板：把模型的简略思考与工具调用合并成一条时间线。
 * 默认收起，标题行汇总思考轮数与工具数量；中间轮次的叙述性 content 不再展示。
 */
export function ProcessPanel({ messages }: ProcessPanelProps) {
  const [open, setOpen] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const rounds = useMemo(
    () => messages.filter((message) => !!message.reasoning || (message.toolCalls?.length ?? 0) > 0),
    [messages],
  )
  const names = useMemo(() => uniqueToolNames(messages), [messages])
  const toolCount = useMemo(
    () => messages.reduce((sum, message) => sum + (message.toolCalls?.length ?? 0), 0),
    [messages],
  )
  const thoughtCount = rounds.filter((message) => !!message.reasoning).length
  const summaryParts: string[] = []
  if (thoughtCount > 0) summaryParts.push('思考 ' + thoughtCount + ' 轮')
  if (toolCount > 0) summaryParts.push('调用 ' + toolCount + ' 个工具')
  const summary = summaryParts.length > 0 ? summaryParts.join(' · ') : '处理过程'

  // 展开或过程内容变化时，把思考 / 工具时间线滚到最底部
  useEffect(() => {
    if (!open) return
    const element = bodyRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [open, rounds])

  return (
    <div data-ai-process data-ai-process-open={open ? 'on' : 'off'} className="mb-2 overflow-hidden rounded-card border border-line bg-paper/60">
      <button
        type="button"
        data-ai-process-toggle
        aria-expanded={open}
        aria-label={open ? '收起处理过程' : '展开处理过程'}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-accentsoft/40 focus-ring"
      >
        {open ? (
          <ChevronDown size={12} className="shrink-0 text-muted" />
        ) : (
          <ChevronRight size={12} className="shrink-0 text-muted" />
        )}
        <span data-ai-process-summary className="shrink-0 text-[11px] font-medium text-ink/70">
          {summary}
        </span>
        {names.length > 0 && (
          <span className="min-w-0 truncate font-mono text-[10px] text-muted/70">
            {names.slice(0, 4).join(' · ')}
            {names.length > 4 ? ' 等' : ''}
          </span>
        )}
      </button>

      {open && (
        <div data-ai-process-body className="border-t border-line/70 px-3 pb-2.5 pt-2">
          <div
            ref={bodyRef}
            data-ai-process-scroll
            className="max-h-[260px] overflow-y-auto pr-0.5"
          >
            {rounds.map((message, index) => (
              <div
                key={message.id}
                data-ai-process-round={index + 1}
                className={clsx(index > 0 && 'mt-2 border-t border-line/60 pt-2')}
              >
                {message.reasoning && <ThoughtRow text={message.reasoning} />}
                {(message.toolCalls?.length ?? 0) > 0 && (
                  <div className="mt-1.5 flex flex-col gap-1.5">
                    {message.toolCalls!.map((call) => (
                      <ToolCallCard key={call.id} call={call} />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
