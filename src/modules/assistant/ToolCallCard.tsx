import { useState } from 'react'
import { ChevronDown, Wrench } from 'lucide-react'
import clsx from 'clsx'
import type { ToolCallRecord } from '@/core/types'
import { toolPackOf } from '@/core/ai/registry'
import { toolPackLabel } from '@/core/ai/permission'

const STATUS_META: Record<ToolCallRecord['status'], { label: string; className: string }> = {
  pending: { label: '等待中', className: 'bg-paper text-muted' },
  running: { label: '运行中', className: 'bg-blue/10 text-blue' },
  awaiting_confirm: { label: '等待确认', className: 'bg-warning/10 text-warning' },
  awaiting_answer: { label: '等待你回复', className: 'bg-warning/10 text-warning' },
  done: { label: '完成', className: 'bg-success/10 text-success' },
  failed: { label: '失败', className: 'bg-danger/10 text-danger' },
  rejected: { label: '已取消', className: 'bg-paper text-muted' },
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? ''
  } catch {
    return String(value)
  }
}

function compactValue(value: unknown): string {
  const text = typeof value === 'string' ? value : stringify(value)
  return text.length > 24 ? text.slice(0, 24) + '…' : text
}

function summarizeArgs(args: Record<string, unknown> | undefined): string {
  const entries = Object.entries(args ?? {})
  if (entries.length === 0) return '无参数'
  const text = entries.map(([key, value]) => key + '=' + compactValue(value)).join(' · ')
  return text.length > 64 ? text.slice(0, 64) + '…' : text
}

function summarizeResult(call: ToolCallRecord): string {
  const text = stringify(call.result)
  return text.length > 200 ? text.slice(0, 200) + '…' : text
}

/** 过程正文只保留尾部，避免长流式输出撑爆卡片 */
function tail(text: string | undefined, limit = 800): string {
  if (!text) return ''
  return text.length > limit ? '…' + text.slice(-limit) : text
}

/**
 * 单次工具调用卡片：默认收起，只显示工具名 / 状态 / 一行参数摘要；
 * 点击展开参数与结果（结果摘要 ≤200 字）。
 */
export function ToolCallCard({ call }: { call: ToolCallRecord }) {
  const [expanded, setExpanded] = useState(false)
  const meta = STATUS_META[call.status] ?? STATUS_META.pending
  const isActive =
    call.status === 'pending' ||
    call.status === 'running' ||
    call.status === 'awaiting_confirm' ||
    call.status === 'awaiting_answer'

  return (
    <div
      data-ai-tool-call
      data-tool-name={call.name}
      data-tool-status={call.status}
      data-tool-expanded={expanded ? 'on' : 'off'}
      className="overflow-hidden rounded-ctrl border border-line bg-paper/70"
    >
      <button
        type="button"
        data-tool-toggle
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-label={expanded ? '收起工具调用详情' : '展开工具调用详情'}
        title={expanded ? '收起工具调用详情' : '展开工具调用详情'}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition hover:bg-paper focus-ring"
      >
        <Wrench size={12} className="shrink-0 text-muted" />
        <span className="shrink-0 font-mono text-[11px] text-ink">{call.name}</span>
        <span
          data-tool-pack={toolPackOf(call.name)}
          title={'工具包：' + toolPackLabel(toolPackOf(call.name))}
          className="shrink-0 rounded-full bg-accentsoft px-1.5 py-0.5 text-[10px] text-accent"
        >
          {toolPackLabel(toolPackOf(call.name))}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted">{summarizeArgs(call.args)}</span>
        <span className={clsx('flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]', meta.className)}>
          <span className={clsx('h-1.5 w-1.5 rounded-full bg-current', isActive && 'animate-pulse')} />
          {meta.label}
        </span>
        <ChevronDown size={12} className={clsx('shrink-0 text-muted transition', expanded && 'rotate-180')} />
      </button>
      {call.live && (
        <div
          data-tool-live
          data-tool-live-chars={String((call.live.text ?? '').length)}
          className="border-t border-line/70 px-2.5 py-1.5 text-[11px] leading-relaxed"
        >
          <p data-tool-stage className="flex items-center gap-1.5 text-muted">
            <span className={clsx('h-1.5 w-1.5 shrink-0 rounded-full bg-accent', isActive && 'animate-pulse')} />
            <span className="min-w-0 flex-1 truncate">{call.live.stage ?? (isActive ? '执行中…' : '已完成')}</span>
          </p>
          {call.live.reasoning ? (
            <pre
              data-tool-live-reasoning
              className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-muted"
            >
              {tail(call.live.reasoning)}
            </pre>
          ) : null}
          {call.live.text ? (
            <pre
              data-tool-live-text
              className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-ink/75"
            >
              {tail(call.live.text)}
            </pre>
          ) : null}
        </div>
      )}
      {expanded && (
        <div className="border-t border-line/70 px-2.5 py-2 text-[11px] leading-relaxed">
          <p className="text-muted">参数</p>
          <pre className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-ink/80">
            {JSON.stringify(call.args ?? {}, null, 2)}
          </pre>
          <p className="mt-2 text-muted">结果</p>
          {call.status === 'failed' || call.status === 'rejected' ? (
            <p className="mt-0.5 break-words text-danger">{call.error || '执行失败'}</p>
          ) : call.result !== undefined ? (
            <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-ink/80">
              {summarizeResult(call)}
            </pre>
          ) : (
            <p className="mt-0.5 text-muted">{isActive ? '执行中…' : '无返回内容'}</p>
          )}
        </div>
      )}
    </div>
  )
}
