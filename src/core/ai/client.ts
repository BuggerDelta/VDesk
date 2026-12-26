// OpenAI 兼容客户端（docs/03 §6.1）：流式 chat/completions + 测试连接。
// 兼容 DeepSeek / OpenAI / 通义兼容模式 / 任意 OpenAI 兼容网关。
import type { AiModelConfig, AppSettings } from '@/core/types'
import { activeModelOf, clampTemperature, DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL, resolveModelForTask, type TaskModelTask } from './models'
import type { ModelCallOptions, ModelCallResult, ModelMessage, OpenAIToolDef } from './types'
import { resolveBuiltinModel } from '@/core/local-models/catalog'
import { localChatModel, LocalModelError, pingLocalModel } from '@/core/local-models/runtime'

export interface AiConfig {
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  /** 内置本地小模型 id；存在时请求走本机推理 */
  builtinId?: string
}

export interface TestConnectionResult {
  ok: boolean
  latencyMs?: number
  status?: number
  model?: string
  message?: string
}

export class AiError extends Error {
  code: string
  status?: number
  constructor(message: string, code = 'AI_ERROR', status?: number) {
    super(message)
    this.name = 'AiError'
    this.code = code
    this.status = status
  }
}

/** 单组模型配置 -> 请求参数（设置页测试连接、当前模型调用共用） */
export function configFromModel(model: AiModelConfig): AiConfig {
  return {
    baseUrl: (model.baseUrl || DEFAULT_AI_BASE_URL).trim() || DEFAULT_AI_BASE_URL,
    apiKey: (model.apiKey || '').trim(),
    model: (model.model || DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL,
    temperature: clampTemperature(model.temperature),
    ...(model.builtinId?.trim() ? { builtinId: model.builtinId.trim() } : {}),
  }
}

/** 取设置里当前选中的模型生成请求参数 */
export function configFromSettings(settings: AppSettings): AiConfig {
  return configFromModel(activeModelOf(settings))
}

/** 取出题 / 判题单独指定（或回退当前）的模型生成请求参数 */
export function configFromTaskSettings(settings: AppSettings, task: TaskModelTask): AiConfig {
  return configFromModel(resolveModelForTask(settings, task))
}

/** 允许用户填 .../v1、.../v1/ 或完整的 .../chat/completions */
export function chatEndpoint(baseUrl: string): string {
  const trimmed = (baseUrl || '').trim().replace(/\/+$/, '')
  if (!trimmed) return 'https://api.deepseek.com/v1/chat/completions'
  if (/\/chat\/completions$/.test(trimmed)) return trimmed
  return trimmed + '/chat/completions'
}

function requestHeaders(config: AiConfig): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (config.apiKey) headers.Authorization = 'Bearer ' + config.apiKey
  return headers
}

function normalizeMessages(messages: ModelMessage[]): Array<Record<string, unknown>> {
  return messages.map((message) => {
    const row: Record<string, unknown> = { role: message.role, content: message.content }
    if (message.tool_calls && message.tool_calls.length > 0) row.tool_calls = message.tool_calls
    if (message.tool_call_id) row.tool_call_id = message.tool_call_id
    return row
  })
}

function extractErrorMessage(text: string): string {
  const raw = (text || '').trim()
  if (!raw) return ''
  try {
    const json = JSON.parse(raw) as { error?: { message?: string } | string; message?: string }
    if (typeof json.error === 'string') return json.error
    if (json.error && typeof json.error === 'object' && json.error.message) return json.error.message
    if (typeof json.message === 'string') return json.message
  } catch {
    // 非 JSON 错误体，直接返回截断文本
  }
  return raw.slice(0, 300)
}

function isAbortError(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError'
}

function parseNonStream(payload: unknown): ModelCallResult {
  const json = payload as {
    choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> }; finish_reason?: string }>
    error?: { message?: string }
  }
  const choice = json?.choices?.[0]
  if (!choice || !choice.message) {
    throw new AiError(json?.error?.message || '模型返回格式异常（缺少 choices[0].message）', 'BAD_RESPONSE')
  }
  const content = typeof choice.message.content === 'string' ? choice.message.content : ''
  const rawReasoning = choice.message.reasoning_content ?? choice.message.reasoning
  const reasoning = typeof rawReasoning === 'string' ? rawReasoning : ''
  const toolCalls = (choice.message.tool_calls ?? []).map((call, index) => ({
    id: call.id || 'call_' + index,
    name: call.function?.name || '',
    arguments: call.function?.arguments || '{}',
  }))
  return { content, toolCalls, finishReason: choice.finish_reason, reasoning: reasoning || undefined }
}

