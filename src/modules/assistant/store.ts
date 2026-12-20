// AI 助手页面的全局状态（zustand）：会话、消息、流式文本、工具调用、危险确认、撤销与演示模式配置。
import { create } from 'zustand'
import { chatsRepo, settingsRepo } from '@/core/db/repos'
import {
  listUndoableOps,
  normalizePermissionMode,
  runAgent,
  undoOpLog,
  undoOpLogs,
  type AgentHooks,
  type AskAnswer,
  type AskRequest,
} from '@/core/ai'
import type {
  AiModelConfig,
  ChatAttachment,
  ChatMessage,
  ChatSession,
  OpLog,
  PermissionMode,
  ReasoningEffort,
  ToolCallRecord,
} from '@/core/types'
import { normalizeAiSettings } from '@/core/ai/models'
import { toast } from '@/core/store/toast'

export interface PendingConfirm {
  call: ToolCallRecord
  /** 触发本次确认的原因（高风险 / 批量 / 受限权限），在确认框中说明 */
  reason?: string
  resolve: (allowed: boolean) => void
}

/** 工具 ui_ask_user 正在等待用户回复的提问卡 */
export interface PendingAsk {
  request: AskRequest
  resolve: (answer: AskAnswer) => void
}

export interface AssistantState {
  chats: ChatSession[]
  activeChatId: string | null
  messages: ChatMessage[]
  /** 当前助手气泡的流式增量文本 */
  streamingText: string
  /** 当前轮模型思考（推理流）增量文本，展示在「过程」面板 */
  streamingReasoning: string
  /** 过程状态文案（正在思考… / 正在执行操作…） */
  status: string | null
  /** 当前轮尚未落到消息列表里的工具卡片 */
  roundCalls: ToolCallRecord[]
  pendingConfirm: PendingConfirm | null
  pendingAsk: PendingAsk | null
  error: string | null
  running: boolean
  /** 当前会话可撤销的 OpLog（「本次操作」区块） */
  opLogs: OpLog[]
  /** 演示模式：未配置 Key 或设置里显式开启 */
  demoMode: boolean
  hasApiKey: boolean
  modelName: string
  /** 设置页配置的多模型列表（输入条「当前模型」下拉使用） */
  models: AiModelConfig[]
  /** 当前模型 id，对应 settings.ai.activeModelId */
  activeModelId: string
  /** 旧版「变更手动确认」开关的镜像（true ↔ 受限权限），输入条已改用 permissionMode */
  confirmWrites: boolean
  /** 「权限模式」：仅读取 / 受限权限 / 默认权限 / 完全权限，决定工具下发与确认策略 */
  permissionMode: PermissionMode
  /** 「思考强度」：关闭 / 低 / 高 / 最高，随主模型请求下发并持久化到设置表 */
  reasoningEffort: ReasoningEffort
  loadChats: () => Promise<void>
  loadOps: () => Promise<void>
  /** 读取设置，刷新演示模式 / 模型名 / 变更手动确认开关（页面挂载与每次 send 之后调用） */
  loadConfig: () => Promise<void>
  /** 切换「变更手动确认」并持久化到设置表（旧版入口，保留兼容） */
  setConfirmWrites: (value: boolean) => Promise<void>
  /** 切换「权限模式」并持久化到设置表；受限权限会同步 confirmWrites 镜像 */
  setPermissionMode: (value: PermissionMode) => Promise<void>
  /** 切换「思考强度」并持久化到设置表 */
  setThinkingEffort: (value: ReasoningEffort) => Promise<void>
  /** 切换「当前模型」并持久化到 settings.ai.activeModelId */
  setActiveModel: (id: string) => Promise<void>
  newChat: () => Promise<void>
  selectChat: (id: string) => Promise<void>
  renameChat: (id: string, title: string) => Promise<void>
  deleteChat: (id: string) => Promise<void>
  /** 发送消息；attachments 为随消息附加的资料 / 试卷 / 错题 / 本机文件 */
  send: (text: string, attachments?: ChatAttachment[]) => Promise<void>
  stop: () => void
  confirm: () => void
  reject: () => void
  /** 回复 AI 的提问（selected 为点选的选项，text 为自由输入） */
  answerAsk: (text: string, selected: string[]) => void
  /** 跳过 AI 的提问：工具返回 CANCELLED，模型不再重复追问 */
  skipAsk: () => void
  dismissError: () => void
  undoOp: (id: string) => Promise<void>
  undoAllOps: () => Promise<void>
}

