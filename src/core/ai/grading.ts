// D20-C 可复用 AI 阅卷服务（结果页「AI 判题」按钮与 AI 工具 attempt_grade(mode=ai) 共用）。
//
// 设计：
// - 数据读取 / 候选筛选 / prompt 构建 / JSON 解析 / 分数回写都集中在本模块，UI 与工具层只负责
//   把 `GradingError.code` 映射成用户提示或工具错误码（PERMISSION / AI_ERROR / NOT_FOUND ...）；
// - 逐题调用 callModel（非流式即可），拼 prompt 时带上题型、满分、题干、参考答案、评分标准、学生作答；
//   作文题额外带上字数要求 / 实际字数，并要求对「明显不足字数」扣分；
// - 回复要求只输出 JSON {"score": number, "feedback": string}，解析失败自动重试一次；
// - 写回 attempt.answers（score / aiFeedback / gradedBy='ai'）并重算总分、满分与客观题统计，
//   状态置为 graded；OpLog 记录失败不影响主流程。
import { db } from '@/core/db/schema'
import { settingsRepo } from '@/core/db/repos'
import { paperService } from '@/core/papers'
import type { PaperItem } from '@/core/papers'
import type { Attempt, AttemptAnswer, Question } from '@/core/types'
import {
  DEFAULT_ESSAY_WORDS,
  isUnscoredType,
  isObjectiveType,
  isSubjectiveType,
  questionTypeLabel,
} from '@/core/utils/questions'
import { AiError, callModel, configFromTaskSettings } from './client'
import type { ModelMessage } from './types'
import { recordOp } from './executors/shared'
import type { UndoPlan } from './executors/shared'

/** 阅卷服务错误码：可判别，供 UI 提示与 AI 工具错误映射 */
export type GradingErrorCode = 'NOT_FOUND' | 'CONFLICT' | 'NO_API_KEY' | 'AI_ERROR' | 'INVALID_ARGS'

export class GradingError extends Error {
  readonly code: GradingErrorCode
  /** 给用户 / 工具层的补充建议 */
  readonly hint?: string

  constructor(message: string, code: GradingErrorCode, hint?: string) {
    super(message)
    this.name = 'GradingError'
    this.code = code
    this.hint = hint
  }
}

export function isGradingError(error: unknown): error is GradingError {
  return error instanceof GradingError
}

/** 单题判分进度（done 为已完成题数，1 起） */
export interface GradeProgress {
  done: number
  total: number
  questionId: string
}

export interface GradeSubjectiveOptions {
  /** 只判指定题目（可选；省略表示全部未判分主观题） */
  questionId?: string
  /** 逐题完成回调，用于结果页显示「判分中 i/N」 */
  onProgress?: (progress: GradeProgress) => void
  /** OpLog 关联的会话 id（AI 工具传入 ctx.chatId；结果页调用可省略） */
  chatId?: string
}

export interface GradedItem {
  questionId: string
  index: number | null
  score: number
  maxScore: number
  feedback: string
}

export interface GradeSubjectiveResult {
  /** 本次判分题数 */
  graded: number
  totalScore: number
  maxScore: number
  items: GradedItem[]
  /** 写操作 OpLog id（记录失败时为空，不影响判分结果） */
  opLogId?: string
}

/** 首次 + 解析失败重试一次 */
const GRADE_ATTEMPTS = 2

type AiConfig = ReturnType<typeof configFromTaskSettings>

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/** 分数容错读取：接受 number 或数字字符串 */
function toScore(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

function clampScore(score: number, maxScore: number): number {
  const bounded = Math.min(Math.max(score, 0), Math.max(0, maxScore))
  return Math.round(bounded * 100) / 100
}

/** 作文实际字数：去掉空白字符后的字符数（中文按字计） */
export function countEssayChars(text: string): number {
  return (text || '').replace(/\s+/g, '').length
}

/** 作文题字数要求（未设置时回退到默认值） */
export function essayWordRequirement(question: Question): number {
  const limit = question.wordLimit
  return typeof limit === 'number' && limit > 0 ? limit : DEFAULT_ESSAY_WORDS
}

/** 从模型回复中截取第一个完整 JSON 对象（容忍 Markdown 代码围栏与前后解释文字） */
function extractJsonObject(text: string): string | null {
  const cleaned = text.replace(/```[a-zA-Z]*/g, '').replace(/```/g, '')
  const start = cleaned.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < cleaned.length; i += 1) {
    const char = cleaned[i]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return cleaned.slice(start, i + 1)
    }
  }
  return null
}

/** 解析阅卷回复为 { score, feedback }；无法解析返回 null */
function parseGradeReply(text: string): { score: number; feedback: string } | null {
  const json = extractJsonObject(text)
  if (!json) return null
  try {
    const parsed = JSON.parse(json) as { score?: unknown; feedback?: unknown }
    const score = toScore(parsed.score)
    if (score === undefined) return null
    const feedback = typeof parsed.feedback === 'string' ? parsed.feedback.trim() : ''
    return { score, feedback }
  } catch {
    return null
  }
}

