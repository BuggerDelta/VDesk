// 作答记录领域服务（docs/02 第 5 节）：开始作答、草稿保存、交卷自动判分、结果与错题入库
import { nanoid } from 'nanoid'
import { db } from '@/core/db/schema'
import { wrongRepo } from '@/core/db/repos'
import { paperService } from '@/core/papers'
import type { Attempt, AttemptAnswer, Paper, Question } from '@/core/types'
import { gradeObjective, isObjectiveType, isUnscoredType } from '@/core/utils/questions'
import type { PaperItem } from '@/core/papers'

export interface AttemptResultItem {
  question: Question
  /** 题号（非题目内容为 null） */
  index: number | null
  score: number
  partialScore?: number
  answer?: AttemptAnswer
}

export interface AttemptResult {
  attempt: Attempt
  paper: Paper
  items: AttemptResultItem[]
}

async function getPaperOrThrow(paperId: string): Promise<Paper> {
  const paper = await paperService.getPaper(paperId)
  if (!paper) throw new Error('试卷不存在或已被删除')
  return paper
}

/** 开始作答：已有未交卷的记录时直接续答 */
export async function startAttempt(paperId: string): Promise<Attempt> {
  await getPaperOrThrow(paperId)
  const items = await paperService.getPaperItems(paperId)
  const questionIds = items
    .filter((item) => !isUnscoredType(item.question.type))
    .map((item) => item.question.id)
  if (questionIds.length === 0) throw new Error('试卷还没有题目，无法开始作答')

  const existing = await db.attempts.where('paperId').equals(paperId).toArray()
  const inProgress = existing
    .filter((attempt) => attempt.status === 'in_progress')
    .sort((a, b) => b.startedAt - a.startedAt)[0]
  if (inProgress) return inProgress

  const attempt: Attempt = {
    id: nanoid(),
    paperId,
    questionIds,
    answers: {},
    startedAt: Date.now(),
    status: 'in_progress',
  }
  await db.attempts.put(attempt)
  return attempt
}

export async function getAttempt(attemptId: string): Promise<Attempt | undefined> {
  return db.attempts.get(attemptId)
}

export async function getInProgressAttempt(paperId: string): Promise<Attempt | undefined> {
  const rows = await db.attempts.where('paperId').equals(paperId).toArray()
  return rows
    .filter((attempt) => attempt.status === 'in_progress')
    .sort((a, b) => b.startedAt - a.startedAt)[0]
}

export async function latestSubmittedAttempt(paperId: string): Promise<Attempt | undefined> {
  const rows = await db.attempts.where('paperId').equals(paperId).toArray()
  return rows
    .filter((attempt) => attempt.status !== 'in_progress')
    .sort((a, b) => (b.submittedAt ?? 0) - (a.submittedAt ?? 0))[0]
}

/** 保存单题作答（草稿，自动保存用） */
export async function saveAnswer(
  attemptId: string,
  questionId: string,
  raw: string,
  images?: string[],
): Promise<void> {
  const attempt = await db.attempts.get(attemptId)
  if (!attempt) throw new Error('作答记录不存在')
  if (attempt.status !== 'in_progress') throw new Error('该作答已交卷，不能继续修改')
  const previous = attempt.answers[questionId]
  const answer: AttemptAnswer = {
    ...previous,
    questionId,
    raw,
    images: images ?? previous?.images,
  }
  await db.attempts.update(attemptId, { answers: { ...attempt.answers, [questionId]: answer } })
}

/**
 * 丢弃未交卷的作答草稿（「不保存并退出」用）：删除作答记录，并清理只被该记录引用的图片 blob。
 * 下一次 startAttempt 会创建全新的空白作答。
 */
export async function discardAttempt(attemptId: string): Promise<void> {
  const attempt = await db.attempts.get(attemptId)
  if (!attempt) return
  if (attempt.status !== 'in_progress') throw new Error('已交卷的作答不能丢弃')

  const blobIds = new Set<string>()
  for (const answer of Object.values(attempt.answers ?? {})) {
    for (const blobId of answer.images ?? []) blobIds.add(blobId)
  }

  await db.attempts.delete(attemptId)
  if (blobIds.size === 0) return

  // 仅清理不再被其它作答引用的图片，避免误删其他草稿的图片
  const rows = await db.attempts.toArray()
  const used = new Set<string>()
  for (const row of rows) {
    for (const answer of Object.values(row.answers ?? {})) {
      for (const blobId of answer.images ?? []) used.add(blobId)
    }
  }
  const removable = Array.from(blobIds).filter((blobId) => !used.has(blobId))
  if (removable.length > 0) await db.blobs.bulkDelete(removable)
}

/** discardAttempt 的别名（语义化删除接口） */
export const removeAttempt = discardAttempt

/** 批量保存作答（交卷前兜底落盘） */
export async function saveAnswers(
  attemptId: string,
  answers: Record<string, AttemptAnswer>,
): Promise<void> {
  const attempt = await db.attempts.get(attemptId)
  if (!attempt) throw new Error('作答记录不存在')
  if (attempt.status !== 'in_progress') throw new Error('该作答已交卷，不能继续修改')
  await db.attempts.update(attemptId, { answers: { ...attempt.answers, ...answers } })
}

/**
 * 交卷并自动判分：
 * - 客观题（单选/多选/不定项/判断/填空）按试卷分值判分，多选/不定项支持漏选分
 * - 主观题（解答/作文）保留作答，等待 AI 判题（D8/D9）或人工判分
 */
