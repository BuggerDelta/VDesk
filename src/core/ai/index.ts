// core/ai 公共出口：UI 层只从这里取能力。
export * from './types'
export { runAgent } from './agent'
export type { AgentHooks, AgentRunOptions, AgentRunResult } from './agent'
export { AiError, callModel, chatEndpoint, configFromModel, configFromSettings, testConnection } from './client'
export type { AiConfig, TestConnectionResult } from './client'
export {
  activeModelOf,
  canReadImages,
  clampTemperature,
  createModelConfig,
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_MODEL_ID,
  DEFAULT_AI_TEMPERATURE,
  modelLabel,
  normalizeAiSettings,
} from './models'
export {
  ALL_TOOLS,
  TOOL_MAP,
  TOOL_PACK_TOOL_NAMES,
  executeTool,
  getTool,
  openAITools,
  toolPackOf,
} from './registry'
export type { OpenAIToolsOptions } from './registry'
export {
  isReadOnlyMode,
  normalizePermissionMode,
  PERMISSION_MODES,
  permissionModeMeta,
  TOOL_PACK_IDS,
  TOOL_PACKS,
  toolPackLabel,
} from './permission'
export type { PermissionModeMeta, ToolPackMeta } from './permission'
export { consumeAssistantRequest, requestAssistant, subscribeAssistant } from './bus'
export { listUndoableOps, undoOpLog, undoOpLogs } from './undo'
export type { UndoOutcome } from './undo'
export type { AssistantOpenRequest } from './bus'
export { buildSystemPrompt } from './prompt'
