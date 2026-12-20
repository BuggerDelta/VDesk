// 题目相关的展示、答案归一化与判分工具（对应 docs/02 第 3 节）
import type { Question, QuestionType } from '@/core/types'

export interface QuestionTypeMeta {
  value: QuestionType
  label: string
  hint: string
}

export const QUESTION_TYPES: QuestionTypeMeta[] = [
  { value: 'single', label: '单选题', hint: '多个选项，只有一个正确答案' },
  { value: 'multiple', label: '多选题', hint: '至少 2 个正确答案，可配置漏选分' },
  { value: 'variant', label: '不定项选择', hint: '1 个或多个正确答案，可配置漏选分' },
  { value: 'judge', label: '判断题', hint: '正确 / 错误' },
  { value: 'fill', label: '填空题', hint: '多个空用 ||| 分隔，同一空多个答案用 / 分隔' },
  { value: 'answer', label: '解答题', hint: '参考答案 + AI 判题评分标准' },
  { value: 'subjective', label: '主观题', hint: '简答 / 论述类主观题，启用 AI 判题后按评分标准给分' },
  { value: 'essay', label: '作文题', hint: '长文本作文，可设字数要求；作答区按「字数 + 200 字」预留' },
  { value: 'material', label: '非题目内容', hint: '共享材料 / 说明（如「已知……据此解答第 6~8 题」），不参与题号与计分' },
]

export const TYPE_LABELS: Record<QuestionType, string> = {
  single: '单选',
  multiple: '多选',
  variant: '不定项',
  judge: '判断',
  fill: '填空',
  answer: '解答',
  subjective: '主观',
  essay: '作文',
  material: '非题目内容',
  group: '大题',
}

export const TYPE_BADGE_CLASS: Record<QuestionType, string> = {
  single: 'bg-insoft text-blue',
  multiple: 'bg-insoft text-blue',
  variant: 'bg-insoft text-blue',
  judge: 'bg-warnsoft text-warning',
  fill: 'bg-successsoft text-success',
  answer: 'bg-accentsoft text-accent',
  subjective: 'bg-violetsoft text-violet',
  essay: 'bg-violetsoft text-violet',
  material: 'bg-codesoft text-muted',
  group: 'bg-accentsoft text-accent',
}

/** 兼容历史数据（例如已删除的图片题干类型） */
export function questionTypeLabel(type: QuestionType | string): string {
  return (TYPE_LABELS as Record<string, string>)[type] ?? '未知题型'
}

export function typeBadgeClass(type: QuestionType | string): string {
  return (TYPE_BADGE_CLASS as Record<string, string>)[type] ?? 'bg-paper text-muted'
}

export function questionTypeMeta(type: QuestionType): QuestionTypeMeta | undefined {
  return QUESTION_TYPES.find((item) => item.value === type)
}

/** 客观题：可自动判分的题型 */
export function isObjectiveType(type: QuestionType): boolean {
  return type === 'single' || type === 'multiple' || type === 'variant' || type === 'judge' || type === 'fill'
}

/** 选择题：有选项与「正确 / 漏选」双分值 */
export function isChoiceType(type: QuestionType): boolean {
  return type === 'multiple' || type === 'variant'
}

export function isSubjectiveType(type: QuestionType): boolean {
  return type === 'answer' || type === 'subjective' || type === 'essay'
}

/** 作文题默认字数要求（未填写时按 600 字估算作答区） */
export const DEFAULT_ESSAY_WORDS = 600
/** 作文作答区在字数要求之外额外预留的字数 */
export const ESSAY_EXTRA_CHARS = 200
/** 作文题作答区应容纳的字数：字数要求 + 200 字 */
export function essayAnswerChars(wordLimit?: number): number {
  return Math.max(DEFAULT_ESSAY_WORDS, wordLimit ?? 0) + ESSAY_EXTRA_CHARS
}
/** 作答页 rows 估算（每行约 38 个汉字，10–48 行） */
export function essayAnswerRows(wordLimit?: number): number {
  return Math.min(48, Math.max(10, Math.ceil(essayAnswerChars(wordLimit) / 38)))
}
/** 打印页作答横线行数估算（每行约 45 个汉字，12–60 行） */
export function essayPrintLines(wordLimit?: number): number {
  return Math.min(60, Math.max(12, Math.ceil(essayAnswerChars(wordLimit) / 45)))
}

