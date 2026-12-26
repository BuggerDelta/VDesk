// 试卷与题目工具（docs/04 §2.2）：paper_* 9 个 + question_* 7 个（含 question_generate）。
// 约定：每个 run 先做参数校验（invalid），再访问数据；成功 ok(data)，业务失败 fail(code, message, hint)。
// 所有写 / 危险操作都记录 OpLog（recordOp），只读工具不记录。
import { db } from '@/core/db/schema'
import { papersRepo, questionsRepo, settingsRepo } from '@/core/db/repos'
import {
  createPaper,
  deletePaper,
  normalizeQuestionDraft,
  paperService,
  paperStats,
  reorderQuestions,
  updatePaper,
  validateQuestionDraft,
} from '@/core/papers'
import type { PaperDraft, QuestionDraft } from '@/core/papers'
import { exportPaperPayload } from '@/core/export/paperJson'
import { isUnscoredType, QUESTION_TYPES, stemPreview } from '@/core/utils/questions'
import type { Paper, PaperQuestionSetting, Question, QuestionType, VNode } from '@/core/types'
import { fail, invalid, ok, readBool, readNumber, readObject, recordOp, withOp } from './shared'
import { callModel, configFromTaskSettings } from '../client'
import type { ModelMessage, ToolDef, ToolResult } from '../types'

const MAX_BATCH = 200
const MAX_LIST = 50
const MAX_LIST_LIMIT = 200

// 工具参数里额外允许大题 group（QUESTION_TYPES 只含可独立作答的 9 种题型）
const QUESTION_TYPE_VALUES: QuestionType[] = [...QUESTION_TYPES.map((item) => item.value), 'group']

const TYPE_HINTS: Partial<Record<QuestionType, string>> = {
  single: '单选题需要 options（至少 2 个，含 id/content）与 answer（正确选项 id，如 A）',
  multiple: '多选题需要 options（至少 2 个）与 answer（至少 2 个正确选项 id，如 A,C）',
  variant: '不定项选择题需要 options 与 answer（1 个或多个正确选项 id）',
  judge: '判断题 answer 用 T（正确）或 F（错误）',
  fill: '填空题多个空用 ||| 分隔，blankCount 必须与空的个数一致；可在题干中写 {{1}}、{{2}}… 把空嵌入题干指定位置，blankWidth 设置每个空宽度（40~480px，默认 120）',
  answer: '解答题需要 answer（解答过程 / 参考答案），可选 rubric 作为 AI 判题标准',
  subjective: '主观题需要 answer（参考要点 / 示例答案），可选 rubric 作为 AI 判题标准',
  essay: '作文题需要 answer（评分参考，可留空），可用 wordLimit 设置字数要求（50~5000，默认 600），可选 rubric 作为 AI 判题标准',
  material: '非题目内容只需 stem（共享材料正文），不参与题号与计分',
  group: '大题（复合题）stem 为材料 / 总指导语，子题放在 children 数组，每项字段与普通题目相同，按小问顺序排列',
}

const PAPER_PATCH_KEYS = ['title', 'subject', 'kind', 'durationMin', 'description', 'tags']
const QUESTION_PATCH_KEYS = [
  'type', 'subject', 'stem', 'stemImages', 'options', 'blankCount', 'blankWidth', 'answer',
  'analysis', 'score', 'difficulty', 'tags', 'source', 'aiGrading', 'rubric', 'wordLimit',
]

/* ------------------------------ 参数解析辅助 ------------------------------ */

type Parsed<T> = { value: T } | { error: ToolResult }

function isArgError<T>(parsed: Parsed<T>): parsed is { error: ToolResult } {
  return 'error' in parsed
}

function parseStr(
  args: Record<string, unknown>,
  key: string,
  label: string,
  required = false,
): Parsed<string | undefined> {
  const raw = args[key]
  if (raw === undefined || raw === null) {
    return required
      ? { error: invalid(`缺少必填参数 ${key}`, `${label}不能为空`) }
      : { value: undefined }
  }
  if (typeof raw !== 'string') return { error: invalid(`${key} 必须是字符串`, `${label}应为文本`) }
  const value = raw.trim()
  if (required && !value) return { error: invalid(`${key} 不能为空`, `${label}不能为空`) }
  return { value }
}

function parseNum(
  args: Record<string, unknown>,
  key: string,
  label: string,
  opts: { min?: number; max?: number; integer?: boolean } = {},
): Parsed<number | undefined> {
  const raw = args[key]
  if (raw === undefined || raw === null) return { value: undefined }
  const value = readNumber(args, key)
  if (value === undefined) return { error: invalid(`${key} 必须是数字`, `${label}应为数字`) }
  if (opts.integer && !Number.isInteger(value)) {
    return { error: invalid(`${key} 必须是整数`, `${label}应为整数`) }
  }
  if (opts.min !== undefined && value < opts.min) {
    return { error: invalid(`${key} 不能小于 ${opts.min}`, `${label}有范围限制`) }
  }
  if (opts.max !== undefined && value > opts.max) {
    return { error: invalid(`${key} 不能大于 ${opts.max}`, `${label}有范围限制`) }
  }
  return { value }
}

function parseBool(
  args: Record<string, unknown>,
  key: string,
  label: string,
): Parsed<boolean | undefined> {
  if (args[key] === undefined || args[key] === null) return { value: undefined }
  const value = readBool(args, key)
  if (value === undefined) return { error: invalid(`${key} 必须是布尔值`, `${label}用 true / false`) }
  return { value }
}

function parseStrArray(
  args: Record<string, unknown>,
  key: string,
  label: string,
): Parsed<string[] | undefined> {
  const raw = args[key]
  if (raw === undefined || raw === null) return { value: undefined }
  if (!Array.isArray(raw)) return { error: invalid(`${key} 必须是字符串数组`, `${label}应为字符串数组`) }
  const list: string[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const item: unknown = raw[index]
    if (typeof item !== 'string') {
      return { error: invalid(`${key}[${index}] 必须是字符串`, `${label}应为字符串数组`) }
    }
    const value = item.trim()
    if (value) list.push(value)
  }
  return { value: list }
}

function parseObj(
  args: Record<string, unknown>,
  key: string,
  label: string,
): Parsed<Record<string, unknown> | undefined> {
  const raw = args[key]
  if (raw === undefined || raw === null) return { value: undefined }
  const value = readObject(args, key)
  if (!value) return { error: invalid(`${key} 必须是对象`, `${label}应为 JSON 对象`) }
  return { value }
}

function parseEnum<T extends string>(
  args: Record<string, unknown>,
  key: string,
  label: string,
  allowed: readonly T[],
  required = false,
): Parsed<T | undefined> {
  const parsed = parseStr(args, key, label, required)
  if (isArgError(parsed)) return parsed
  if (parsed.value === undefined) return { value: undefined }
  if (!(allowed as readonly string[]).includes(parsed.value)) {
    return {
      error: invalid(`${key} 取值无效：${parsed.value}`, `可选值：${allowed.join(' / ')}`),
    }
  }
  return { value: parsed.value as T }
}

function parseOptionsArg(args: Record<string, unknown>): Parsed<{ id: string; content: string }[] | undefined> {
  const raw = args.options
  if (raw === undefined || raw === null) return { value: undefined }
  if (!Array.isArray(raw)) return { error: invalid('options 必须是数组', 'options 形如 [{"id":"A","content":"…"}]') }
  const options: { id: string; content: string }[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const item: unknown = raw[index]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: invalid(`options[${index}] 必须是 { id?, content } 对象`) }
    }
    const record = item as Record<string, unknown>
    const content = typeof record.content === 'string' ? record.content.trim() : ''
    if (!content) return { error: invalid(`options[${index}].content 不能为空`) }
    const rawId = typeof record.id === 'string' ? record.id.trim() : ''
    options.push({ id: rawId || String.fromCharCode(65 + index), content })
  }
  if (options.length > 0 && options.length < 2) {
    return { error: invalid('选择题至少需要 2 个选项', '请补充 options') }
  }
  return { value: options }
}

function checkBatch(ids: string[]): ToolResult | undefined {
  if (ids.length > MAX_BATCH) {
    return fail(
      'LIMIT',
      `单次最多处理 ${MAX_BATCH} 条，当前 ${ids.length} 条`,
      `请分批调用，每批不超过 ${MAX_BATCH} 条`,
    )
  }
  return undefined
}

function dedupe(ids: string[]): string[] {
  return Array.from(new Set(ids))
}

/* ------------------------------ 数据读取辅助 ------------------------------ */

/** paperId -> 试卷袋节点（优先取未删除的节点） */
async function paperNodeMap(): Promise<Map<string, VNode>> {
  const rows = await db.nodes.where('scope').equals('paperbag').toArray()
  const map = new Map<string, VNode>()
  for (const node of rows) {
    if (!node.paperId) continue
    const existing = map.get(node.paperId)
    if (!existing || (existing.deletedAt && !node.deletedAt)) map.set(node.paperId, node)
  }
  return map
}

