// Agent 循环（docs/03 §6.3）：调用模型 -> 执行工具（危险操作先确认）-> 回填结果 -> 直到模型不再请求工具。
import { chatsRepo, settingsRepo } from '@/core/db/repos'
import type {
  AppSettings,
  ChatAttachment,
  ChatMessage,
  PermissionMode,
  ReasoningEffort,
  ToolCallRecord,
} from '@/core/types'
import { AiError, callModel, configFromSettings } from './client'
import { demoReply } from './demo'
import { activeModelOf, canReadImages } from './models'
import { buildSystemPrompt } from './prompt'
import { executeTool, getTool, openAITools } from './registry'
import { resolveBuiltinModel } from '@/core/local-models/catalog'
import { fail } from './executors/shared'
import { isReadOnlyMode, normalizePermissionMode } from './permission'
import type {
  AskAnswer,
  AskRequest,
  ModelCallResult,
  ModelMessage,
  OpenAIToolCall,
  ToolAttachment,
  ToolProgress,
  ToolResult,
} from './types'

export interface AgentHooks {
  /** 流式文本增量 */
  onDelta?: (delta: string) => void
  /** 推理流增量（思考过程，简略展示在「过程」面板） */
  onReasoning?: (delta: string) => void
  /** 一轮模型输出结束（content + 本轮工具调用记录 + 本轮思考内容） */
  onRoundEnd?: (content: string, toolCalls: ToolCallRecord[], reasoning?: string) => void
  /** 工具状态变化（运行中 / 等待确认 / 完成 / 失败 / 被拒绝） */
  onToolUpdate?: (call: ToolCallRecord) => void
  /** 危险 / 敏感操作确认：reason 说明本次触发确认的原因（高风险、批量、受限权限）；返回 false 表示用户取消 */
  onConfirm?: (call: ToolCallRecord, reason?: string) => Promise<boolean>
  /** 向用户提问并等待回复（工具 ui_ask_user）；skipped=true 表示用户跳过 */
  onAsk?: (request: AskRequest) => Promise<AskAnswer>
  /** 过程状态文案（如「正在思考…」），null 表示清除 */
  onStatus?: (text: string | null) => void
}

export interface AgentRunOptions {
  chatId: string
  hooks?: AgentHooks
  signal?: AbortSignal
  settings?: AppSettings
  /** 权限档位：仅读取 / 受限权限 / 默认权限 / 完全权限；缺省读设置 */
  permissionMode?: PermissionMode
  /** 兼容旧版「变更手动确认」：仅在 permissionMode 缺省时参与权限归一化 */
  confirmWrites?: boolean
  /** 「思考强度」：传给主模型调用；工具内部模型调用（如 question_generate）保持关闭 */
  reasoningEffort?: ReasoningEffort
  /** 输入条附加到本轮对话的资料 / 试卷 / 错题 / 本机文件：写入用户消息，并整理成一段文字提示模型用现有工具按 id 取详情 */
  attachments?: ChatAttachment[]
}

export interface AgentRunResult {
  content: string
  toolCalls: ToolCallRecord[]
  aborted: boolean
}

/** 内置本地小模型的紧凑系统提示：小模型上下文有限，且不向其暴露工具 */
const LOCAL_MODEL_SYSTEM_PROMPT =
  '你是 VDesk 学习桌面的本地小模型助手。请用简洁、准确的中文回答用户，尽量控制在 200 字以内；需要分点时用短句。你运行在本机，不能调用工具、不能读写用户数据；如果用户要求整理资料、修改题目或操作桌面，请说明当前是本地小模型模式，可以切换到云端模型，或到「设置 → AI 模型」更换模型。不要编造不存在的文件、题目或链接。'

function cloneRecord(record: ToolCallRecord): ToolCallRecord {
  return {
    id: record.id,
    name: record.name,
    args: record.args,
    status: record.status,
    result: record.result,
    error: record.error,
    opLogId: record.opLogId,
    live: record.live ? { stage: record.live.stage, text: record.live.text, reasoning: record.live.reasoning } : undefined,
  }
}

/** 工具内部的模型调用过程最多保留的字符数（界面展示用，避免持久化过大） */
const MAX_LIVE_CHARS = 1500

/** 降级重试：单条工具结果 JSON 超过该长度时只保留开头部分 */
const DEGRADE_PAYLOAD_CHARS = 8000
/** 降级重试：正文内容最多保留的字符数 */
const DEGRADE_TEXT_CHARS = 6000

