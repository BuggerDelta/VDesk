// 内置本地小模型运行时：基于 @huggingface/transformers（ONNX Runtime Web，WebGPU 优先，WASM 回退）
// 负责：设备探测、模型下载/删除/加载/卸载、流式生成、测试连接。
// 注意：@huggingface/transformers 只在真正加载模型时动态 import，避免拖慢首屏。
import type { ModelCallOptions, ModelCallResult, ModelMessage } from '@/core/ai/types'
import {
  deviceLabel,
  filesForDevice,
  getBuiltinModel,
  loadLocalModelPrefs,
  quantForDevice,
  resolveBuiltinModel,
  totalBytesForDevice,
  type BuiltinModelDef,
  type BuiltinModelId,
  type LocalDevice,
  type LocalDevicePref,
  type LocalModelPrefs,
  type LocalQuant,
  type LocalSourcePref,
} from './catalog'
import {
  deleteLocalRepo,
  estimateLocalStorage,
  getLocalFile,
  listCachedRepoBytes,
  listLocalRepoFiles,
  putLocalFile,
  transformersLocalCache,
} from './cache'

export class LocalModelError extends Error {
  code: string
  constructor(message: string, code = 'LOCAL_MODEL_ERROR') {
    super(message)
    this.name = 'LocalModelError'
    this.code = code
  }
}

type TransformersModule = typeof import('@huggingface/transformers')
type TextGenerator = (input: string, options?: Record<string, unknown>) => Promise<unknown>

interface TokenizerLike {
  apply_chat_template: (messages: Array<Record<string, unknown>>, options?: Record<string, unknown>) => string | Promise<string>
}

interface LoadedLocalModel {
  modelId: BuiltinModelId
  device: LocalDevice
  dtype: LocalQuant
  generator: TextGenerator
  tokenizer: TokenizerLike
  module: TransformersModule
}

export interface LocalDownloadProgress {
  modelId: string
  device: LocalDevice
  file: string
  fileIndex: number
  fileCount: number
  loadedBytes: number
  totalBytes: number
  percent: number
}

export interface LocalModelStateSnapshot {
  snapshotVersion: number
  loadedModelId: string | null
  loadedDevice: LocalDevice | null
  loadingModelId: string | null
  /** 正在下载的模型进度（key 为模型 id） */
  downloads: Record<string, LocalDownloadProgress>
  lastError: string | null
}

const OFFICIAL_HOST = 'https://huggingface.co'
const MIRROR_HOST = 'https://hf-mirror.com'

let transformerModule: TransformersModule | null = null
let envConfigured = false
let loaded: LoadedLocalModel | null = null
let loadingPromise: Promise<{ device: LocalDevice; dtype: LocalQuant }> | null = null
let generating = false
let webgpuProbe: Promise<boolean> | null = null
const activeDownloads = new Map<string, AbortController>()

let stateVersion = 0
let state: LocalModelStateSnapshot = {
  snapshotVersion: 0,
  loadedModelId: null,
  loadedDevice: null,
  loadingModelId: null,
  downloads: {},
  lastError: null,
}

type LocalStateListener = (snapshot: LocalModelStateSnapshot) => void
const listeners = new Set<LocalStateListener>()