async function loadLivePaper(paperId: string): Promise<Parsed<{ paper: Paper; node?: VNode }>> {
  const paper = await papersRepo.get(paperId)
  if (!paper) {
    return { error: fail('NOT_FOUND', '试卷不存在或已被删除', '先调用 paper_list 获取有效试卷 id') }
  }
  const node = (await paperNodeMap()).get(paperId)
  if (node?.deletedAt) {
    return { error: fail('NOT_FOUND', '试卷已在回收站中', '如要恢复，先调用 fs_restore 恢复试卷袋节点') }
  }
  return { value: { paper, node } }
}

async function loadQuestion(questionId: string): Promise<Parsed<Question>> {
  const question = await questionsRepo.get(questionId)
  if (!question) {
    return { error: fail('NOT_FOUND', '题目不存在或已被删除', '先调用 question_list 获取有效题目 id') }
  }
  return { value: question }
}

/** 批量取题：返回按传入顺序排列的题目与缺失 id */
async function loadQuestions(ids: string[]): Promise<{ found: Question[]; missing: string[] }> {
  const rows = await db.questions.bulkGet(ids)
  const found: Question[] = []
  const missing: string[] = []
  rows.forEach((row, index) => {
    if (row) found.push(row)
    else missing.push(ids[index])
  })
  return { found, missing }
}

function missingQuestions(missing: string[]): ToolResult {
  const preview = missing.slice(0, 5).join('、')
  const more = missing.length > 5 ? ` 等 ${missing.length} 个` : ''
  return fail('NOT_FOUND', `题目不存在：${preview}${more}`, '先调用 question_list 获取有效题目 id')
}

function paperBrief(paper: Paper, node?: VNode) {
  return {
    id: paper.id,
    title: paper.title,
    subject: paper.subject,
    kind: paper.kind,
    questionCount: paper.questionIds.length,
    durationMin: paper.durationMin,
    folderId: node?.parentId ?? null,
    updatedAt: paper.updatedAt,
  }
}

function questionBrief(question: Question) {
  return {
    id: question.id,
    type: question.type,
    subject: question.subject,
    stem: stemPreview(question.stem, 80),
    score: question.score,
    difficulty: question.difficulty,
    tags: question.tags,
  }
}

function questionSettingsFor(questions: Question[]): Record<string, PaperQuestionSetting> {
  const settings: Record<string, PaperQuestionSetting> = {}
  for (const question of questions) {
    settings[question.id] = isUnscoredType(question.type) ? { score: 0 } : { score: question.score }
  }
  return settings
}

function invalidPatch(fields: string[], allowed: string[]): ToolResult {
  return invalid(
    `patch 含不支持的字段：${fields.join('、')}`,
    `可用字段：${allowed.join('、')}`,
  )
}

/* ------------------------------ 撤销快照辅助 ------------------------------ */

type SnapshotTable = 'nodes' | 'papers' | 'questions'

interface SnapshotDelete {
  kind: 'delete'
  table: SnapshotTable
  ids: string[]
}

interface SnapshotRestore {
  kind: 'restore'
  table: SnapshotTable
  rows: Record<string, unknown>[]
}

type SnapshotAction = SnapshotDelete | SnapshotRestore

interface UndoSnapshot {
  undoPlan: { actions: SnapshotAction[] }
}

/** 取可 JSON 序列化的普通对象副本（undoPlan 会随 OpLog 存入 IndexedDB） */
function plainRow<T>(row: T): Record<string, unknown> {
  return JSON.parse(JSON.stringify(row)) as Record<string, unknown>
}

function deleteAction(table: SnapshotTable, ids: string[]): SnapshotAction {
  return { kind: 'delete', table, ids }
}

function restoreAction(table: SnapshotTable, rows: Record<string, unknown>[]): SnapshotAction {
  return { kind: 'restore', table, rows }
}

function snapshotFor(...actions: SnapshotAction[]): UndoSnapshot {
  return { undoPlan: { actions } }
}

/* ------------------------------ 试卷工具 ------------------------------ */

const paperList: ToolDef = {
  name: 'paper_list',
  description: '列出试卷 / 作业（按更新时间倒序，最多返回 50 条摘要，不含回收站中的试卷）。支持按学科、类型与标题关键词筛选。',
  parameters: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: '学科，如「数学」' },
      kind: { type: 'string', enum: ['exam', 'homework'], description: 'exam=试卷，homework=作业' },
      keyword: { type: 'string', description: '标题关键词（部分匹配）' },
    },
  },
  risk: 'read',
  async run(args) {
    const subject = parseStr(args, 'subject', '学科')
    if (isArgError(subject)) return subject.error
    const kind = parseEnum(args, 'kind', '试卷类型', ['exam', 'homework'])
    if (isArgError(kind)) return kind.error
    const keyword = parseStr(args, 'keyword', '关键词')
    if (isArgError(keyword)) return keyword.error

    const rows = await papersRepo.list({
      subject: subject.value,
      kind: kind.value,
      keyword: keyword.value,
    })
    const nodes = await paperNodeMap()
    const live = rows.filter((paper) => !nodes.get(paper.id)?.deletedAt)
    const items = live.slice(0, MAX_LIST).map((paper) => paperBrief(paper, nodes.get(paper.id)))
    return ok({ total: live.length, count: live.length, shown: items.length, items })
  },
}

const paperGet: ToolDef = {
  name: 'paper_get',
  description: '读取一份试卷的详情与统计（题数、满分、客观/主观题数）。withQuestions=true 时额外返回题目全文与题号、每题分值。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '试卷 id（来自 paper_list）' },
      withQuestions: { type: 'boolean', description: '是否返回题目全文，默认 false', default: false },
    },
    required: ['id'],
  },
  risk: 'read',
  async run(args) {
    const id = parseStr(args, 'id', '试卷 id', true)
    if (isArgError(id)) return id.error
    const withQuestions = parseBool(args, 'withQuestions', '是否返回题目')
    if (isArgError(withQuestions)) return withQuestions.error

    const found = await loadLivePaper(id.value as string)
    if (isArgError(found)) return found.error
    const { paper, node } = found.value
    const stats = await paperStats(paper.id)
    const detail = {
      ...paperBrief(paper, node),
      description: paper.description,
      tags: paper.tags,
      stats,
    }
    if (!withQuestions.value) return ok({ paper: detail })

    const items = await paperService.getPaperItems(paper.id)
    return ok({
      paper: detail,
      questions: items.map((item) => ({
        ...item.question,
        index: item.index,
        score: item.score,
        partialScore: item.partialScore,
      })),
    })
  },
}

const paperCreate: ToolDef = {
  name: 'paper_create',
  description: '新建一份试卷或作业，可同时指定题目列表与存放的试卷袋文件夹。题目必须已在题库中存在（先 question_list 查询或用 question_create 新建）。',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '试卷标题' },
      subject: { type: 'string', description: '学科，如「数学」' },
      kind: { type: 'string', enum: ['exam', 'homework'], description: 'exam=试卷，homework=作业' },
      questionIds: { type: 'array', items: { type: 'string' }, description: '题目 id 列表，按数组顺序成为题序（可省略）' },
      folderId: { type: 'string', description: '试卷袋文件夹 id；省略则放在试卷袋根目录' },
      durationMin: { type: 'number', description: '建议时长（分钟）' },
    },
    required: ['title', 'subject', 'kind'],
  },
  risk: 'write',
  async run(args, ctx) {
    const title = parseStr(args, 'title', '试卷标题', true)
    if (isArgError(title)) return title.error
    const subject = parseStr(args, 'subject', '学科', true)
    if (isArgError(subject)) return subject.error
    const kind = parseEnum(args, 'kind', '试卷类型', ['exam', 'homework'], true)
    if (isArgError(kind)) return kind.error
    const questionIds = parseStrArray(args, 'questionIds', '题目 id 列表')
    if (isArgError(questionIds)) return questionIds.error
    const folderId = parseStr(args, 'folderId', '文件夹 id')
    if (isArgError(folderId)) return folderId.error
    const durationMin = parseNum(args, 'durationMin', '建议时长', { min: 1, max: 1440, integer: true })
    if (isArgError(durationMin)) return durationMin.error

    const ids = dedupe(questionIds.value ?? [])
    const overLimit = checkBatch(ids)
    if (overLimit) return overLimit
    if (ids.length > 0) {
      const { missing } = await loadQuestions(ids)
      if (missing.length > 0) return missingQuestions(missing)
    }
    if (folderId.value) {
      const node = await db.nodes.get(folderId.value)
      if (!node || node.deletedAt || node.kind !== 'folder' || node.scope !== 'paperbag') {
        return fail(
          'NOT_FOUND',
          '试卷袋文件夹不存在或不可用',
          '先调用 fs_list（scope=paperbag）获取有效文件夹 id；或省略 folderId 放到根目录',
        )
      }
    }

    const created = await createPaper({
      title: title.value as string,
      subject: subject.value as string,
      kind: kind.value as 'exam' | 'homework',
      durationMin: durationMin.value,
      folderId: folderId.value ?? null,
    })
    const paperId = created.paper.id
    let questionCount = 0
    if (ids.length > 0) {
      const { found } = await loadQuestions(ids)
      const ordered = ids
        .map((questionId) => found.find((question) => question.id === questionId))
        .filter((question): question is Question => !!question)
      await papersRepo.update(paperId, {
        questionIds: ordered.map((question) => question.id),
        questionSettings: questionSettingsFor(ordered),
      })
      questionCount = ordered.length
    }

    const opLogId = await recordOp({
      tool: 'paper_create',
      risk: 'write',
      args,
      affectedIds: [paperId, created.node.id, ...ids],
      chatId: ctx.chatId,
      summary: '创建试卷《' + created.paper.title + '》',
      before: snapshotFor(deleteAction('papers', [paperId]), deleteAction('nodes', [created.node.id])),
    })
    const paperRow = (await papersRepo.get(paperId)) ?? created.paper
    return withOp(opLogId, {
      ...paperRow,
      folderId: created.node.parentId,
      questionCount,
    })
  },
}