let activeAbort: AbortController | null = null
let sendLock = false
let runEpoch = 0
let localSeq = 0

function makeId(prefix: string): string {
  localSeq += 1
  return prefix + '-' + Date.now().toString(36) + '-' + localSeq
}

function isActiveToolStatus(status: ToolCallRecord['status']): boolean {
  return (
    status === 'pending' ||
    status === 'running' ||
    status === 'awaiting_confirm' ||
    status === 'awaiting_answer'
  )
}

interface ParsedToolPayload {
  ok: boolean
  data?: unknown
  code?: string
  message?: string
}

function parseToolPayload(content: string): ParsedToolPayload | null {
  if (!content) return null
  try {
    const parsed = JSON.parse(content) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const row = parsed as { ok?: unknown; data?: unknown; code?: unknown; message?: unknown }
    if (typeof row.ok !== 'boolean') return null
    return {
      ok: row.ok,
      data: row.data,
      code: typeof row.code === 'string' ? row.code : undefined,
      message: typeof row.message === 'string' ? row.message : undefined,
    }
  } catch {
    return null
  }
}

/**
 * 历史消息整理：agent 会把每次工具结果单独存成 role='tool' 消息（OpenAI 协议要求），
 * 渲染时把这些结果合并回对应 assistant 消息的工具卡片，不再作为独立聊天气泡重复出现。
 */
function hydrateMessages(rows: ChatMessage[]): ChatMessage[] {
  const outcomes = new Map<string, { status: ToolCallRecord['status']; result?: unknown; error?: string }>()
  for (const row of rows) {
    if (row.role !== 'tool' || !row.toolCallId) continue
    const payload = parseToolPayload(row.content)
    if (!payload) continue
    outcomes.set(
      row.toolCallId,
      payload.ok
        ? { status: 'done', result: payload.data }
        : { status: payload.code === 'PERMISSION' ? 'rejected' : 'failed', error: payload.message },
    )
  }
  return rows
    .filter((row) => row.role !== 'tool')
    .map((row) => {
      if (!row.toolCalls || row.toolCalls.length === 0) return row
      let changed = false
      const toolCalls = row.toolCalls.map((call) => {
        const outcome = outcomes.get(call.id)
        if (!outcome) return call
        if (call.status === 'done' || call.status === 'failed' || call.status === 'rejected') return call
        changed = true
        return { ...call, status: outcome.status, result: outcome.result, error: outcome.error }
      })
      return changed ? { ...row, toolCalls } : row
    })
}

/** 设置表里的思考强度可能缺失或来自旧版本：统一归一化为四档之一（默认「高」） */
function normalizeReasoningEffort(value: unknown): ReasoningEffort {
  return value === 'off' || value === 'low' || value === 'max' ? value : 'high'
}

