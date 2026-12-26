// 多模型配置：旧版单模型字段 <-> 模型列表的归一化，以及当前模型解析。
// 所有读取 settings.ai 的代码都通过这里取当前模型，避免各页面各写一套兼容逻辑。
import { nanoid } from 'nanoid'
import type { AiModelConfig, AppSettings } from '@/core/types'

export const DEFAULT_AI_BASE_URL = 'https://api.deepseek.com/v1'
export const DEFAULT_AI_MODEL = 'deepseek-chat'
export const DEFAULT_AI_TEMPERATURE = 0.3
export const DEFAULT_AI_MODEL_ID = 'default'

/** 温度限制在 0–2；非法值回退默认 0.3 */
export function clampTemperature(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return DEFAULT_AI_TEMPERATURE
  return Math.min(2, Math.max(0, number))
}

/** 新建一组模型配置；id 默认随机生成，编辑页新增模型时使用 */
export function createModelConfig(overrides: Partial<AiModelConfig> = {}): AiModelConfig {
  const model = (overrides.model ?? DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL
  const baseUrl = (overrides.baseUrl ?? DEFAULT_AI_BASE_URL).trim() || DEFAULT_AI_BASE_URL
  return {
    id: overrides.id?.trim() || nanoid(),
    name: (overrides.name ?? model).trim() || model,
    baseUrl,
    apiKey: overrides.apiKey ?? '',
    model,
    temperature: clampTemperature(overrides.temperature),
    vision: overrides.vision === true,
    ...(overrides.builtinId?.trim() ? { builtinId: overrides.builtinId.trim() } : {}),
  }
}

/** 旧版单模型字段转成模型列表中的第一项 */
function legacyModel(ai: AppSettings['ai']): AiModelConfig {
  return createModelConfig({
    id: DEFAULT_AI_MODEL_ID,
    name: ai.model || DEFAULT_AI_MODEL,
    baseUrl: ai.baseUrl,
    apiKey: ai.apiKey,
    model: ai.model,
    temperature: ai.temperature,
    vision: ai.vision === true,
  })
}

function normalizeModel(
  raw: unknown,
  index: number,
  fallback: AppSettings['ai'],
): AiModelConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createModelConfig({
      id: 'model-' + (index + 1),
      baseUrl: fallback.baseUrl,
      apiKey: fallback.apiKey,
      model: fallback.model,
      temperature: fallback.temperature,
      vision: fallback.vision === true,
    })
  }
  const row = raw as Partial<AiModelConfig>
  return createModelConfig({
    id: typeof row.id === 'string' && row.id.trim() ? row.id.trim() : 'model-' + (index + 1),
    name: typeof row.name === 'string' ? row.name : undefined,
    baseUrl: typeof row.baseUrl === 'string' ? row.baseUrl : fallback.baseUrl,
    apiKey: typeof row.apiKey === 'string' ? row.apiKey : '',
    model: typeof row.model === 'string' ? row.model : fallback.model,
    temperature: row.temperature,
    vision: row.vision === true,
    builtinId: typeof row.builtinId === 'string' ? row.builtinId : undefined,
  })
}

/**
 * 归一化 settings.ai：补齐 models / activeModelId，并把当前模型镜像到旧版字段。
 * 幂等：重复调用不会改变已有模型 id 与顺序。
 */
export function normalizeAiSettings(ai: AppSettings['ai']): AppSettings['ai'] {
  const rawModels = Array.isArray(ai.models) ? ai.models : []
  const models: AiModelConfig[] = []
  const seen = new Set<string>()
  rawModels.forEach((raw, index) => {
    const model = normalizeModel(raw, index, ai)
    let id = model.id
    let suffix = 2
    while (seen.has(id)) {
      id = model.id + '-' + suffix
      suffix += 1
    }
    seen.add(id)
    models.push(id === model.id ? model : { ...model, id })
  })
  if (models.length === 0) models.push(legacyModel(ai))

  const activeModelId =
    typeof ai.activeModelId === 'string' && models.some((model) => model.id === ai.activeModelId)
      ? ai.activeModelId
      : models[0]!.id
  const active = models.find((model) => model.id === activeModelId) ?? models[0]!

  return {
    ...ai,
    models,
    activeModelId,
    // 旧版字段始终镜像当前模型，旧备份 / 旧代码读取时不会拿到过期配置
    baseUrl: active.baseUrl,
    apiKey: active.apiKey,
    model: active.model,
    temperature: active.temperature,
    vision: active.vision,
  }
}

/** 取当前生效的模型配置 */
export function activeModelOf(settings: AppSettings): AiModelConfig {
  const ai = normalizeAiSettings(settings.ai)
  return ai.models!.find((model) => model.id === ai.activeModelId) ?? ai.models![0]!
}

/** 需要单独指定模型的 AI 任务：出题、判题 */
export type TaskModelTask = 'question' | 'grading'

/** 解析出题 / 判题使用的模型：优先 taskModels 中指定的模型，未配置或已删除时回退当前模型 */
export function resolveModelForTask(settings: AppSettings, task: TaskModelTask): AiModelConfig {
  const ai = normalizeAiSettings(settings.ai)
  const wanted = ai.taskModels?.[task]
  if (wanted) {
    const matched = ai.models!.find((model) => model.id === wanted)
    if (matched) return matched
  }
  return activeModelOf(settings)
}

/** 该模型是否标注支持图片输入（仅作界面标记）：fs_read 对所有模型都会先尝试附带图片，接口报错时由 Agent 自动降级 */
export function canReadImages(model: AiModelConfig): boolean {
  return model.vision === true
}

/** 对话界面 / 设置页展示用名称 */
export function modelLabel(model: AiModelConfig): string {
  return model.name?.trim() || model.model?.trim() || '未命名模型'
}