/** 内容类错误：图片 / 多模态 / 上下文超限 / 请求体过大等，值得去掉图片或截断内容后重试 */
function isContentRelatedError(error: unknown): boolean {
  if (isAbort(error)) return false
  if (error instanceof AiError) {
    const status = error.status ?? 0
    if (status === 400 || status === 413 || status === 415 || status === 422) return true
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /image|vision|multimodal|unsupported|too large|too long|context length|maximum context|payload|request body|content/i.test(message)
}

function clipText(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max) + '…'
}

/** 一轮工具执行结果：接口因内容报错时用来降级为「只给文件信息」并重试 */
interface RoundToolMessage {
  record: ToolCallRecord
  messageId: string
  result: ToolResult
  attachments: ToolAttachment[]
  payload: string
}

/** 当前生效模型是否支持图片输入：优先读当前模型自己的 vision 开关，旧版单模型字段兜底 */
function canReadImagesFrom(settings: AppSettings): boolean {
  const ai = settings.ai
  // 多模型：只看当前选中模型，避免切换模型后沿用别的模型的视觉开关
  if (Array.isArray(ai.models) && ai.models.length > 0) {
    return canReadImages(activeModelOf(settings))
  }
  // 旧版数据没有 models：用单模型 vision 开关；未显式设置时按模型名猜测（vision / vl / 4o 等）
  if (typeof ai.vision === 'boolean') return ai.vision
  return /(vision|\bvl\b|vl-|-4o|gpt-4-turbo|claude-3|gemini|glm-4v|pixtral)/i.test(ai.model || '')
}

/** 去掉图片附件后的工具结果（附件不进入给模型 / 数据库的 JSON，另走多模态消息） */
function withoutAttachments(result: ToolResult): ToolResult {
  if (result.ok && result.attachments) {
    const { attachments: _drop, ...rest } = result
    return rest
  }
  return result
}

/**
 * 内容降级：把这一轮的工具结果改成「只给文件信息」——图片不再附带（imageAttached=false），
 * 超长正文只保留开头。返回改动项与被移除的图片名，供 Agent 去掉多模态消息后重试。
 */
function degradeRoundMessages(round: RoundToolMessage[]): { changed: RoundToolMessage[]; removedImages: string[] } {
  const changed: RoundToolMessage[] = []
  const removedImages: string[] = []
  for (const item of round) {
    if (!item.result.ok) continue
    const data = item.result.data as Record<string, unknown>
    const hasImage = item.attachments.length > 0
    if (!hasImage && JSON.stringify(data).length <= DEGRADE_PAYLOAD_CHARS) continue
    const next: Record<string, unknown> = { ...data }
    if (hasImage) {
      removedImages.push(...item.attachments.map((attachment) => attachment.name))
      next.imageAttached = false
      next.note = '当前模型接口无法接收图片内容，已降级为只返回文件信息（名称 / 类型 / 大小）'
    }
    if (typeof next.content === 'string' && next.content.length > DEGRADE_TEXT_CHARS) {
      const full = next.content
      next.content = clipText(full, DEGRADE_TEXT_CHARS)
      next.truncated = true
      next.contentLength = full.length
      next.note = '正文过长，已只保留开头部分'
    }
    const result: ToolResult = { ok: true, data: next }
    changed.push({ ...item, result, payload: JSON.stringify(result) })
  }
  return { changed, removedImages }
}

function parseArguments(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    return {}
  } catch {
    return {}
  }
}

function batchSize(args: Record<string, unknown>): number {
  let size = 0
  for (const key of ['ids', 'questionIds', 'noteIds', 'fileIds', 'wrongIds']) {
    const value = args[key]
    if (Array.isArray(value)) size = Math.max(size, value.length)
  }
  return size
}

/** 演示模式文本按句子切块，模拟流式输出 */
function splitDemoText(text: string): string[] {
  if (!text) return []
  const chunks: string[] = []
  const parts = text.split(/(?<=[。！？\n])/)
  let buffer = ''
  for (const part of parts) {
    buffer += part
    if (buffer.length >= 18) {
      chunks.push(buffer)
      buffer = ''
    }
  }
  if (buffer) chunks.push(buffer)
  return chunks.length > 0 ? chunks : [text]
}

function isAbort(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError'
}