export function isMaterialType(type: QuestionType): boolean {
  return type === 'material'
}

/** 大题：自身不参与题号与计分，小题连续编号 */
export function isGroupType(type: QuestionType | string): boolean {
  return type === 'group'
}

/** 不参与题号 / 计分的项（非题目内容 + 大题题干） */
export function isUnscoredType(type: QuestionType | string): boolean {
  return isMaterialType(type as QuestionType) || isGroupType(type)
}

export function difficultyLabel(difficulty: number): string {
  return ['很简单', '简单', '中等', '较难', '很难'][Math.min(5, Math.max(1, difficulty)) - 1] ?? '中等'
}

/** 拆分填空题答案：兼容 `|||`、`｜｜` 等写法 */
export function splitFillAnswer(raw: string): string[] {
  return raw
    .split(/\s*[|｜]{2,}\s*/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

/** 拆分填空题作答（保留空位，逐空判分用） */
export function splitFillBlanks(raw: string): string[] {
  return (raw ?? '')
    .split(/\s*[|｜]{2,}\s*/)
    .map((item) => item.trim())
}

/** 同一空的多个可接受答案：用 / 或 ／ 分隔 */
export function splitAlternatives(raw: string): string[] {
  return raw
    .split(/[\/／]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export interface FillGrade {
  correct: boolean
  blanks: { given: string; expected: string[]; ok: boolean }[]
}

/**
 * 填空题判分：按顺序逐空比对，同一空支持「正确答案 / 可选答案」。
 * 空数与作答数必须一致；大小写不敏感；不要求全部空正确以外的部分给分。
 */
export function gradeFillAnswer(correctAnswer: string, raw: string): FillGrade {
  const expectedBlanks = splitFillBlanks(correctAnswer).map((blank) => ({
    raw: blank,
    alternatives: splitAlternatives(blank),
  }))
  const givenBlanks = splitFillBlanks(raw)
  const blanks = expectedBlanks.map((blank, index) => {
    const given = givenBlanks[index] ?? ''
    const expected = blank.alternatives.length > 0 ? blank.alternatives : [blank.raw]
    const ok =
      given !== '' && expected.some((alt) => alt.toLocaleLowerCase() === given.toLocaleLowerCase())
    return { given, expected, ok }
  })
  const correct =
    blanks.length > 0 &&
    givenBlanks.length === blanks.length &&
    blanks.every((blank) => blank.ok)
  return { correct, blanks }
}

/** 填空答案统一存成 `|||` 分隔 */
export function normalizeFillAnswer(raw: string): string {
  return splitFillAnswer(raw).join('|||')
}

/**
 * 按题型归一化 answer：
 * 单选 = 字母；多选 / 不定项 = 升序逗号；判断 = T/F；填空 = |||
 */
export function normalizeAnswer(type: QuestionType, raw: string): string {
  const value = (raw ?? '').trim()
  switch (type) {
    case 'single':
      return value.toUpperCase()
    case 'multiple':
    case 'variant':
      return value
        .split(/[\s,，、]+/)
        .map((item) => item.trim().toUpperCase())
        .filter(Boolean)
        .sort()
        .join(',')
    case 'judge':
      return value === '正确' ? 'T' : value === '错误' ? 'F' : value.toUpperCase()
    case 'fill':
      return normalizeFillAnswer(value)
    default:
      return value
  }
}

/** 去掉 BBCode 标签用于卡片摘要（不改变原文，仅展示用） */
export function stripBBCode(text: string): string {
  return text
    .replace(/\[[^\[\]]*\]/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function stemPreview(stem: string, maxLength = 90): string {
  const text = stripBBCode(stem || '')
  if (!text) return ''
  return text.length > maxLength ? text.slice(0, maxLength) + '…' : text
}

/** 答案的可读预览（题目卡 / 错题本展示用） */
export function answerPreview(question: Question): string {
  const { type, answer } = question
  if (type === 'material') return ''
  if (!answer) return '（未填答案）'
  if (type === 'multiple' || type === 'variant') return answer.split(',').filter(Boolean).join('、')
  if (type === 'judge') return answer === 'T' ? '正确' : answer === 'F' ? '错误' : answer
  if (type === 'fill') {
    return splitFillBlanks(answer)
      .map((blank) => splitAlternatives(blank).join(' / '))
      .join(' ｜ ')
  }
  if (type === 'single') return answer
  return stripBBCode(answer)
}

/** 填空题：默认空宽（px） */
export const DEFAULT_BLANK_WIDTH = 120
/** 填空题：题干内联占位符 {{n}}（允许花括号内有空白） */
export const BLANK_MARKER_RE = /\{\{\s*(\d+)\s*\}\}/g
/** 从题干中解析占位符引用的空序号（1 起，去重前按出现顺序） */
export function blankMarkerIndexes(stem: string | undefined | null): number[] {
  const result: number[] = []
  if (!stem) return result
  const re = new RegExp(BLANK_MARKER_RE.source, 'g')
  let match: RegExpExecArray | null
  while ((match = re.exec(stem))) {
    const index = Number(match[1])
    if (Number.isInteger(index) && index >= 1 && index <= 100) result.push(index)
  }
  return result
}
/** 有效空数：题目 blankCount、题干占位符最大序号三者取大（至少 1） */
export function effectiveBlankCount(question: Pick<Question, 'blankCount' | 'stem'>): number {
  const maxMarker = blankMarkerIndexes(question.stem).reduce((max, index) => Math.max(max, index), 0)
  return Math.max(1, question.blankCount ?? 1, maxMarker)
}
/** 归一化填空大小（宽度 px，40–480，默认 120） */
export function clampBlankWidth(value: unknown): number {
  const width = Number(value)
  if (!Number.isFinite(width) || width <= 0) return DEFAULT_BLANK_WIDTH
  return Math.round(Math.min(480, Math.max(40, width)))
}

export type BlankShape = 'short' | 'default' | 'medium' | 'long' | 'lines'

/** 空大小预设对应的宽度（px）；多行预设不使用宽度，统一按默认值保存以兼容旧数据 */
export const BLANK_PRESET_WIDTHS: Record<BlankShape, number> = {
  short: 60,
  default: 120,
  medium: 200,
  long: 320,
  lines: 120,
}

/** 空大小预设选项（编辑器下拉用） */
export const BLANK_SHAPE_OPTIONS: { value: BlankShape; label: string }[] = [
  { value: 'short', label: '短' },
  { value: 'default', label: '默认' },
  { value: 'medium', label: '中' },
  { value: 'long', label: '长' },
  { value: 'lines', label: '多行（n 行）' },
]

export const DEFAULT_BLANK_SHAPE: BlankShape = 'default'
export const DEFAULT_BLANK_LINES = 3

export function normalizeBlankShape(value: unknown): BlankShape | undefined {
  return value === 'short' || value === 'default' || value === 'medium' || value === 'long' || value === 'lines'
    ? value
    : undefined
}

/** 归一化多行空的行数（1–10，默认 3） */
export function clampBlankLines(value: unknown): number {
  const lines = Number(value)
  if (!Number.isFinite(lines) || lines <= 0) return DEFAULT_BLANK_LINES
  return Math.round(Math.min(10, Math.max(1, lines)))
}

/** 从旧题的 blankWidth 推断预设（没有 blankShape 时兜底） */
export function blankShapeFromWidth(width: unknown): BlankShape {
  const w = clampBlankWidth(width)
  if (w <= 80) return 'short'
  if (w <= 140) return 'default'
  if (w <= 260) return 'medium'
  return 'long'
}

/** 题目使用的空大小预设（优先显式 blankShape，其次按 blankWidth 推断） */
export function blankShapeOf(question: { blankShape?: unknown; blankWidth?: unknown }): BlankShape {
  return normalizeBlankShape(question.blankShape) ?? blankShapeFromWidth(question.blankWidth)
}

/** 预设宽度（px）；lines 返回默认宽度，渲染时不使用 */
export function blankPresetWidth(shape: BlankShape): number {
  return BLANK_PRESET_WIDTHS[shape] ?? DEFAULT_BLANK_WIDTH
}

/** 题目空大小完整信息 */
export function blankSizeOf(question: {
  blankShape?: unknown
  blankWidth?: unknown
  blankLines?: unknown
}): { shape: BlankShape; width: number; lines: number; block: boolean } {
  const shape = blankShapeOf(question)
  return {
    shape,
    width: blankPresetWidth(shape),
    lines: clampBlankLines(question.blankLines),
    block: shape === 'lines',
  }
}

export interface ChoiceScoring {
  /** 完全正确得分 */
  score: number
  /** 漏选得分（选对部分且无错选） */
  partialScore?: number
}

export interface ChoiceGrade {
  /** 完全正确 */
  correct: boolean
  /** 漏选（部分正确） */
  partial: boolean
  /** 该题得分 */
  score: number
  /** 归一化后的作答 */
  normalized: string
}

/**
 * 多选 / 不定项判分：
 * - 与标准答案完全一致 → 正确得分（score）
 * - 是标准答案的真子集且非空（漏选、无错选）→ 漏选得分（partialScore，未配置则为 0）
 * - 含错误选项 / 空作答 → 0 分
 */
export function gradeChoiceAnswer(
  correctAnswer: string,
  raw: string,
  scoring: ChoiceScoring,
): ChoiceGrade {
  const correctSet = new Set(
    normalizeAnswer('multiple', correctAnswer)
      .split(',')
      .filter(Boolean),
  )
  const normalized = normalizeAnswer('multiple', raw)
  const userSet = new Set(normalized.split(',').filter(Boolean))
  const fullScore = Math.max(0, scoring.score)

  if (userSet.size === 0) return { correct: false, partial: false, score: 0, normalized }
  const hasWrong = [...userSet].some((id) => !correctSet.has(id))
  if (hasWrong) return { correct: false, partial: false, score: 0, normalized }
  if (userSet.size === correctSet.size) {
    return { correct: true, partial: false, score: fullScore, normalized }
  }
  const partialScore = Math.max(0, scoring.partialScore ?? 0)
  return { correct: false, partial: true, score: Math.min(partialScore, fullScore), normalized }
}

/** 客观题判分（D5 作答复用）；material / 主观题返回 null */
export function gradeObjective(
  question: Question,
  raw: string,
  scoring?: ChoiceScoring,
): ChoiceGrade | null {
  if (!isObjectiveType(question.type)) return null
  const fullScore = scoring?.score ?? question.score
  if (isChoiceType(question.type)) {
    return gradeChoiceAnswer(question.answer, raw, { score: fullScore, partialScore: scoring?.partialScore })
  }
  if (question.type === 'fill') {
    const grade = gradeFillAnswer(question.answer, raw)
    return {
      correct: grade.correct,
      partial: false,
      score: grade.correct ? Math.max(0, fullScore) : 0,
      normalized: normalizeAnswer('fill', raw),
    }
  }
  const normalized = normalizeAnswer(question.type, raw)
  const correct = normalized !== '' && normalized === question.answer
  return { correct, partial: false, score: correct ? Math.max(0, fullScore) : 0, normalized }
}

/** 生成判断题默认选项 */
export function judgeOptions() {
  return [
    { id: 'T', content: '正确' },
    { id: 'F', content: '错误' },
  ]
}

/** 生成选择题默认选项 A/B/C/D */
export function defaultOptions(count = 4) {
  return Array.from({ length: count }, (_, index) => ({
    id: String.fromCharCode(65 + index),
    content: '',
  }))
}
