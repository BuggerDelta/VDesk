// 错题本工具（docs/04 §2.4）：wrong_list / wrong_get / wrong_add / wrong_update /
// wrong_remove / wrong_stats / wrong_make_paper
// 与 UI 共用 core/wrongbook 与 core/db/repos；写操作记录 OpLog（含 undoPlan 快照与中文摘要）。
import { db } from '@/core/db/schema'
import { questionsRepo, wrongRepo } from '@/core/db/repos'
import {
  MASTERY_LABELS,
  WRONG_REASONS,
  getWrongCard,
  groupIntoPaper,
  listWrongCards,
  reasonLabel,
  wrongStemPreview,
  type WrongCard,
} from '@/core/wrongbook'
import { paperNode } from '@/core/papers'
import type { Question, WrongItem, WrongReason } from '@/core/types'
import {
  fail,
  internal,
  invalid,
  ok,
  readNumber,
  readObject,
  readString,
  readStringArray,
  recordOp,
  withOp,
  type DbTable,
  type UndoAction,
  type UndoPlan,
} from './shared'
import type { ToolDef } from '../types'

/** 列表类工具单次最多返回条数 */
const MAX_LIST = 50
/** 批量类工具单次最多处理条数（docs/04 §1：≤200） */
const MAX_BATCH = 200
const REASON_VALUES = WRONG_REASONS.map((item) => item.value)
const LIST_HINT = '先调用 wrong_list 获取有效 id'

function iso(ts?: number): string | null {
  return ts ? new Date(ts).toISOString() : null
}

function isValidReason(value: string): value is WrongReason {
  return (REASON_VALUES as string[]).includes(value)
}

/** 撤销计划：新建类 -> 删除新建实体 */
function undoCreate(table: DbTable, ids: string[]): UndoPlan {
  return { actions: [{ kind: 'delete', table, ids }] }
}

/** 撤销计划：修改 / 删除类 -> 用旧行覆盖回去 */
function undoRestore(table: DbTable, rows: unknown[]): UndoPlan {
  return { actions: [{ kind: 'restore', table, rows: rows as Array<Record<string, unknown>> }] }
}

function cardSummary(card: WrongCard) {
  const { item, question, due } = card
  return {
    id: item.id,
    questionId: item.questionId,
    subject: item.subject,
    mastery: item.mastery,
    masteryLabel: MASTERY_LABELS[item.mastery],
    reason: item.reason ?? null,
    reasonLabel: reasonLabel(item.reason),
    tags: item.tags,
    due,
    stem: wrongStemPreview(question, 60),
    createdAt: iso(item.createdAt),
  }
}

function questionDetail(question: Question) {
  return {
    id: question.id,
    type: question.type,
    subject: question.subject,
    stem: question.stem,
    stemImages: question.stemImages,
    options: question.options ?? [],
    blankCount: question.blankCount ?? null,
    answer: question.answer,
    analysis: question.analysis ?? null,
    score: question.score,
    difficulty: question.difficulty,
    tags: question.tags,
    source: question.source ?? null,
  }
}