const paperUpdate: ToolDef = {
  name: 'paper_update',
  description: '修改试卷属性（标题 / 学科 / 类型 / 时长 / 描述 / 标签）。patch 只传要改的字段，至少一个。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '试卷 id' },
      patch: {
        type: 'object',
        description: '要修改的字段，可含 title / subject / kind(exam|homework) / durationMin / description / tags(string[])',
      },
    },
    required: ['id', 'patch'],
  },
  risk: 'write',
  async run(args, ctx) {
    const id = parseStr(args, 'id', '试卷 id', true)
    if (isArgError(id)) return id.error
    const patch = parseObj(args, 'patch', '试卷补丁')
    if (isArgError(patch)) return patch.error
    if (!patch.value) return invalid('缺少必填参数 patch', 'patch 至少包含一个要修改的字段')

    const unknown = Object.keys(patch.value).filter((key) => !PAPER_PATCH_KEYS.includes(key))
    if (unknown.length > 0) return invalidPatch(unknown, PAPER_PATCH_KEYS)
    if (Object.keys(patch.value).length === 0) {
      return invalid('patch 不能为空', `至少包含一个字段：${PAPER_PATCH_KEYS.join('、')}`)
    }

    const found = await loadLivePaper(id.value as string)
    if (isArgError(found)) return found.error

    const next: Partial<PaperDraft> = {}
    if ('title' in patch.value) {
      const parsed = parseStr(patch.value, 'title', '试卷标题', true)
      if (isArgError(parsed)) return parsed.error
      next.title = parsed.value
    }
    if ('subject' in patch.value) {
      const parsed = parseStr(patch.value, 'subject', '学科', true)
      if (isArgError(parsed)) return parsed.error
      next.subject = parsed.value
    }
    if ('kind' in patch.value) {
      const parsed = parseEnum(patch.value, 'kind', '试卷类型', ['exam', 'homework'], true)
      if (isArgError(parsed)) return parsed.error
      next.kind = parsed.value
    }
    if ('durationMin' in patch.value) {
      const parsed = parseNum(patch.value, 'durationMin', '建议时长', { min: 1, max: 1440, integer: true })
      if (isArgError(parsed)) return parsed.error
      next.durationMin = parsed.value
    }
    if ('description' in patch.value) {
      const parsed = parseStr(patch.value, 'description', '试卷描述')
      if (isArgError(parsed)) return parsed.error
      next.description = parsed.value ?? ''
    }
    if ('tags' in patch.value) {
      const parsed = parseStrArray(patch.value, 'tags', '标签')
      if (isArgError(parsed)) return parsed.error
      next.tags = parsed.value ?? []
    }

    const beforePaper = plainRow(found.value.paper)
    const beforeNode = found.value.node ? plainRow(found.value.node) : undefined
    const updated = await updatePaper(found.value.paper.id, next)
    const node = (await paperNodeMap()).get(updated.id) ?? found.value.node
    const actions: SnapshotAction[] = [restoreAction('papers', [beforePaper])]
    if (beforeNode) actions.push(restoreAction('nodes', [beforeNode]))
    const opLogId = await recordOp({
      tool: 'paper_update',
      risk: 'write',
      args,
      affectedIds: [updated.id],
      chatId: ctx.chatId,
      summary: '修改试卷《' + updated.title + '》',
      before: snapshotFor(...actions),
    })
    return withOp(opLogId, paperBrief(updated, node))
  },
}

const paperDelete: ToolDef = {
  name: 'paper_delete',
  description: '删除一份试卷（连同试卷袋节点移入回收站，可由用户在回收站恢复；不会删除题目本身）。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '试卷 id' },
    },
    required: ['id'],
  },
  risk: 'danger',
  async run(args, ctx) {
    const id = parseStr(args, 'id', '试卷 id', true)
    if (isArgError(id)) return id.error
    const found = await loadLivePaper(id.value as string)
    if (isArgError(found)) return found.error

    const paper = found.value.paper
    const beforePaper = plainRow(paper)
    const beforeNode = found.value.node ? plainRow(found.value.node) : undefined
    const result = await deletePaper(paper.id)
    const affectedIds = [paper.id, ...result.affectedIds]
    const actions: SnapshotAction[] = [restoreAction('papers', [beforePaper])]
    if (beforeNode) actions.push(restoreAction('nodes', [beforeNode]))
    const opLogId = await recordOp({
      tool: 'paper_delete',
      risk: 'danger',
      args,
      affectedIds,
      chatId: ctx.chatId,
      summary: '删除试卷《' + paper.title + '》',
      before: snapshotFor(...actions),
    })
    return withOp(opLogId, {
      id: paper.id,
      title: paper.title,
      deleted: true,
      trashed: result.nodeId !== null,
      questionCount: paper.questionIds.length,
    })
  },
}

const paperAddQuestions: ToolDef = {
  name: 'paper_add_questions',
  description: '把题库中已有的题目加入试卷（按 position 插入，默认追加到末尾）。单次最多 200 条；已在试卷中的题目会自动跳过。',
  parameters: {
    type: 'object',
    properties: {
      paperId: { type: 'string', description: '试卷 id' },
      questionIds: { type: 'array', items: { type: 'string' }, description: '题目 id 列表（1~200 条）' },
      position: { type: 'number', description: '插入位置，1 起；省略则追加到末尾' },
    },
    required: ['paperId', 'questionIds'],
  },
  risk: 'write',
  async run(args, ctx) {
    const paperId = parseStr(args, 'paperId', '试卷 id', true)
    if (isArgError(paperId)) return paperId.error
    const questionIds = parseStrArray(args, 'questionIds', '题目 id 列表')
    if (isArgError(questionIds)) return questionIds.error
    if (!questionIds.value || questionIds.value.length === 0) {
      return invalid('questionIds 不能为空', '先调用 question_list 获取题目 id')
    }
    const position = parseNum(args, 'position', '插入位置', { min: 1, max: 100000, integer: true })
    if (isArgError(position)) return position.error

    const ids = dedupe(questionIds.value)
    const overLimit = checkBatch(ids)
    if (overLimit) return overLimit

    const foundPaper = await loadLivePaper(paperId.value as string)
    if (isArgError(foundPaper)) return foundPaper.error
    const paper = foundPaper.value.paper

    const existing = new Set(paper.questionIds)
    const addIds = ids.filter((questionId) => !existing.has(questionId))
    const skipped = ids.length - addIds.length
    if (addIds.length === 0) {
      return ok({
        paperId: paper.id,
        added: 0,
        skipped,
        questionCount: paper.questionIds.length,
        hint: '这些题目已在试卷中，未重复添加',
      })
    }

    const { found, missing } = await loadQuestions(addIds)
    if (missing.length > 0) return missingQuestions(missing)
    const ordered = addIds
      .map((questionId) => found.find((question) => question.id === questionId))
      .filter((question): question is Question => !!question)

    let insertAt = paper.questionIds.length
    if (position.value !== undefined) {
      insertAt = Math.min(paper.questionIds.length, Math.round(position.value) - 1)
    }
    const beforePaper = plainRow(paper)
    const nextIds = [...paper.questionIds]
    nextIds.splice(insertAt, 0, ...ordered.map((question) => question.id))
    const settings = { ...(paper.questionSettings ?? {}), ...questionSettingsFor(ordered) }
    await papersRepo.update(paper.id, { questionIds: nextIds, questionSettings: settings })

    const opLogId = await recordOp({
      tool: 'paper_add_questions',
      risk: 'write',
      args,
      affectedIds: [paper.id, ...ordered.map((question) => question.id)],
      chatId: ctx.chatId,
      summary: '向试卷《' + paper.title + '》添加 ' + ordered.length + ' 道题',
      before: snapshotFor(restoreAction('papers', [beforePaper])),
    })
    return withOp(opLogId, {
      paperId: paper.id,
      added: ordered.length,
      questionIds: ordered.map((question) => question.id),
      skipped,
      questionCount: nextIds.length,
      insertedAt: insertAt + 1,
    })
  },
}

