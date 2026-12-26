// 内置本地小模型目录（0.3.9 之后的内置模型功能）。
// 权重不随应用打包：首次使用时从 Hugging Face 镜像/官方按需下载并缓存到本机 IndexedDB。
// 目录中记录了每个文件的大小，用于展示下载体积与进度；如上游仓库文件更新，以下载时的实际大小为准。

export type BuiltinModelId =
  | 'qwen3-0.6b'
  | 'functiongemma-270m'
  | 'lfm3-1.7b'
  | 'minicpm5-1b'
  | 'lfm2.5-2.6b'
  | 'phi4-mini'
export type LocalDevice = 'webgpu' | 'wasm'
export type LocalDevicePref = LocalDevice | 'auto'
export type LocalSourcePref = 'mirror' | 'hf'
export type LocalQuant = 'q4f16' | 'q4'

export interface LocalModelFile {
  path: string
  bytes: number
}

export interface BuiltinModelDef {
  id: BuiltinModelId
  /** 展示名称 */
  name: string
  /** 参数规模标记，如 0.6B */
  params: string
  /** Hugging Face 仓库 id */
  repo: string
  /** 一句话定位 */
  tagline: string
  /** 详细说明 */
  description: string
  /** 建议保留的上下文 token 数（用于裁剪历史对话） */
  contextTokens: number
  /** 与量化无关的公共文件（配置、分词器、对话模板等） */
  commonFiles: LocalModelFile[]
  /** 按量化区分的权重文件（WebGPU → q4f16，WASM → q4） */
  quantFiles: Record<LocalQuant, LocalModelFile[]>
  /** 8GB 内存 / 1GB 显存参考配置下的适配等级 */
  fit: 'recommended' | 'ok' | 'advanced'
  fitNote: string
  /** 传给对话模板的额外参数（如 Qwen3 关闭深度思考） */
  templateKwargs?: Record<string, unknown>
}

const MB = 1024 * 1024