/** 把用户消息附带的对象整理成一段文字，让模型用现有工具按 id 取详情（图片附件不在这里，ChatAttachment 无图片 kind） */
function attachmentsContext(attachments: ChatAttachment[]): string {
  const lines: string[] = []
  for (const item of attachments) {
    if (item.kind === 'resource') {
      lines.push(item.local
        ? '· 本机文件《' + item.name + '》id=' + item.id + '（资料节点，用 fs_read 读取）'
        : '· 资料《' + item.name + '》id=' + item.id + '（用 fs_read 读取）')
    } else if (item.kind === 'paper') {
      lines.push('· 试卷《' + item.name + '》id=' + item.id + '（用 paper_get 查看）')
    } else if (item.kind === 'wrong') {
      lines.push('· 错题《' + item.name + '》id=' + item.id + (item.questionId ? '，题目 id=' + item.questionId : '') + '（用 question_get / wrong_get 查看）')
    } else if (item.kind === 'question') {
      lines.push('· 题目《' + item.name + '》id=' + item.id + '（用 question_get 查看）')
    }
  }
  return lines.length > 0 ? '本轮附加上下文：\n' + lines.join('\n') : ''
}

function toModelMessages(messages: ChatMessage[]): ModelMessage[] {
  const out: ModelMessage[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      const extra = message.attachments && message.attachments.length > 0 ? attachmentsContext(message.attachments) : ''
      out.push({ role: 'user', content: extra ? message.content + '\n\n' + extra : message.content })
      continue
    }
    if (message.role === 'assistant') {
      const toolCalls: OpenAIToolCall[] = (message.toolCalls ?? []).map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
      }))
      const row: ModelMessage = { role: 'assistant', content: message.content || null }
      if (toolCalls.length > 0) row.tool_calls = toolCalls
      out.push(row)
      continue
    }
    out.push({
      role: 'tool',
      tool_call_id: message.toolCallId ?? '',
      content: message.content || JSON.stringify(message.toolResult ?? null),
    })
  }
  return out
}

interface RecordExecution {
  payload: string
  toolResult?: ToolResult
  /** fs_read 等工具读取到的图片：由 Agent 转成多模态 user 消息附给模型 */
  attachments?: ToolAttachment[]
}

