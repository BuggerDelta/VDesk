import { useState } from 'react'
import { MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import type { ChatSession } from '@/core/types'
import { useAssistantStore } from './store'

function timeLabel(ts: number): string {
  const date = new Date(ts)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  if (sameDay) return hh + ':' + mm
  return String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0') + ' ' + hh + ':' + mm
}

export interface ChatSidebarProps {
  /** 是否渲染内置的 58px 头部（桌面侧栏用；放进手机抽屉时由抽屉头部提供标题与新建按钮） */
  showHeader?: boolean
  /** 选中 / 新建会话后的回调（手机抽屉用来自动收起） */
  onNavigate?: () => void
}

/** 左侧会话栏：新建 / 选择 / 内联重命名 / 删除（ConfirmDialog 二次确认）。 */
export function ChatSidebar({ showHeader = true, onNavigate }: ChatSidebarProps = {}) {
  const chats = useAssistantStore((state) => state.chats)
  const activeChatId = useAssistantStore((state) => state.activeChatId)
  const newChat = useAssistantStore((state) => state.newChat)
  const selectChat = useAssistantStore((state) => state.selectChat)
  const renameChat = useAssistantStore((state) => state.renameChat)
  const deleteChat = useAssistantStore((state) => state.deleteChat)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [deleting, setDeleting] = useState<ChatSession | null>(null)

  function startRename(chat: ChatSession) {
    setRenamingId(chat.id)
    setDraftTitle(chat.title || '新对话')
  }

  function commitRename() {
    if (!renamingId) return
    const title = draftTitle
    setRenamingId(null)
    void renameChat(renamingId, title)
  }

  return (
    <>
      {showHeader ? (
      <div className="flex h-[58px] shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="flex-1 text-sm font-medium">会话</span>
        <button
          type="button"
          onClick={() => {
            void newChat()
            onNavigate?.()
          }}
          aria-label="新建对话"
          title="新建对话"
          className="flex items-center gap-1 rounded-ctrl bg-accent px-2.5 py-1.5 text-xs text-white transition hover:brightness-105 focus-ring"
        >
          <MessageSquarePlus size={14} />
          新建
        </button>
      </div>
      ) : null}

      <div data-ai-chat-list className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
        {chats.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs leading-relaxed text-muted/70">
            还没有历史会话
            <br />
            发一条消息或点「新建」开始
          </p>
        ) : (
          chats.map((chat) => {
            const active = chat.id === activeChatId
            return (
              <div
                key={chat.id}
                data-ai-chat-item
                data-chat-id={chat.id}
                data-active={active ? 'true' : undefined}
                className={clsx(
                  'group flex items-center gap-1 rounded-ctrl border px-1.5 py-1 transition',
                  active
                    ? 'border-accent/50 bg-accentsoft'
                    : 'border-transparent hover:border-line hover:bg-paper',
                )}
              >
                {renamingId === chat.id ? (
                  <input
                    aria-label="会话标题"
                    autoFocus
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        commitRename()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        setRenamingId(null)
                      }
                    }}
                    onBlur={() => setRenamingId(null)}
                    className="min-w-0 flex-1 rounded border border-accent/60 bg-surface px-2 py-1 text-sm outline-none focus-ring"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      void selectChat(chat.id)
                      onNavigate?.()
                    }}
                    className="min-w-0 flex-1 rounded px-1 py-1 text-left focus-ring"
                  >
                    <span className={clsx('block truncate text-sm', active ? 'text-accent' : 'text-ink')}>
                      {chat.title || '新对话'}
                    </span>
                    <span className="mt-0.5 block text-[10px] text-muted/70">{timeLabel(chat.updatedAt)}</span>
                  </button>
                )}
                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
                  <button
                    type="button"
                    onClick={() => startRename(chat)}
                    aria-label="重命名会话"
                    title="重命名会话"
                    className="rounded-lg p-1 text-muted transition hover:bg-accentsoft hover:text-accent focus-ring"
                  >
                    <Pencil size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleting(chat)}
                    aria-label="删除会话"
                    title="删除会话"
                    className="rounded-lg p-1 text-muted transition hover:bg-danger/10 hover:text-danger focus-ring"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>

      <ConfirmDialog
        open={!!deleting}
        danger
        title="删除会话"
        message={deleting ? '删除「' + (deleting.title || '新对话') + '」后，该会话的聊天记录将被永久删除。' : undefined}
        confirmLabel="删除"
        cancelLabel="取消"
        onConfirm={async () => {
          if (!deleting) return
          const id = deleting.id
          setDeleting(null)
          await deleteChat(id)
        }}
        onCancel={() => setDeleting(null)}
      />
    </>
  )
}
