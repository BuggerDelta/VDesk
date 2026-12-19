// 错题本领域服务（docs/02 第 6 节、docs/01 M3）：筛选、统计、掌握度、反思、复习、组卷
import { db } from '@/core/db/schema'
import { questionsRepo, wrongRepo } from '@/core/db/repos'
import {
  createPaper,
  normalizeQuestionDraft,
  validateQuestionDraft,
  type QuestionDraft,
} from '@/core/papers'
import type { Paper, Question, WrongItem, WrongReason } from '@/core/types'
import { stemPreview } from '@/core/utils/questions'

export const WRONG_REASONS: { value: WrongReason; label: string }[] = [
  { value: 'concept', label: '概念不清' },
  { value: 'calc', label: '计算失误' },
  { value: 'reading', label: '审题偏差' },
  { value: 'method', label: '方法不会' },
  { value: 'careless', label: '粗心' },
  { value: 'other', label: '其他' },
]

export function reasonLabel(reason?: WrongReason | null): string {
  if (!reason) return '未标注原因'
  return WRONG_REASONS.find((item) => item.value === reason)?.label ?? '其他'
}

export const MASTERY_LABELS: Record<0 | 1 | 2, string> = {
  0: '未掌握',
  1: '复习中',
  2: '已掌握',
}

export type WrongTimeRange = 'all' | 'today' | '7d' | '30d'

export interface WrongFilter {
  subject?: string | null
  mastery?: 0 | 1 | 2 | null
  tag?: string | null
  reason?: WrongReason | null
  keyword?: string
  timeRange?: WrongTimeRange
  /** 只看今日待复习 */
  dueOnly?: boolean
}

export interface WrongCard {
  item: WrongItem
  question: Question
  /** 今日待复习（mastery < 2 且 nextReviewAt <= 现在） */
  due: boolean
}

export interface WrongStats {
  total: number
  unmastered: number
  reviewing: number
  mastered: number
  dueToday: number
}

export interface WrongFacets {
  subjects: { value: string; count: number }[]
  tags: { value: string; count: number }[]
  reasons: { value: WrongReason; label: string; count: number }[]
}

const DAY = 24 * 3600 * 1000
/** 艾宾浩斯简化间隔（天），按复习次数递增：新错题当天先复习，之后 1/3/7/14/30 天 */
const REVIEW_INTERVALS = [1, 3, 7, 14, 30]
/** 新错题加入后立即到期（推荐当天复习） */
export const WRONG_INITIAL_INTERVAL_DAYS = 0

function startOfToday(): number {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  return start.getTime()
}

export function isWrongDue(item: WrongItem, now = Date.now()): boolean {
  return item.mastery < 2 && (item.nextReviewAt ?? 0) <= now
}

function keywordMatches(card: WrongCard, keyword: string): boolean {
  const key = keyword.trim().toLocaleLowerCase()
  if (!key) return true
  const haystack = [
    card.question.stem,
    card.item.myAnswer ?? '',
    card.item.note ?? '',
    ...(card.item.tags ?? []),
    ...(card.question.tags ?? []),
    reasonLabel(card.item.reason),
  ]
    .join(' ')
    .toLocaleLowerCase()
  return haystack.includes(key)
}

function timeMatches(item: WrongItem, range: WrongTimeRange | undefined): boolean {
  if (!range || range === 'all') return true
  if (range === 'today') return item.createdAt >= startOfToday()
  return item.createdAt >= Date.now() - (range === '7d' ? 7 : 30) * DAY
}

async function loadCards(): Promise<WrongCard[]> {
  const items = await db.wrongItems.toArray()
  if (items.length === 0) return []
  const questions = await db.questions.bulkGet(items.map((item) => item.questionId))
  const byId = new Map<string, Question>()
  for (const question of questions) {
    if (question) byId.set(question.id, question)
  }
  const now = Date.now()
  return items
    .map((item) => {
      const question = byId.get(item.questionId)
      if (!question) return null
      return { item, question, due: isWrongDue(item, now) }
    })
    .filter((card): card is WrongCard => !!card)
}