const paperRemoveQuestions: ToolDef = {
  name: 'paper_remove_questions',
  description: '从试卷中移除题目（只解除引用，不删除题库中的题目）。单次最多 200 条；不在试卷中的 id 会跳过。',
  parameters: {
    type: 'object',
    properties: {
      paperId: { type: 'string', description: '试卷 id' },
      questionIds: { type: 'array', items: { type: 'string' }, description: '要移除的题目 id 列表（1~200 条）' },
    },
    required: ['paperId', 'questionIds'],
  },
  risk: 'write',
  async run(args, ctx) {
    const paperId = parseStr(args, 'paperId', '试卷 id', true)
    if (isArgError(paperId)) return paperId.error
    const questionIds = parseStrArray(args, 'questionIds', '题目 id 列表')
    if (isArgError(questionIds)) return questionIds.error
    if (!questionIds.value || questionIds.value.length === 0) {
      return invalid('questionIds 不能为空', '先调用 paper_get(id, withQuestions=true) 获取试卷内题目 id')
    }
    const ids = dedupe(questionIds.value)
    const overLimit = checkBatch(ids)
    if (overLimit) return overLimit

    const foundPaper = await loadLivePaper(paperId.value as string)
    if (isArgError(foundPaper)) return foundPaper.error
    const paper = foundPaper.value.paper
    const removeSet = new Set(ids.filter((questionId) => paper.questionIds.includes(questionId)))
    if (removeSet.size === 0) {
      return ok({
        paperId: paper.id,
        removed: 0,
        skipped: ids.length,
        questionCount: paper.questionIds.length,
        hint: '这些题目都不在本试卷中，未做修改',
      })
    }
    const beforePaper = plainRow(paper)
    const nextIds = paper.questionIds.filter((questionId) => !removeSet.has(questionId))
    const settings = { ...(paper.questionSettings ?? {}) }
    for (const questionId of removeSet) delete settings[questionId]
    await papersRepo.update(paper.id, { questionIds: nextIds, questionSettings: settings })

    const opLogId = await recordOp({
      tool: 'paper_remove_questions',
      risk: 'write',
      args,
      affectedIds: [paper.id, ...removeSet],
      chatId: ctx.chatId,
      summary: '从试卷《' + paper.title + '》移除 ' + removeSet.size + ' 道题',
      before: snapshotFor(restoreAction('papers', [beforePaper])),
    })
    return withOp(opLogId, {
      paperId: paper.id,
      removed: removeSet.size,
      skipped: ids.length - removeSet.size,
      questionCount: nextIds.length,
    })
  },
}

const paperReorder: ToolDef = {
  name: 'paper_reorder',
  description: '按给定顺序重排试卷题目。questionIds 是本试卷题目 id 的目标顺序；未列出的题目保持在末尾。',
  parameters: {
    type: 'object',
    properties: {
      paperId: { type: 'string', description: '试卷 id' },
      questionIds: { type: 'array', items: { type: 'string' }, description: '本试卷题目的目标顺序（id 列表）' },
    },
    required: ['paperId', 'questionIds'],
  },
  risk: 'write',
  async run(args, ctx) {
    const paperId = parseStr(args, 'paperId', '试卷 id', true)
    if (isArgError(paperId)) return paperId.error
    const questionIds = parseStrArray(args, 'questionIds', '题目顺序')
    if (isArgError(questionIds)) return questionIds.error
    if (!questionIds.value || questionIds.value.length === 0) {
      return invalid('questionIds 不能为空', '按目标顺序传入本试卷的题目 id')
    }
    const ids = questionIds.value
    if (new Set(ids).size !== ids.length) {
      return invalid('questionIds 含重复 id', '每个题目 id 只能出现一次')
    }
    const overLimit = checkBatch(ids)
    if (overLimit) return overLimit

    const foundPaper = await loadLivePaper(paperId.value as string)
    if (isArgError(foundPaper)) return foundPaper.error
    const paper = foundPaper.value.paper
    const unknown = ids.filter((questionId) => !paper.questionIds.includes(questionId))
    if (unknown.length > 0) {
      return fail(
        'NOT_FOUND',
        `这些题目不在本试卷中：${unknown.slice(0, 5).join('、')}`,
        '先调用 paper_get(id, withQuestions=true) 获取本试卷的题目 id',
      )
    }
    const beforePaper = plainRow(paper)
    const nextIds = await reorderQuestions(paper.id, ids)
    const opLogId = await recordOp({
      tool: 'paper_reorder',
      risk: 'write',
      args,
      affectedIds: [paper.id],
      chatId: ctx.chatId,
      summary: '重排试卷《' + paper.title + '》题目顺序',
      before: snapshotFor(restoreAction('papers', [beforePaper])),
    })
    return withOp(opLogId, { paperId: paper.id, questionCount: nextIds.length, questionIds: nextIds })
  },
}

const paperExport: ToolDef = {
  name: 'paper_export',
  description: '导出试卷。format=json 直接返回可再导入的 JSON 数据对象；format=print 在浏览器中打开打印页（可由用户打印成 PDF）。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '试卷 id' },
      format: { type: 'string', enum: ['json', 'print'], description: 'json=导出数据对象，print=打开打印页', default: 'json' },
    },
    required: ['id'],
  },
  risk: 'read',
  async run(args) {
    const id = parseStr(args, 'id', '试卷 id', true)
    if (isArgError(id)) return id.error
    const format = parseEnum(args, 'format', '导出格式', ['json', 'print'])
    if (isArgError(format)) return format.error

    const found = await loadLivePaper(id.value as string)
    if (isArgError(found)) return found.error
    const paper = found.value.paper

    if ((format.value ?? 'json') === 'json') {
      const payload = await exportPaperPayload(paper.id)
      return ok(payload)
    }

    if (typeof window === 'undefined') {
      return ok({
        format: 'print',
        url: '',
        opened: false,
        hint: `当前环境无法打开打印页，请手动访问 #/paper/${paper.id}/print`,
      })
    }
    const url = `${window.location.pathname}#/paper/${encodeURIComponent(paper.id)}/print`
    let opened = false
    try {
      opened = window.open(url, '_blank', 'noopener,noreferrer') !== null
    } catch {
      opened = false
    }
    return ok({
      format: 'print',
      url,
      opened,
      hint: opened
        ? '已打开打印页，用户可确认后打印或另存为 PDF'
        : '浏览器可能拦截了弹窗，请把 url 提示给用户手动打开',
    })
  },
}

/* ------------------------------ 题目工具 ------------------------------ */

const questionList: ToolDef = {
  name: 'question_list',
  description: '检索题库（按更新时间倒序，默认最多 50 条摘要，可用 limit 调整到 200）。支持学科、题型、标签、题干关键词筛选。',
  parameters: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: '学科，如「数学」' },
      type: {
        type: 'string',
        enum: ['single', 'multiple', 'variant', 'judge', 'fill', 'answer', 'subjective', 'essay', 'material'],
        description: '题型：single 单选 / multiple 多选 / variant 不定项 / judge 判断 / fill 填空 / answer 解答 / subjective 主观 / essay 作文 / material 非题目内容',
      },
      tags: { type: 'array', items: { type: 'string' }, description: '标签（命中任意一个即返回）' },
      keyword: { type: 'string', description: '题干关键词（部分匹配）' },
      limit: { type: 'number', description: '返回条数，默认 50，最大 200' },
    },
  },
  risk: 'read',
  async run(args) {
    const subject = parseStr(args, 'subject', '学科')
    if (isArgError(subject)) return subject.error
    const type = parseEnum(args, 'type', '题型', QUESTION_TYPE_VALUES)
    if (isArgError(type)) return type.error
    const tags = parseStrArray(args, 'tags', '标签')
    if (isArgError(tags)) return tags.error
    const keyword = parseStr(args, 'keyword', '题干关键词')
    if (isArgError(keyword)) return keyword.error
    const limit = parseNum(args, 'limit', '返回条数', { min: 1, max: MAX_LIST_LIMIT, integer: true })
    if (isArgError(limit)) return limit.error

    const rows = await questionsRepo.list({
      subject: subject.value,
      type: type.value,
      tags: tags.value && tags.value.length > 0 ? tags.value : undefined,
      keyword: keyword.value,
    })
    const items = rows.slice(0, limit.value ?? MAX_LIST).map(questionBrief)
    return ok({ total: rows.length, count: rows.length, shown: items.length, items })
  },
}

