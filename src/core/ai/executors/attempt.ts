// 作答与阅卷工具（docs/04 §2.3）：attempt_list / attempt_start / attempt_answer /
// attempt_submit / attempt_result / attempt_grade（人工 / AI 阅卷）。
// 统一复用 core/attempts 领域服务与 core/papers 的题号 / 分值配置；写操作记录 OpLog
// （before 中带 undoPlan 撤销快照）并返回 opLogId，供 UI 撤销。
import { db } from '@/core/db/schema'
import { paperService } from '@/core/papers'
import type { PaperItem } from '@/core/papers'
import { attemptService } from '@/core/attempts'
import type { Attempt, AttemptAnswer } from '@/core/types'
import { isUnscoredType } from '@/core/utils/questions'
import { gradeSubjectiveWithAI, isGradingError } from '../grading'
import type { ToolDef, ToolResult } from '../types'
import {
  fail,
  internal,
  invalid,
  ok,
  readObject,
  readString,
  readStringArray,
  recordOp,
  withOp,
} from './shared'
import type { UndoPlan } from './shared'

/** 列表类工具单次最多返回条数 */
const LIST_LIMIT = 20
const GRADE_MODES = ['ai', 'manual'] as const
type GradeMode = (typeof GRADE_MODES)[number]

/** 参数解析结果：成功带 value，失败直接返回结构化错误 */
type Parsed<T> = { value: T } | { error: ToolResult }

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** 修改类撤销：用旧 attempts 行覆盖回去 */
function undoRestore(attempt: Attempt): UndoPlan {
  return {
    actions: [
      {
        kind: 'restore',
        table: 'attempts',
        rows: [attempt as unknown as Record<string, unknown>],
      },
    ],
  }
}

/** 新建类撤销：删除新建的 attempts 行 */
function undoDelete(attemptId: string): UndoPlan {
  return { actions: [{ kind: 'delete', table: 'attempts', ids: [attemptId] }] }
}

function parseText(
  args: Record<string, unknown>,
  key: string,
  label: string,
  hint: string,
): Parsed<string> {
  const value = readString(args, key)
  if (!value) return { error: invalid('缺少必填参数 ' + key + '（' + label + '）', hint) }
  return { value }
}

/** 学生作答内容允许空字符串（表示清空作答） */
function parseRawAnswer(args: Record<string, unknown>): Parsed<string> {
  const value = args.raw
  if (typeof value !== 'string') {
    return { error: invalid('缺少必填参数 raw（学生作答内容）', '未作答时传空字符串 ""') }
  }
  return { value }
}

/** 分数容错读取：接受 number 或数字字符串 */
function toScore(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}


async function loadPaperItems(paperId: string): Promise<Parsed<PaperItem[]>> {
  try {
    const paper = await paperService.getPaper(paperId)
    if (!paper) {
      return { error: fail('NOT_FOUND', '试卷不存在或已被删除：' + paperId, '先用 paper_list 获取有效 paperId') }
    }
    return { value: await paperService.getPaperItems(paperId) }
  } catch (error) {
    if (error instanceof Error && error.message.includes('不存在')) {
      return { error: fail('NOT_FOUND', error.message, '先用 paper_list 获取有效 paperId') }
    }
    return { error: internal(error) }
  }
}

/** 重算总分 / 满分（仅统计非 material 题目，使用已写入 answers 的分数） */
function computeTotals(
  items: PaperItem[],
  answers: Record<string, AttemptAnswer>,
): { totalScore: number; maxScore: number } {
  let totalScore = 0
  let maxScore = 0
  for (const item of items) {
    if (isUnscoredType(item.question.type)) continue
    maxScore += item.score
    totalScore += Math.max(0, answers[item.question.id]?.score ?? 0)
  }
  return { totalScore: round1(totalScore), maxScore: round1(maxScore) }
}