/** 按筛选条件返回错题卡片（引用题目自动带出题干/答案/解析） */
export async function listWrongCards(filter: WrongFilter = {}): Promise<WrongCard[]> {
  const cards = await loadCards()
  return cards
    .filter((card) => {
      if (filter.subject && card.item.subject !== filter.subject) return false
      if (filter.mastery !== null && filter.mastery !== undefined && card.item.mastery !== filter.mastery) {
        return false
      }
      if (filter.tag && !card.item.tags.includes(filter.tag)) return false
      if (filter.reason && card.item.reason !== filter.reason) return false
      if (filter.dueOnly && !card.due) return false
      if (!timeMatches(card.item, filter.timeRange)) return false
      if (!keywordMatches(card, filter.keyword ?? '')) return false
      return true
    })
    .sort((a, b) => {
      if (a.due !== b.due) return a.due ? -1 : 1
      if (a.due && b.due) return (a.item.nextReviewAt ?? 0) - (b.item.nextReviewAt ?? 0)
      return b.item.updatedAt - a.item.updatedAt
    })
}

export async function getWrongCard(id: string): Promise<WrongCard | null> {
  const item = await db.wrongItems.get(id)
  if (!item) return null
  const question = await db.questions.get(item.questionId)
  if (!question) return null
  return { item, question, due: isWrongDue(item) }
}

export async function wrongStats(): Promise<WrongStats> {
  const items = await db.wrongItems.toArray()
  const now = Date.now()
  return {
    total: items.length,
    unmastered: items.filter((item) => item.mastery === 0).length,
    reviewing: items.filter((item) => item.mastery === 1).length,
    mastered: items.filter((item) => item.mastery === 2).length,
    dueToday: items.filter((item) => isWrongDue(item, now)).length,
  }
}

/** 左侧分类树需要的计数 */
export async function wrongFacets(): Promise<WrongFacets> {
  const items = await db.wrongItems.toArray()
  const subjectCount = new Map<string, number>()
  const tagCount = new Map<string, number>()
  const reasonCount = new Map<WrongReason, number>()
  for (const item of items) {
    subjectCount.set(item.subject, (subjectCount.get(item.subject) ?? 0) + 1)
    for (const tag of item.tags) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1)
    if (item.reason) reasonCount.set(item.reason, (reasonCount.get(item.reason) ?? 0) + 1)
  }
  return {
    subjects: [...subjectCount.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count),
    tags: [...tagCount.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 30),
    reasons: WRONG_REASONS.map((reason) => ({
      value: reason.value,
      label: reason.label,
      count: reasonCount.get(reason.value) ?? 0,
    })),
  }
}

export interface WrongPatch {
  reason?: WrongReason | null
  note?: string
  tags?: string[]
}

/** 更新错题元信息（错误原因 / 反思 / 标签），不改掌握度 */
export async function updateWrongItem(id: string, patch: WrongPatch): Promise<WrongItem> {
  const item = await db.wrongItems.get(id)
  if (!item) throw new Error('错题不存在或已被删除')
  const next: Partial<WrongItem> = { updatedAt: Date.now() }
  if (patch.reason !== undefined) next.reason = patch.reason ?? undefined
  if (patch.note !== undefined) next.note = patch.note
  if (patch.tags !== undefined) {
    next.tags = Array.from(new Set(patch.tags.map((tag) => tag.trim()).filter(Boolean))).slice(0, 20)
  }
  await db.wrongItems.update(id, next)
  return (await db.wrongItems.get(id)) ?? item
}

/**
 * 设置掌握度并计入一次复习：
 * reviewCount + 1、更新 lastReviewedAt，并按 1/3/7/14/30 天推下次复习时间。
 */
export async function setMastery(
  ids: string[],
  mastery: 0 | 1 | 2,
  options: { reviewed?: boolean } = {},
): Promise<number> {
  const reviewed = options.reviewed !== false
  const now = Date.now()
  let updated = 0
  for (const id of ids) {
    const item = await db.wrongItems.get(id)
    if (!item) continue
    const nextReviewCount = reviewed ? item.reviewCount + 1 : item.reviewCount
    const intervalDays = REVIEW_INTERVALS[Math.min(Math.max(nextReviewCount - 1, 0), REVIEW_INTERVALS.length - 1)]
    const patch: Partial<WrongItem> = {
      mastery,
      updatedAt: now,
      nextReviewAt: now + intervalDays * DAY,
    }
    if (reviewed) {
      patch.reviewCount = nextReviewCount
      patch.lastReviewedAt = now
    }
    await db.wrongItems.update(id, patch)
    updated += 1
  }
  return updated
}

