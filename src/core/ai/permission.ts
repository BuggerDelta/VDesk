// 权限四档与工具包：AI 助手「能做什么」的唯一判定入口（0.3.7 / D31）
import type { PermissionMode, ToolPackId } from '@/core/types'

/** 工具包 id（顺序即设置页展示顺序） */
export const TOOL_PACK_IDS: ToolPackId[] = ['fs', 'paper', 'bank', 'wrong', 'study', 'attempt', 'ui']

export interface ToolPackMeta {
  id: ToolPackId
  label: string
  description: string
}

/** 工具包元信息：设置页「工具包」分组与工具卡角标共用 */
export const TOOL_PACKS: ToolPackMeta[] = [
  { id: 'fs', label: '资料夹', description: '读写资料夹文件、搜索、整理、删除' },
  { id: 'paper', label: '试卷与题目', description: '创建试卷、增删改题目、AI 命题（含大题、配图）' },
  { id: 'bank', label: '题库', description: '把题目收入题库、检索题库、从题库组卷' },
  { id: 'wrong', label: '错题本', description: '记录错题、复习安排、掌握度更新' },
  { id: 'study', label: '笔记与计划', description: '笔记增删改、今日计划、学习统计' },
  { id: 'attempt', label: '作答与阅卷', description: '开始作答、交卷、AI 判题、成绩分析' },
  { id: 'ui', label: '界面与提问', description: '页面跳转、向用户提问、界面提示' },
]

export function toolPackLabel(id: ToolPackId | string): string {
  return TOOL_PACKS.find((pack) => pack.id === id)?.label ?? '其他'
}

export interface PermissionModeMeta {
  value: PermissionMode
  label: string
  description: string
}

/** 权限四档元信息（设置页单选 + 输入条摘要共用） */
export const PERMISSION_MODES: PermissionModeMeta[] = [
  {
    value: 'readonly',
    label: '仅读取',
    description: '只能用查询类工具，任何创建 / 修改 / 删除都会被拒绝',
  },
  {
    value: 'restricted',
    label: '受限权限',
    description: '所有修改（创建 / 修改 / 删除）都需要你确认后才执行',
  },
  {
    value: 'default',
    label: '默认权限',
    description: '小的修改自动执行；删除、批量或高风险操作仍需确认',
  },
  {
    value: 'full',
    label: '完全权限',
    description: '所有操作直接执行，不再询问（请谨慎开启）',
  },
]

export function normalizePermissionMode(raw: unknown, legacyConfirmWrites?: boolean): PermissionMode {
  if (raw === 'readonly' || raw === 'restricted' || raw === 'default' || raw === 'full') return raw
  // 旧版只有 confirmWrites：开启 = 受限权限，关闭 = 默认权限
  return legacyConfirmWrites ? 'restricted' : 'default'
}

export function permissionModeMeta(mode: PermissionMode): PermissionModeMeta {
  return PERMISSION_MODES.find((item) => item.value === mode) ?? PERMISSION_MODES[2]!
}

/** 仅读取：不向模型下发写类工具，执行期也直接拒绝 */
export function isReadOnlyMode(mode: PermissionMode): boolean {
  return mode === 'readonly'
}