export const BUILTIN_MODELS: BuiltinModelDef[] = [
  {
    id: 'qwen3-0.6b',
    name: 'Qwen3 0.6B (Nano)',
    params: '0.6B',
    repo: 'onnx-community/Qwen3-0.6B-ONNX-OPT',
    tagline: '中文问答首选，体积小、响应快',
    description: '通义千问 Qwen3 系列 0.6B 小模型，中文理解与日常问答表现均衡，支持简洁回答（已关闭深度思考以加快出字）。',
    contextTokens: 4096,
    commonFiles: [
      { path: 'config.json', bytes: 1770 },
      { path: 'generation_config.json', bytes: 249 },
      { path: 'chat_template.jinja', bytes: 4168 },
      { path: 'tokenizer_config.json', bytes: 5051 },
      { path: 'tokenizer.json', bytes: 9117036 },
    ],
    quantFiles: {
      q4f16: [
        { path: 'onnx/model_q4f16.onnx', bytes: 357297 },
        { path: 'onnx/model_q4f16.onnx_data', bytes: 355155968 },
      ],
      q4: [
        { path: 'onnx/model_q4.onnx', bytes: 369635 },
        { path: 'onnx/model_q4.onnx_data', bytes: 403007488 },
      ],
    },
    fit: 'recommended',
    fitNote: '8GB 内存 / 1GB 显存友好，综合问答首选',
    templateKwargs: { enable_thinking: false },
  },
  {
    id: 'functiongemma-270m',
    name: 'FunctionGemma 270M',
    params: '270M',
    repo: 'onnx-community/functiongemma-270m-it-ONNX',
    tagline: '最轻量，适合简单对话与短指令',
    description: 'Google FunctionGemma 270M 指令微调模型，四个模型中体积最小、加载最快，适合短问答与简单文本处理；复杂推理能力有限。',
    contextTokens: 2048,
    commonFiles: [
      { path: 'config.json', bytes: 1729 },
      { path: 'generation_config.json', bytes: 210 },
      { path: 'chat_template.jinja', bytes: 13792 },
      { path: 'tokenizer_config.json', bytes: 15855 },
      { path: 'tokenizer.json', bytes: 20316979 },
    ],
    quantFiles: {
      q4f16: [
        { path: 'onnx/model_q4f16.onnx', bytes: 518626 },
        { path: 'onnx/model_q4f16.onnx_data', bytes: 425724416 },
      ],
      q4: [
        { path: 'onnx/model_q4.onnx', bytes: 430147 },
        { path: 'onnx/model_q4.onnx_data', bytes: 801090048 },
      ],
    },
    fit: 'recommended',
    fitNote: '体积最小、加载最快，适合低配设备',
  },
  {
    id: 'lfm3-1.7b',
    name: 'LFM3 1.7B',
    params: '1.7B',
    repo: 'onnx-community/LFM3-1.7B-ONNX',
    tagline: 'Liquid AI 新一代小模型，能力更强',
    description: 'Liquid AI LFM3 1.7B 混合架构模型，面向本地助手与工具调用场景，回答质量更好，但体积较大、生成较慢。',
    contextTokens: 4096,
    commonFiles: [
      { path: 'config.json', bytes: 1549 },
      { path: 'generation_config.json', bytes: 241 },
      { path: 'chat_template.jinja', bytes: 12129 },
      { path: 'special_tokens_map.json', bytes: 92 },
      { path: 'tokenizer_config.json', bytes: 14250 },
      { path: 'tokenizer.json', bytes: 17908635 },
    ],
    quantFiles: {
      q4f16: [
        { path: 'onnx/model_q4f16.onnx', bytes: 296714 },
        { path: 'onnx/model_q4f16.onnx_data', bytes: 1087789056 },
      ],
      q4: [
        { path: 'onnx/model_q4.onnx', bytes: 301147 },
        { path: 'onnx/model_q4.onnx_data', bytes: 1297248256 },
      ],
    },
    fit: 'advanced',
    fitNote: '1GB 显存可能不足：建议选 WASM 模式，或设备有 2GB+ 显存时用 WebGPU',
    templateKwargs: { enable_thinking: false },
  },
  {
    id: 'minicpm5-1b',
    name: 'MiniCPM5 1B',
    params: '1B',
    repo: 'skjortan/MiniCPM5-1B-ONNX',
    tagline: '面壁智能 1B 小模型，中文表现扎实',
    description: '面壁智能 MiniCPM5 1B 的 ONNX 社区转换版，中文短问答与文本总结表现均衡，体积介于 0.6B 与 1.7B 之间。',
    contextTokens: 4096,
    commonFiles: [
      { path: 'config.json', bytes: 743 },
      { path: 'generation_config.json', bytes: 214 },
      { path: 'special_tokens_map.json', bytes: 551 },
      { path: 'tokenizer_config.json', bytes: 93259 },
      { path: 'tokenizer.json', bytes: 9894271 },
    ],
    quantFiles: {
      q4f16: [{ path: 'onnx/model_q4f16.onnx', bytes: 930792939 }],
      q4: [{ path: 'onnx/model_q4.onnx', bytes: 1353588708 }],
    },
    fit: 'ok',
    fitNote: '1GB 显存较紧张，显存不足时请选 WASM 模式',
    templateKwargs: { enable_thinking: false },
  },
  {
    id: 'lfm2.5-2.6b',
    name: 'LFM2.5 2.6B',
    params: '2.6B',
    repo: 'LiquidAI/LFM2.5-2.6B-ONNX',
    tagline: 'Liquid AI 官方 ONNX，能力更强',
    description: 'Liquid AI LFM2.5-2.6B 官方 ONNX 发布版，混合卷积 / 注意力架构，面向端侧推理；体积约 1.5–1.7GB，回答质量更好，但生成较慢。',
    contextTokens: 4096,
    commonFiles: [
      { path: 'config.json', bytes: 1728 },
      { path: 'generation_config.json', bytes: 146 },
      { path: 'chat_template.jinja', bytes: 5404 },
      { path: 'tokenizer_config.json', bytes: 6063 },
      { path: 'tokenizer.json', bytes: 17905598 },
    ],
    quantFiles: {
      q4f16: [
        { path: 'onnx/model_q4f16.onnx', bytes: 222160 },
        { path: 'onnx/model_q4f16.onnx_data', bytes: 1063972864 },
        { path: 'onnx/model_q4f16.onnx_data_1', bytes: 469958656 },
      ],
      q4: [
        { path: 'onnx/model_q4.onnx', bytes: 315101 },
        { path: 'onnx/model_q4.onnx_data', bytes: 1854562304 },
      ],
    },
    fit: 'advanced',
    fitNote: '1GB 显存不足：建议选 WASM 模式（8GB 内存较吃紧但可运行），显存 2GB+ 时用 WebGPU',
  },
  {
    id: 'phi4-mini',
    name: 'Phi-4-mini (ONNX)',
    params: '3.8B',
    repo: 'onnx-community/Phi-4-mini-instruct-ONNX-GQA',
    tagline: '微软 3.8B 指令模型，社区 ONNX 转换',
    description: '微软 Phi-4-mini-instruct（3.8B）的社区 ONNX 转换版（GQA 分组注意力）。注：社区微调版 ToolSense 目前仅发布 GGUF / LoRA 权重，浏览器端暂无法加载，这里采用同基座的 ONNX 版本。',
    contextTokens: 4096,
    commonFiles: [
      { path: 'added_tokens.json', bytes: 249 },
      { path: 'config.json', bytes: 2632 },
      { path: 'generation_config.json', bytes: 174 },
      { path: 'merges.txt', bytes: 2418348 },
      { path: 'special_tokens_map.json', bytes: 587 },
      { path: 'tokenizer.json', bytes: 15524095 },
      { path: 'tokenizer_config.json', bytes: 2962 },
      { path: 'vocab.json', bytes: 3910310 },
    ],
    quantFiles: {
      q4f16: [
        { path: 'onnx/model_q4f16.onnx', bytes: 286036 },
        { path: 'onnx/model_q4f16.onnx_data', bytes: 1569331200 },
        { path: 'onnx/model_q4f16.onnx_data_1', bytes: 1498152960 },
      ],
      q4: [
        { path: 'onnx/model_q4.onnx', bytes: 284392 },
        { path: 'onnx/model_q4.onnx_data', bytes: 2458386432 },
        { path: 'onnx/model_q4.onnx_data_1', bytes: 1570516992 },
        { path: 'onnx/model_q4.onnx_data_2', bytes: 495452160 },
      ],
    },
    fit: 'advanced',
    fitNote: '体积约 3.1–4.5GB，8GB 内存 / 1GB 显存非常吃紧：优先 WASM 并关闭其他标签页，显存不足时不要选 WebGPU',
  },
]