export function subscribeLocalModelState(listener: LocalStateListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getLocalModelState(): LocalModelStateSnapshot {
  return {
    ...state,
    downloads: Object.fromEntries(Object.entries(state.downloads).map(([id, p]) => [id, { ...p }])),
  }
}

function updateState(patch: Partial<Omit<LocalModelStateSnapshot, 'snapshotVersion'>>): void {
  stateVersion += 1
  state = { ...state, ...patch, snapshotVersion: stateVersion }
  for (const listener of listeners) {
    try {
      listener(getLocalModelState())
    } catch {
      // 监听器异常不影响运行时
    }
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { name?: string; code?: string }
  return e.name === 'AbortError' || e.code === 'ABORTED'
}

function requireDef(modelId: string): BuiltinModelDef {
  const def = getBuiltinModel(modelId)
  if (!def) throw new LocalModelError('未找到内置模型：' + modelId, 'MODEL_NOT_FOUND')
  return def
}

/* ---------------------------------- 硬件探测 ---------------------------------- */

/** 是否具备 WebGPU（navigator.gpu 且有可用适配器）；结果缓存 */
export function probeWebGpu(): Promise<boolean> {
  if (typeof navigator === 'undefined') return Promise.resolve(false)
  const gpu = (navigator as unknown as { gpu?: { requestAdapter?: () => Promise<unknown | null> } }).gpu
  if (!gpu || typeof gpu.requestAdapter !== 'function') return Promise.resolve(false)
  if (!webgpuProbe) {
    webgpuProbe = Promise.resolve()
      .then(() => gpu.requestAdapter!())
      .then((adapter) => !!adapter)
      .catch(() => false)
  }
  return webgpuProbe
}

/** 根据偏好解析实际设备：auto→有 WebGPU 用 WebGPU，否则 WASM；显式选 WebGPU 但不可用时回退 WASM */
export async function resolveEffectiveDevice(pref?: LocalDevicePref): Promise<LocalDevice> {
  const choice = pref ?? loadLocalModelPrefs().device
  if (choice === 'wasm') return 'wasm'
  const available = await probeWebGpu()
  return available ? 'webgpu' : 'wasm'
}

export interface LocalHardwareInfo {
  /** navigator.deviceMemory 提供的近似内存（GB），可能缺失 */
  memoryGb?: number
  cores?: number
  webgpu: boolean
  crossOriginIsolated: boolean
}

export async function detectLocalHardware(): Promise<LocalHardwareInfo> {
  const nav = typeof navigator !== 'undefined' ? (navigator as unknown as { deviceMemory?: number; hardwareConcurrency?: number }) : {}
  return {
    memoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    cores: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : undefined,
    webgpu: await probeWebGpu(),
    crossOriginIsolated: typeof crossOriginIsolated !== 'undefined' ? !!crossOriginIsolated : false,
  }
}

/* -------------------------------- 推理引擎环境 -------------------------------- */

function wasmBaseUrl(): string {
  if (typeof location !== 'undefined' && location.protocol === 'file:') return 'vdesk-ort://ort/'
  if (typeof document !== 'undefined') return new URL('ort/', document.baseURI).href
  return '/ort/'
}

function usePlainWasmBuild(): boolean {
  // transformers.js 默认使用 asyncify 构建；仅 Safari 26 以下且无 WebGPU 时使用无后缀版本
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const safari = /Safari\//.test(ua) && !/Chrome\/|Chromium\//.test(ua)
  if (!safari) return false
  const match = /Version\/(\d+)/.exec(ua)
  const major = match ? Number(match[1]) : 0
  return major > 0 && major < 26
}

async function getTransformers(): Promise<TransformersModule> {
  if (transformerModule) return transformerModule
  try {
    transformerModule = await import('@huggingface/transformers')
  } catch (error) {
    throw new LocalModelError('本地推理引擎加载失败：' + errorText(error), 'ENGINE_LOAD_FAILED')
  }
  return transformerModule
}

function configureTransformersEnv(mod: TransformersModule): void {
  if (envConfigured) return
  const env = mod.env as unknown as {
    allowRemoteModels: boolean
    allowLocalModels: boolean
    useBrowserCache: boolean
    useCustomCache: boolean
    useFSCache?: boolean
    customCache: unknown
    remoteHost?: string
    backends: { onnx: { wasm: { wasmPaths?: unknown; numThreads?: number; proxy?: boolean } } }
  }
  // 所有文件由我们自己下载并写入 IndexedDB 缓存，transformers 只从缓存读取，不再联网
  env.allowRemoteModels = false
  env.allowLocalModels = false
  env.useBrowserCache = false
  env.useFSCache = false
  env.useCustomCache = true
  env.customCache = transformersLocalCache

  const wasm = env.backends?.onnx?.wasm
  if (wasm) {
    const prefix = wasmBaseUrl()
    const suffix = usePlainWasmBuild() ? '' : '.asyncify'
    wasm.wasmPaths = {
      mjs: prefix + 'ort-wasm-simd-threaded' + suffix + '.mjs',
      wasm: prefix + 'ort-wasm-simd-threaded' + suffix + '.wasm',
    }
    const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 1
    const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated
    wasm.numThreads = isolated ? Math.max(1, Math.min(4, cores)) : 1
    wasm.proxy = false
  }
  envConfigured = true
}

/* ---------------------------------- 缓存状态 ---------------------------------- */

export interface ModelCacheStatus {
  modelId: string
  /** 指定设备所需的全部文件是否都已缓存 */
  installed: Record<LocalDevice, boolean>
  /** 仓库已占用的总字节（含公共文件与全部已下载量化） */
  bytes: number
}

export async function getModelCacheStatus(modelId: string): Promise<ModelCacheStatus> {
  const def = requireDef(modelId)
  const files = await listLocalRepoFiles(def.repo)
  const sizeByPath = new Map(files.map((file) => [file.path, file.size]))
  const installedFor = (device: LocalDevice): boolean =>
    filesForDevice(def, device).every((file) => (sizeByPath.get(file.path) ?? 0) > 0)
  const bytes = [...sizeByPath.values()].reduce((sum, size) => sum + size, 0)
  return {
    modelId: def.id,
    installed: { webgpu: installedFor('webgpu'), wasm: installedFor('wasm') },
    bytes,
  }
}

export async function getLocalModelStorage(): Promise<{ repoBytes: Record<string, number>; usage?: number; quota?: number }> {
  let repoBytes: Record<string, number> = {}
  try {
    repoBytes = await listCachedRepoBytes()
  } catch {
    // IndexedDB 不可用时视为无缓存
  }
  const { usage, quota } = await estimateLocalStorage()
  return { repoBytes, usage, quota }
}

export function isLocalModelInstalled(modelId: string, device: LocalDevice): Promise<boolean> {
  return getModelCacheStatus(modelId).then((status) => status.installed[device])
}

/* ---------------------------------- 下载管理 ---------------------------------- */

function downloadUrl(def: BuiltinModelDef, path: string, source: LocalSourcePref): string {
  const host = source === 'hf' ? OFFICIAL_HOST : MIRROR_HOST
  return host + '/' + def.repo + '/resolve/main/' + path.split('/').map(encodeURIComponent).join('/')
}

async function fetchFileWithProgress(
  url: string,
  expectedBytes: number,
  onProgress: (loaded: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  let response: Response
  try {
    response = await fetch(url, { signal, cache: 'no-store' })
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw new LocalModelError('下载已取消', 'ABORTED')
    throw new LocalModelError('无法连接下载源，请检查网络或切换「下载源」后重试。（' + errorText(error) + '）', 'DOWNLOAD_FAILED')
  }
  if (!response.ok) {
    throw new LocalModelError(
      response.status === 404 ? '下载源缺少文件（404）：' + url : '下载失败（HTTP ' + response.status + '）：' + url,
      'DOWNLOAD_FAILED',
    )
  }
  const headerLength = Number(response.headers.get('content-length') || 0)
  const total = headerLength > 0 ? headerLength : expectedBytes
  if (!response.body || typeof response.body.getReader !== 'function') {
    const blob = await response.blob()
    onProgress(blob.size)
    return blob
  }
  const reader = response.body.getReader()
  const chunks: BlobPart[] = []
  let loadedBytes = 0
  let lastReport = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        chunks.push(value as unknown as BlobPart)
        loadedBytes += value.byteLength
        const now = Date.now()
        if (now - lastReport > 120) {
          lastReport = now
          onProgress(Math.min(loadedBytes, total))
        }
      }
    }
  } catch (error) {
    if (signal.aborted || isAbortError(error)) throw new LocalModelError('下载已取消', 'ABORTED')
    throw new LocalModelError('下载中断：' + errorText(error), 'DOWNLOAD_FAILED')
  }
  onProgress(Math.min(loadedBytes, total))
  if (expectedBytes > 0 && loadedBytes !== expectedBytes) {
    // 上游仓库文件大小可能变动：以实际下载字节为准继续（不中断），但过小的文件视为失败
    if (loadedBytes === 0) throw new LocalModelError('下载得到的文件为空：' + url, 'DOWNLOAD_FAILED')
  }
  return new Blob(chunks, { type: 'application/octet-stream' })
}

