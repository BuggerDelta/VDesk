// OpLog 撤销（docs/04 §5）：执行写工具时记录的 undoPlan 快照，按顺序反向操作。
// 新建 -> 删除新建实体；修改 / 移动 / 删除 -> 用旧行覆盖（删除则恢复）。
// 撤销本身也记一条 OpLog（undoable=false，v1 不做重做）。
import { db } from '@/core/db/schema'
import { oplogRepo } from '@/core/db/repos'
import type { OpLog } from '@/core/types'
import type { DbTable, UndoAction, UndoPlan } from './executors/shared'

export interface UndoOutcome {
  ok: boolean
  message: string
  undone: string[]
}

function extractPlan(before: unknown): UndoPlan | null {
  if (!before || typeof before !== 'object') return null
  const plan = (before as { undoPlan?: UndoPlan }).undoPlan
  if (!plan || !Array.isArray(plan.actions) || plan.actions.length === 0) return null
  return plan
}

type Row = Record<string, unknown>

function tableOf(name: DbTable) {
  const tables = db as unknown as Record<string, { bulkPut(rows: Row[]): Promise<unknown>; bulkDelete(ids: string[]): Promise<unknown> }>
  return tables[name]
}

async function applyAction(action: UndoAction): Promise<void> {
  const table = tableOf(action.table)
  if (!table) throw new Error('未知数据表：' + String(action.table))
  if (action.kind === 'delete') {
    if (action.ids.length > 0) await table.bulkDelete(action.ids)
    return
  }
  if (action.rows.length > 0) await table.bulkPut(action.rows as Row[])
}

async function applyPlan(plan: UndoPlan): Promise<void> {
  for (const action of plan.actions) await applyAction(action)
}

/** 撤销单条 OpLog */
export async function undoOpLog(id: string): Promise<UndoOutcome> {
  const log = await oplogRepo.get(id)
  if (!log) return { ok: false, message: '操作记录不存在', undone: [] }
  if (!log.undoable) return { ok: false, message: '该操作不可撤销（如撤销记录本身）', undone: [] }
  if (log.undone) return { ok: false, message: '该操作已撤销', undone: [] }
  const plan = extractPlan(log.before)
  if (!plan) return { ok: false, message: '缺少撤销快照，无法撤销', undone: [] }
  try {
    await applyPlan(plan)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { ok: false, message: '撤销失败：' + detail, undone: [] }
  }
  await oplogRepo.markUndone(id)
  await oplogRepo.add({
    ts: Date.now(),
    tool: 'undo',
    args: { targetId: id, tool: log.tool },
    affectedIds: log.affectedIds ?? [],
    risk: 'write',
    undoable: false,
    chatId: log.chatId,
    summary: '撤销：' + (log.summary || log.tool),
  })
  return { ok: true, message: '已撤销：' + (log.summary || log.tool), undone: [id] }
}

/** 批量撤销（按时间倒序逐条撤销，跳过已撤销/不可撤销的记录） */
export async function undoOpLogs(ids: string[]): Promise<UndoOutcome> {
  const undone: string[] = []
  const failures: string[] = []
  for (const id of ids) {
    const outcome = await undoOpLog(id)
    if (outcome.ok) undone.push(...outcome.undone)
    else failures.push(outcome.message)
  }
  if (undone.length === 0) {
    return { ok: false, message: failures[0] || '没有可撤销的操作', undone: [] }
  }
  return {
    ok: true,
    message: '已撤销 ' + undone.length + ' 项操作' + (failures.length > 0 ? '（' + failures.length + ' 项跳过）' : ''),
    undone,
  }
}

/** 某次对话中仍可撤销的 OpLog（AI 面板「本次操作」使用） */
export async function listUndoableOps(chatId?: string, limit = 20): Promise<OpLog[]> {
  const rows = await oplogRepo.list({ chatId, limit })
  return rows.filter((row) => row.undoable && !row.undone && extractPlan(row.before))
}