export const wrongTools: ToolDef[] = [
  {
    name: 'wrong_list',
    description:
      '查询错题本，返回错题摘要（含题目预览、掌握度、错误原因、是否今日待复习）。可按学科 / 掌握度 / 标签 / 错误原因 / 关键词筛选，最多返回 50 条。',
    parameters: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: '学科，如「数学」；不传表示全部' },
        mastery: {
          type: 'number',
          enum: [0, 1, 2],
          description: '掌握度：0 未掌握 / 1 复习中 / 2 已掌握',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '标签筛选，需同时包含全部给定标签',
        },
        reason: {
          type: 'string',
          enum: REASON_VALUES,
          description: '错误原因：concept 概念不清 / calc 计算失误 / reading 审题偏差 / method 方法不会 / careless 粗心 / other 其他',
        },
        keyword: { type: 'string', description: '关键词，匹配题干 / 反思 / 标签 / 错误原因' },
      },
    },
    risk: 'read',
    run: async (args) => {
      const subject = readString(args, 'subject')
      const keyword = readString(args, 'keyword')
      const tags = readStringArray(args, 'tags')
      const masteryRaw = readNumber(args, 'mastery')
      let mastery: 0 | 1 | 2 | undefined
      if (masteryRaw !== undefined) {
        if (masteryRaw !== 0 && masteryRaw !== 1 && masteryRaw !== 2) {
          return invalid('mastery 只能是 0（未掌握）、1（复习中）、2（已掌握）', '不传该参数表示不按掌握度筛选')
        }
        mastery = masteryRaw
      }
      const reasonRaw = readString(args, 'reason')
      let reason: WrongReason | undefined
      if (reasonRaw) {
        if (!isValidReason(reasonRaw)) {
          return invalid('reason 不合法：' + reasonRaw, '可选值：' + REASON_VALUES.join(' / '))
        }
        reason = reasonRaw
      }
      const cards = await listWrongCards({
        subject: subject ?? null,
        mastery: mastery ?? null,
        reason: reason ?? null,
        keyword,
      })
      const filtered = tags?.length
        ? cards.filter((card) => tags.every((tag) => card.item.tags.includes(tag)))
        : cards
      const items = filtered.slice(0, MAX_LIST).map(cardSummary)
      return ok({
        total: filtered.length,
        count: filtered.length,
        shown: items.length,
        items,
        ...(filtered.length > items.length
          ? { truncated: true, hint: '仅返回前 ' + MAX_LIST + ' 条，请缩小筛选范围后重试' }
          : {}),
      })
    },
  },
  {
    name: 'wrong_get',
    description: '读取一道错题的完整信息：错题元信息（掌握度 / 原因 / 反思 / 标签 / 复习安排）与完整题目（题干 / 选项 / 答案 / 解析）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '错题 id，可从 wrong_list 获取' },
      },
      required: ['id'],
    },
    risk: 'read',
    run: async (args) => {
      const id = readString(args, 'id')
      if (!id) return invalid('缺少参数 id', LIST_HINT)
      const card = await getWrongCard(id)
      if (!card) return fail('NOT_FOUND', '错题 ' + id + ' 不存在', LIST_HINT)
      const { item, question, due } = card
      return ok({
        id: item.id,
        questionId: item.questionId,
        subject: item.subject,
        myAnswer: item.myAnswer ?? null,
        reason: item.reason ?? null,
        reasonLabel: reasonLabel(item.reason),
        note: item.note ?? null,
        tags: item.tags,
        mastery: item.mastery,
        masteryLabel: MASTERY_LABELS[item.mastery],
        reviewCount: item.reviewCount,
        lastReviewedAt: iso(item.lastReviewedAt),
        nextReviewAt: iso(item.nextReviewAt),
        due,
        createdAt: iso(item.createdAt),
        updatedAt: iso(item.updatedAt),
        question: questionDetail(question),
      })
    },
  },
  {
    name: 'wrong_add',
    description:
      '把一道已有题目加入错题本。同一题目不可重复加入（重复会返回 CONFLICT）。加入后默认掌握度 0，24 小时后到期复习。',
    parameters: {
      type: 'object',
      properties: {
        questionId: { type: 'string', description: '题目 id，可从 question_list 获取' },
        myAnswer: { type: 'string', description: '当时的错误作答（选择题字母 / 填空用 ||| 分隔 / 主观题文本）' },
        reason: {
          type: 'string',
          enum: REASON_VALUES,
          description: '错误原因：concept 概念不清 / calc 计算失误 / reading 审题偏差 / method 方法不会 / careless 粗心 / other 其他',
        },
        note: { type: 'string', description: '错因反思（自由文本）' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签，如「二次函数」' },
      },
      required: ['questionId'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const questionId = readString(args, 'questionId')
      if (!questionId) return invalid('缺少参数 questionId', '先调用 question_list 获取有效题目 id')
      const question = await questionsRepo.get(questionId)
      if (!question) return fail('NOT_FOUND', '题目 ' + questionId + ' 不存在', '先调用 question_list 获取有效 id')
      if (question.type === 'material') {
        return invalid('「非题目内容」不能加入错题本', '请先调用 question_list 选择一道真实题目')
      }
      const existing = await db.wrongItems.where('questionId').equals(questionId).first()
      if (existing) {
        return fail(
          'CONFLICT',
          '该题目已在错题本中（错题 id：' + existing.id + '）',
          '如需修改请调用 wrong_update；如确认要重新加入，先调用 wrong_remove 移除旧记录',
        )
      }
      const reasonRaw = readString(args, 'reason')
      let reason: WrongReason | undefined
      if (reasonRaw) {
        if (!isValidReason(reasonRaw)) {
          return invalid('reason 不合法：' + reasonRaw, '可选值：' + REASON_VALUES.join(' / '))
        }
        reason = reasonRaw
      }
      const item = await wrongRepo.add({
        questionId,
        subject: question.subject,
        myAnswer: readString(args, 'myAnswer'),
        note: readString(args, 'note'),
        tags: readStringArray(args, 'tags'),
      })
      if (reason) await wrongRepo.update(item.id, { reason })
      const created = (await wrongRepo.get(item.id)) ?? item
      const opLogId = await recordOp({
        tool: 'wrong_add',
        risk: 'write',
        args,
        affectedIds: [created.id],
        before: { undoPlan: undoCreate('wrongItems', [created.id]) },
        summary: '加入错题本：' + wrongStemPreview(question, 20),
        chatId: ctx.chatId,
      })
      return withOp(opLogId, {
        id: created.id,
        questionId: created.questionId,
        subject: created.subject,
        mastery: created.mastery,
        masteryLabel: MASTERY_LABELS[created.mastery],
        reason: created.reason ?? null,
        tags: created.tags,
        nextReviewAt: iso(created.nextReviewAt),
      })
    },
  },
  {
    name: 'wrong_update',
    description:
      '修改错题的掌握度 / 错误原因 / 反思 / 标签 / 下次复习时间。只需在 patch 中传要改的字段，可一次改多个；至少传一个字段。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '错题 id，可从 wrong_list 获取' },
        patch: {
          type: 'object',
          description:
            '要修改的字段：{ mastery?: 0|1|2, reason?: 原因枚举或空串清除, note?: 字符串, tags?: string[], nextReviewAt?: 毫秒时间戳或日期字符串 }',
        },
      },
      required: ['id', 'patch'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const id = readString(args, 'id')
      if (!id) return invalid('缺少参数 id', LIST_HINT)
      const patch = readObject(args, 'patch')
      if (!patch) return invalid('缺少参数 patch（对象）', '例如 { "mastery": 1, "note": "公式记错" }')
      const before = await wrongRepo.get(id)
      if (!before) return fail('NOT_FOUND', '错题 ' + id + ' 不存在', LIST_HINT)
      const next: Partial<WrongItem> = {}
      let touched = 0
      if ('mastery' in patch) {
        const mastery = readNumber(patch, 'mastery')
        if (mastery !== 0 && mastery !== 1 && mastery !== 2) {
          return invalid('mastery 只能是 0（未掌握）、1（复习中）、2（已掌握）', '传数字 0 / 1 / 2')
        }
        next.mastery = mastery
        touched += 1
      }
      if ('reason' in patch) {
        const raw = patch.reason
        if (raw === null || raw === '') {
          next.reason = undefined
        } else if (typeof raw === 'string' && isValidReason(raw)) {
          next.reason = raw
        } else {
          return invalid('reason 不合法', '可选值：' + REASON_VALUES.join(' / ') + '；传空串表示清除')
        }
        touched += 1
      }
      if ('note' in patch) {
        if (typeof patch.note !== 'string') return invalid('note 必须是字符串', '传空串表示清空反思')
        next.note = patch.note.trim() || undefined
        touched += 1
      }
      if ('tags' in patch) {
        if (!Array.isArray(patch.tags)) return invalid('tags 必须是字符串数组', '传 [] 表示清空标签')
        const tags = patch.tags
          .filter((tag): tag is string => typeof tag === 'string')
          .map((tag) => tag.trim())
          .filter(Boolean)
        next.tags = Array.from(new Set(tags)).slice(0, 20)
        touched += 1
      }
      if ('nextReviewAt' in patch) {
        const raw = patch.nextReviewAt
        let ts: number | undefined
        if (typeof raw === 'number' && Number.isFinite(raw)) ts = raw
        else if (typeof raw === 'string' && raw.trim()) {
          const parsed = Date.parse(raw)
          if (Number.isFinite(parsed)) ts = parsed
        }
        if (ts === undefined || ts <= 0) {
          return invalid('nextReviewAt 需要毫秒时间戳或可解析的日期字符串', '例如 1767225600000 或 "2026-01-01"')
        }
        next.nextReviewAt = ts
        touched += 1
      }
      if (touched === 0) {
        return invalid(
          'patch 中没有可更新的字段',
          '可更新字段：mastery / reason / note / tags / nextReviewAt',
        )
      }
      await wrongRepo.update(id, next)
      const opLogId = await recordOp({
        tool: 'wrong_update',
        risk: 'write',
        args,
        affectedIds: [id],
        before: { undoPlan: undoRestore('wrongItems', [before]) },
        summary: '修改错题（' + before.subject + '）：' + Object.keys(next).join(' / '),
        chatId: ctx.chatId,
      })
      const updated = (await wrongRepo.get(id)) ?? before
      return withOp(opLogId, {
        id: updated.id,
        mastery: updated.mastery,
        masteryLabel: MASTERY_LABELS[updated.mastery],
        reason: updated.reason ?? null,
        note: updated.note ?? null,
        tags: updated.tags,
        nextReviewAt: iso(updated.nextReviewAt),
        updatedAt: iso(updated.updatedAt),
      })
    },
  },
  {
    name: 'wrong_remove',
    description:
      '把错题移出错题本（不会删除题库中的题目）。单次最多 200 条；ids 中任一记录不存在时整批不执行并返回 NOT_FOUND。',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: '错题 id 数组，可从 wrong_list 获取' },
      },
      required: ['ids'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const idsRaw = readStringArray(args, 'ids')
      if (!idsRaw) return invalid('缺少参数 ids', '传入错题 id 数组，可先调用 wrong_list 获取')
      const ids = Array.from(new Set(idsRaw))
      if (ids.length > MAX_BATCH) {
        return fail('LIMIT', '单次最多移除 ' + MAX_BATCH + ' 条，本次 ' + ids.length + ' 条', '请分批调用，每批不超过 ' + MAX_BATCH + ' 条')
      }
      const rows = (await db.wrongItems.bulkGet(ids)).filter((row): row is WrongItem => !!row)
      const missing = ids.filter((id) => !rows.some((row) => row.id === id))
      if (missing.length > 0) {
        return fail('NOT_FOUND', '以下错题不存在：' + missing.join(', '), LIST_HINT + '；已失效的 id 请从 ids 中移除')
      }
      await wrongRepo.remove(ids)
      const opLogId = await recordOp({
        tool: 'wrong_remove',
        risk: 'write',
        args,
        affectedIds: ids,
        before: { undoPlan: undoRestore('wrongItems', rows) },
        summary: '移出错题本 ' + ids.length + ' 条错题',
        chatId: ctx.chatId,
      })
      return withOp(opLogId, { removed: ids.length, ids })
    },
  },
  {
    name: 'wrong_stats',
    description: '统计错题：总数、各掌握度数量、今日待复习数、各学科分布。可按学科筛选。',
    parameters: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: '学科，如「数学」；不传表示全部学科' },
      },
    },
    risk: 'read',
    run: async (args) => {
      const subject = readString(args, 'subject')
      const rows = await wrongRepo.list(subject ? { subject } : undefined)
      const now = Date.now()
      const byMastery = ([0, 1, 2] as const).map((mastery) => ({
        mastery,
        label: MASTERY_LABELS[mastery],
        count: rows.filter((row) => row.mastery === mastery).length,
      }))
      const dueToday = rows.filter((row) => row.mastery < 2 && (row.nextReviewAt ?? 0) <= now).length
      const bySubjectMap = new Map<string, { subject: string; total: number; unmastered: number; due: number }>()
      for (const row of rows) {
        const entry = bySubjectMap.get(row.subject) ?? { subject: row.subject, total: 0, unmastered: 0, due: 0 }
        entry.total += 1
        if (row.mastery === 0) entry.unmastered += 1
        if (row.mastery < 2 && (row.nextReviewAt ?? 0) <= now) entry.due += 1
        bySubjectMap.set(row.subject, entry)
      }
      const bySubject = [...bySubjectMap.values()].sort((a, b) => b.total - a.total).slice(0, 20)
      return ok({
        subject: subject ?? '全部',
        total: rows.length,
        count: rows.length,
        unmastered: byMastery[0].count,
        reviewing: byMastery[1].count,
        mastered: byMastery[2].count,
        dueToday,
        reviewToday: dueToday,
        byMastery,
        bySubject,
      })
    },
  },
  {
    name: 'wrong_make_paper',
    description:
      '用选中的错题生成一份复习卷（自动去重、创建试卷袋节点并设置每题分值），返回新试卷的 paperId / title。单次最多 200 道错题。',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: '错题 id 数组，可从 wrong_list 获取' },
        title: { type: 'string', description: '复习卷标题，如「二次函数错题复习」' },
        subject: { type: 'string', description: '学科；缺省取第一条错题的学科' },
      },
      required: ['ids', 'title'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const idsRaw = readStringArray(args, 'ids')
      if (!idsRaw) return invalid('缺少参数 ids', '传入错题 id 数组，可先调用 wrong_list 获取')
      const ids = Array.from(new Set(idsRaw))
      if (ids.length > MAX_BATCH) {
        return fail('LIMIT', '单次最多用 ' + MAX_BATCH + ' 道错题组卷，本次 ' + ids.length + ' 道', '请分批调用 wrong_make_paper')
      }
      const title = readString(args, 'title')
      if (!title) return invalid('缺少参数 title', '给复习卷起一个标题，例如「二次函数错题复习」')
      const subject = readString(args, 'subject')
      const items = (await db.wrongItems.bulkGet(ids)).filter((item): item is WrongItem => !!item)
      const missing = ids.filter((id) => !items.some((item) => item.id === id))
      if (missing.length > 0) {
        return fail('NOT_FOUND', '以下错题不存在：' + missing.join(', '), LIST_HINT + '；已失效的 id 请从 ids 中移除')
      }
      const questionIds = Array.from(new Set(items.map((item) => item.questionId)))
      const questions = await db.questions.bulkGet(questionIds)
      if (!questions.some((question) => !!question)) {
        return fail(
          'NOT_FOUND',
          '选中错题对应的题目都已不存在',
          '请先调用 wrong_get 检查错题，再用 wrong_remove 清理失效记录',
        )
      }
      try {
        const result = await groupIntoPaper({ wrongItemIds: ids, title, subject, kind: 'exam' })
        const actions: UndoAction[] = [{ kind: 'delete', table: 'papers', ids: [result.paper.id] }]
        const node = await paperNode(result.paper.id)
        if (node) actions.push({ kind: 'delete', table: 'nodes', ids: [node.id] })
        const opLogId = await recordOp({
          tool: 'wrong_make_paper',
          risk: 'write',
          args,
          affectedIds: node ? [result.paper.id, node.id] : [result.paper.id],
          before: { undoPlan: { actions } },
          summary: '用 ' + ids.length + ' 道错题生成复习卷《' + result.paper.title + '》',
          chatId: ctx.chatId,
        })
        return withOp(opLogId, {
          paperId: result.paper.id,
          title: result.paper.title,
          subject: result.paper.subject,
          questionCount: result.questionCount,
          wrongItemIds: ids,
        })
      } catch (error) {
        return internal(error)
      }
    },
  },
]
