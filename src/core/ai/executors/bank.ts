// 题库工具（0.3.7 / D31）：bank_* 7 个，覆盖检索、入库、组卷取用与维护。
// 约定：先参数校验（invalid），再访问数据；成功 ok(data)，业务失败 fail(code, message, hint)。
// 写 / 危险操作记录 OpLog 与撤销快照（bankItems 表已加入 DbTable）。
import { questionsRepo } from '@/core/db/repos'
import {
  addPaperToBank,
  addQuestionToBank,
  bankStats,
  getBankItem,
  importBankItemToPaper,
  listBank,
  removeBankItems,
  updateBankItem,
} from '@/core/bank'
import { QUESTION_TYPES, stemPreview } from '@/core/utils/questions'
import type { BankItem, Question, QuestionType } from '@/core/types'
import { fail, invalid, ok, readNumber, readString, readStringArray, recordOp, withOp } from './shared'
import type { DbTable, UndoAction } from './shared'
import type { ToolDef, ToolResult } from '../types'

const MAX_BATCH = 100
const MAX_LIST_LIMIT = 100
const TYPE_VALUES: QuestionType[] = QUESTION_TYPES.map((item) => item.value)

type Parsed<T> = { value: T } | { error: ToolResult }

function isArgError<T>(parsed: Parsed<T>): parsed is { error: ToolResult } {
  return 'error' in parsed
}

function plainRow<T>(row: T): Record<string, unknown> {
  return JSON.parse(JSON.stringify(row)) as Record<string, unknown>
}

function deleteAction(table: DbTable, ids: string[]): UndoAction {
  return { kind: 'delete', table, ids }
}

function restoreAction(table: DbTable, rows: Record<string, unknown>[]): UndoAction {
  return { kind: 'restore', table, rows }
}

function snapshotFor(...actions: UndoAction[]) {
  return { undoPlan: { actions } }
}

function parseId(args: Record<string, unknown>, key: string, label: string): Parsed<string> {
  const value = readString(args, key)
  if (!value) return { error: invalid('缺少必填参数 ' + key, label + '不能为空') }
  return { value }
}

function parseType(args: Record<string, unknown>, key: string): Parsed<QuestionType | undefined> {
  const raw = readString(args, key)
  if (!raw) return { value: undefined }
  if (!TYPE_VALUES.includes(raw as QuestionType)) {
    return { error: invalid(key + ' 取值无效：' + raw, '可选值：' + TYPE_VALUES.join(' / ')) }
  }
  return { value: raw as QuestionType }
}

function bankBrief(item: BankItem) {
  return {
    id: item.id,
    subject: item.subject,
    type: item.type,
    preview: item.stemPreview,
    tags: item.tags,
    source: item.source,
    questionCount: item.questions.length,
    updatedAt: item.updatedAt,
  }
}

function questionDetail(question: Question, index: number) {
  return {
    index,
    id: question.id,
    type: question.type,
    stem: stemPreview(question.stem, 300),
    stemImages: question.stemImages ?? [],
    options: question.options ?? [],
    answer: question.answer ?? '',
    analysis: question.analysis ?? '',
    score: question.score,
    difficulty: question.difficulty,
    tags: question.tags ?? [],
  }
}

const bankList: ToolDef = {
  name: 'bank_list',
  description: '列题库中的题目（按更新时间倒序）。支持按学科、题型、标签与关键词筛选；返回摘要列表，不返回完整题干。',
  parameters: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: '学科筛选，如「数学」' },
      type: { type: 'string', description: '题型筛选：' + TYPE_VALUES.join(' / ') },
      keyword: { type: 'string', description: '题干关键词' },
      tag: { type: 'string', description: '标签筛选（单个标签）' },
      limit: { type: 'number', description: '返回条数，1~100，默认 30' },
    },
  },
  risk: 'read',
  async run(args) {
    const type = parseType(args, 'type')
    if (isArgError(type)) return type.error
    const limit = readNumber(args, 'limit') ?? 30
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT) {
      return invalid('limit 必须是 1~' + MAX_LIST_LIMIT + ' 的整数', '默认 30')
    }
    const rows = await listBank({
      subject: readString(args, 'subject'),
      type: type.value,
      keyword: readString(args, 'keyword'),
      tag: readString(args, 'tag'),
    })
    const items = rows.slice(0, limit).map(bankBrief)
    return ok({ total: rows.length, returned: items.length, items })
  },
}

