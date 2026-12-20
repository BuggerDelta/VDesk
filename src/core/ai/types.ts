// AI 工具协议类型（docs/04-AI-工具协议.md）：工具定义、风险分级、执行上下文与模型调用类型。
import type { ReasoningEffort, ToolCallRecord } from '@/core/types'

export type ToolRisk = 'read' | 'write' | 'danger'

export interface JsonSchemaField {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  description?: string
  enum?: Array<string | number>
  items?: JsonSchemaField
  minimum?: number
  maximum?: number
  default?: unknown
}

export interface ToolParameters {
  type: 'object'
  properties: Record<string, JsonSchemaField>
  required?: string[]
}


/** 向用户提问的请求（工具 ui_ask_user 通过 ctx.ask 交给 UI 渲染） */
export interface AskRequest {
  question: string
  header?: string
  options?: string[]
  multiSelect?: boolean
  allowText?: boolean
}

/** 用户对提问的回复；skipped 表示用户跳过（按取消处理，不要重复追问） */
export interface AskAnswer {
  selected: string[]
  text: string
  skipped: boolean
}

/** 工具执行上下文：危险操作的确认回调、向用户提问的回调与过程上报由 UI / Agent 注入 */
export interface ToolContext {
  chatId?: string
  confirm?: (call: ToolCallRecord) => Promise<boolean>
  ask?: (request: AskRequest) => Promise<AskAnswer>
  /** 当前模型是否标注支持图片输入（仅用于界面提示）：fs_read 现在对所有模型都尝试附带图片，接口报错时由 Agent 自动降级 */
  canReadImages?: boolean
  /** 过程上报：工具内部调用模型（如 question_generate）时把阶段 / 流式输出交给界面展示 */
  onProgress?: (event: ToolProgress) => void
}

/** 工具内部模型调用的过程事件（界面用于「AI 执行过程」实时展示） */
export interface ToolProgress {
  kind: 'stage' | 'text' | 'reasoning'
  /** kind=stage 时是阶段文案（整体替换）；text / reasoning 时是增量文本 */
  delta: string
}

/** 工具返回给模型的图片附件（不进入工具结果 JSON，由 Agent 转成多模态消息） */
export interface ToolAttachment {
  kind: 'image'
  mime: string
  /** data:image/...;base64,... */
  dataUrl: string
  name: string
}

/**
 * 工具返回给界面的跳转链接（放在 ToolResult.data.link）：
 * 导航类工具只生成链接，由界面在回复下方渲染按钮、用户点击后才真正跳转。
 */
export interface ToolLink {
  /** 按钮文案，如「打开试卷《期中卷》」 */
  label: string
  /** 目标路由（HashRouter 的 path，不带 #），如 /paper/<id> */
  to: string
  /** 目标类型：paper 试卷 / note 笔记 / resource 资料夹 / module 模块页 */
  kind: 'paper' | 'note' | 'resource' | 'module'
  /** 目标对象 id（模块页可省略） */
  id?: string
}

export interface ToolSuccess<T = unknown> {
  ok: true
  data: T
  /** 写操作对应的 OpLog id（供 UI 撤销按钮使用，不传给模型语义） */
  opLogId?: string
  /** 需要附给模型的图片（fs_read 读取图片时使用；Agent 会剥离后转成多模态 user 消息） */
  attachments?: ToolAttachment[]
}

export interface ToolFailure {
  ok: false
  code: string
  message: string
  hint?: string
}

export type ToolResult<T = unknown> = ToolSuccess<T> | ToolFailure

export interface ToolDef {
  name: string
  description: string
  parameters: ToolParameters
  risk: ToolRisk
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>
}

export interface OpenAIToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface OpenAIToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: ToolParameters }
}

export type ModelRole = 'system' | 'user' | 'assistant' | 'tool'

/** 多模态内容分片：OpenAI 兼容协议的 content 数组 */
export type ModelContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } }

export interface ModelMessage {
  role: ModelRole
  content: string | ModelContentPart[] | null
  tool_calls?: OpenAIToolCall[]
  tool_call_id?: string
}

export interface ModelCallOptions {
  onText?: (delta: string) => void
  /** 推理流增量（DeepSeek reasoner 的 reasoning_content / 兼容网关的 reasoning） */
  onReasoning?: (delta: string) => void
  signal?: AbortSignal
  /** 思考强度：非 off 时请求体附带 reasoning_effort（OpenAI / DeepSeek 兼容写法） */
  reasoningEffort?: ReasoningEffort
  /** 最大生成 token 数（仅本地小模型使用） */
  maxTokens?: number
}

/** 模型原始 tool_calls（arguments 为 JSON 字符串，由 agent 解析） */
export interface ModelToolCall {
  id: string
  name: string
  arguments: string
}

export interface ModelCallResult {
  content: string
  toolCalls: ModelToolCall[]
  finishReason?: string
  /** 本轮思考内容（模型未返回推理流时为空） */
  reasoning?: string
}