const questionGet: ToolDef = {
  name: 'question_get',
  description: '读取一道题目的全部字段（题型、题干、选项、答案、解析、分值、难度、标签、AI 判题标准），并列出引用它的试卷与错题条目。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '题目 id（来自 question_list）' },
    },
    required: ['id'],
  },
  risk: 'read',
  async run(args) {
    const id = parseStr(args, 'id', '题目 id', true)
    if (isArgError(id)) return id.error
    const found = await loadQuestion(id.value as string)
    if (isArgError(found)) return found.error
    const question = found.value

    const papers = (await db.papers.toArray())
      .filter((paper) => paper.questionIds.includes(question.id))
      .map((paper) => ({ id: paper.id, title: paper.title }))
    const wrongItems = await db.wrongItems.where('questionId').equals(question.id).toArray()
    return ok({
      question,
      referencedBy: {
        papers: papers.slice(0, 10),
        wrongItems: wrongItems.map((item) => ({ id: item.id, subject: item.subject, mastery: item.mastery })),
      },
    })
  },
}

const questionCreate: ToolDef = {
  name: 'question_create',
  description: '新建一道题目并存入题库（不自动加入试卷；用 paper_add_questions 加入）。选择题需要 options 与 answer；判断题 answer 用 T/F；填空题多个空用 ||| 分隔。主观题分三种：解答题 answer、主观题 subjective（简答 / 论述）、作文题 essay（可用 wordLimit 设字数要求），三种都可开 AI 判题。题干 / 选项 / 解析 / 参考答案支持 BBCode；化学式 / 方程式用 [chem] 标签（如 [chem]H2O[/chem]）。',
  parameters: {
    type: 'object',
    properties: {
      type: {
        type: 'string',
        enum: ['single', 'multiple', 'variant', 'judge', 'fill', 'answer', 'subjective', 'essay', 'material', 'group'],
        description: '题型（必填）；group = 大题，需要在 children 中提供子题',
      },
      subject: { type: 'string', description: '学科（必填）' },
      stem: { type: 'string', description: '题干（必填，支持 BBCode）' },
      options: {
        type: 'array',
        items: { type: 'object', description: '选项：{ id?: string, content: string }' },
        description: '选择题选项；id 省略时按 A/B/C… 生成；content 支持 BBCode（含 [math] 公式）',
      },
      blankCount: { type: 'number', description: '填空题的空数' },
      blankWidth: { type: 'number', description: '填空题每个空的宽度（px，40~480，默认 120）' },
      answer: { type: 'string', description: '答案：单选 A；多选 A,C；判断 T/F；填空用 ||| 分隔；解答题填解答过程 / 参考答案，主观题填参考要点，作文题填评分参考（可留空）；均支持 BBCode' },
      analysis: { type: 'string', description: '解析（可选，支持 BBCode）' },
      score: { type: 'number', description: '题目默认分值，默认 5' },
      difficulty: { type: 'number', description: '难度 1~5，默认 3' },
      tags: { type: 'array', items: { type: 'string' }, description: '标签' },
      stemImages: { type: 'array', items: { type: 'string' }, description: '题干图片 blobId 列表（一般由界面维护）' },
      source: { type: 'string', description: '来源（可选）' },
      aiGrading: { type: 'boolean', description: '主观题是否启用 AI 判题' },
      rubric: { type: 'string', description: '主观题 AI 判题评分标准（支持 BBCode）' },
      wordLimit: { type: 'number', description: '作文题字数要求（50~5000，默认 600；仅 essay 生效，作答区按「字数 + 200 字」预留）' },
      children: {
        type: 'array',
        items: { type: 'object', description: '子题：{ type?: string, stem: string, options?, answer?, analysis?, score?, difficulty?, tags? }' },
        description: '大题（type=group）的子题数组，按小问顺序；系统先建大题再按 parentId 逐个子题入库',
      },
    },
    required: ['type', 'subject', 'stem'],
  },
  risk: 'write',
  async run(args, ctx) {
    const type = parseEnum(args, 'type', '题型', QUESTION_TYPE_VALUES, true)
    if (isArgError(type)) return type.error
    const subject = parseStr(args, 'subject', '学科', true)
    if (isArgError(subject)) return subject.error
    const stem = parseStr(args, 'stem', '题干', true)
    if (isArgError(stem)) return stem.error
    const options = parseOptionsArg(args)
    if (isArgError(options)) return options.error
    const blankCount = parseNum(args, 'blankCount', '空数', { min: 1, max: 100, integer: true })
    if (isArgError(blankCount)) return blankCount.error
    const blankWidth = parseNum(args, 'blankWidth', '空宽', { min: 40, max: 480, integer: true })
    if (isArgError(blankWidth)) return blankWidth.error
    const answer = parseStr(args, 'answer', '答案')
    if (isArgError(answer)) return answer.error
    const analysis = parseStr(args, 'analysis', '解析')
    if (isArgError(analysis)) return analysis.error
    const score = parseNum(args, 'score', '分值', { min: 0, max: 100 })
    if (isArgError(score)) return score.error
    const difficulty = parseNum(args, 'difficulty', '难度', { min: 1, max: 5, integer: true })
    if (isArgError(difficulty)) return difficulty.error
    const tags = parseStrArray(args, 'tags', '标签')
    if (isArgError(tags)) return tags.error
    const stemImages = parseStrArray(args, 'stemImages', '题干图片')
    if (isArgError(stemImages)) return stemImages.error
    const source = parseStr(args, 'source', '来源')
    if (isArgError(source)) return source.error
    const aiGrading = parseBool(args, 'aiGrading', 'AI 判题')
    if (isArgError(aiGrading)) return aiGrading.error
    const rubric = parseStr(args, 'rubric', '评分标准')
    if (isArgError(rubric)) return rubric.error
    const wordLimit = parseNum(args, 'wordLimit', '字数要求', { min: 50, max: 5000, integer: true })
    if (isArgError(wordLimit)) return wordLimit.error

    const draft: QuestionDraft = {
      type: type.value as QuestionType,
      subject: subject.value as string,
      stem: stem.value as string,
      stemImages: stemImages.value,
      options: options.value,
      blankCount: blankCount.value,
      blankWidth: blankWidth.value,
      answer: answer.value ?? '',
      analysis: analysis.value || undefined,
      score: score.value ?? 5,
      difficulty: (difficulty.value ?? 3) as 1 | 2 | 3 | 4 | 5,
      tags: tags.value ?? [],
      source: source.value || undefined,
      aiGrading: aiGrading.value,
      rubric: rubric.value || undefined,
      wordLimit: wordLimit.value,
    }
    const normalized = normalizeQuestionDraft(draft)
    const error = validateQuestionDraft(normalized)
    if (error) return invalid(error, TYPE_HINTS[normalized.type])

    const rawChildren = Array.isArray(args.children) ? args.children : []
    if (normalized.type === 'group' && rawChildren.length === 0) {
      return invalid('大题（group）需要通过 children 提供至少一道子题', 'children 是子题对象数组，每项至少包含 stem；普通单题不要用 group')
    }
    if (normalized.type !== 'group' && rawChildren.length > 0) {
      return invalid('只有 type=group 的大题可以带 children', '请把 type 改为 group，子题会先建大题、再按 parentId 入库')
    }
    const childResult = rawChildren.length > 0
      ? childDraftsFrom(rawChildren, normalized.subject, 'single', normalized.difficulty)
      : { drafts: [], skipped: 0 }
    if (rawChildren.length > 0 && childResult.drafts.length === 0) {
      return invalid('children 中没有可通过校验的子题', '每项至少包含 stem；选项 / 答案不合法的子题会被跳过')
    }
    const tree = await createQuestionTree(normalized, childResult.drafts)
    const question = tree.root
    const allIds = [question.id, ...tree.children.map((child) => child.id)]
    const opLogId = await recordOp({
      tool: 'question_create',
      risk: 'write',
      args,
      affectedIds: allIds,
      chatId: ctx.chatId,
      summary: tree.children.length > 0
        ? '新建大题：' + stemPreview(question.stem, 24) + '（' + tree.children.length + ' 道子题）'
        : '新建题目：' + stemPreview(question.stem, 24),
      before: snapshotFor(deleteAction('questions', allIds)),
    })
    return withOp(opLogId, {
      ...question,
      childCount: tree.children.length,
      children: tree.children.map((child) => ({
        id: child.id,
        type: child.type,
        stem: stemPreview(child.stem, 80),
      })),
    })
  },
}