export const useAssistantStore = create<AssistantState>((set, get) => ({
  chats: [],
  activeChatId: null,
  messages: [],
  streamingText: '',
  streamingReasoning: '',
  status: null,
  roundCalls: [],
  pendingConfirm: null,
  pendingAsk: null,
  error: null,
  running: false,
  opLogs: [],
  demoMode: true,
  hasApiKey: false,
  modelName: '',
  models: [],
  activeModelId: '',
  permissionMode: 'default',
  confirmWrites: false,
  reasoningEffort: 'high',

  loadChats: async () => {
    try {
      const chats = await chatsRepo.list()
      set({ chats })
    } catch {
      // 刷新会话列表失败不阻塞当前对话
    }
  },

  loadOps: async () => {
    const chatId = get().activeChatId
    if (!chatId) {
      set({ opLogs: [] })
      return
    }
    try {
      const opLogs = await listUndoableOps(chatId, 50)
      // 异步期间用户可能切换/新建会话，避免旧会话结果覆盖新会话列表
      if (get().activeChatId !== chatId) return
      set({ opLogs })
    } catch {
      // 刷新操作列表失败不影响当前对话
    }
  },

  loadConfig: async () => {
    try {
      const settings = await settingsRepo.get()
      // 归一化后 models / activeModelId 一定有值，旧版单模型字段会被镜像成第一项
      const ai = normalizeAiSettings(settings.ai)
      const apiKey = ai.apiKey.trim()
      const activeModel = (ai.models ?? []).find((model) => model.id === ai.activeModelId) ?? (ai.models ?? [])[0]
      const isLocal = !!activeModel?.builtinId
      set({
        hasApiKey: !!apiKey || isLocal,
        demoMode: !isLocal && (!apiKey || ai.demoMode),
        modelName: ai.model || 'deepseek-chat',
        models: ai.models ?? [],
        activeModelId: ai.activeModelId ?? '',
        permissionMode: normalizePermissionMode(ai.permissionMode, ai.confirmWrites === true),
        confirmWrites: ai.confirmWrites === true,
        reasoningEffort: normalizeReasoningEffort(ai.reasoningEffort),
      })
    } catch {
      // 读取配置失败时保持演示模式默认展示
    }
  },

  setConfirmWrites: async (value) => {
    set({ confirmWrites: value, permissionMode: value ? 'restricted' : 'default' })
    try {
      const settings = await settingsRepo.get()
      await settingsRepo.save({ ai: { ...settings.ai, confirmWrites: value } })
    } catch {
      toast.error('保存「变更手动确认」设置失败')
    }
  },

  // 权限模式：先更新界面（含旧版 confirmWrites 镜像），再写回设置表；设置库读取时会再次归一化
  setPermissionMode: async (value) => {
    set({ permissionMode: value, confirmWrites: value === 'restricted' })
    try {
      const settings = await settingsRepo.get()
      await settingsRepo.save({ ai: { ...settings.ai, permissionMode: value } })
    } catch {
      toast.error('保存「权限模式」设置失败')
    }
  },

  // 思考强度：先更新界面，再写回设置表；保存失败时给出提示（与「变更手动确认」同一持久化方式）
  setThinkingEffort: async (value) => {
    set({ reasoningEffort: value })
    try {
      const settings = await settingsRepo.get()
      await settingsRepo.save({ ai: { ...settings.ai, reasoningEffort: value } })
    } catch {
      toast.error('保存「思考强度」设置失败')
    }
  },

  // 当前模型：先更新界面，再写回设置表；归一化会把当前模型镜像到旧版单模型字段
  setActiveModel: async (id) => {
    set({ activeModelId: id })
    try {
      const settings = await settingsRepo.get()
      const ai = normalizeAiSettings(settings.ai)
      const target = ai.models?.find((model) => model.id === id)
      if (!target) return
      set({ modelName: target.model || 'deepseek-chat' })
      await settingsRepo.save({ ai: { ...ai, activeModelId: id } })
    } catch {
      toast.error('保存「当前模型」设置失败')
    }
  },

  undoOp: async (id) => {
    let ok = false
    let message = ''
    try {
      const outcome = await undoOpLog(id)
      ok = outcome.ok
      message = outcome.message
    } catch (error) {
      message = '撤销失败：' + (error instanceof Error ? error.message : String(error))
    }
    // 先刷新「本次操作」与会话列表，再弹提示，保证提示出现时 UI 已同步
    await Promise.all([get().loadOps(), get().loadChats()])
    if (ok) toast.success(message)
    else toast.error(message)
  },

  undoAllOps: async () => {
    const ids = get().opLogs.map((op) => op.id)
    if (ids.length === 0) {
      toast.info('没有可撤销的操作')
      return
    }
    let ok = false
    let message = ''
    try {
      const outcome = await undoOpLogs(ids)
      ok = outcome.ok
      message = outcome.message
    } catch (error) {
      message = '撤销失败：' + (error instanceof Error ? error.message : String(error))
    }
    // 先刷新「本次操作」与会话列表，再弹提示，保证提示出现时 UI 已同步
    await Promise.all([get().loadOps(), get().loadChats()])
    if (ok) toast.success(message)
    else toast.error(message)
  },

  newChat: async () => {
    // 新建对话时若正在生成，直接中止当前回复，避免旧回复落到新会话里
    if (get().running) {
      runEpoch += 1
      activeAbort?.abort()
      set({ running: false })
    }
    const pending = get().pendingConfirm
    if (pending) pending.resolve(false)
    const pendingAsk = get().pendingAsk
    if (pendingAsk) pendingAsk.resolve({ selected: [], text: '', skipped: true })
    try {
      // 先落库并刷新会话列表，再清空消息区：保证「列表里已有新会话」与「消息区为空」同时可见
      const chat = await chatsRepo.create('新对话')
      await get().loadChats()
      set({
        activeChatId: chat.id,
        messages: [],
        streamingText: '',
        streamingReasoning: '',
        status: null,
        roundCalls: [],
        pendingConfirm: null,
        pendingAsk: null,
        error: null,
      })
      void get().loadOps()
    } catch {
      set({
        activeChatId: null,
        messages: [],
        streamingText: '',
        streamingReasoning: '',
        status: null,
        roundCalls: [],
        pendingConfirm: null,
        pendingAsk: null,
        error: null,
      })
      void get().loadOps()
      toast.error('创建会话失败，请检查浏览器存储是否可用')
    }
  },

  selectChat: async (id) => {
    if (get().running) {
      toast.info('正在生成，请先停止当前回复')
      return
    }
    if (get().activeChatId === id) return
    try {
      const rows = await chatsRepo.messages(id)
      const messages = hydrateMessages(rows)
      set({
        activeChatId: id,
        messages,
        streamingText: '',
        streamingReasoning: '',
        status: null,
        roundCalls: [],
        error: null,
      })
      void get().loadOps()
    } catch {
      toast.error('加载会话失败，请重试')
    }
  },

  renameChat: async (id, title) => {
    const next = title.trim()
    if (!next) return
    const current = get().chats.find((chat) => chat.id === id)
    if (current && current.title === next) return
    try {
      await chatsRepo.update(id, { title: next })
      await get().loadChats()
    } catch {
      toast.error('重命名会话失败，请重试')
    }
  },

  deleteChat: async (id) => {
    const wasActive = get().activeChatId === id
    if (wasActive && get().running) {
      toast.info('正在生成，请先停止当前回复')
      return
    }
    try {
      await chatsRepo.remove(id)
    } catch {
      toast.error('删除会话失败，请重试')
      return
    }
    await get().loadChats()
    if (wasActive) {
      const next = get().chats[0]
      set({
        activeChatId: null,
        messages: [],
        streamingText: '',
        streamingReasoning: '',
        status: null,
        roundCalls: [],
        pendingConfirm: null,
        pendingAsk: null,
        error: null,
      })
      if (next) await get().selectChat(next.id)
      else void get().loadOps()
    }
    toast.success('会话已删除')
  },

  send: async (rawText, rawAttachments) => {
    const text = rawText.trim()
    if (!text || get().running || sendLock) return
    const attachments = rawAttachments && rawAttachments.length > 0 ? rawAttachments.slice(0, 8) : undefined
    sendLock = true

    let chatId = get().activeChatId
    if (!chatId) {
      try {
        const chat = await chatsRepo.create('新对话')
        chatId = chat.id
        set({ activeChatId: chat.id })
        void get().loadChats()
      } catch {
        sendLock = false
        toast.error('创建会话失败，请检查浏览器存储是否可用')
        return
      }
    }
    if (get().running) {
      sendLock = false
      return
    }

    const targetChatId = chatId
    const epoch = ++runEpoch
    const userMessage: ChatMessage = {
      id: makeId('live-u'),
      chatId: targetChatId,
      role: 'user',
      content: text,
      attachments,
      ts: Date.now(),
    }
    const controller = new AbortController()
    activeAbort = controller
    set((state) => ({
      messages: [...state.messages, userMessage],
      running: true,
      error: null,
      streamingText: '',
      streamingReasoning: '',
      status: '正在思考…',
      roundCalls: [],
      pendingConfirm: null,
      pendingAsk: null,
    }))

    const hooks: AgentHooks = {
      onDelta: (delta) => {
        if (epoch !== runEpoch) return
        set((state) => ({ streamingText: state.streamingText + delta, status: null }))
      },
      onReasoning: (delta) => {
        if (epoch !== runEpoch) return
        set((state) => ({ streamingReasoning: state.streamingReasoning + delta }))
      },
      onRoundEnd: (content, calls, reasoning) => {
        if (epoch !== runEpoch) return
        set((state) => ({
          messages: [
            ...state.messages,
            {
              id: makeId('live-a'),
              chatId: targetChatId,
              role: 'assistant',
              content,
              reasoning,
              toolCalls: calls.length > 0 ? calls : undefined,
              ts: Date.now(),
            },
          ],
          streamingText: '',
          streamingReasoning: '',
          roundCalls: [],
        }))
      },
      onToolUpdate: (call) => set((state) => {
        if (epoch !== runEpoch) return {}
        const inMessages = state.messages.some((message) =>
          message.toolCalls?.some((item) => item.id === call.id),
        )
        const messages = inMessages
          ? state.messages.map((message) => (
            message.toolCalls?.some((item) => item.id === call.id)
              ? { ...message, toolCalls: message.toolCalls.map((item) => (item.id === call.id ? call : item)) }
              : message
          ))
          : state.messages
        const hasRoundCall = state.roundCalls.some((item) => item.id === call.id)
        const roundCalls = hasRoundCall
          ? state.roundCalls.map((item) => (item.id === call.id ? call : item))
          : [...state.roundCalls, call]
        return {
          messages,
          roundCalls,
          status:
            call.status === 'awaiting_answer'
              ? '等待你的回复…'
              : isActiveToolStatus(call.status)
                ? '正在执行操作…'
                : state.status,
        }
      }),
      onStatus: (text) => {
        if (epoch !== runEpoch) return
        set({ status: text })
      },
      onConfirm: (call, reason) => new Promise<boolean>((resolve) => {
        if (epoch !== runEpoch) {
          resolve(false)
          return
        }
        set({ pendingConfirm: { call, reason, resolve }, status: '等待确认' })
      }),
      onAsk: (request) => new Promise<AskAnswer>((resolve) => {
        if (epoch !== runEpoch) {
          resolve({ selected: [], text: '', skipped: true })
          return
        }
        set({ pendingAsk: { request, resolve }, status: '等待你的回复…' })
      }),
    }

    let beforeOpIds = new Set<string>()
    let finishedNormally = false
    try {
      try {
        beforeOpIds = new Set((await listUndoableOps(targetChatId, 50)).map((op) => op.id))
      } catch {
        beforeOpIds = new Set()
      }
      const settings = await settingsRepo.get()
      const result = await runAgent(text, {
        chatId: targetChatId,
        hooks,
        signal: controller.signal,
        settings,
        permissionMode: get().permissionMode,
        reasoningEffort: get().reasoningEffort,
        attachments,
      })
      finishedNormally = !result.aborted
      if (result.aborted && epoch === runEpoch) {
        const residual = get().streamingText.trim() || '（已停止生成）'
        set((state) => ({
          messages: [
            ...state.messages,
            {
              id: makeId('live-a'),
              chatId: targetChatId,
              role: 'assistant',
              content: residual,
              ts: Date.now(),
            },
          ],
        }))
      }
    } catch (error) {
      if (epoch === runEpoch) {
        const message = error instanceof Error ? error.message : String(error)
        set({ error: message })
        toast.error(message, {
          action: {
            label: '去设置',
            onClick: () => {
              window.location.hash = '#/settings'
            },
          },
        })
      }
    } finally {
      sendLock = false
      if (activeAbort === controller) activeAbort = null
      if (epoch === runEpoch) {
        const pending = get().pendingConfirm
        if (pending) pending.resolve(false)
        const pendingAsk = get().pendingAsk
        if (pendingAsk) pendingAsk.resolve({ selected: [], text: '', skipped: true })
        set({
          running: false,
          status: null,
          streamingText: '',
          streamingReasoning: '',
          roundCalls: [],
          pendingConfirm: null,
          pendingAsk: null,
        })
      }
      await get().loadChats()
      await get().loadOps()
      // 每次 send 之后刷新演示模式 / 模型名（设置页可能在另一个标签页改过）
      await get().loadConfig()
      // 本次任务结束：若新增了可撤销的写操作，给一条带「撤销」按钮的完成 Toast
      if (epoch === runEpoch && finishedNormally) {
        const newOps = get().opLogs.filter((op) => !beforeOpIds.has(op.id))
        if (newOps.length > 0) {
          toast.success('已完成 ' + newOps.length + ' 项修改', {
            action: {
              label: '撤销',
              onClick: () => {
                void get().undoAllOps()
              },
            },
          })
        }
      }
    }
  },

  stop: () => {
    const pending = get().pendingConfirm
    if (pending) {
      pending.resolve(false)
      set({ pendingConfirm: null })
    }
    const pendingAsk = get().pendingAsk
    if (pendingAsk) {
      pendingAsk.resolve({ selected: [], text: '', skipped: true })
      set({ pendingAsk: null })
    }
    activeAbort?.abort()
    set({ status: '正在停止…' })
  },

  confirm: () => {
    const pending = get().pendingConfirm
    if (!pending) return
    set({ pendingConfirm: null })
    pending.resolve(true)
  },

  reject: () => {
    const pending = get().pendingConfirm
    if (!pending) return
    set({ pendingConfirm: null })
    pending.resolve(false)
    toast.info('已取消该操作')
  },

  answerAsk: (text, selected) => {
    const pending = get().pendingAsk
    if (!pending) return
    set({ pendingAsk: null, status: '正在执行操作…' })
    pending.resolve({ selected, text, skipped: false })
  },

  skipAsk: () => {
    const pending = get().pendingAsk
    if (!pending) return
    set({ pendingAsk: null, status: '正在执行操作…' })
    pending.resolve({ selected: [], text: '', skipped: true })
  },

  dismissError: () => set({ error: null }),
}))