/**
 * 下载内置模型指定设备所需的全部文件到本机 IndexedDB 缓存；已缓存的文件自动跳过。
 * 下载过程中会通过 subscribeLocalModelState 推送进度。
 */
export async function downloadLocalModel(
  modelId: string,
  device: LocalDevice,
  options: { source?: LocalSourcePref; signal?: AbortSignal } = {},
): Promise<void> {
  const def = requireDef(modelId)
  if (activeDownloads.has(modelId)) throw new LocalModelError('该模型正在下载中', 'DOWNLOAD_IN_USE')
  const source = options.source ?? loadLocalModelPrefs().source
  const files = filesForDevice(def, device)
  const total = totalBytesForDevice(def, device)
  const controller = new AbortController()
  const abortFromOutside = () => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) throw new LocalModelError('下载已取消', 'ABORTED')
    options.signal.addEventListener('abort', abortFromOutside, { once: true })
  }
  activeDownloads.set(modelId, controller)

  // 存储配额预估：剩余配额不足以容纳未缓存部分时提前提示
  try {
    const cached = await listCachedRepoBytes()
    const already = Math.min(total, cached[def.repo] ?? 0)
    const remaining = Math.max(0, total - already)
    const estimate = await estimateLocalStorage()
    if (estimate.quota !== undefined && estimate.usage !== undefined) {
      const free = estimate.quota - estimate.usage
      if (free > 0 && remaining > free * 1.02) {
        throw new LocalModelError(
          '浏览器存储空间不足：还需要约 ' + Math.ceil(remaining / 1048576) + ' MB，当前可用约 ' + Math.floor(free / 1048576) + ' MB。可删除其它内置模型释放空间后重试。',
          'QUOTA',
        )
      }
    }
  } catch (error) {
    if (error instanceof LocalModelError) {
      activeDownloads.delete(modelId)
      options.signal?.removeEventListener('abort', abortFromOutside)
      throw error
    }
    // 配额估算失败不阻断下载
  }

  const report = (fileIndex: number, file: string, fileLoadedBytes: number, completedBytes: number): void => {
    const loadedBytes = Math.min(total, completedBytes + fileLoadedBytes)
    const percent = total > 0 ? Math.min(100, Math.round((loadedBytes / total) * 1000) / 10) : 0
    const downloads = { ...state.downloads }
    downloads[modelId] = {
      modelId,
      device,
      file,
      fileIndex,
      fileCount: files.length,
      loadedBytes,
      totalBytes: total,
      percent,
    }
    updateState({ downloads })
  }

  try {
    let completedBytes = 0
    for (let index = 0; index < files.length; index += 1) {
      if (controller.signal.aborted) throw new LocalModelError('下载已取消', 'ABORTED')
      const file = files[index]!
      const existing = await getLocalFile(def.repo + '/' + file.path)
      report(index, file.path, 0, completedBytes)
      if (existing && existing.size > 0) {
        completedBytes += file.bytes
        report(index, file.path, file.bytes, completedBytes)
        continue
      }
      const url = downloadUrl(def, file.path, source)
      const blob = await fetchFileWithProgress(
        url,
        file.bytes,
        (loadedBytes) => report(index, file.path, loadedBytes, completedBytes),
        controller.signal,
      )
      const contentType = /\.(json|jinja|txt)$/.test(file.path) ? 'text/plain; charset=utf-8' : 'application/octet-stream'
      await putLocalFile(def.repo, file.path, blob, contentType)
      completedBytes += file.bytes
      report(index, file.path, file.bytes, completedBytes)
    }
    const downloads = { ...state.downloads }
    delete downloads[modelId]
    updateState({ downloads })
  } catch (error) {
    const downloads = { ...state.downloads }
    delete downloads[modelId]
    if (controller.signal.aborted) {
      updateState({ downloads })
      throw new LocalModelError('下载已取消', 'ABORTED')
    }
    const wrapped = error instanceof LocalModelError ? error : new LocalModelError('下载失败：' + errorText(error), 'DOWNLOAD_FAILED')
    updateState({ downloads, lastError: wrapped.message })
    throw wrapped
  } finally {
    activeDownloads.delete(modelId)
    options.signal?.removeEventListener('abort', abortFromOutside)
  }
}

