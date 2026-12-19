// 工具执行公共辅助：结果构造、参数读取、OpLog 记录。
import { oplogRepo } from '@/core/db/repos'
import type { ToolRisk, ToolResult } from '../types'

export function ok<T>(data: T): ToolResult<T> {
  return { ok: true, data }
}

export function fail(code: string, message: string, hint?: string): ToolResult {
  return { ok: false, code, message, hint }
}

export function invalid(message: string, hint?: string): ToolResult {
  return fail('INVALID_ARGS', message, hint)
}

export function internal(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error)
  return fail('INTERNAL', message, '可重试一次；若持续失败，建议先导出备份')
}

export function readString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

export function readNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

export function readBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key]
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return undefined
}

export function readStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key]
  if (!Array.isArray(value)) return undefined
  const list = value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean)
  return list.length > 0 ? list : undefined
}

export function readObject(args: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = args[key]
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** 撤销快照可以操作的 Dexie 表 */
export type DbTable =
  | 'nodes'
  | 'blobs'
  | 'papers'
  | 'questions'
  | 'bankItems'
  | 'attempts'
  | 'wrongItems'
  | 'notes'
  | 'plans'
  | 'chats'
  | 'messages'
  | 'opLogs'

export interface UndoDelete {
  kind: 'delete'
  table: DbTable
  ids: string[]
}

export interface UndoRestore {
  kind: 'restore'
  table: DbTable
  rows: Array<Record<string, unknown>>
}

/**
 * 撤销计划：按顺序执行即可撤销本次写操作。
 * - 新建类工具：{ kind:'delete', table, ids } 删除新建实体；
 * - 修改 / 移动 / 删除类工具：{ kind:'restore', table, rows } 用旧行覆盖回去（删除则恢复）。
 */
export type UndoAction = UndoDelete | UndoRestore

export interface UndoPlan {
  actions: UndoAction[]
}

export interface OpLogInput {
  tool: string
  risk: ToolRisk
  args: Record<string, unknown>
  affectedIds?: string[]
  /** 撤销快照：约定为 { undoPlan: UndoPlan }（core/ai/undo.ts 执行） */
  before?: unknown
  after?: unknown
  undoable?: boolean
  chatId?: string
  summary?: string
}

/** 写操作返回：附带 opLogId 供 UI 撤销 */
export function withOp<T>(opLogId: string | undefined, data: T): ToolResult<T> {
  return opLogId ? { ok: true, data, opLogId } : { ok: true, data }
}

/** 写操作记录 OpLog（D8 先记录；D9 补 before 快照与撤销） */
export async function recordOp(input: OpLogInput): Promise<string | undefined> {
  try {
    const row = await oplogRepo.add({
      ts: Date.now(),
      tool: input.tool,
      args: input.args,
      before: input.before,
      after: input.after,
      affectedIds: input.affectedIds ?? [],
      risk: input.risk,
      undoable: input.undoable ?? true,
      chatId: input.chatId,
      summary: input.summary,
    })
    return row.id
  } catch {
    return undefined
  }
}