const bankGet: ToolDef = {
  name: 'bank_get',
  description: '读取题库中的一条题（含大题子项与答案）。用于查看完整题干后再决定组卷或修改。',
  parameters: {
    type: 'object',
    properties: {
      itemId: { type: 'string', description: '题库条目 id（来自 bank_list）' },
    },
    required: ['itemId'],
  },
  risk: 'read',
  async run(args) {
    const itemId = parseId(args, 'itemId', '题库条目 id')
    if (isArgError(itemId)) return itemId.error
    const item = await getBankItem(itemId.value)
    if (!item) return fail('NOT_FOUND', '题库条目不存在或已被删除', '先调用 bank_list 获取有效条目 id')
    const [root, ...children] = item.questions
    return ok({
      id: item.id,
      subject: item.subject,
      type: item.type,
      tags: item.tags,
      source: item.source,
      originQuestionId: item.originQuestionId,
      question: root ? questionDetail(root, 0) : null,
      children: children.map((child, index) => questionDetail(child, index + 1)),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    })
  },
}

const bankAdd: ToolDef = {
  name: 'bank_add',
  description:
    '把题目收入题库：传 questionId 收一道题（大题自动带子项），传 paperId 收整份试卷的题目。重复来源题会跳过并返回 duplicate。',
  parameters: {
    type: 'object',
    properties: {
      questionId: { type: 'string', description: '题目 id（与 paperId 二选一）' },
      paperId: { type: 'string', description: '试卷 id，收整卷题目（与 questionId 二选一）' },
      source: { type: 'string', description: '来源标注，如「AI 入库」「某试卷名」' },
    },
  },
  risk: 'write',
  async run(args, ctx) {
    const questionId = readString(args, 'questionId')
    const paperId = readString(args, 'paperId')
    if (!questionId && !paperId) {
      return invalid('questionId 与 paperId 至少提供一个', '收单题传 questionId，收整卷传 paperId')
    }
    const source = readString(args, 'source') ?? 'AI 入库'
    if (paperId) {
      const result = await addPaperToBank(paperId, { source })
      const opLogId = await recordOp({
        tool: 'bank_add',
        risk: 'write',
        args,
        chatId: ctx.chatId,
        summary: '整卷入库：新增 ' + result.added + ' 条、重复 ' + result.duplicates + ' 条',
        undoable: false,
      })
      return withOp(opLogId, { paperId, added: result.added, duplicates: result.duplicates })
    }
    const question = await questionsRepo.get(questionId as string)
    if (!question) return fail('NOT_FOUND', '题目不存在或已被删除', '先调用 question_list 获取有效题目 id')
    const result = await addQuestionToBank(question, { source })
    if (result.duplicate) {
      return ok({ itemId: result.item.id, duplicate: true, hint: '该题此前已入库，未重复添加' })
    }
    const opLogId = await recordOp({
      tool: 'bank_add',
      risk: 'write',
      args,
      affectedIds: [result.item.id],
      chatId: ctx.chatId,
      summary: '题目入库：' + stemPreview(result.item.stemPreview, 30),
      before: snapshotFor(deleteAction('bankItems', [result.item.id])),
    })
    return withOp(opLogId, {
      itemId: result.item.id,
      duplicate: false,
      questionCount: result.item.questions.length,
    })
  },
}

const bankImport: ToolDef = {
  name: 'bank_import',
  description: '把题库条目取出到试卷：按快照在指定试卷中新建题目（大题连同子项）。可指定 parentGroupId 挂到已有大题下作为小问。',
  parameters: {
    type: 'object',
    properties: {
      paperId: { type: 'string', description: '目标试卷 id' },
      itemId: { type: 'string', description: '题库条目 id' },
      parentGroupId: { type: 'string', description: '可选：挂到该大题（group）下作为小问' },
    },
    required: ['paperId', 'itemId'],
  },
  risk: 'write',
  async run(args, ctx) {
    const paperId = parseId(args, 'paperId', '试卷 id')
    if (isArgError(paperId)) return paperId.error
    const itemId = parseId(args, 'itemId', '题库条目 id')
    if (isArgError(itemId)) return itemId.error
    const parentGroupId = readString(args, 'parentGroupId')
    const created = await importBankItemToPaper(paperId.value, itemId.value, parentGroupId)
    if (!created) return fail('NOT_FOUND', '题库条目不存在或内容为空', '先调用 bank_list 确认条目 id')
    const questionIds = [created.id, ...(created.children ?? [])]
    const opLogId = await recordOp({
      tool: 'bank_import',
      risk: 'write',
      args,
      affectedIds: questionIds,
      chatId: ctx.chatId,
      summary: '题库取题到试卷：' + stemPreview(created.stem, 30),
      before: snapshotFor(deleteAction('questions', questionIds)),
    })
    return withOp(opLogId, {
      paperId: paperId.value,
      itemId: itemId.value,
      questionId: created.id,
      questionIds,
      questionCount: questionIds.length,
    })
  },
}