/** 取消正在进行的下载 */
export function cancelLocalModelDownload(modelId: string): boolean {
  const controller = activeDownloads.get(modelId)
  if (!controller) return false
  controller.abort()
  return true
}

export function isLocalModelDownloading(modelId: string): boolean {
  return activeDownloads.has(modelId)
}

/* ---------------------------------- 加载/卸载 ---------------------------------- */

function disposeLoadedModel(): void {
  if (!loaded) return
  const target = loaded
  loaded = null
  try {
    const maybeDisposable = target.generator as unknown as { dispose?: () => Promise<void> | void }
    if (typeof maybeDisposable.dispose === 'function') void Promise.resolve(maybeDisposable.dispose()).catch(() => undefined)
  } catch {
    // 释放失败不影响后续加载
  }
}

export interface LoadedModelInfo {
  device: LocalDevice
  dtype: LocalQuant
}

/** 加载（或复用已加载的）内置模型；只从本机缓存读取，不联网 */
export async function loadLocalModel(modelId: string, deviceOverride?: LocalDevice): Promise<LoadedModelInfo> {
  const def = requireDef(modelId)
  const device = deviceOverride ?? (await resolveEffectiveDevice())
  const dtype = quantForDevice(device)
  if (loaded && loaded.modelId === def.id && loaded.device === device) return { device, dtype }
  if (loadingPromise) {
    await loadingPromise.catch(() => undefined)
    if (loaded && loaded.modelId === def.id && loaded.device === device) return { device, dtype }
  }

  // 确认所需文件均已缓存
  for (const file of filesForDevice(def, device)) {
    const record = await getLocalFile(def.repo + '/' + file.path)
    if (!record || record.size <= 0) {
      throw new LocalModelError(
        '本地模型「' + def.name + '」尚未下载（当前设备：' + deviceLabel(device) + '），请先到「设置 → AI 模型 → 内置小模型」下载。',
        'NOT_DOWNLOADED',
      )
    }
  }

  disposeLoadedModel()
  updateState({ loadingModelId: def.id, lastError: null })
  const promise = (async (): Promise<LoadedModelInfo> => {
    const mod = await getTransformers()
    configureTransformersEnv(mod)
    let generator: unknown
    try {
      const pipelineOptions = { device, dtype } as unknown as Record<string, unknown>
      generator = await mod.pipeline('text-generation', def.repo, pipelineOptions)
    } catch (error) {
      const detail = errorText(error)
      if (device === 'webgpu') {
        throw new LocalModelError(
          '本地模型在 WebGPU 上加载失败（可能是显存不足或显卡不支持）：' + detail + '。请切换到 WASM 兼容模式并下载对应版本后重试。',
          'LOAD_FAILED',
        )
      }
      throw new LocalModelError('本地模型加载失败：' + detail, 'LOAD_FAILED')
    }
    const tokenizer = (generator as unknown as { tokenizer?: TokenizerLike }).tokenizer
    if (!tokenizer || typeof tokenizer.apply_chat_template !== 'function') {
      throw new LocalModelError('本地模型加载失败：分词器不可用', 'LOAD_FAILED')
    }
    loaded = {
      modelId: def.id,
      device,
      dtype,
      generator: generator as TextGenerator,
      tokenizer,
      module: mod,
    }
    updateState({ loadingModelId: null, loadedModelId: def.id, loadedDevice: device, lastError: null })
    return { device, dtype }
  })()
  loadingPromise = promise
  try {
    return await promise
  } catch (error) {
    updateState({ loadingModelId: null, lastError: errorText(error) })
    throw error
  } finally {
    if (loadingPromise === promise) loadingPromise = null
  }
}