export function getBuiltinModel(id: string | undefined | null): BuiltinModelDef | undefined {
  if (!id) return undefined
  return BUILTIN_MODELS.find((model) => model.id === id)
}

/** 各设备使用的量化格式 */
export function quantForDevice(device: LocalDevice): LocalQuant {
  return device === 'webgpu' ? 'q4f16' : 'q4'
}

/** 内置模型文件列表（公共文件 + 指定设备的量化权重） */
export function filesForDevice(def: BuiltinModelDef, device: LocalDevice): LocalModelFile[] {
  return [...def.commonFiles, ...def.quantFiles[quantForDevice(device)]]
}

/** 内置模型在指定设备下需要下载的总字节数 */
export function totalBytesForDevice(def: BuiltinModelDef, device: LocalDevice): number {
  return filesForDevice(def, device).reduce((sum, file) => sum + file.bytes, 0)
}

/** 是否走本机推理：带 builtinId，或 baseUrl 以 local:// 开头（兼容手工导入的备份） */
export interface ResolvedLocalModel {
  modelId: string
  def: BuiltinModelDef | undefined
}

export function resolveBuiltinModel(config: { builtinId?: string; baseUrl?: string }): ResolvedLocalModel | null {
  const builtinId = config.builtinId?.trim()
  if (builtinId) return { modelId: builtinId, def: getBuiltinModel(builtinId) }
  const baseUrl = (config.baseUrl || '').trim()
  if (baseUrl.startsWith('local://')) {
    const modelId = baseUrl.slice('local://'.length).split(/[/?#]/)[0] || ''
    return { modelId, def: getBuiltinModel(modelId) }
  }
  return null
}

/** 本机模型偏好（设备与下载源），存 localStorage，不进入备份 */
export interface LocalModelPrefs {
  device: LocalDevicePref
  source: LocalSourcePref
}

export const LOCAL_MODEL_PREFS_KEY = 'vdesk.localModels.prefs.v1'
export const DEFAULT_LOCAL_MODEL_PREFS: LocalModelPrefs = { device: 'auto', source: 'mirror' }

export function loadLocalModelPrefs(): LocalModelPrefs {
  try {
    const raw = localStorage.getItem(LOCAL_MODEL_PREFS_KEY)
    if (!raw) return { ...DEFAULT_LOCAL_MODEL_PREFS }
    const parsed = JSON.parse(raw) as Partial<LocalModelPrefs>
    return {
      device: parsed.device === 'webgpu' || parsed.device === 'wasm' ? parsed.device : 'auto',
      source: parsed.source === 'hf' ? 'hf' : 'mirror',
    }
  } catch {
    return { ...DEFAULT_LOCAL_MODEL_PREFS }
  }
}

export function saveLocalModelPrefs(prefs: LocalModelPrefs): void {
  try {
    localStorage.setItem(LOCAL_MODEL_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // 隐私模式或存储不可用时忽略；不影响本会话使用
  }
}

export function formatBytes(bytes: number, digits = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < MB) return (bytes / 1024).toFixed(0) + ' KB'
  if (bytes < 1024 * MB) return (bytes / MB).toFixed(digits) + ' MB'
  return (bytes / (1024 * MB)).toFixed(2) + ' GB'
}

/** 设备中文名 */
export function deviceLabel(device: LocalDevice): string {
  return device === 'webgpu' ? 'WebGPU' : 'WASM'
}