/** 执行单个工具（含危险操作确认）并返回给模型的结果载荷 */
async function executeRecord(
  record: ToolCallRecord,
  chatId: string,
  hooks: AgentHooks,
  permissionMode: PermissionMode,
  canReadImages: boolean,
): Promise<RecordExecution> {
  const tool = getTool(record.name)
  hooks.onToolUpdate?.(cloneRecord(record))
  if (!tool) {
    record.status = 'failed'
    record.error = '未知工具：' + record.name
    hooks.onToolUpdate?.(cloneRecord(record))
    return { payload: JSON.stringify(fail('NOT_FOUND', record.error)) }
  }

  // 权限四档的执行期判定（D31）：
  // - readonly：查询类以外的工具一律直接拒绝（与不下发写类工具形成双保险）；
  // - restricted：所有写操作（risk=write / danger）都先确认；
  // - default：删除等 danger、或单次影响 ≥10 个对象的批量写操作需要确认；
  // - full：一律不确认。
  if (isReadOnlyMode(permissionMode) && tool.risk !== 'read') {
    record.status = 'rejected'
    record.error = '当前为「仅读取」权限，已拒绝执行 ' + record.name
    hooks.onToolUpdate?.(cloneRecord(record))
    return {
      payload: JSON.stringify(
        fail(
          'PERMISSION',
          record.error,
          '不要重试；如需修改数据，请提示用户到「设置 → AI 模型与权限」把权限切到「受限权限 / 默认权限 / 完全权限」',
        ),
      ),
    }
  }
  const batch = batchSize(record.args)
  const batchTooLarge = batch >= 10
  const needsConfirm = permissionMode === 'full'
    ? false
    : permissionMode === 'restricted'
      ? tool.risk !== 'read'
      : tool.risk === 'danger' || batchTooLarge
  const confirmReason = !needsConfirm
    ? undefined
    : tool.risk === 'danger'
      ? '这是删除 / 覆盖等高风险的写操作'
      : batchTooLarge
        ? '本次操作影响 ' + batch + ' 个对象（≥10），按批量操作处理'
        : '当前为「受限权限」，所有修改都需要你确认'
  if (needsConfirm) {
    record.status = 'awaiting_confirm'
    hooks.onToolUpdate?.(cloneRecord(record))
    const allowed = hooks.onConfirm ? await hooks.onConfirm(cloneRecord(record), confirmReason) : false
    if (!allowed) {
      record.status = 'rejected'
      record.error = '用户取消了该操作'
      hooks.onToolUpdate?.(cloneRecord(record))
      return { payload: JSON.stringify(fail('PERMISSION', record.error, '不要重试，向用户说明已取消')) }
    }
  }

  record.status = 'running'
  hooks.onToolUpdate?.(cloneRecord(record))
  // 提问类工具在等待用户回复期间把状态切到 awaiting_answer，前端据此展示提问卡
  const ask = hooks.onAsk
    ? async (request: AskRequest): Promise<AskAnswer> => {
        record.status = 'awaiting_answer'
        hooks.onToolUpdate?.(cloneRecord(record))
        hooks.onStatus?.('等待你的回复…')
        const answer = await hooks.onAsk!(request)
        record.status = 'running'
        hooks.onToolUpdate?.(cloneRecord(record))
        hooks.onStatus?.('正在执行操作…')
        return answer
      }
    : undefined
  // 过程上报：工具内部调用模型时（question_generate 等）把阶段与流式输出实时交给界面
  let lastLiveAt = 0
  const onProgress = (event: ToolProgress) => {
    const live = record.live ?? (record.live = {})
    if (event.kind === 'stage') {
      live.stage = event.delta
    } else {
      const key = event.kind === 'text' ? 'text' : 'reasoning'
      live[key] = ((live[key] ?? '') + event.delta).slice(-MAX_LIVE_CHARS)
    }
    const now = Date.now()
    if (event.kind === 'stage' || now - lastLiveAt >= 80) {
      lastLiveAt = now
      hooks.onToolUpdate?.(cloneRecord(record))
    }
  }
  let toolResult: ToolResult
  try {
    toolResult = await executeTool(record.name, record.args, {
      chatId,
      confirm: hooks.onConfirm,
      ask,
      canReadImages,
      onProgress,
    })
  } catch (error) {
    toolResult = fail('INTERNAL', error instanceof Error ? error.message : String(error))
  }
  record.status = toolResult.ok ? 'done' : 'failed'
  if (toolResult.ok && toolResult.opLogId) record.opLogId = toolResult.opLogId
  record.result = toolResult.ok ? toolResult.data : toolResult
  record.error = toolResult.ok ? undefined : toolResult.message
  hooks.onToolUpdate?.(cloneRecord(record))
  // 统一按 docs/04 §1 的 { ok, data } / { ok:false, code, message, hint } 信封回填给模型与数据库，
  // 模型服务与演示 mock 都依赖这个信封判断执行结果。
  const payload = JSON.stringify(withoutAttachments(toolResult))
  const attachments = toolResult.ok ? toolResult.attachments : undefined
  return { payload, toolResult, attachments }
}