export async function removeWrongItems(ids: string[]): Promise<number> {
  await db.wrongItems.bulkDelete(ids)
  return ids.length
}

export interface ManualWrongInput {
  /** 手动录入的题目内容（复用题目编辑器的草稿结构） */
  draft: QuestionDraft
  /** 当时的错误作答（选择题字母 / 填空 ||| / 主观题文本） */
  myAnswer?: string
  reason?: WrongReason | null
  tags?: string[]
  mastery?: 0 | 1 | 2
}

/**
 * 手动添加错题：不经过作答流程，直接创建一道题目并加入错题本。
 * 题目进入题库（可被后续组卷/复用），错题记录引用该题目。
 */
export async function addManualWrong(
  input: ManualWrongInput,
): Promise<{ question: Question; wrongItem: WrongItem }> {
  const normalized = normalizeQuestionDraft(input.draft)
  const error = validateQuestionDraft(normalized)
  if (error) throw new Error(error)

  const question = await questionsRepo.create(normalized)
  const item = await wrongRepo.add({
    questionId: question.id,
    subject: normalized.subject,
    myAnswer: input.myAnswer?.trim() || undefined,
    tags: input.tags ?? normalized.tags,
  })

  const patch: Partial<WrongItem> = {}
  if (input.reason) patch.reason = input.reason
  if (input.mastery !== undefined) patch.mastery = input.mastery
  if (Object.keys(patch).length > 0) {
    await db.wrongItems.update(item.id, { ...patch, updatedAt: Date.now() })
  }
  const wrongItem = (await db.wrongItems.get(item.id)) ?? item
  return { question, wrongItem }
}

export interface GroupPaperInput {
  wrongItemIds: string[]
  title?: string
  subject?: string
  kind?: 'exam' | 'homework'
  folderId?: string | null
}

/** 组卷复习：把勾选的错题（引用题目）生成一份复习卷并放进试卷袋 */
export async function groupIntoPaper(
  input: GroupPaperInput,
): Promise<{ paper: Paper; questionCount: number; nodeFolderId: string | null }> {
  const items = (await db.wrongItems.bulkGet(input.wrongItemIds)).filter(
    (item): item is WrongItem => !!item,
  )
  if (items.length === 0) throw new Error('请先选择错题')
  const questionIds: string[] = []
  for (const item of items) {
    if (!questionIds.includes(item.questionId)) questionIds.push(item.questionId)
  }
  const questions = await db.questions.bulkGet(questionIds)
  const validIds = questionIds.filter((id, index) => !!questions[index])
  if (validIds.length === 0) throw new Error('选中的错题对应题目已不存在')

  const date = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const title =
    input.title?.trim() ||
    `错题复习卷 · ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const subject = input.subject || items[0]?.subject || '其他'

  const { paper } = await createPaper({
    title,
    subject,
    kind: input.kind ?? 'exam',
    folderId: input.folderId ?? null,
    description: '由错题本生成的复习卷',
  })

  const settings: Record<string, { score: number }> = {}
  for (const id of validIds) {
    const question = questions[questionIds.indexOf(id)]
    settings[id] = { score: question?.score ?? 5 }
  }
  await db.papers.update(paper.id, {
    questionIds: validIds,
    questionSettings: settings,
    updatedAt: Date.now(),
  })
  return {
    paper: (await db.papers.get(paper.id)) ?? paper,
    questionCount: validIds.length,
    nodeFolderId: input.folderId ?? null,
  }
}

/** 题目摘要（列表卡片用，去掉 BBCode） */
export function wrongStemPreview(question: Question, maxLength = 90): string {
  return stemPreview(question.stem, maxLength)
}

export const wrongbookService = {
  listWrongCards,
  getWrongCard,
  stats: wrongStats,
  facets: wrongFacets,
  updateWrongItem,
  addManualWrong,
  setMastery,
  removeWrongItems,
  groupIntoPaper,
  isWrongDue,
  reasonLabel,
  wrongStemPreview,
  WRONG_REASONS,
  MASTERY_LABELS,
  wrongRepo,
}