const questionUpdate: ToolDef = {
  name: 'question_update',
  description: '修改题目（题目对象全局共享，改一次所有引用它的试卷同步生效）。patch 只传要改的字段，至少一个；stem / options.content / answer / analysis / rubric 支持 BBCode；化学式改写为 [chem] 标签。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '题目 id' },
      patch: {
        type: 'object',
        description: '要修改的字段，可含 type / subject / stem / stemImages / options / blankCount / blankWidth / answer / analysis / score / difficulty / tags / source / aiGrading / rubric / wordLimit（作文题字数要求 50~5000）；其中 stem / options.content / answer / analysis / rubric 支持 BBCode；填空题可在 stem 中用 {{1}}、{{2}}… 嵌入空，blankWidth 为空宽（40~480px）',
      },
    },
    required: ['id', 'patch'],
  },
  risk: 'write',
  async run(args, ctx) {
    const id = parseStr(args, 'id', '题目 id', true)
    if (isArgError(id)) return id.error
    const patch = parseObj(args, 'patch', '题目补丁')
    if (isArgError(patch)) return patch.error
    if (!patch.value) return invalid('缺少必填参数 patch', 'patch 至少包含一个要修改的字段')

    const unknown = Object.keys(patch.value).filter((key) => !QUESTION_PATCH_KEYS.includes(key))
    if (unknown.length > 0) return invalidPatch(unknown, QUESTION_PATCH_KEYS)
    if (Object.keys(patch.value).length === 0) {
      return invalid('patch 不能为空', `至少包含一个字段：${QUESTION_PATCH_KEYS.join('、')}`)
    }

    const found = await loadQuestion(id.value as string)
    if (isArgError(found)) return found.error
    const question = found.value
    const beforeQuestion = plainRow(question)
    const draft: QuestionDraft = {
      type: question.type,
      subject: question.subject,
      stem: question.stem,
      stemImages: question.stemImages,
      options: question.options ? question.options.map((option) => ({ ...option })) : undefined,
      blankCount: question.blankCount,
      blankWidth: question.blankWidth,
      answer: question.answer,
      analysis: question.analysis,
      score: question.score,
      difficulty: question.difficulty,
      tags: [...question.tags],
      source: question.source,
      aiGrading: question.aiGrading,
      rubric: question.rubric,
      wordLimit: question.wordLimit,
    }

    if ('type' in patch.value) {
      const parsed = parseEnum(patch.value, 'type', '题型', QUESTION_TYPE_VALUES, true)
      if (isArgError(parsed)) return parsed.error
      draft.type = parsed.value as QuestionType
    }
    if ('subject' in patch.value) {
      const parsed = parseStr(patch.value, 'subject', '学科', true)
      if (isArgError(parsed)) return parsed.error
      draft.subject = parsed.value as string
    }
    if ('stem' in patch.value) {
      const parsed = parseStr(patch.value, 'stem', '题干', true)
      if (isArgError(parsed)) return parsed.error
      draft.stem = parsed.value as string
    }
    if ('stemImages' in patch.value) {
      const parsed = parseStrArray(patch.value, 'stemImages', '题干图片')
      if (isArgError(parsed)) return parsed.error
      draft.stemImages = parsed.value ?? []
    }
    if ('options' in patch.value) {
      const parsed = parseOptionsArg(patch.value)
      if (isArgError(parsed)) return parsed.error
      draft.options = parsed.value
    }
    if ('blankCount' in patch.value) {
      const parsed = parseNum(patch.value, 'blankCount', '空数', { min: 1, max: 100, integer: true })
      if (isArgError(parsed)) return parsed.error
      draft.blankCount = parsed.value
    }
    if ('blankWidth' in patch.value) {
      const parsed = parseNum(patch.value, 'blankWidth', '空宽', { min: 40, max: 480, integer: true })
      if (isArgError(parsed)) return parsed.error
      draft.blankWidth = parsed.value
    }
    if ('answer' in patch.value) {
      const parsed = parseStr(patch.value, 'answer', '答案')
      if (isArgError(parsed)) return parsed.error
      draft.answer = parsed.value ?? ''
    }
    if ('analysis' in patch.value) {
      const parsed = parseStr(patch.value, 'analysis', '解析')
      if (isArgError(parsed)) return parsed.error
      draft.analysis = parsed.value || undefined
    }
    if ('score' in patch.value) {
      const parsed = parseNum(patch.value, 'score', '分值', { min: 0, max: 100 })
      if (isArgError(parsed)) return parsed.error
      draft.score = parsed.value as number
    }
    if ('difficulty' in patch.value) {
      const parsed = parseNum(patch.value, 'difficulty', '难度', { min: 1, max: 5, integer: true })
      if (isArgError(parsed)) return parsed.error
      draft.difficulty = parsed.value as 1 | 2 | 3 | 4 | 5
    }
    if ('tags' in patch.value) {
      const parsed = parseStrArray(patch.value, 'tags', '标签')
      if (isArgError(parsed)) return parsed.error
      draft.tags = parsed.value ?? []
    }
    if ('source' in patch.value) {
      const parsed = parseStr(patch.value, 'source', '来源')
      if (isArgError(parsed)) return parsed.error
      draft.source = parsed.value || undefined
    }
    if ('aiGrading' in patch.value) {
      const parsed = parseBool(patch.value, 'aiGrading', 'AI 判题')
      if (isArgError(parsed)) return parsed.error
      draft.aiGrading = parsed.value
    }
    if ('rubric' in patch.value) {
      const parsed = parseStr(patch.value, 'rubric', '评分标准')
      if (isArgError(parsed)) return parsed.error
      draft.rubric = parsed.value || undefined
    }
    if ('wordLimit' in patch.value) {
      const parsed = parseNum(patch.value, 'wordLimit', '字数要求', { min: 50, max: 5000, integer: true })
      if (isArgError(parsed)) return parsed.error
      draft.wordLimit = parsed.value
    }

    const normalized = normalizeQuestionDraft(draft)
    const error = validateQuestionDraft(normalized)
    if (error) return invalid(error, TYPE_HINTS[normalized.type])

    await questionsRepo.update(question.id, {
      type: normalized.type,
      subject: normalized.subject,
      stem: normalized.stem,
      stemImages: normalized.stemImages,
      options: normalized.options,
      blankCount: normalized.blankCount,
      blankWidth: normalized.blankWidth,
      answer: normalized.answer,
      analysis: normalized.analysis,
      score: normalized.score,
      difficulty: normalized.difficulty,
      tags: normalized.tags,
      source: normalized.source,
      aiGrading: normalized.aiGrading,
      rubric: normalized.rubric,
      wordLimit: normalized.wordLimit,
    })
    const updated = (await questionsRepo.get(question.id)) ?? {
      ...question,
      ...normalized,
      updatedAt: Date.now(),
    }
    const opLogId = await recordOp({
      tool: 'question_update',
      risk: 'write',
      args,
      affectedIds: [question.id],
      chatId: ctx.chatId,
      summary: '修改题目：' + stemPreview(updated.stem, 24),
      before: snapshotFor(restoreAction('questions', [beforeQuestion])),
    })
    return withOp(opLogId, questionBrief(updated))
  },
}

const questionDelete: ToolDef = {
  name: 'question_delete',
  description: '从题库删除一道题目。若题目仍被试卷或错题本引用会被拒绝（先用 paper_remove_questions / wrong_remove 解除引用）。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '题目 id' },
    },
    required: ['id'],
  },
  risk: 'danger',
  async run(args, ctx) {
    const id = parseStr(args, 'id', '题目 id', true)
    if (isArgError(id)) return id.error
    const found = await loadQuestion(id.value as string)
    if (isArgError(found)) return found.error
    const question = found.value

    const papers = (await db.papers.toArray()).filter((paper) => paper.questionIds.includes(question.id))
    if (papers.length > 0) {
      const titles = papers.slice(0, 3).map((paper) => paper.title).join('、')
      const more = papers.length > 3 ? ` 等 ${papers.length} 份` : ''
      return fail(
        'CONFLICT',
        `题目仍被 ${papers.length} 份试卷引用：${titles}${more}`,
        '先调用 paper_remove_questions 从这些试卷移除，再删除题目',
      )
    }
    const wrongItems = await db.wrongItems.where('questionId').equals(question.id).toArray()
    if (wrongItems.length > 0) {
      return fail(
        'CONFLICT',
        `题目仍在错题本中（${wrongItems.length} 条）`,
        '先调用 wrong_list 找到该题的错题条目，再用 wrong_remove 移除，之后才能删除题目',
      )
    }

    const beforeQuestion = plainRow(question)
    await questionsRepo.remove(question.id)
    const opLogId = await recordOp({
      tool: 'question_delete',
      risk: 'danger',
      args,
      affectedIds: [question.id],
      chatId: ctx.chatId,
      summary: '删除题目：' + stemPreview(question.stem, 24),
      before: snapshotFor(restoreAction('questions', [beforeQuestion])),
    })
    return withOp(opLogId, { id: question.id, deleted: true })
  },
}

const questionCopy: ToolDef = {
  name: 'question_copy',
  description: '复制一道题目为新的独立题目（新 id，内容相同；之后可分别修改）。',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '要复制的题目 id' },
    },
    required: ['id'],
  },
  risk: 'write',
  async run(args, ctx) {
    const id = parseStr(args, 'id', '题目 id', true)
    if (isArgError(id)) return id.error
    const found = await loadQuestion(id.value as string)
    if (isArgError(found)) return found.error
    const question = found.value

    const copy = await questionsRepo.create({
      type: question.type,
      subject: question.subject,
      stem: question.stem,
      stemImages: [...question.stemImages],
      options: question.options ? question.options.map((option) => ({ ...option })) : undefined,
      blankCount: question.blankCount,
      blankWidth: question.blankWidth,
      answer: question.answer,
      analysis: question.analysis,
      score: question.score,
      difficulty: question.difficulty,
      tags: [...question.tags],
      source: question.source,
      aiGrading: question.aiGrading,
      rubric: question.rubric,
      wordLimit: question.wordLimit,
    })
    const opLogId = await recordOp({
      tool: 'question_copy',
      risk: 'write',
      args,
      affectedIds: [question.id, copy.id],
      chatId: ctx.chatId,
      summary: '复制题目：' + stemPreview(question.stem, 24),
      before: snapshotFor(deleteAction('questions', [copy.id])),
    })
    return withOp(opLogId, {
      id: copy.id,
      sourceId: question.id,
      type: copy.type,
      subject: copy.subject,
      stem: stemPreview(copy.stem, 80),
    })
  },
}