const bankUpdate: ToolDef = {
  name: 'bank_update',
  description: '修改题库条目的元信息（学科、标签、来源）。题干与答案属于快照，如需改题请在试卷中改后重新入库。',
  parameters: {
    type: 'object',
    properties: {
      itemId: { type: 'string', description: '题库条目 id' },
      subject: { type: 'string', description: '新学科' },
      tags: { type: 'array', items: { type: 'string' }, description: '新标签列表（覆盖原标签）' },
      source: { type: 'string', description: '新来源标注' },
    },
    required: ['itemId'],
  },
  risk: 'write',
  async run(args, ctx) {
    const itemId = parseId(args, 'itemId', '题库条目 id')
    if (isArgError(itemId)) return itemId.error
    const patch: { subject?: string; tags?: string[]; source?: string } = {}
    const subject = readString(args, 'subject')
    const source = readString(args, 'source')
    const tags = readStringArray(args, 'tags')
    if (subject) patch.subject = subject
    if (source) patch.source = source
    if (tags) patch.tags = tags
    if (Object.keys(patch).length === 0) {
      return invalid('没有可修改的字段', '至少提供 subject / tags / source 之一')
    }
    const before = await getBankItem(itemId.value)
    if (!before) return fail('NOT_FOUND', '题库条目不存在或已被删除', '先调用 bank_list 获取有效条目 id')
    const updated = await updateBankItem(itemId.value, patch)
    if (!updated) return fail('NOT_FOUND', '题库条目不存在或已被删除', '先调用 bank_list 获取有效条目 id')
    const opLogId = await recordOp({
      tool: 'bank_update',
      risk: 'write',
      args,
      affectedIds: [itemId.value],
      chatId: ctx.chatId,
      summary: '更新题库条目：' + before.stemPreview,
      before: snapshotFor(restoreAction('bankItems', [plainRow(before)])),
    })
    return withOp(opLogId, bankBrief(updated))
  },
}

const bankDelete: ToolDef = {
  name: 'bank_delete',
  description: '从题库删除条目（不删除试卷中的原题）。单次最多 ' + MAX_BATCH + ' 条，可撤销。',
  parameters: {
    type: 'object',
    properties: {
      itemIds: { type: 'array', items: { type: 'string' }, description: '要删除的题库条目 id 列表（1~' + MAX_BATCH + '）' },
    },
    required: ['itemIds'],
  },
  risk: 'danger',
  async run(args, ctx) {
    const ids = readStringArray(args, 'itemIds')
    if (!ids || ids.length === 0) {
      return invalid('itemIds 不能为空', '先调用 bank_list 获取条目 id')
    }
    const unique = Array.from(new Set(ids))
    if (unique.length > MAX_BATCH) {
      return fail('LIMIT', '单次最多删除 ' + MAX_BATCH + ' 条，当前 ' + unique.length + ' 条', '请分批调用')
    }
    const rows: BankItem[] = []
    const missing: string[] = []
    for (const id of unique) {
      const row = await getBankItem(id)
      if (row) rows.push(row)
      else missing.push(id)
    }
    if (rows.length === 0) {
      return fail('NOT_FOUND', '这些题库条目都不存在：' + missing.slice(0, 5).join('、'), '先调用 bank_list 获取有效条目 id')
    }
    await removeBankItems(rows.map((row) => row.id))
    const opLogId = await recordOp({
      tool: 'bank_delete',
      risk: 'danger',
      args,
      affectedIds: rows.map((row) => row.id),
      chatId: ctx.chatId,
      summary: '从题库删除 ' + rows.length + ' 条',
      before: snapshotFor(restoreAction('bankItems', rows.map(plainRow))),
    })
    return withOp(opLogId, {
      removed: rows.length,
      missing,
    })
  },
}

const bankStatsTool: ToolDef = {
  name: 'bank_stats',
  description: '题库统计：条目总数，按学科与题型分布。',
  parameters: { type: 'object', properties: {} },
  risk: 'read',
  async run() {
    const stats = await bankStats()
    return ok(stats)
  },
}

export const bankTools: ToolDef[] = [
  bankList,
  bankGet,
  bankAdd,
  bankImport,
  bankUpdate,
  bankDelete,
  bankStatsTool,
]