export async function submitAttempt(attemptId: string): Promise<Attempt> {
  const attempt = await db.attempts.get(attemptId)
  if (!attempt) throw new Error('作答记录不存在')
  if (attempt.status !== 'in_progress') return attempt
  const paper = await getPaperOrThrow(attempt.paperId ?? '')
  const items = await paperService.getPaperItems(paper.id)
  const answers: Record<string, AttemptAnswer> = { ...attempt.answers }

  let maxScore = 0
  let objectiveScore = 0
  let objectiveMaxScore = 0
  let objectiveCorrect = 0
  let objectiveTotal = 0
  let partialCount = 0

  for (const item of items) {
    const question = item.question
    if (isUnscoredType(question.type)) continue
    const previous = answers[question.id] ?? { questionId: question.id, raw: '' }
    maxScore += item.score
    if (isObjectiveType(question.type)) {
      objectiveTotal += 1
      objectiveMaxScore += item.score
      const grade = gradeObjective(question, previous.raw ?? '', {
        score: item.score,
        partialScore: item.partialScore,
      })
      const score = grade?.score ?? 0
      objectiveScore += score
      if (grade?.correct) objectiveCorrect += 1
      if (grade?.partial) partialCount += 1
      answers[question.id] = {
        ...previous,
        questionId: question.id,
        score,
        correct: grade?.correct ?? false,
        partial: grade?.partial ?? false,
        gradedBy: 'auto',
      }
    } else {
      answers[question.id] = { ...previous, questionId: question.id, gradedBy: 'manual' }
    }
  }

  const submittedAt = Date.now()
  const updated: Attempt = {
    ...attempt,
    answers,
    status: 'submitted',
    submittedAt,
    durationSec: Math.max(1, Math.round((submittedAt - attempt.startedAt) / 1000)),
    totalScore: objectiveScore,
    maxScore,
    objectiveScore,
    objectiveMaxScore,
    objectiveCorrect,
    objectiveTotal,
    partialCount,
  }
  await db.attempts.put(updated)
  return updated
}

/** 切换「标记题目」状态，返回切换后的状态（true=已标记） */
export async function toggleFlag(attemptId: string, questionId: string): Promise<boolean> {
  const attempt = await db.attempts.get(attemptId)
  if (!attempt) throw new Error('作答记录不存在')
  if (attempt.status !== 'in_progress') throw new Error('该作答已交卷，不能修改标记')
  const current = new Set(attempt.flaggedQuestionIds ?? [])
  const nextFlagged = !current.has(questionId)
  if (nextFlagged) current.add(questionId)
  else current.delete(questionId)
  await db.attempts.update(attemptId, { flaggedQuestionIds: Array.from(current) })
  return nextFlagged
}

/** 批量设置标记（恢复/兜底用） */
export async function setFlaggedQuestions(attemptId: string, questionIds: string[]): Promise<void> {
  const attempt = await db.attempts.get(attemptId)
  if (!attempt) throw new Error('作答记录不存在')
  await db.attempts.update(attemptId, { flaggedQuestionIds: Array.from(new Set(questionIds)) })
}

/** 结果页数据：作答 + 试卷 + 按顺序的题目与逐题得分 */
export async function getAttemptResult(attemptId: string): Promise<AttemptResult | null> {
  const attempt = await db.attempts.get(attemptId)
  if (!attempt || !attempt.paperId) return null
  const paper = await getPaperOrThrow(attempt.paperId)
  const items = await paperService.getPaperItems(paper.id)
  return {
    attempt,
    paper,
    items: items.map((item: PaperItem) => ({
      question: item.question,
      index: item.index,
      score: item.score,
      partialScore: item.partialScore,
      answer: attempt.answers[item.question.id],
    })),
  }
}

/** 把本次作答中的错题（含漏选未全对）加入错题本；已加入过的自动跳过 */
export async function addWrongItemsFromAttempt(
  attemptId: string,
): Promise<{ added: number; skipped: number }> {
  const result = await getAttemptResult(attemptId)
  if (!result) throw new Error('作答记录不存在')
  if (result.attempt.status === 'in_progress') throw new Error('请先交卷再加入错题本')

  const wrongItems = result.items.filter((item) => {
    if (isUnscoredType(item.question.type)) return false
    return item.answer?.correct === false || item.answer?.partial === true
  })
  let added = 0
  let skipped = 0
  for (const item of wrongItems) {
    const existing = await db.wrongItems.toArray()
    const duplicate = existing.some(
      (row) => row.questionId === item.question.id && row.attemptId === attemptId,
    )
    if (duplicate) {
      skipped += 1
      continue
    }
    await wrongRepo.add({
      questionId: item.question.id,
      subject: item.question.subject,
      myAnswer: item.answer?.raw,
      tags: item.question.tags,
      attemptId,
    })
    added += 1
  }
  return { added, skipped }
}

export async function listAttempts(paperId: string): Promise<Attempt[]> {
  const rows = await db.attempts.where('paperId').equals(paperId).toArray()
  return rows.sort((a, b) => (b.submittedAt ?? b.startedAt) - (a.submittedAt ?? a.startedAt))
}

export const attemptService = {
  startAttempt,
  getAttempt,
  getInProgressAttempt,
  latestSubmittedAttempt,
  saveAnswer,
  saveAnswers,
  discardAttempt,
  removeAttempt,
  submitAttempt,
  toggleFlag,
  setFlaggedQuestions,
  getAttemptResult,
  addWrongItemsFromAttempt,
  listAttempts,
}