/* ------------------------------ AI 现场命题 ------------------------------ */

const GENERATED_TYPE_ALIASES: Record<string, QuestionType> = {
  '单选': 'single', '单选题': 'single', '多选': 'multiple', '多选题': 'multiple',
  '不定项': 'variant', '不定项选择': 'variant', '判断': 'judge', '判断题': 'judge',
  '填空': 'fill', '填空题': 'fill', '解答': 'answer', '解答题': 'answer',
  '作文': 'essay', '作文题': 'essay', '主观': 'subjective', '主观题': 'subjective',
  '材料': 'material', '非题目内容': 'material',
  '大题': 'group', '复合题': 'group', '组合题': 'group', '阅读材料题': 'group',
}

function isQuestionTypeValue(value: string): value is QuestionType {
  return (QUESTION_TYPE_VALUES as string[]).includes(value)
}

function resolveGeneratedType(raw: unknown, fallback: QuestionType): QuestionType {
  if (typeof raw !== 'string') return fallback
  const value = raw.trim()
  if (!value) return fallback
  if (isQuestionTypeValue(value)) return value
  return GENERATED_TYPE_ALIASES[value] ?? fallback
}

function parseTypesArg(args: Record<string, unknown>): Parsed<QuestionType[] | undefined> {
  const raw = args.types
  if (raw === undefined || raw === null) return { value: undefined }
  const list: unknown[] = Array.isArray(raw) ? raw : [raw]
  const values: QuestionType[] = []
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    if (typeof item !== 'string') {
      return { error: invalid('types[' + index + '] 必须是字符串', 'types 是题型数组，如 single、fill') }
    }
    const value = item.trim()
    if (!value) continue
    if (!isQuestionTypeValue(value)) {
      return { error: invalid('types 含无效题型：' + value, '可选值：' + QUESTION_TYPE_VALUES.join(' / ')) }
    }
    if (!values.includes(value)) values.push(value)
  }
  return { value: values.length > 0 ? values : undefined }
}

/** 模型输出容错解析：去代码围栏，截取 JSON 数组 / 对象中的题目数组 */
function extractGeneratedQuestions(raw: string): unknown[] | null {
  const text = (raw || '').replace(/\u0060{3}(?:json|JSON)?/g, '').trim()
  if (!text) return null
  const candidates: string[] = [text]
  const arrayStart = text.indexOf('[')
  const arrayEnd = text.lastIndexOf(']')
  if (arrayStart >= 0 && arrayEnd > arrayStart) candidates.push(text.slice(arrayStart, arrayEnd + 1))
  const objectStart = text.indexOf('{')
  const objectEnd = text.lastIndexOf('}')
  if (objectStart >= 0 && objectEnd > objectStart) candidates.push(text.slice(objectStart, objectEnd + 1))
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (Array.isArray(parsed)) return parsed
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>
        for (const key of ['questions', 'items', 'data', 'list']) {
          const value = record[key]
          if (Array.isArray(value)) return value
        }
      }
    } catch {
      // 换下一种截取方式重试
    }
  }
  return null
}

function generatedOptions(raw: unknown): { id: string; content: string }[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const options: { id: string; content: string }[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index]
    const fallbackId = String.fromCharCode(65 + index)
    if (typeof item === 'string') {
      const content = item.trim().replace(/^[A-Za-z][.、):：]\s*/, '')
      if (content) options.push({ id: fallbackId, content })
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const rawContent = typeof record.content === 'string'
      ? record.content
      : typeof record.text === 'string'
        ? record.text
        : typeof record.label === 'string'
          ? record.label
          : ''
    const content = rawContent.trim()
    if (!content) continue
    const rawId = typeof record.id === 'string' && record.id.trim() ? record.id.trim().toUpperCase() : fallbackId
    options.push({ id: rawId, content })
  }
  return options.length > 0 ? options : undefined
}

function generatedAnswer(type: QuestionType, raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (Array.isArray(raw)) {
    const parts = raw.map((item) => String(item).trim()).filter(Boolean)
    return type === 'fill' ? parts.join('|||') : parts.join(',')
  }
  if (typeof raw === 'boolean') return raw ? 'T' : 'F'
  return String(raw).trim()
}

function draftFromGeneratedQuestion(
  item: unknown,
  subject: string,
  fallbackType: QuestionType,
  difficulty: 1 | 2 | 3 | 4 | 5,
): QuestionDraft | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const record = item as Record<string, unknown>
  const stem = typeof record.stem === 'string'
    ? record.stem.trim()
    : typeof record.question === 'string'
      ? record.question.trim()
      : ''
  if (!stem) return null
  const type = resolveGeneratedType(record.type, fallbackType)
  const rawSubject = typeof record.subject === 'string' ? record.subject.trim() : ''
  const rawDifficulty = typeof record.difficulty === 'number' ? Math.round(record.difficulty) : NaN
  const itemDifficulty = Number.isFinite(rawDifficulty)
    ? (Math.min(5, Math.max(1, rawDifficulty)) as 1 | 2 | 3 | 4 | 5)
    : difficulty
  const rawScore = typeof record.score === 'number' && Number.isFinite(record.score)
    ? record.score
    : isUnscoredType(type)
      ? 0
      : 5
  const tags = Array.isArray(record.tags)
    ? record.tags.filter((tag): tag is string => typeof tag === 'string')
    : []
  return {
    type,
    subject: rawSubject || subject,
    stem,
    stemImages: [],
    options: generatedOptions(record.options),
    blankCount: typeof record.blankCount === 'number' ? record.blankCount : undefined,
    answer: generatedAnswer(type, record.answer),
    analysis: typeof record.analysis === 'string' && record.analysis.trim() ? record.analysis.trim() : undefined,
    score: rawScore,
    difficulty: itemDifficulty,
    tags,
    aiGrading: false,
    wordLimit: typeof record.wordLimit === 'number' ? record.wordLimit : undefined,
  }
}

/** 落库载荷：普通题目 / 大题子题共用，parentId 有值时表示这是大题的下一级子题 */
function createPayloadFromDraft(draft: QuestionDraft, parentId?: string) {
  return {
    type: draft.type,
    subject: draft.subject,
    stem: draft.stem,
    stemImages: draft.stemImages,
    options: draft.options,
    blankCount: draft.blankCount,
    blankWidth: draft.blankWidth,
    answer: draft.answer,
    analysis: draft.analysis,
    score: draft.score,
    difficulty: draft.difficulty,
    tags: draft.tags,
    source: draft.source,
    aiGrading: draft.aiGrading,
    rubric: draft.rubric,
    wordLimit: draft.wordLimit,
    parentId,
  }
}

/** 解析子题数组：复用生成器容错解析 + 校验，返回可入库的草稿（跳过的计入 skipped） */
function childDraftsFrom(
  raw: unknown[],
  subject: string,
  fallbackType: QuestionType,
  difficulty: 1 | 2 | 3 | 4 | 5,
): { drafts: QuestionDraft[]; skipped: number } {
  const drafts: QuestionDraft[] = []
  let skipped = 0
  for (const item of raw) {
    const draft = draftFromGeneratedQuestion(item, subject, fallbackType, difficulty)
    if (!draft) {
      skipped += 1
      continue
    }
    const normalized = normalizeQuestionDraft(draft)
    if (validateQuestionDraft(normalized)) {
      skipped += 1
      continue
    }
    drafts.push(normalized)
  }
  return { drafts, skipped }
}

/** 大题落库：先建大题（group），再逐个子题带 parentId 入库，最后按顺序回写 children */
async function createQuestionTree(
  root: QuestionDraft,
  children: QuestionDraft[],
): Promise<{ root: Question; children: Question[] }> {
  const createdRoot = await questionsRepo.create(createPayloadFromDraft(root))
  const createdChildren: Question[] = []
  for (const draft of children) {
    const child = await questionsRepo.create(createPayloadFromDraft(draft, createdRoot.id))
    createdChildren.push(child)
  }
  if (createdChildren.length > 0) {
    const childIds = createdChildren.map((child) => child.id)
    await questionsRepo.update(createdRoot.id, { children: childIds })
    createdRoot.children = childIds
  }
  return { root: createdRoot, children: createdChildren }
}