export const attemptTools: ToolDef[] = [
  {
    name: 'attempt_list',
    description:
      '列出历史作答记录（最近 20 条），含作答状态、开始 / 交卷时间与得分。可按试卷过滤；返回 items 与 count，用于批改作业前找到待阅卷的作答。',
    parameters: {
      type: 'object',
      properties: {
        paperId: { type: 'string', description: '试卷 id；省略时列出所有试卷最近的作答记录' },
      },
    },
    risk: 'read',
    async run(args) {
      try {
        const paperId = readString(args, 'paperId')
        let rows: Attempt[]
        if (paperId) {
          const paper = await paperService.getPaper(paperId)
          if (!paper) {
            return fail('NOT_FOUND', '试卷不存在或已被删除：' + paperId, '先用 paper_list 获取有效 paperId')
          }
          rows = await attemptService.listAttempts(paperId)
        } else {
          rows = await db.attempts.toArray()
          rows.sort((a, b) => (b.submittedAt ?? b.startedAt) - (a.submittedAt ?? a.startedAt))
        }
        const items = rows.slice(0, LIST_LIMIT).map((attempt) => ({
          id: attempt.id,
          paperId: attempt.paperId ?? null,
          status: attempt.status,
          submittedAt: attempt.submittedAt ?? null,
          startedAt: attempt.startedAt,
          totalScore: attempt.totalScore ?? null,
          maxScore: attempt.maxScore ?? null,
        }))
        return ok({ items, count: items.length })
      } catch (error) {
        return internal(error)
      }
    },
  },
  {
    name: 'attempt_start',
    description:
      '开始一次作答（试卷须已有题目）。若该试卷已有未交卷的作答则直接续答同一条记录；返回 attemptId、questionIds 与状态，后续用 attempt_answer 记录作答。写操作可撤销。',
    parameters: {
      type: 'object',
      properties: {
        paperId: { type: 'string', description: '要作答的试卷 id' },
      },
      required: ['paperId'],
    },
    risk: 'write',
    async run(args, ctx) {
      const paperId = parseText(args, 'paperId', '试卷 id', '先用 paper_list 获取有效 paperId')
      if ('error' in paperId) return paperId.error
      try {
        const paper = await paperService.getPaper(paperId.value)
        if (!paper) {
          return fail('NOT_FOUND', '试卷不存在或已被删除：' + paperId.value, '先用 paper_list 获取有效 paperId')
        }
        // 记录续答前的旧行（用于撤销）；没有未交卷记录时视为新建
        const rows = await db.attempts.where('paperId').equals(paperId.value).toArray()
        const previous = rows
          .filter((attempt) => attempt.status === 'in_progress')
          .sort((a, b) => b.startedAt - a.startedAt)[0]

        let attempt: Attempt
        try {
          attempt = await attemptService.startAttempt(paperId.value)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (message.includes('不存在')) {
            return fail('NOT_FOUND', message, '先用 paper_list 获取有效 paperId')
          }
          if (message.includes('没有题目')) {
            return fail('CONFLICT', message, '先用 paper_add_questions / question_create 给试卷加题')
          }
          return internal(error)
        }

        const opLogId = await recordOp({
          tool: 'attempt_start',
          risk: 'write',
          args,
          affectedIds: [attempt.id],
          before: { undoPlan: previous ? undoRestore(previous) : undoDelete(attempt.id) },
          after: { attemptId: attempt.id, status: attempt.status },
          chatId: ctx.chatId,
          summary: (previous ? '继续作答：' : '开始作答：') + (paper.title || paperId.value),
        })
        return withOp(opLogId, {
          attemptId: attempt.id,
          paperId: attempt.paperId ?? paperId.value,
          questionIds: attempt.questionIds,
          status: attempt.status,
        })
      } catch (error) {
        return internal(error)
      }
    },
  },
  {
    name: 'attempt_answer',
    description:
      '记录单题作答（草稿，可反复覆盖）。已交卷的作答不能再修改；raw 为文字作答（未作答传空字符串），images 为图片作答的 blob id 数组。写操作可撤销。',
    parameters: {
      type: 'object',
      properties: {
        attemptId: { type: 'string', description: '作答记录 id' },
        questionId: { type: 'string', description: '题目 id（须在本次作答的题目中）' },
        raw: { type: 'string', description: '学生作答文本；清空作答传空字符串' },
        images: {
          type: 'array',
          items: { type: 'string' },
          description: '图片作答的 blob id 列表（可选）',
        },
      },
      required: ['attemptId', 'questionId', 'raw'],
    },
    risk: 'write',
    async run(args, ctx) {
      const attemptId = parseText(args, 'attemptId', '作答 id', '先用 attempt_list 获取有效 attemptId')
      if ('error' in attemptId) return attemptId.error
      const questionId = parseText(args, 'questionId', '题目 id', '先用 attempt_result 查看本次作答的题目 id')
      if ('error' in questionId) return questionId.error
      const raw = parseRawAnswer(args)
      if ('error' in raw) return raw.error
      const images = readStringArray(args, 'images')

      try {
        const attempt = await db.attempts.get(attemptId.value)
        if (!attempt) {
          return fail('NOT_FOUND', '作答记录不存在：' + attemptId.value, '先用 attempt_list 获取有效 attemptId')
        }
        if (attempt.status !== 'in_progress') {
          return fail('CONFLICT', '该作答已交卷，不能继续修改', '如需修改分数请用 attempt_grade（manual）')
        }
        if (!attempt.questionIds.includes(questionId.value)) {
          return fail(
            'NOT_FOUND',
            '题目不在本次作答中：' + questionId.value,
            '先用 attempt_result 查看本次作答的题目 id',
          )
        }

        try {
          await attemptService.saveAnswer(attemptId.value, questionId.value, raw.value, images)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (message.includes('已交卷') || message.includes('不能继续修改')) {
            return fail('CONFLICT', message, '先查看结果页确认状态；如需改分请用 attempt_grade（manual）')
          }
          return internal(error)
        }

        const opLogId = await recordOp({
          tool: 'attempt_answer',
          risk: 'write',
          args,
          affectedIds: [attemptId.value, questionId.value],
          before: { undoPlan: undoRestore(attempt) },
          after: { questionId: questionId.value, images: images?.length ?? 0 },
          chatId: ctx.chatId,
          summary: '保存作答：题目 ' + questionId.value.slice(0, 8),
        })
        return withOp(opLogId, { saved: true, attemptId: attemptId.value, questionId: questionId.value })
      } catch (error) {
        return internal(error)
      }
    },
  },
  {
    name: 'attempt_submit',
    description:
      '交卷：客观题按试卷分值自动判分并写入总分 / 客观题统计，主观题留待 attempt_grade 阅卷。已交卷时幂等返回当前结果。写操作可撤销。',
    parameters: {
      type: 'object',
      properties: {
        attemptId: { type: 'string', description: '作答记录 id' },
      },
      required: ['attemptId'],
    },
    risk: 'write',
    async run(args, ctx) {
      const attemptId = parseText(args, 'attemptId', '作答 id', '先用 attempt_list 获取有效 attemptId')
      if ('error' in attemptId) return attemptId.error
      try {
        const attempt = await db.attempts.get(attemptId.value)
        if (!attempt) {
          return fail('NOT_FOUND', '作答记录不存在：' + attemptId.value, '先用 attempt_list 获取有效 attemptId')
        }
        if (attempt.status !== 'in_progress') {
          return ok({
            attemptId: attempt.id,
            status: attempt.status,
            totalScore: attempt.totalScore ?? 0,
            maxScore: attempt.maxScore ?? 0,
            objectiveScore: attempt.objectiveScore ?? 0,
            objectiveCorrect: attempt.objectiveCorrect ?? 0,
            objectiveTotal: attempt.objectiveTotal ?? 0,
          })
        }

        let submitted: Attempt
        try {
          submitted = await attemptService.submitAttempt(attemptId.value)
        } catch (error) {
          return internal(error)
        }
        const opLogId = await recordOp({
          tool: 'attempt_submit',
          risk: 'write',
          args,
          affectedIds: [submitted.id],
          before: { undoPlan: undoRestore(attempt) },
          after: {
            status: submitted.status,
            totalScore: submitted.totalScore,
            maxScore: submitted.maxScore,
          },
          chatId: ctx.chatId,
          summary: '交卷并自动判分：' + (submitted.totalScore ?? 0) + ' / ' + (submitted.maxScore ?? 0) + ' 分',
        })
        return withOp(opLogId, {
          attemptId: submitted.id,
          status: submitted.status,
          totalScore: submitted.totalScore ?? 0,
          maxScore: submitted.maxScore ?? 0,
          objectiveScore: submitted.objectiveScore ?? 0,
          objectiveCorrect: submitted.objectiveCorrect ?? 0,
          objectiveTotal: submitted.objectiveTotal ?? 0,
        })
      } catch (error) {
        return internal(error)
      }
    },
  },
  {
    name: 'attempt_result',
    description:
      '读取一次作答的完整结果：作答概要、试卷标题、逐题得分（题号 / 得分 / 满分 / 是否正确 / 作答 / 参考答案 / AI 评语）与总分、满分。',
    parameters: {
      type: 'object',
      properties: {
        attemptId: { type: 'string', description: '作答记录 id' },
      },
      required: ['attemptId'],
    },
    risk: 'read',
    async run(args) {
      const attemptId = parseText(args, 'attemptId', '作答 id', '先用 attempt_list 获取有效 attemptId')
      if ('error' in attemptId) return attemptId.error
      try {
        const result = await attemptService.getAttemptResult(attemptId.value)
        if (!result) {
          return fail('NOT_FOUND', '作答记录不存在：' + attemptId.value, '先用 attempt_list 获取有效 attemptId')
        }
        const items = result.items
          .filter((item) => !isUnscoredType(item.question.type))
          .map((item) => {
            const answer = item.answer
            return {
              index: item.index,
              questionId: item.question.id,
              score: answer?.score ?? 0,
              maxScore: item.score,
              correct: answer?.correct ?? false,
              partial: answer?.partial ?? false,
              raw: answer?.raw ?? '',
              answer: item.question.answer,
              aiFeedback: answer?.aiFeedback ?? null,
            }
          })
        const totalScore =
          result.attempt.totalScore ??
          round1(items.reduce((sum, item) => sum + item.score, 0))
        const maxScore =
          result.attempt.maxScore ??
          round1(items.reduce((sum, item) => sum + item.maxScore, 0))
        return ok({
          attempt: result.attempt,
          paper: { id: result.paper.id, title: result.paper.title },
          items,
          totalScore,
          maxScore,
        })
      } catch (error) {
        if (error instanceof Error && error.message.includes('不存在')) {
          return fail('NOT_FOUND', error.message, '先用 attempt_list 获取有效 attemptId')
        }
        return internal(error)
      }
    },
  },
  {
    name: 'attempt_grade',
    description:
      '主观题阅卷（作答须已交卷）。mode=ai：对未判分的主观题逐题调用模型，按题干 / 参考答案 / 评分标准给分并写回评语；mode=manual：按 scores 人工给分（形如 { questionId: { score, feedback } } 或 { questionId: 分数 }）。批改后重算总分并把状态置为 graded。写操作可撤销。',
    parameters: {
      type: 'object',
      properties: {
        attemptId: { type: 'string', description: '作答记录 id' },
        questionId: { type: 'string', description: '只批改指定题目 id（可选；省略表示全部未判分主观题）' },
        mode: {
          type: 'string',
          enum: ['ai', 'manual'],
          description: '阅卷方式：ai = 模型自动阅卷（默认）；manual = 按 scores 人工给分',
        },
        scores: {
          type: 'object',
          description:
            'manual 模式必填：{ 题目id: { score, feedback? } } 或 { 题目id: 分数 }；分数范围 0 ~ 该题满分',
        },
      },
      required: ['attemptId'],
    },
    risk: 'write',
    async run(args, ctx) {
      const attemptId = parseText(args, 'attemptId', '作答 id', '先用 attempt_list 获取有效 attemptId')
      if ('error' in attemptId) return attemptId.error
      const modeRaw = readString(args, 'mode') ?? 'ai'
      if (!(GRADE_MODES as readonly string[]).includes(modeRaw)) {
        return invalid('mode 只能是 ai（模型阅卷）或 manual（人工给分）', '省略 mode 时默认 ai')
      }
      const mode = modeRaw as GradeMode

      try {
        const attempt = await db.attempts.get(attemptId.value)
        if (!attempt) {
          return fail('NOT_FOUND', '作答记录不存在：' + attemptId.value, '先用 attempt_list 获取有效 attemptId')
        }
        if (attempt.status === 'in_progress') {
          return fail('CONFLICT', '作答尚未交卷，无法阅卷', '先调用 attempt_submit 交卷后再阅卷')
        }
        if (!attempt.paperId) {
          return fail('NOT_FOUND', '作答缺少关联试卷，无法阅卷', '先用 attempt_list 确认记录后重新建立作答')
        }

        const loaded = await loadPaperItems(attempt.paperId)
        if ('error' in loaded) return loaded.error
        const paperItems = loaded.value
        const itemMap = new Map<string, PaperItem>()
        for (const item of paperItems) {
          if (!isUnscoredType(item.question.type)) itemMap.set(item.question.id, item)
        }
        const questionId = readString(args, 'questionId')
        let targetItem: PaperItem | undefined
        if (questionId) {
          targetItem = itemMap.get(questionId)
          if (!targetItem) {
            return fail(
              'NOT_FOUND',
              '题目不在本次作答的试卷中：' + questionId,
              '先用 attempt_result 查看本次作答的题目 id',
            )
          }
        }

        if (mode === 'manual') {
          const scores = readObject(args, 'scores')
          if (!scores || Object.keys(scores).length === 0) {
            return invalid(
              'manual 阅卷需要 scores',
              '形如 { 题目id: { score, feedback } } 或 { 题目id: 分数 }',
            )
          }
          const graded: Array<{ questionId: string; score: number; maxScore: number; feedback: string }> = []
          for (const [questionIdKey, value] of Object.entries(scores)) {
            const item = itemMap.get(questionIdKey)
            if (!item) {
              return fail(
                'NOT_FOUND',
                '题目不在本次作答的试卷中：' + questionIdKey,
                '先用 attempt_result 查看本次作答的题目 id',
              )
            }
            let score: number | undefined
            let feedback: string | undefined
            if (typeof value === 'number' || typeof value === 'string') {
              score = toScore(value)
            } else if (value && typeof value === 'object' && !Array.isArray(value)) {
              const row = value as Record<string, unknown>
              score = toScore(row.score)
              if (typeof row.feedback === 'string') feedback = row.feedback.trim()
            }
            if (score === undefined) {
              return invalid(
                '题目 ' + questionIdKey + ' 的分数无效',
                'scores 形如 { 题目id: { score, feedback } } 或 { 题目id: 分数 }',
              )
            }
            if (score < 0 || score > item.score) {
              return invalid(
                '题目 ' + questionIdKey + ' 的分数必须在 0 ~ ' + item.score + ' 之间',
                '满分按试卷中该题的分值计算',
              )
            }
            graded.push({ questionId: questionIdKey, score: round1(score), maxScore: item.score, feedback: feedback ?? '' })
          }

          const nextAnswers: Record<string, AttemptAnswer> = { ...attempt.answers }
          for (const row of graded) {
            const previous = nextAnswers[row.questionId] ?? { questionId: row.questionId, raw: '' }
            nextAnswers[row.questionId] = {
              ...previous,
              questionId: row.questionId,
              score: row.score,
              gradedBy: 'manual',
              aiFeedback: row.feedback || previous.aiFeedback,
            }
          }
          const totals = computeTotals(paperItems, nextAnswers)
          const updated: Attempt = {
            ...attempt,
            answers: nextAnswers,
            totalScore: totals.totalScore,
            maxScore: totals.maxScore,
            status: 'graded',
          }
          await db.attempts.put(updated)
          const opLogId = await recordOp({
            tool: 'attempt_grade',
            risk: 'write',
            args,
            affectedIds: [attempt.id, ...graded.map((row) => row.questionId)],
            before: { undoPlan: undoRestore(attempt) },
            after: { totalScore: totals.totalScore, maxScore: totals.maxScore, status: 'graded', mode },
            chatId: ctx.chatId,
            summary: '人工阅卷：' + graded.length + ' 道题',
          })
          return withOp(opLogId, {
            items: graded.map((row) => ({
              questionId: row.questionId,
              score: row.score,
              maxScore: row.maxScore,
              feedback: row.feedback,
            })),
            totalScore: totals.totalScore,
            maxScore: totals.maxScore,
          })
        }

        // ---- AI 阅卷：委托 core/ai/grading 服务（结果页「AI 判题」按钮共用同一实现） ----
        try {
          const result = await gradeSubjectiveWithAI(attemptId.value, {
            questionId,
            chatId: ctx.chatId,
          })
          return withOp(result.opLogId, {
            items: result.items.map((row) => ({
              questionId: row.questionId,
              score: row.score,
              maxScore: row.maxScore,
              feedback: row.feedback,
            })),
            totalScore: result.totalScore,
            maxScore: result.maxScore,
          })
        } catch (error) {
          if (isGradingError(error)) {
            if (error.code === 'NO_API_KEY') {
              return fail('PERMISSION', 'AI 阅卷需要配置模型 API Key', '到设置页填写 Key 后再试')
            }
            if (error.code === 'INVALID_ARGS') return invalid(error.message, error.hint)
            if (error.code === 'CONFLICT') return fail('CONFLICT', error.message, error.hint)
            if (error.code === 'NOT_FOUND') return fail('NOT_FOUND', error.message, error.hint)
            return fail('AI_ERROR', error.message, error.hint)
          }
          return internal(error)
        }
      } catch (error) {
        return internal(error)
      }
    },
  },
]
