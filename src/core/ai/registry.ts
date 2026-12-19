// 工具注册表（docs/04）：集中注册工具定义，生成 OpenAI tools 载荷并分发执行。
// D8 覆盖：文件系统 / 试卷与题目 / 错题本 / 笔记本 / 计划 / 界面跳转。
// D9 追加：attempt_*（含 AI 阅卷）、question_generate、plan_generate。
// D31：给每个工具标注所属工具包（pack），并按「关闭的工具包 + 权限档位」过滤下发给模型的工具。
import { fail, internal } from './executors/shared'
import { fsTools } from './executors/fs'
import { paperTools } from './executors/paper'
import { bankTools } from './executors/bank'
import { wrongTools } from './executors/wrong'
import { studyTools } from './executors/study'
import { uiTools } from './executors/ui'
import { attemptTools } from './executors/attempt'
import { isReadOnlyMode, normalizePermissionMode } from './permission'
import type { ToolPackId } from '@/core/types'
import type { OpenAIToolDef, ToolContext, ToolDef, ToolResult } from './types'

export const ALL_TOOLS: ToolDef[] = [
  ...fsTools,
  ...paperTools,
  ...bankTools,
  ...wrongTools,
  ...studyTools,
  ...uiTools,
  ...attemptTools,
]

export const TOOL_MAP: ReadonlyMap<string, ToolDef> = new Map(ALL_TOOLS.map((tool) => [tool.name, tool] as const))

export function getTool(name: string): ToolDef | undefined {
  return TOOL_MAP.get(name)
}

/** 工具名前缀 → 工具包：所有工具都能按前缀归类，未命中时兜底由 toolPackOf 处理 */
const PACK_PREFIXES: ReadonlyArray<readonly [string, ToolPackId]> = [
  ['fs_', 'fs'],
  ['paper_', 'paper'],
  ['question_', 'paper'],
  ['bank_', 'bank'],
  ['wrong_', 'wrong'],
  ['note_', 'study'],
  ['plan_', 'study'],
  ['attempt_', 'attempt'],
  ['ui_', 'ui'],
]

/** 工具名 → 所属工具包；未标注 / 未命中前缀的工具兜底归入「界面与提问」（ui），保证全覆盖 */
export function toolPackOf(name: string): ToolPackId {
  for (const [prefix, pack] of PACK_PREFIXES) {
    if (name.startsWith(prefix)) return pack
  }
  return 'ui'
}

/** 工具包 → 该包包含的工具名（设置页「工具包」分组展示用，按注册顺序） */
const PACK_TOOL_NAMES: Record<ToolPackId, string[]> = {
  fs: [],
  paper: [],
  bank: [],
  wrong: [],
  study: [],
  attempt: [],
  ui: [],
}
for (const tool of ALL_TOOLS) PACK_TOOL_NAMES[toolPackOf(tool.name)].push(tool.name)

export const TOOL_PACK_TOOL_NAMES: Readonly<Record<ToolPackId, string[]>> = PACK_TOOL_NAMES

export interface OpenAIToolsOptions {
  /** 用户在设置页关闭的工具包 */
  disabledPacks?: ToolPackId[]
  /** 权限档位：「仅读取」只下发 risk=read 的查询类工具 */
  permissionMode?: unknown
  /** 兼容旧版「变更手动确认」字段：仅当 permissionMode 未提供时参与归一化 */
  confirmWrites?: boolean
}

/** 发给模型的 tools 载荷：过滤关闭的工具包，以及「仅读取」下的写 / 危险工具 */
export function openAITools(options: OpenAIToolsOptions = {}): OpenAIToolDef[] {
  const disabled = new Set<ToolPackId>(options.disabledPacks ?? [])
  const permissionMode = normalizePermissionMode(options.permissionMode, options.confirmWrites)
  const readOnly = isReadOnlyMode(permissionMode)
  return ALL_TOOLS.filter((tool) => {
    if (disabled.has(toolPackOf(tool.name))) return false
    if (readOnly && tool.risk !== 'read') return false
    return true
  }).map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }))
}

/** 执行工具：未知工具与异常都转成结构化错误返回给模型 */
export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const tool = TOOL_MAP.get(name)
  if (!tool) return fail('NOT_FOUND', '未知工具：' + name, '请只使用工具列表中的工具名')
  try {
    return await tool.run(args ?? {}, ctx)
  } catch (error) {
    return internal(error)
  }
}
