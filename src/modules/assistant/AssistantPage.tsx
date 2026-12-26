import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, AlertTriangle, Info, MessageSquare, MessageSquarePlus, X } from 'lucide-react'
import { consumeAssistantRequest, subscribeAssistant } from '@/core/ai'
import { useAssistantStore } from './store'
import { AskCard } from './AskCard'
import { ChatSidebar } from './ChatSidebar'
import { ChatMessageList } from './ChatMessageList'
import { OperationList } from './OperationList'
import { AIComposer } from './AIComposer'
import { SideDrawer } from '@/components/common/SideDrawer'

function describeArgs(args: Record<string, unknown> | undefined): string {
  const entries = Object.entries(args ?? {})
  if (entries.length === 0) return '（无参数）'
  return entries.map(([key, value]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return key + ' = ' + (text.length > 80 ? text.slice(0, 80) + '…' : text)
  }).join('\n')
}

/** AI 助手独立页面：左侧会话栏，右侧对话主区（消息 / 本次操作 / 输入）。 */
export function AssistantPage() {
  const navigate = useNavigate()
  // 手机端（<768px）：会话栏改为抽屉；桌面端仍为左侧固定 260px 会话栏
  const [chatOpen, setChatOpen] = useState(false)
  const chats = useAssistantStore((state) => state.chats)
  const activeChatId = useAssistantStore((state) => state.activeChatId)
  const demoMode = useAssistantStore((state) => state.demoMode)
  const error = useAssistantStore((state) => state.error)
  const pendingConfirm = useAssistantStore((state) => state.pendingConfirm)
  const pendingAsk = useAssistantStore((state) => state.pendingAsk)
  const loadChats = useAssistantStore((state) => state.loadChats)
  const loadOps = useAssistantStore((state) => state.loadOps)
  const loadConfig = useAssistantStore((state) => state.loadConfig)
  const confirm = useAssistantStore((state) => state.confirm)
  const reject = useAssistantStore((state) => state.reject)
  const answerAsk = useAssistantStore((state) => state.answerAsk)
  const skipAsk = useAssistantStore((state) => state.skipAsk)
  const dismissError = useAssistantStore((state) => state.dismissError)
  const newChat = useAssistantStore((state) => state.newChat)

  const activeChat = chats.find((chat) => chat.id === activeChatId) ?? null

  // 页面挂载：加载会话、本次操作与演示模式配置；并消费桌面输入条带来的待发送消息
  useEffect(() => {
    void loadChats()
    void loadOps()
    void loadConfig()

    const request = consumeAssistantRequest()
    const store = useAssistantStore.getState()
    if (request?.text && !store.running) void store.send(request.text)

    // 页面已挂载时再收到请求（桌面输入条 / 快捷键）：直接发送，并清掉待处理请求避免下次挂载重发
    return subscribeAssistant((next) => {
      consumeAssistantRequest()
      const text = next.text?.trim()
      const current = useAssistantStore.getState()
      if (text && !current.running) void current.send(text)
    })
  }, [loadChats, loadOps, loadConfig])

  return (
    <div data-ai-page className="flex h-full min-h-0 bg-desk">
      <aside className="hidden w-[260px] shrink-0 flex-col border-r border-line bg-paper md:flex">
        <ChatSidebar />
      </aside>

      <main className="flex min-w-0 flex-1 flex-col bg-surface">
        <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-line bg-paper px-3 md:gap-3 md:px-6">
          {/* 手机端：会话抽屉入口（桌面端会话栏固定在左侧） */}
          <button
            type="button"
            onClick={() => setChatOpen(true)}
            aria-label="会话"
            title="会话列表"
            data-mobile-chat-toggle
            className="focus-ring flex h-9 w-9 shrink-0 items-center justify-center rounded-ctrl text-muted transition hover:bg-surface hover:text-ink md:hidden"
          >
            <MessageSquare size={18} strokeWidth={1.8} />
          </button>
          <span className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accentsoft text-accent md:flex">
            <MessageSquare size={16} strokeWidth={1.8} />
          </span>
          <div className="flex min-w-0 items-baseline gap-2">
            <h1 className="shrink-0 text-[15px] font-semibold leading-none serif">AI 助手</h1>
            <span className="hidden truncate text-xs text-muted sm:inline">对话、出题、整理资料</span>
            {demoMode && (
              <span
                data-ai-demo-badge
                className="flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11px] text-warning"
              >
                <Info size={11} /> 演示模式
              </span>
            )}
          </div>
          <div className="flex-1" />
          {activeChat && (
            <span data-ai-current-chat className="max-w-[300px] truncate text-xs text-muted">
              当前会话 · {activeChat.title || '新对话'}
            </span>
          )}
        </header>

        {demoMode && (
          <div
            data-ai-demo-banner
            className="flex shrink-0 items-start gap-2 border-b border-warning/30 bg-warning/5 px-4 py-2.5 text-xs leading-relaxed text-warning md:px-6"
          >
            <Info size={14} className="mt-0.5 shrink-0" />
            <p className="min-w-0 flex-1">
              演示模式：回复由本地规则引擎生成，工具调用会真实执行；配置 API Key 后可切换为真实模型。
            </p>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="shrink-0 rounded-lg border border-warning/40 bg-surface px-2 py-0.5 text-[11px] text-warning transition hover:bg-warning/10 focus-ring"
            >
              去设置
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mx-4 mt-3 flex shrink-0 items-start gap-2 rounded-ctrl border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger md:mx-6"
          >
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <p className="min-w-0 flex-1 break-words leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="shrink-0 rounded-lg bg-danger/10 px-2 py-1 text-[11px] text-danger transition hover:bg-danger/20 focus-ring"
            >
              去设置
            </button>
            <button
              type="button"
              onClick={dismissError}
              aria-label="关闭错误提示"
              className="shrink-0 rounded-lg p-1 text-danger/70 transition hover:bg-danger/10 focus-ring"
            >
              <X size={12} />
            </button>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          <ChatMessageList />
          <OperationList />
        </div>

        {pendingConfirm && (
          <div
            data-ai-confirm
            role="alertdialog"
            aria-label="敏感操作确认"
            className="mx-4 mb-2 shrink-0 rounded-card border-2 border-warning bg-surface p-3 shadow-sm animate-fade-up md:mx-6"
          >
            <div className="flex items-center gap-2 text-sm font-medium text-ink">
              <AlertTriangle size={15} className="shrink-0 text-warning" />
              需要确认的操作
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              将执行 <span className="font-mono text-ink">{pendingConfirm.call.name}</span>，请确认影响范围。
            </p>
            {pendingConfirm.reason && (
              <p data-ai-confirm-reason className="mt-1 text-[11px] leading-relaxed text-warning">
                触发原因：{pendingConfirm.reason}
              </p>
            )}
            <div className="mt-2 max-h-36 overflow-auto rounded-ctrl border border-line bg-paper px-2.5 py-1.5">
              <p className="text-[11px] text-muted">参数 / 影响范围</p>
              <pre className="mt-0.5 whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-ink/80">
                {describeArgs(pendingConfirm.call.args)}
              </pre>
            </div>
            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={reject}
                aria-label="取消"
                autoFocus
                className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm transition hover:bg-paper focus-ring"
              >
                取消
              </button>
              <button
                type="button"
                onClick={confirm}
                aria-label="确认执行"
                className="rounded-ctrl bg-danger px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 focus-ring"
              >
                确认执行
              </button>
            </div>
          </div>
        )}

        {pendingAsk && <AskCard pending={pendingAsk} onAnswer={answerAsk} onSkip={skipAsk} />}

        <AIComposer />
      </main>

      {/* 手机端会话抽屉：新建 / 选择 / 重命名 / 删除，选中后自动收起 */}
      <SideDrawer
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        title="会话"
        ariaLabel="会话列表"
        contentClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
        headerAction={
          <button
            type="button"
            onClick={() => {
              void newChat()
              setChatOpen(false)
            }}
            aria-label="新建对话"
            title="新建对话"
            data-mobile-chat-new
            className="flex h-10 shrink-0 items-center gap-1 rounded-ctrl bg-accent px-2.5 text-xs text-white transition hover:brightness-105 focus-ring"
          >
            <MessageSquarePlus size={14} />
            新建
          </button>
        }
      >
        <ChatSidebar showHeader={false} onNavigate={() => setChatOpen(false)} />
      </SideDrawer>
    </div>
  )
}