/** 卸载当前已加载的模型（释放内存/显存，缓存文件保留） */
export async function unloadLocalModel(): Promise<void> {
  if (loadingPromise) await loadingPromise.catch(() => undefined)
  disposeLoadedModel()
  updateState({ loadedModelId: null, loadedDevice: null })
}

/** 删除某个内置模型的全部本机缓存文件（含所有量化版本） */
export async function deleteLocalModel(modelId: string): Promise<number> {
  const def = requireDef(modelId)
  if (activeDownloads.has(modelId)) {
    throw new LocalModelError('模型正在下载中，请先取消下载再删除。', 'DOWNLOAD_IN_USE')
  }
  if (generating && loaded?.modelId === def.id) {
    throw new LocalModelError('模型正在生成回答，请稍后再删除。', 'BUSY')
  }
  if (loaded?.modelId === def.id) {
    await unloadLocalModel()
  }
  const deleted = await deleteLocalRepo(def.repo)
  updateState({ lastError: null })
  return deleted
}

/* ---------------------------------- 对话生成 ---------------------------------- */

function contentToText(content: ModelMessage['content']): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

type ChatRole = 'system' | 'user' | 'assistant'
interface LocalChatMessage {
  role: ChatRole
  content: string
}

/** 把 OpenAI 风格消息裁剪为本地小模型可承受的上下文：只保留 system/user/assistant，合并连续同角色，限制总字符数 */
export function toLocalChatMessages(messages: ModelMessage[], def: BuiltinModelDef): LocalChatMessage[] {
  const maxChars = Math.max(1600, Math.floor(def.contextTokens * 2.2))
  const raw: LocalChatMessage[] = []
  for (const message of messages) {
    if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') continue
    const text = contentToText(message.content).trim()
    if (!text) continue
    const last = raw[raw.length - 1]
    if (last && last.role === message.role) last.content += '\n\n' + text
    else raw.push({ role: message.role, content: text })
  }
  if (raw.length === 0) raw.push({ role: 'user', content: '你好' })
  // 至少保留最后一条用户消息；从旧到新裁剪，确保总字符不超预算
  const system = raw[0]?.role === 'system' ? raw[0] : null
  const rest = system ? raw.slice(1) : raw.slice()
  const clipped = (text: string, limit: number): string => (text.length <= limit ? text : text.slice(0, Math.max(200, limit - 40)) + '\n…（已截断）')
  const systemText = system ? clipped(system.content, Math.floor(maxChars * 0.3)) : ''
  let budget = maxChars - systemText.length
  const kept: LocalChatMessage[] = []
  for (let i = rest.length - 1; i >= 0; i -= 1) {
    const item = rest[i]!
    const limit = i === rest.length - 1 ? Math.max(600, Math.floor(budget * 0.7)) : budget
    if (limit < 120) break
    const text = clipped(item.content, limit)
    kept.unshift({ role: item.role, content: text })
    budget -= text.length
  }
  if (kept.length === 0) kept.push({ role: 'user', content: '你好' })
  const result: LocalChatMessage[] = []
  if (systemText) result.push({ role: 'system', content: systemText })
  for (const item of kept) {
    const last = result[result.length - 1]
    if (last && last.role === item.role) last.content += '\n\n' + item.content
    else result.push({ ...item })
  }
  return result
}