/** 执行一次完整的 AI 任务（可连续调用多个工具）；消息持久化在 chats 表。 */
export async function runAgent(userText: string, options: AgentRunOptions): Promise<AgentRunResult> {
  const text = userText.trim()
  if (!text) return { content: '', toolCalls: [], aborted: false }
  const settings = options.settings ?? (await settingsRepo.get())
  const permissionMode = normalizePermissionMode(
    options.permissionMode ?? settings.ai.permissionMode,
    options.confirmWrites ?? settings.ai.confirmWrites,
  )
  const hooks = options.hooks ?? {}
  const chatId = options.chatId
  const config = configFromSettings(settings)
  // 内置本地小模型：不走演示模式、不向模型暴露工具（小模型无法可靠调用工具），由本地推理生成回答
  const isLocalModel = !!resolveBuiltinModel(config)
  // 未配置 Key 时进入演示模式（docs/03 §6.4）：本地规则引擎模拟模型，工具调用仍真实执行
  const demoMode = !isLocalModel && (!settings.ai.apiKey || settings.ai.demoMode)
  const canReadImages = canReadImagesFrom(settings)
  const attachments = options.attachments && options.attachments.length > 0 ? options.attachments : undefined

  await chatsRepo.addMessage({ chatId, role: 'user', content: text, attachments, ts: Date.now() })
  const chat = await chatsRepo.get(chatId)
  if (chat) {
    const title = chat.title && chat.title !== '新对话' ? chat.title : text.slice(0, 24)
    await chatsRepo.update(chatId, { title })
  }
  const history = await chatsRepo.messages(chatId)
  // 消息时间戳单调递增：同毫秒内写入多条会让 sortBy('ts') 顺序不稳定
  let nextTs = history.reduce((max, message) => Math.max(max, message.ts + 1), Date.now())
  const takeTs = () => nextTs++
  const systemPrompt = isLocalModel ? LOCAL_MODEL_SYSTEM_PROMPT : await buildSystemPrompt(settings)
  const modelMessages: ModelMessage[] = [{ role: 'system', content: systemPrompt }, ...toModelMessages(history)]
  const allCalls: ToolCallRecord[] = []
  let streamed = ''
  // 上一轮的工具结果与 assistant 消息：接口因图片 / 超长内容报错时用来降级并重试
  let roundToolMessages: RoundToolMessage[] = []
  let lastAssistantMessageId: string | null = null

  /**
   * 接口因内容报错（不支持图片 / 上下文超限 / 请求体过大）时的降级：
   * 把工具结果改成只给文件信息、去掉多模态 user 消息、给模型追加一段说明；
   * 返回 true 表示已降级，可以重试本轮请求。
   */
  const degradeContentError = async (error: unknown): Promise<boolean> => {
    if (roundToolMessages.length === 0 || !isContentRelatedError(error)) return false
    const { changed, removedImages } = degradeRoundMessages(roundToolMessages)
    if (changed.length === 0) return false
    const byId = new Map(changed.map((item) => [item.record.id, item]))
    for (const message of modelMessages) {
      if (message.role !== 'tool') continue
      const item = byId.get(String(message.tool_call_id ?? ''))
      if (item) message.content = item.payload
    }
    // 去掉上一条携带 image_url 的多模态 user 消息（tool 消息本身不能带图片）
    while (modelMessages.length > 0) {
      const last = modelMessages[modelMessages.length - 1]
      if (last.role === 'user' && Array.isArray(last.content)) modelMessages.pop()
      else break
    }
    for (const item of changed) {
      item.record.result = item.result.ok ? item.result.data : item.result
      await chatsRepo.updateMessage(item.messageId, {
        content: item.payload,
        toolResult: item.result.ok ? item.result.data : item.result,
      })
      hooks.onToolUpdate?.(cloneRecord(item.record))
    }
    const records = roundToolMessages.map((item) => item.record)
    if (lastAssistantMessageId) await chatsRepo.updateMessage(lastAssistantMessageId, { toolCalls: records })
    const detail = error instanceof Error && error.message ? '（接口返回：' + clipText(error.message, 160) + '）' : ''
    modelMessages.push({
      role: 'user',
      content:
        '（系统提示）刚才通过工具读取的内容无法交给当前模型' +
        detail +
        '，已降级为只提供文件信息。' +
        (removedImages.length > 0 ? '受影响的图片：' + removedImages.join('、') + '。' : '') +
        '不要猜测图片或未返回的正文内容：请基于现有文件信息回答，并在回复里明确告诉用户——当前模型无法接收图片（或内容超出模型上限），可以到「设置 → AI 模型」换用支持图片输入的多模态模型，或说明想了解文件中的哪部分内容。',
    })
    roundToolMessages = changed
    return true
  }

  try {
    // 无工具调用次数上限：只有模型不再返回 tool_calls（正常结束）或用户 abort 时才退出
    while (true) {
      hooks.onStatus?.('正在思考…')
      let content = ''
      let reasoning = ''
      let result: ModelCallResult
      if (demoMode) {
        const rows = await chatsRepo.messages(chatId)
        const reply = await demoReply(text, rows)
        for (const chunk of splitDemoText(reply.reasoning ?? '')) {
          if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          reasoning += chunk
          hooks.onStatus?.(null)
          hooks.onReasoning?.(chunk)
          await new Promise((resolve) => setTimeout(resolve, 12))
        }
        const chunks = splitDemoText(reply.content)
        for (const chunk of chunks) {
          if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
          streamed += chunk
          content += chunk
          hooks.onStatus?.(null)
          hooks.onDelta?.(chunk)
          await new Promise((resolve) => setTimeout(resolve, 24))
        }
        result = { content: reply.content, toolCalls: reply.toolCalls, reasoning: reply.reasoning }
      } else {
        const tools = isLocalModel
          ? []
          : openAITools({
              disabledPacks: settings.ai.disabledPacks,
              permissionMode,
            })
        const callOptions = {
          signal: options.signal,
          reasoningEffort: options.reasoningEffort,
          onText: (delta: string) => {
            streamed += delta
            content += delta
            hooks.onStatus?.(null)
            hooks.onDelta?.(delta)
          },
          onReasoning: (delta: string) => {
            reasoning += delta
            hooks.onStatus?.(null)
            hooks.onReasoning?.(delta)
          },
          ...(isLocalModel ? { maxTokens: 384 } : {}),
        }
        try {
          result = await callModel(config, modelMessages, tools, callOptions)
        } catch (error) {
          if (isAbort(error)) throw error
          // 内容类报错：先去掉图片 / 截断超长正文，降级为只给文件信息后重试一次
          content = ''
          reasoning = ''
          streamed = ''
          if (!(await degradeContentError(error))) throw error
          hooks.onStatus?.('当前模型无法接收该文件内容，已降级为文件信息…')
          result = await callModel(config, modelMessages, tools, callOptions)
        }
        if (result.reasoning) reasoning = result.reasoning
      }

      if (result.toolCalls.length === 0) {
        await chatsRepo.addMessage({
          chatId,
          role: 'assistant',
          content: result.content,
          reasoning: reasoning || undefined,
          ts: takeTs(),
        })
        hooks.onRoundEnd?.(result.content, [], reasoning || undefined)
        hooks.onStatus?.(null)
        return { content: result.content, toolCalls: allCalls, aborted: false }
      }

      const records: ToolCallRecord[] = result.toolCalls.map((call) => ({
        id: call.id,
        name: call.name,
        args: parseArguments(call.arguments),
        status: 'pending',
      }))
      allCalls.push(...records)
      const assistantMessage = await chatsRepo.addMessage({
        chatId,
        role: 'assistant',
        content: result.content,
        reasoning: reasoning || undefined,
        toolCalls: records,
        ts: takeTs(),
      })

      const toolPayloads: Array<{ id: string; content: string }> = []
      const imageAttachments: ToolAttachment[] = []
      const round: RoundToolMessage[] = []
      for (const record of records) {
        const execution = await executeRecord(record, chatId, hooks, permissionMode, canReadImages)
        if (execution.attachments && execution.attachments.length > 0) {
          imageAttachments.push(...execution.attachments)
        }
        toolPayloads.push({ id: record.id, content: execution.payload })
        // 持久化 role=tool 结果：OpenAI 协议要求 tool_calls 后必须有对应 tool 消息，
        // 否则下一次对话重放历史会被模型服务拒绝；演示 mock 也靠它读取真实对象 id。
        const toolMessage = await chatsRepo.addMessage({
          chatId,
          role: 'tool',
          content: execution.payload,
          toolCallId: record.id,
          toolName: record.name,
          toolResult: execution.toolResult
            ? execution.toolResult.ok
              ? execution.toolResult.data
              : execution.toolResult
            : undefined,
          ts: takeTs(),
        })
        round.push({
          record,
          messageId: toolMessage.id,
          result: execution.toolResult ?? { ok: false, code: 'INTERNAL', message: '工具未返回结果' },
          attachments: execution.attachments ?? [],
          payload: execution.payload,
        })
      }
      roundToolMessages = round
      lastAssistantMessageId = assistantMessage.id

      await chatsRepo.updateMessage(assistantMessage.id, { toolCalls: records })
      hooks.onRoundEnd?.(result.content, records, reasoning || undefined)

      modelMessages.push({
        role: 'assistant',
        content: result.content || null,
        tool_calls: result.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      })
      for (const payload of toolPayloads) {
        modelMessages.push({ role: 'tool', tool_call_id: payload.id, content: payload.content })
      }
      // 多模态：tool 消息不能携带图片，按 OpenAI 兼容协议补一条带 image_url 的 user 消息
      if (imageAttachments.length > 0) {
        modelMessages.push({
          role: 'user',
          content: [
            { type: 'text', text: '以下是刚才通过工具读取到的 ' + imageAttachments.length + ' 张图片，请直接看图回答（不要重复调用读取工具）。' },
            ...imageAttachments.map((item) => ({
              type: 'image_url' as const,
              image_url: { url: item.dataUrl, detail: 'auto' as const },
            })),
          ],
        })
      }
      // 下一轮开始前清空流式累积，避免误把旧内容当作新一轮
      streamed = ''
    }
  } catch (error) {
    if (isAbort(error)) return { content: streamed, toolCalls: allCalls, aborted: true }
    throw error
  }
}