const questionGenerate: ToolDef = {
  name: 'question_generate',
  description: '让 AI 现场命题并直接存入题库（必须已配置模型 API Key）。按学科、主题、题型与难度生成 1~10 道题；生成后可用 paper_add_questions 加入试卷。生成的题干 / 选项 / 解析 / 参考答案支持 BBCode，化学式 / 方程式用 [chem] 标签。types 含 material 时生成非题目内容（阅读材料 / 知识卡片 / 公式表），可以只有 stem，不参与题号与计分；用户主题偏「总结 / 资料 / 知识梳理」时用 material 而非硬凑题目。也支持一次生成大题（type=group + children 子题数组）：适合「阅读材料 + 若干小问」的复合题，系统会先建大题再按 parentId 建子题。',
  parameters: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: '学科，如「数学」' },
      topic: { type: 'string', description: '知识点 / 主题，如「二次函数图像与性质」' },
      count: { type: 'number', description: '题目数量 1~10（必填）' },
      types: {
        type: 'array',
        items: {
          type: 'string',
          enum: ['single', 'multiple', 'variant', 'judge', 'fill', 'answer', 'subjective', 'essay', 'material', 'group'],
        },
        description: '题型列表，省略默认单选 single；含 group 时生成大题（children 子题数组）',
      },
      difficulty: { type: 'number', description: '难度 1~5，默认 3' },
    },
    required: ['subject', 'topic', 'count'],
  },
  risk: 'write',
  async run(args, ctx) {
    const report = ctx.onProgress
    const subject = parseStr(args, 'subject', '学科', true)
    if (isArgError(subject)) return subject.error
    const topic = parseStr(args, 'topic', '主题', true)
    if (isArgError(topic)) return topic.error
    const count = parseNum(args, 'count', '题目数量', { min: 1, max: 10, integer: true })
    if (isArgError(count)) return count.error
    if (count.value === undefined) return invalid('缺少必填参数 count', 'count 是 1~10 的整数')
    const types = parseTypesArg(args)
    if (isArgError(types)) return types.error
    const difficulty = parseNum(args, 'difficulty', '难度', { min: 1, max: 5, integer: true })
    if (isArgError(difficulty)) return difficulty.error

    const settings = await settingsRepo.get()
    const config = configFromTaskSettings(settings, 'question')
    if (!config.apiKey) {
      return fail(
        'PERMISSION',
        '现场命题需要配置模型 API Key',
        '先到「设置 → AI 模型」填写 Key；或改用 question_create 手动录题',
      )
    }

    const typeList = types.value && types.value.length > 0 ? types.value : (['single'] as QuestionType[])
    const typeHint = typeList.join(', ')
    const level = (difficulty.value ?? 3) as 1 | 2 | 3 | 4 | 5
    const subjectValue = subject.value as string
    const topicValue = topic.value as string
    const countValue = count.value
    const promptLines = [
      '你是 VDesk 题库的命题器，只输出严格 JSON 数组，不要 Markdown 代码围栏、不要解释。',
      '数组元素字段：',
      'type: single|multiple|variant|judge|fill|answer|subjective|essay|material|group；主观题分为解答题 answer、主观题 subjective（简答 / 论述）、作文题 essay（长文本作文）；group 为大题 / 复合题，子题放在 children 数组；',
      'material（非题目内容）：阅读材料 / 知识卡片 / 公式表等共享内容，可以只有 stem（正文），不需要 options / answer，不参与题号与计分；用户主题偏「总结 / 资料 / 知识梳理」时用 material 输出整理好的内容，不要硬凑成题目；',
      'group（大题 / 复合题）：stem 为材料或总指导语，children 为子题对象数组（字段与普通题目相同：type / stem / options / answer / analysis / score / difficulty / tags，按小问顺序，至少 1 项）；大题本身不单独计分，子题照常作答与计分；一组小题共用材料时把材料写在 group 的 stem 里，不要为每题重复；',
      'subject: 学科；stem: 题干；',
      'wordLimit: 仅作文题可用，number 50~5000（默认 600），表示作文不少于多少字；',
      'options: 选择题必填，为对象数组，每项含 id 与 content（如 A、B、C、D）；',
      'answer: 单选填选项 id（如 A）；多选 / 不定项填逗号分隔的选项 id（如 A,C）；判断题填 T 或 F；填空题多个空用 ||| 分隔；解答题 / 主观题填参考答案（参考要点），作文题填评分参考（可留空）；material 可为空；',
      'analysis: 解析；score: 分值（默认 5）；difficulty: 1~5；tags: 字符串数组。',
      'stem / options.content / analysis 直接输出 BBCode 原文（如 [b]…[/b]、[math]…[/math]），不要用 Markdown 语法；换行即换行。',
      '化学式 / 离子 / 化学方程式一律用 [chem] 标签（mhchem 语法）：[chem]H2O[/chem]、[chem]H+[/chem]、[chem]SO4^2-[/chem]、[chem=block]2H2 + O2 -> 2H2O[/chem]；不要写成纯文本 H^+、H2O，也不要用 [math]。',
      '题目必须贴合学科与主题，答案必须正确且与选项一致。',
    ]
    const messages: ModelMessage[] = [
      { role: 'system', content: promptLines.join('\n') },
      {
        role: 'user',
        content: [
          '请生成 ' + countValue + ' 道题目。',
          '学科：' + subjectValue,
          '主题：' + topicValue,
          '题型：' + typeHint,
          '难度：' + level,
          '返回 JSON 数组，长度必须为 ' + countValue + '。',
        ].join('\n'),
      },
    ]

    let streamed = ''
    let completion = ''
    try {
      report?.({ kind: 'stage', delta: '正在请求模型生成题目…' })
      const result = await callModel(config, messages, [], {
        onText: (delta) => {
          streamed += delta
          report?.({ kind: 'text', delta })
        },
        onReasoning: (delta) => {
          report?.({ kind: 'reasoning', delta })
        },
      })
      completion = result.content || streamed
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      return fail('INTERNAL', 'AI 命题失败：' + detail, '可重试一次；若模型不支持，可用 question_create 手动录题')
    }

    report?.({ kind: 'stage', delta: '正在解析并入库 ' + countValue + ' 道题…' })
    const rawItems = extractGeneratedQuestions(completion)
    if (!rawItems || rawItems.length === 0) {
      return fail('INTERNAL', '模型没有返回可解析的题目 JSON', '请重试；或减少数量、换更明确的主题')
    }

    const created: Question[] = []
    let skipped = 0
    for (const item of rawItems.slice(0, countValue)) {
      const draft = draftFromGeneratedQuestion(item, subjectValue, typeList[0], level)
      if (!draft) {
        skipped += 1
        continue
      }
      // 大题：模型可在 children / subQuestions 中给出子题数组；有子题时强制按 group 落库
      const record = item as Record<string, unknown>
      const rawChildren = Array.isArray(record.children)
        ? record.children
        : Array.isArray(record.subQuestions)
          ? record.subQuestions
          : Array.isArray(record.subquestions)
            ? record.subquestions
            : []
      const normalized = normalizeQuestionDraft(
        rawChildren.length > 0 ? { ...draft, type: 'group' } : draft,
      )
      if (validateQuestionDraft(normalized)) {
        skipped += 1
        continue
      }
      const childResult = rawChildren.length > 0
        ? childDraftsFrom(rawChildren, normalized.subject, 'single', normalized.difficulty)
        : { drafts: [], skipped: 0 }
      skipped += childResult.skipped
      const tree = await createQuestionTree(normalized, childResult.drafts)
      created.push(tree.root)
    }
    if (created.length === 0) {
      return fail('INTERNAL', '生成的题目未通过校验，未入库', '请重试，或改为更具体的学科 / 题型')
    }

    const ids = created.map((question) => question.id)
    // 大题子题也要一起记入 OpLog / 撤销快照，否则撤销大题会留下孤儿子题
    const childIds = created.flatMap((question) => question.children ?? [])
    const allIds = [...ids, ...childIds]
    const opLogId = await recordOp({
      tool: 'question_generate',
      risk: 'write',
      args,
      affectedIds: allIds,
      chatId: ctx.chatId,
      summary: 'AI 现场命题 ' + created.length + ' 道（' + subjectValue + '·' + topicValue + '）',
      before: snapshotFor(deleteAction('questions', allIds)),
    })
    return withOp(opLogId, {
      items: created.map((question) => ({
        id: question.id,
        stem: stemPreview(question.stem, 80),
        type: question.type,
        childCount: question.children?.length ?? 0,
      })),
      ids,
      childIds,
      count: created.length,
      skipped,
    })
  },
}

export const paperTools: ToolDef[] = [
  paperList,
  paperGet,
  paperCreate,
  paperUpdate,
  paperDelete,
  paperAddQuestions,
  paperRemoveQuestions,
  paperReorder,
  paperExport,
  questionList,
  questionGet,
  questionCreate,
  questionUpdate,
  questionDelete,
  questionGenerate,
  questionCopy,
]
