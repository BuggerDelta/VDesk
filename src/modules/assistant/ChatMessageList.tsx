import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Brain, ExternalLink } from 'lucide-react'
import type { ChatAttachment, ChatMessage } from '@/core/types'
import { useAssistantStore } from './store'
import { ToolCallCard } from './ToolCallCard'
import { ProcessPanel } from './ProcessPanel'
import { AttachmentKindIcon } from './AttachmentIcon'

const QUICK_ACTIONS = [
  '帮我整理资料夹',
  '出一份数学复习卷',
  '安排今天的学习计划',
  '把这周的错题整理成笔记',
]

/** AI 头像：每一轮回复只渲染一个（[data-ai-turn] 内恰好 1 个） */
function AssistantAvatar() {
  return (
    <span
      data-ai-avatar
      aria-hidden="true"
      className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-[13px] font-semibold text-accent serif"
    >
      V
    </span>
  )
}

/** 用户消息气泡（不受回合重构影响） */
function UserBubble({ message }: { message: ChatMessage }) {
  return (
    <div data-ai-message data-role="user" className="mb-3 flex gap-2 justify-end">
      <div className="min-w-0 max-w-[85%]">
        <div className="whitespace-pre-wrap break-words rounded-card bg-accent px-3.5 py-2.5 text-sm leading-relaxed text-white">
          {message.content}
          {message.attachments && message.attachments.length > 0 && (
            <div className="mt-1.5 flex flex-wrap justify-end gap-1">
              {message.attachments.map((attachment) => (
                <span
                  key={attachment.kind + ':' + attachment.id}
                  data-ai-message-attachment
                  data-ai-message-attachment-kind={attachment.kind}
                  data-ai-message-attachment-id={attachment.id}
                  title={attachment.name}
                  className="inline-flex max-w-[220px] items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11px] leading-5 text-white/90"
                >
                  <AttachmentKindIcon kind={attachment.kind} size={11} className="shrink-0" />
                  <span className="truncate">{attachment.name}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** 导航类工具（ui_navigate / ui_open）只产出链接，由用户在最终答复下方点击后跳转 */
interface ReplyLink {
  label: string
  to: string
}

function collectReplyLinks(messages: ChatMessage[]): ReplyLink[] {
  const links: ReplyLink[] = []
  const seen = new Set<string>()
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (call.name !== 'ui_navigate' && call.name !== 'ui_open') continue
      const result = call.result as { link?: { label?: unknown; to?: unknown } } | null | undefined
      const link = result?.link
      if (!link || typeof link.to !== 'string') continue
      const rawTo = link.to.trim()
      if (!rawTo) continue
      const to = rawTo.startsWith('#') ? rawTo.slice(1) : rawTo
      if (!to.startsWith('/') || seen.has(to)) continue
      seen.add(to)
      const label = typeof link.label === 'string' && link.label.trim() ? link.label.trim() : '查看相关内容'
      links.push({ label, to })
    }
  }
  return links
}

/**
 * 一轮 AI 回复：一个头像 + 一列内容。
 * 过程（思考 / 工具调用）合并进「处理过程」面板；只有本回合最后一条、且不再请求工具的
 * assistant 消息才作为最终答复气泡展示，中间轮的叙述文本不再渲染。
 */
function AssistantTurn({ messages }: { messages: ChatMessage[] }) {
  const last = messages[messages.length - 1]!
  const hasProcess = messages.some(
    (message) => !!message.reasoning || (message.toolCalls?.length ?? 0) > 0,
  )
  const answerText = !last.toolCalls?.length ? last.content ?? '' : ''
  const hasAnswer = answerText.trim().length > 0
  const replyLinks = collectReplyLinks(messages)

  return (
    <div
      data-ai-message
      data-role="assistant"
      data-ai-turn={messages.length}
      className="mb-3 flex gap-2"
    >
      <AssistantAvatar />
      <div className="min-w-0 flex-1">
        {hasProcess && <ProcessPanel messages={messages} />}
        {hasAnswer ? (
          <div
            data-ai-answer
            className="whitespace-pre-wrap break-words rounded-card bg-paper px-3.5 py-2.5 text-sm leading-relaxed text-ink"
          >
            {answerText}
          </div>
        ) : (
          !hasProcess && (
            <p className="rounded-card bg-paper px-3.5 py-2.5 text-xs text-muted">（没有返回内容）</p>
          )
        )}
        {replyLinks.length > 0 && (
          <div data-ai-reply-links className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {replyLinks.map((link) => (
              <Link
                key={link.to}
                to={link.to}
                data-ai-reply-link={link.to}
                data-ai-reply-link-to={link.to}
                className="inline-flex items-center gap-1 rounded-full border border-line bg-paper/70 px-2 py-0.5 text-[11px] leading-5 text-muted transition hover:border-accent/40 hover:text-accent focus-ring"
              >
                <ExternalLink size={10} className="shrink-0" />
                {link.label}
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function EmptyHint() {
  const send = useAssistantStore((state) => state.send)
  const running = useAssistantStore((state) => state.running)

  return (
    <div className="flex min-h-[400px] flex-col justify-center px-2 py-8">
      <div className="mx-auto w-full max-w-[560px]">
        <p data-ai-empty-title className="text-sm font-medium text-ink">Welcome back, VLearner!</p>
        <p className="mt-1 text-xs leading-relaxed text-muted">
          可以帮你整理资料、出卷、安排学习计划，也能直接操作你的书桌。
        </p>
        <div className="mt-4 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {QUICK_ACTIONS.map((action) => (
            <button
              key={action}
              type="button"
              disabled={running}
              onClick={() => void send(action)}
              className="flex items-center justify-between gap-2 rounded-ctrl border border-line bg-surface px-3 py-2 text-left text-xs text-ink transition hover:border-accent/40 hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="min-w-0 truncate">{action}</span>
              <ArrowRight size={13} className="shrink-0 text-muted/50" />
            </button>
          ))}
        </div>
        <p className="mt-3 text-[11px] text-muted/60">Enter 发送，Shift+Enter 换行；也可以从桌面输入条直接发送。</p>
      </div>
    </div>
  )
}

type DisplayItem =
  | { kind: 'user'; message: ChatMessage }
  | { kind: 'turn'; messages: ChatMessage[] }

/**
 * 按「轮次」分组：一条用户消息之后连续的 assistant 消息（过程轮 + 最终答复）合并成
 * 一个 turn item，只渲染一个头像；用户消息各自成项。
 */
function groupMessages(messages: ChatMessage[]): DisplayItem[] {
  const items: DisplayItem[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      items.push({ kind: 'user', message })
      continue
    }
    if (message.role !== 'assistant') continue
    const last = items[items.length - 1]
    if (last && last.kind === 'turn') last.messages.push(message)
    else items.push({ kind: 'turn', messages: [message] })
  }
  return items
}

/** 消息列表：用户气泡 / AI 轮次（单头像 + 过程面板 + 最终答复）/ 轻量处理中状态。 */
export function ChatMessageList() {
  const messages = useAssistantStore((state) => state.messages)
  const streamingText = useAssistantStore((state) => state.streamingText)
  const streamingReasoning = useAssistantStore((state) => state.streamingReasoning)
  const status = useAssistantStore((state) => state.status)
  const running = useAssistantStore((state) => state.running)
  const roundCalls = useAssistantStore((state) => state.roundCalls)
  const listRef = useRef<HTMLDivElement>(null)
  const liveProcessRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = listRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [messages, streamingText, streamingReasoning, status, roundCalls, running])

  // 实时思考 / 工具过程：内容增长时滚到最底部
  useEffect(() => {
    const element = liveProcessRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [streamingReasoning, roundCalls])

  const visibleMessages = messages.filter((message) => message.role !== 'tool')
  const empty = visibleMessages.length === 0 && roundCalls.length === 0 && !running && !streamingText
  const items = groupMessages(visibleMessages)
  const liveActive = running || !!streamingText || roundCalls.length > 0 || !!streamingReasoning
  const liveStatus = status || '正在生成答复…'

  return (
    <div data-ai-messages ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
      <div className="mx-auto flex w-full max-w-[860px] flex-col">
        {empty && <EmptyHint />}
        {items.map((item) =>
          item.kind === 'user' ? (
            <UserBubble key={item.message.id} message={item.message} />
          ) : (
            <AssistantTurn key={'turn-' + item.messages[0]!.id} messages={item.messages} />
          ),
        )}

        {/* 实时处理区：只放状态 / 思考 / 工具卡，不把流式文本当作回复气泡展示 */}
        {liveActive && (
          <div data-ai-live className="mb-3 pl-9">
            <div className="min-w-0">
              {(streamingReasoning || roundCalls.length > 0) && (
                <div data-ai-live-process className="mb-2 rounded-card border border-line bg-paper/60">
                  <div className="flex items-center gap-1.5 px-3 pt-2 text-[11px] text-muted">
                    <Brain size={12} />
                    {status || (roundCalls.length > 0 ? '正在执行操作…' : '正在思考…')}
                  </div>
                  <div
                    ref={liveProcessRef}
                    data-ai-live-process-body
                    className="max-h-[260px] overflow-y-auto px-3 pb-2 pt-1"
                  >
                    {streamingReasoning && (
                      <p
                        data-ai-reasoning
                        className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted/80"
                      >
                        {streamingReasoning}
                      </p>
                    )}
                    {roundCalls.length > 0 && (
                      <div className="mt-1.5 flex flex-col gap-1.5">
                        {roundCalls.map((call) => (
                          <ToolCallCard key={call.id} call={call} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
              {(running || streamingText) && (
                <div
                  data-ai-streaming
                  className="flex items-center gap-1.5 px-0.5 py-0.5 text-[11px] text-muted"
                >
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                  {liveStatus}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