/** 构建单题阅卷 prompt；作文题额外带上字数要求 / 实际字数与字数扣分规则 */
export function buildGradeMessages(item: PaperItem, answer?: AttemptAnswer): ModelMessage[] {
  const question = item.question
  const parts = [
    '请批改下面这道主观题，只输出一个 JSON 对象，格式：{"score": 数字, "feedback": "评语"}。',
    '',
    '【题号】第 ' + (item.index ?? '?') + ' 题（满分 ' + item.score + ' 分）',
    '【题型】' + questionTypeLabel(question.type),
    '【题干】' + (question.stem?.trim() || '（无）'),
    '【参考答案】' + (question.answer?.trim() || '（无）'),
    '【评分标准】' + (question.rubric?.trim() || '（未提供，按参考答案的要点给分）'),
    '【学生作答】' + (answer?.raw?.trim() || '（未作答）'),
  ]
  if (question.type === 'essay') {
    const required = essayWordRequirement(question)
    const actual = countEssayChars(answer?.raw ?? '')
    parts.push('【字数要求】不少于 ' + required + ' 字；学生实际作答 ' + actual + ' 字')
    parts.push(
      '【字数评分规则】作文字数明显不足要求（例如不足要求的 60%）时必须明显扣分，并在评语中指出字数问题；达到或超出字数要求不因字数扣分。',
    )
  }
  if (answer?.images && answer.images.length > 0) {
    parts.push('【说明】学生另附 ' + answer.images.length + ' 张图片作答，无法查看图片内容，请仅按文字作答评分。')
  }
  parts.push('', '分数范围为 0 ~ ' + item.score + ' 分；评语用简体中文，指出得分点与失分点。')
  return [
    {
      role: 'system',
      content:
        '你是严谨、公正的阅卷老师。严格按参考答案与评分标准给分，不臆造题目内容；只输出 JSON，不要 Markdown 代码围栏或额外解释。',
    },
    { role: 'user', content: parts.join('\n') },
  ]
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

/** 重算客观题统计（判分不改客观题分数，这里按已写入的 answers 聚合，保持与交卷时口径一致） */
function computeObjectiveStats(
  items: PaperItem[],
  answers: Record<string, AttemptAnswer>,
): {
  objectiveScore: number
  objectiveMaxScore: number
  objectiveCorrect: number
  objectiveTotal: number
  partialCount: number
} {
  let objectiveScore = 0
  let objectiveMaxScore = 0
  let objectiveCorrect = 0
  let objectiveTotal = 0
  let partialCount = 0
  for (const item of items) {
    const type = item.question.type
    if (isUnscoredType(type) || !isObjectiveType(type)) continue
    objectiveTotal += 1
    objectiveMaxScore += item.score
    const answer = answers[item.question.id]
    objectiveScore += Math.max(0, answer?.score ?? 0)
    if (answer?.correct) objectiveCorrect += 1
    if (answer?.partial) partialCount += 1
  }
  return {
    objectiveScore: round1(objectiveScore),
    objectiveMaxScore: round1(objectiveMaxScore),
    objectiveCorrect,
    objectiveTotal,
    partialCount,
  }
}

/** 试卷当前题目（含题号与每题分值）；试卷不存在时抛 NOT_FOUND */
async function loadPaperItems(paperId: string): Promise<PaperItem[]> {
  try {
    const paper = await paperService.getPaper(paperId)
    if (!paper) {
      throw new GradingError('试卷不存在或已被删除：' + paperId, 'NOT_FOUND', '先用 paper_list 获取有效 paperId')
    }
    return await paperService.getPaperItems(paperId)
  } catch (error) {
    if (isGradingError(error)) throw error
    const message = error instanceof Error ? error.message : String(error)
    throw new GradingError('试卷读取失败：' + message, 'NOT_FOUND', '先用 paper_list 获取有效 paperId')
  }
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

/** 单题请求模型判分；解析失败自动重试一次，仍失败抛 AI_ERROR */
async function requestGrade(
  config: AiConfig,
  item: PaperItem,
  answer: AttemptAnswer | undefined,
): Promise<{ score: number; feedback: string }> {
  const messages = buildGradeMessages(item, answer)
  for (let attempt = 0; attempt < GRADE_ATTEMPTS; attempt += 1) {
    let replyContent = ''
    try {
      const reply = await callModel(config, messages, [])
      replyContent = reply.content || ''
    } catch (error) {
      if (error instanceof AiError) {
        if (error.code === 'NO_API_KEY') {
          throw new GradingError('AI 判题需要配置模型 API Key', 'NO_API_KEY', '到设置页填写 Key 后再试')
        }
        throw new GradingError(
          'AI 判题请求失败：' + error.message,
          'AI_ERROR',
          '检查「设置 → AI 模型」的 BaseURL / 模型名后重试',
        )
      }
      throw error
    }
    const parsed = parseGradeReply(replyContent)
    if (parsed) {
      return { score: clampScore(parsed.score, item.score), feedback: parsed.feedback }
    }
  }
  throw new GradingError(
    '第 ' + (item.index ?? '?') + ' 题阅卷结果无法解析为 JSON',
    'AI_ERROR',
    '可重试一次；建议使用支持 JSON 输出的模型',
  )
}

/**
 * 用 AI 批改一次作答中的主观题（解答 / 主观 / 作文），写回分数与评语并重算总分。
 *
 * 失败时抛出 GradingError，调用方按 code 分支处理：
 * - NOT_FOUND：作答 / 试卷 / 指定题目不存在
 * - CONFLICT：作答未交卷
 * - NO_API_KEY：未配置模型 API Key（演示模式同样命中）
 * - INVALID_ARGS：指定的是客观题
 * - AI_ERROR：模型请求或 JSON 解析失败（已自动重试一次）
 */
export async function gradeSubjectiveWithAI(
  attemptId: string,
  options: GradeSubjectiveOptions = {},
): Promise<GradeSubjectiveResult> {
  const attempt = await db.attempts.get(attemptId)
  if (!attempt) {
    throw new GradingError('作答记录不存在：' + attemptId, 'NOT_FOUND', '先用 attempt_list 获取有效 attemptId')
  }
  if (attempt.status === 'in_progress') {
    throw new GradingError('作答尚未交卷，无法阅卷', 'CONFLICT', '先调用 attempt_submit 交卷后再阅卷')
  }
  if (!attempt.paperId) {
    throw new GradingError('作答缺少关联试卷，无法阅卷', 'NOT_FOUND', '先用 attempt_list 确认记录后重新建立作答')
  }

  const paperItems = await loadPaperItems(attempt.paperId)
  const itemMap = new Map<string, PaperItem>()
  for (const item of paperItems) {
    if (!isUnscoredType(item.question.type)) itemMap.set(item.question.id, item)
  }

  let targetItem: PaperItem | undefined
  if (options.questionId) {
    targetItem = itemMap.get(options.questionId)
    if (!targetItem) {
      throw new GradingError(
        '题目不在本次作答的试卷中：' + options.questionId,
        'NOT_FOUND',
        '先用 attempt_result 查看本次作答的题目 id',
      )
    }
    if (isObjectiveType(targetItem.question.type)) {
      throw new GradingError(
        '该题是客观题，已由系统自动判分，无需 AI 阅卷',
        'INVALID_ARGS',
        'AI 阅卷只处理解答题 / 作文等主观题；客观题分数可用 manual 模式调整',
      )
    }
  }

  const settings = await settingsRepo.get()
  const config = configFromTaskSettings(settings, 'grading')
  if (!config.apiKey) {
    throw new GradingError('AI 判题需要配置模型 API Key', 'NO_API_KEY', '到设置页填写 Key 后再试')
  }

  const candidates = targetItem
    ? [targetItem]
    : paperItems.filter(
        (item) =>
          isSubjectiveType(item.question.type) && attempt.answers[item.question.id]?.score === undefined,
      )

  if (candidates.length === 0) {
    const totals = computeTotals(paperItems, attempt.answers)
    return {
      graded: 0,
      totalScore: attempt.totalScore ?? totals.totalScore,
      maxScore: attempt.maxScore ?? totals.maxScore,
      items: [],
    }
  }

  const items: GradedItem[] = []
  for (const item of candidates) {
    const previous = attempt.answers[item.question.id]
    const result = await requestGrade(config, item, previous)
    items.push({
      questionId: item.question.id,
      index: item.index,
      score: result.score,
      maxScore: item.score,
      feedback: result.feedback,
    })
    options.onProgress?.({ done: items.length, total: candidates.length, questionId: item.question.id })
  }

  const nextAnswers: Record<string, AttemptAnswer> = { ...attempt.answers }
  for (const row of items) {
    const previous = nextAnswers[row.questionId] ?? { questionId: row.questionId, raw: '' }
    nextAnswers[row.questionId] = {
      ...previous,
      questionId: row.questionId,
      score: row.score,
      aiFeedback: row.feedback || previous.aiFeedback,
      gradedBy: 'ai',
    }
  }
  const totals = computeTotals(paperItems, nextAnswers)
  const stats = computeObjectiveStats(paperItems, nextAnswers)
  const updated: Attempt = {
    ...attempt,
    answers: nextAnswers,
    totalScore: totals.totalScore,
    maxScore: totals.maxScore,
    status: 'graded',
    ...stats,
  }
  await db.attempts.put(updated)

  let opLogId: string | undefined
  try {
    opLogId = await recordOp({
      tool: 'attempt_grade',
      risk: 'write',
      args: { attemptId, mode: 'ai', questionId: options.questionId ?? null },
      affectedIds: [attempt.id, ...items.map((row) => row.questionId)],
      before: { undoPlan: undoRestore(attempt) },
      after: { totalScore: totals.totalScore, maxScore: totals.maxScore, status: 'graded', mode: 'ai' },
      chatId: options.chatId,
      summary: 'AI 阅卷：' + items.length + ' 道主观题',
    })
  } catch {
    opLogId = undefined
  }

  return {
    graded: items.length,
    totalScore: totals.totalScore,
    maxScore: totals.maxScore,
    items,
    opLogId,
  }
}