async function readStream(response: Response, options: ModelCallOptions): Promise<ModelCallResult> {
  const reader = response.body?.getReader()
  if (!reader) throw new AiError('模型响应为空（无响应体）', 'EMPTY_RESPONSE')
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let reasoning = ''
  const toolCalls = new Map<number, { id: string; name: string; args: string }>()
  let finishReason: string | undefined
  let finished = false

  const consumeLine = (line: string): boolean => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return false
    const payload = trimmed.slice(5).trim()
    if (!payload) return false
    if (payload === '[DONE]') return true
    let json: unknown
    try {
      json = JSON.parse(payload)
    } catch {
      return false
    }
    const chunk = json as {
      error?: { message?: string }
      choices?: Array<{
        finish_reason?: string | null
        delta?: {
          content?: string | null
          reasoning_content?: string | null
          reasoning?: string | null
          tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>
        }
      }>
    }
    if (chunk.error?.message) throw new AiError(chunk.error.message, 'STREAM_ERROR')
    const choice = chunk.choices?.[0]
    const delta = choice?.delta
    if (delta?.content) {
      content += delta.content
      options.onText?.(delta.content)
    }
    const reasoningDelta = delta?.reasoning_content ?? delta?.reasoning
    if (typeof reasoningDelta === 'string' && reasoningDelta) {
      reasoning += reasoningDelta
      options.onReasoning?.(reasoningDelta)
    }
    for (const call of delta?.tool_calls ?? []) {
      const index = typeof call.index === 'number' ? call.index : toolCalls.size
      const current = toolCalls.get(index) ?? { id: '', name: '', args: '' }
      if (call.id) current.id = call.id
      if (call.function?.name) current.name += call.function.name
      if (call.function?.arguments) current.args += call.function.arguments
      toolCalls.set(index, current)
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason
    return false
  }

  while (!finished) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (consumeLine(line)) {
        finished = true
        break
      }
    }
  }
  if (!finished && buffer) consumeLine(buffer)

  const ordered = [...toolCalls.entries()].sort((a, b) => a[0] - b[0])
  return {
    content,
    toolCalls: ordered.map(([index, call]) => ({
      id: call.id || 'call_' + index,
      name: call.name,
      arguments: call.args || '{}',
    })),
    finishReason,
    reasoning: reasoning || undefined,
  }
}

/** 发起一次模型调用；有 tools 时模型可能返回 tool_calls。 */
export async function callModel(
  config: AiConfig,
  messages: ModelMessage[],
  tools: OpenAIToolDef[],
  options: ModelCallOptions = {},
): Promise<ModelCallResult> {
  if (resolveBuiltinModel(config)) {
    try {
      return await localChatModel(
        { builtinId: config.builtinId, baseUrl: config.baseUrl, temperature: config.temperature },
        messages,
        { onText: options.onText, signal: options.signal, maxTokens: options.maxTokens },
      )
    } catch (error) {
      if (error instanceof LocalModelError) {
        if (error.code === 'ABORTED') throw new DOMException('已取消生成', 'AbortError')
        throw new AiError(error.message, error.code)
      }
      throw error
    }
  }
  if (!config.apiKey) {
    throw new AiError('尚未配置模型 API Key。请到「设置 → AI 模型」填写 BaseURL / API Key / 模型名。', 'NO_API_KEY')
  }
  const controller = new AbortController()
  const abortFromOutside = () => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', abortFromOutside, { once: true })
  }
  const body: Record<string, unknown> = {
    model: config.model,
    messages: normalizeMessages(messages),
    temperature: config.temperature,
    stream: true,
  }
  if (tools.length > 0) body.tools = tools
  // 思考强度：仅「低 / 高 / 最高」时下发，关闭档不带该字段，兼容不支持它的模型服务
  if (options.reasoningEffort && options.reasoningEffort !== 'off') {
    body.reasoning_effort = options.reasoningEffort
  }
  try {
    const response = await fetch(chatEndpoint(config.baseUrl), {
      method: 'POST',
      headers: requestHeaders(config),
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      const detail = extractErrorMessage(text) || response.statusText
      throw new AiError('模型请求失败（HTTP ' + response.status + '）：' + detail, 'HTTP_ERROR', response.status)
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.includes('application/json')) {
      return parseNonStream(await response.json())
    }
    return await readStream(response, options)
  } catch (error) {
    if (isAbortError(error)) throw error
    if (error instanceof AiError) throw error
    const message = error instanceof Error ? error.message : String(error)
    throw new AiError('模型请求失败：' + message, 'NETWORK_ERROR')
  } finally {
    options.signal?.removeEventListener('abort', abortFromOutside)
  }
}

/** 设置页「测试连接」：发送一条极短请求，返回延迟与错误原因。 */
export async function testConnection(config: AiConfig, timeoutMs = 20000): Promise<TestConnectionResult> {
  const local = resolveBuiltinModel(config)
  if (local) {
    if (!local.def) return { ok: false, message: '未找到内置模型：' + local.modelId + '，请到「设置 → AI 模型」重新选择内置小模型。' }
    return pingLocalModel(local.modelId, Math.max(timeoutMs, 5000))
  }
  if (!config.apiKey) return { ok: false, message: '未填写 API Key' }
  const started = Date.now()
  try {
    const response = await fetch(chatEndpoint(config.baseUrl), {
      method: 'POST',
      headers: requestHeaders(config),
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'user', content: 'ping' }],
        temperature: 0,
        max_tokens: 8,
        stream: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const latencyMs = Date.now() - started
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return { ok: false, latencyMs, status: response.status, message: extractErrorMessage(text) || response.statusText }
    }
    const json = (await response.json().catch(() => null)) as {
      model?: string
      choices?: Array<{ message?: { content?: unknown } }>
    } | null
    const reply = json?.choices?.[0]?.message?.content
    return {
      ok: true,
      latencyMs,
      status: response.status,
      model: json?.model || config.model,
      message: typeof reply === 'string' ? reply.slice(0, 40) : undefined,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, latencyMs: Date.now() - started, message }
  }
}