async function buildLocalPrompt(
  tokenizer: TokenizerLike,
  messages: LocalChatMessage[],
  def: BuiltinModelDef,
): Promise<{ prompt: string; usedTemplate: boolean }> {
  try {
    const prompt = await Promise.resolve(
      tokenizer.apply_chat_template(messages as unknown as Array<Record<string, unknown>>, {
        tokenize: false,
        add_generation_prompt: true,
        ...(def.templateKwargs ?? {}),
      }),
    )
    if (typeof prompt === 'string' && prompt.trim()) return { prompt, usedTemplate: true }
  } catch {
    // 模板不兼容时退回到通用纯文本拼接
  }
  const lines = messages.map((message) => {
    if (message.role === 'system') return '系统提示：' + message.content
    if (message.role === 'assistant') return '助手：' + message.content
    return '用户：' + message.content
  })
  return { prompt: lines.join('\n\n') + '\n\n助手：', usedTemplate: false }
}

export interface LocalChatConfig {
  builtinId?: string
  baseUrl?: string
  model?: string
  temperature?: number
}

export interface LocalChatOptions extends ModelCallOptions {
  maxTokens?: number
}

/** 本机推理一次对话，支持流式回调（onText）与中断（signal） */
export async function localChatModel(
  config: LocalChatConfig,
  messages: ModelMessage[],
  options: LocalChatOptions = {},
): Promise<ModelCallResult> {
  const resolved = resolveBuiltinModel(config)
  if (!resolved) throw new LocalModelError('当前模型不是内置本地模型', 'NOT_LOCAL')
  const def = requireDef(resolved.modelId)
  if (generating) throw new LocalModelError('本地模型正在生成回答，请等待当前回答结束后再试。', 'BUSY')
  const device = await resolveEffectiveDevice()
  await loadLocalModel(def.id, device)
  if (!loaded) throw new LocalModelError('本地模型尚未加载', 'NOT_LOADED')

  const active = loaded
  generating = true
  let content = ''
  try {
    if (options.signal?.aborted) throw new LocalModelError('已取消生成', 'ABORTED')
    const chat = toLocalChatMessages(messages, def)
    const { prompt } = await buildLocalPrompt(active.tokenizer, chat, def)
    const mod = active.module
    const streamer = new mod.TextStreamer(active.tokenizer as unknown as ConstructorParameters<typeof mod.TextStreamer>[0], {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (text: string) => {
        if (!text) return
        content += text
        options.onText?.(text)
      },
    })
    const criteria = new mod.InterruptableStoppingCriteria()
    const onAbort = (): void => criteria.interrupt()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    const temperature = typeof config.temperature === 'number' && Number.isFinite(config.temperature) ? config.temperature : 0.6
    const maxNewTokens = Math.max(32, Math.min(2048, Math.floor(options.maxTokens ?? 512)))
    const generationOptions: Record<string, unknown> = {
      max_new_tokens: maxNewTokens,
      do_sample: temperature > 0.01,
      top_p: 0.9,
      repetition_penalty: 1.05,
      streamer,
      stopping_criteria: criteria,
      return_full_text: false,
    }
    if (temperature > 0.01) generationOptions.temperature = temperature
    try {
      await active.generator(prompt, generationOptions)
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
    }
    if (options.signal?.aborted) throw new LocalModelError('已取消生成', 'ABORTED')
    return { content, toolCalls: [], finishReason: 'stop' }
  } catch (error) {
    if (error instanceof LocalModelError) throw error
    if (isAbortError(error)) throw new LocalModelError('已取消生成', 'ABORTED')
    throw new LocalModelError('本地模型生成失败：' + errorText(error), 'GENERATION_FAILED')
  } finally {
    generating = false
  }
}

/** 用于「测试连接」：检查是否已下载、加载模型并生成极短回复 */
export async function pingLocalModel(
  modelId: string,
  timeoutMs = 30000,
): Promise<{ ok: boolean; latencyMs?: number; model?: string; message?: string }> {
  const def = getBuiltinModel(modelId)
  if (!def) return { ok: false, message: '未找到内置模型：' + modelId }
  const device = await resolveEffectiveDevice()
  const started = Date.now()
  const status = await getModelCacheStatus(def.id).catch(() => null)
  if (!status || !status.installed[device]) {
    return { ok: false, message: '本地模型「' + def.name + '」尚未下载（' + deviceLabel(device) + ' 模式），请先在设置页下载' }
  }
  try {
    await loadLocalModel(def.id, device)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const result = await localChatModel(
        { builtinId: def.id, temperature: 0 },
        [{ role: 'user', content: '请只回复：你好' }],
        { maxTokens: 12, signal: controller.signal },
      )
      return {
        ok: true,
        latencyMs: Date.now() - started,
        model: def.name,
        message: result.content.trim().slice(0, 40) || '（空回复）',
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, model: def.name, message: errorText(error) }
  }
}
