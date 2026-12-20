// 试卷 / 题目领域服务（对应 docs/02 第 3–4 节）
// UI 与后续 AI 工具统一走这里，保证「改一次到处生效」的单一数据源原则。
import { db } from '@/core/db/schema'
import { kvRepo, papersRepo, questionsRepo } from '@/core/db/repos'
import { rootId, uniqueName, vfs } from '@/core/fs'
import { nodesRepo } from '@/core/db/repos/nodes'
import type {
  Paper,
  PaperQuestionSetting,
  Question,
  QuestionType,
  VNode,
} from '@/core/types'
import {
  blankPresetWidth,
  blankShapeFromWidth,
  blankMarkerIndexes,
  clampBlankLines,
  clampBlankWidth,
  defaultOptions,
  isChoiceType,
  isGroupType,
  isMaterialType,
  isSubjectiveType,
  isUnscoredType,
  judgeOptions,
  normalizeBlankShape,
  normalizeAnswer,
  splitFillAnswer,
} from '@/core/utils/questions'
import type { BlankShape } from '@/core/types'

export interface PaperDraft {
  title: string
  subject: string
  kind: 'exam' | 'homework'
  durationMin?: number
  description?: string
  tags?: string[]
}

export interface QuestionDraft {
  type: QuestionType
  subject: string
  stem: string
  stemImages?: string[]
  options?: { id: string; content: string }[]
  blankCount?: number
  blankWidth?: number
  blankShape?: BlankShape
  blankLines?: number
  answer: string
  analysis?: string
  /** 题目默认分值（新建时写入题目；编辑试卷时不覆盖共享题目的默认分） */
  score: number
  difficulty: 1 | 2 | 3 | 4 | 5
  tags: string[]
  source?: string
  /** 主观题：是否启用 AI 判题（交卷后按评分标准判分） */
  aiGrading?: boolean
  /** 主观题：AI 判题的评分标准 / 给分点 */
  rubric?: string
  /** 作文题字数要求（作答区按「字数 + 200 字」预留） */
  wordLimit?: number
  /** 大题：已有小题 id（新建大题时为空，由 addQuestion 逐个追加） */
  children?: string[]
  /** 小题所属大题 id（在试卷内作为大题的子项时传入） */
  parentId?: string
}

/** 试卷级每题分值配置 */
export interface QuestionScoring {
  score: number
  partialScore?: number
}

/** 试卷中的一项：题目 + 在试卷里的题号（非题目内容为 null）与分值 */
export interface PaperItem {
  question: Question
  /** 小题题号（1 起，全卷连续，跨大题不重新编号）；非题目内容 / 大题题干为 null */
  index: number | null
  score: number
  partialScore?: number
  /** 大题序号（1 起，仅大题题干项有值） */
  groupNumber?: number
  /** 是否为大题题干项（渲染大题标题用） */
  groupStart?: boolean
  /** 所属大题 id（大题内的小题 / 非题目内容） */
  parentGroupId?: string
  /** 大题内的小题数量（含非题目内容，仅大题题干项有值） */
  groupChildCount?: number
}

export interface PaperStats {
  questionCount: number
  materialCount: number
  totalScore: number
  objectiveCount: number
  subjectiveCount: number
}

const PAPER_MIME = 'application/x-vdesk-paper'

function cleanTags(tags?: string[]): string[] {
  return Array.from(new Set((tags ?? []).map((tag) => tag.trim()).filter(Boolean))).slice(0, 20)
}

function clampScore(score: number): number {
  const value = Number.isFinite(score) ? score : 5
  return Math.min(100, Math.max(0.5, Math.round(value * 2) / 2))
}

function clampDifficulty(value: number): 1 | 2 | 3 | 4 | 5 {
  return Math.min(5, Math.max(1, Math.round(value))) as 1 | 2 | 3 | 4 | 5
}

/** 校验试卷级分值配置 */
export function validateQuestionScoring(type: QuestionType, scoring: QuestionScoring): string | null {
  // 非题目内容与大题题干不计分
  if (isUnscoredType(type)) return null
  if (!(scoring.score > 0)) return '分值必须大于 0'
  if (scoring.partialScore !== undefined && scoring.partialScore !== null) {
    if (!isChoiceType(type)) return '只有多选题 / 不定项选择可以设置漏选分'
    if (!(scoring.partialScore >= 0)) return '漏选分不能为负数'
    if (scoring.partialScore >= scoring.score) return '漏选分必须小于正确分值'
  }
  return null
}

/** 校验题目草稿，返回错误文案（null 表示通过） */
export function validateQuestionDraft(draft: QuestionDraft): string | null {
  if (!draft.subject?.trim()) return '请选择学科'

  if (isMaterialType(draft.type)) {
    if (!draft.stem?.trim()) return '非题目内容不能为空'
    return null
  }

  if (isGroupType(draft.type)) {
    if (!draft.stem?.trim()) return '大题题干不能为空'
    return null
  }

  if (!draft.stem?.trim()) return '题干不能为空'
  if (!(draft.score >= 0)) return '分值不能为负数'

  if (draft.type === 'single' || draft.type === 'multiple' || draft.type === 'variant') {
    const options = draft.options ?? []
    if (options.length < 2) return '选择题至少需要 2 个选项'
    const empty = options.find((option) => !option.content?.trim())
    if (empty) return `选项 ${empty.id} 的内容不能为空`
    const answerIds = draft.answer.split(',').map((item) => item.trim()).filter(Boolean)
    if (answerIds.length === 0) return '请选择正确答案'
    if (draft.type === 'single' && answerIds.length !== 1) return '单选题只能有一个正确答案'
    if (draft.type === 'multiple' && answerIds.length < 2) return '多选题至少需要 2 个正确答案'
    if (answerIds.some((id) => !options.some((option) => option.id === id))) {
      return '正确答案与选项不匹配'
    }
  }
  if (draft.type === 'judge' && draft.answer !== 'T' && draft.answer !== 'F') {
    return '判断题的答案必须是「正确」或「错误」'
  }
  if (draft.type === 'fill') {
    const blanks = splitFillAnswer(draft.answer)
    const maxMarker = blankMarkerIndexes(draft.stem).reduce((max, index) => Math.max(max, index), 0)
    const blankCount = Math.max(1, draft.blankCount ?? blanks.length, maxMarker)
    if (blankCount < 1) return '填空数量至少为 1'
    if (blanks.length !== blankCount) {
      return `已填写 ${blanks.length} 个空，与空格数 ${blankCount} 不一致`
    }
  }
  return null
}

/** 清洗 + 归一化题目草稿（answer 格式统一、非题目内容只保留正文） */
export function normalizeQuestionDraft(draft: QuestionDraft): QuestionDraft {
  const type = draft.type

  if (isGroupType(type)) {
    return {
      type,
      subject: draft.subject.trim(),
      stem: (draft.stem ?? '').trim(),
      stemImages: Array.from(new Set(draft.stemImages ?? [])).filter(Boolean),
      options: undefined,
      blankCount: undefined,
      answer: '',
      analysis: draft.analysis?.trim() || undefined,
      score: 0,
      difficulty: clampDifficulty(draft.difficulty),
      tags: cleanTags(draft.tags),
      source: draft.source?.trim() || undefined,
      aiGrading: false,
      rubric: undefined,
      children: draft.children,
      parentId: draft.parentId,
    }
  }

  if (isMaterialType(type)) {
    return {
      type,
      subject: draft.subject.trim(),
      stem: (draft.stem ?? '').trim(),
      stemImages: Array.from(new Set(draft.stemImages ?? [])).filter(Boolean),
      options: undefined,
      blankCount: undefined,
      answer: '',
      analysis: undefined,
      score: 0,
      difficulty: 3,
      tags: [],
      source: draft.source?.trim() || undefined,
      aiGrading: false,
      rubric: undefined,
    }
  }

  let options = draft.options
  if (type === 'single' || type === 'multiple' || type === 'variant') {
    const list = (options && options.length > 0 ? options : defaultOptions(4)).slice(0, 12)
    options = list.map((option, index) => ({
      id: option.id || String.fromCharCode(65 + index),
      content: option.content?.trim() ?? '',
    }))
  } else if (type === 'judge') {
    options = judgeOptions()
  } else {
    options = undefined
  }

  const answer = normalizeAnswer(type, draft.answer ?? '')
  const blankCount =
    type === 'fill'
      ? Math.max(
          1,
          draft.blankCount ?? (splitFillAnswer(answer).length || 1),
          blankMarkerIndexes(draft.stem).reduce((max, index) => Math.max(max, index), 0),
        )
      : undefined
  const blankShape: BlankShape | undefined =
    type === 'fill'
      ? normalizeBlankShape(draft.blankShape) ?? blankShapeFromWidth(draft.blankWidth)
      : undefined
  const blankWidth = blankShape ? blankPresetWidth(blankShape) : undefined
  const blankLines = blankShape === 'lines' ? clampBlankLines(draft.blankLines) : undefined
  const subjective = isSubjectiveType(type)

  return {
    type,
    subject: draft.subject.trim(),
    stem: (draft.stem ?? '').trim(),
    stemImages: Array.from(new Set(draft.stemImages ?? [])).filter(Boolean),
    options,
    blankCount,
    blankWidth,
    blankShape,
    blankLines,
    answer,
    analysis: draft.analysis?.trim() || undefined,
    score: clampScore(draft.score),
    difficulty: clampDifficulty(draft.difficulty),
    tags: cleanTags(draft.tags),
    source: draft.source?.trim() || undefined,
    aiGrading: subjective ? !!draft.aiGrading : false,
    rubric: subjective && draft.aiGrading ? draft.rubric?.trim() || undefined : undefined,
    wordLimit:
      type === 'essay' && draft.wordLimit && draft.wordLimit > 0
        ? Math.round(Math.min(5000, Math.max(50, draft.wordLimit)))
        : undefined,
    children: draft.children,
    parentId: draft.parentId,
  }
}

/** 归一化试卷级分值配置 */
export function normalizeQuestionScoring(
  type: QuestionType,
  scoring: QuestionScoring,
): PaperQuestionSetting {
  if (isUnscoredType(type)) return { score: 0 }
  const score = clampScore(scoring.score)
  if (!isChoiceType(type)) return { score }
  const partialScore =
    scoring.partialScore === undefined || scoring.partialScore === null
      ? undefined
      : Math.min(score - 0.5, Math.max(0, Math.round(scoring.partialScore * 2) / 2))
  return partialScore === undefined ? { score } : { score, partialScore }
}

async function findPaper(paperId: string): Promise<Paper> {
  const paper = await db.papers.get(paperId)
  if (!paper) throw new Error('试卷不存在或已被删除')
  return paper
}

async function setQuestionIds(paperId: string, questionIds: string[]): Promise<void> {
  const paper = await findPaper(paperId)
  const settings = paper.questionSettings ?? {}
  const nextSettings: Record<string, PaperQuestionSetting> = {}
  // 大题子项不在 questionIds 中，但分值必须一并保留
  const keep = new Set(questionIds)
  const rows = await db.questions.bulkGet(questionIds)
  for (const row of rows) {
    if (row && isGroupType(row.type)) for (const childId of row.children ?? []) keep.add(childId)
  }
  for (const id of keep) {
    if (settings[id]) nextSettings[id] = settings[id]
  }
  await db.papers.update(paperId, { questionIds, questionSettings: nextSettings, updatedAt: Date.now() })
}

/** 取某题在本试卷中的有效分值配置（缺失时回退题目默认分） */
export function effectiveScoring(paper: Paper, question: Question): QuestionScoring {
  // 非题目内容与大题题干本身不计分（大题分数由小题累加）
  if (isMaterialType(question.type) || isGroupType(question.type)) return { score: 0 }
  const setting = paper.questionSettings?.[question.id]
  return {
    score: setting?.score ?? question.score,
    partialScore: setting?.partialScore,
  }
}

/** 新建试卷：同时创建 paper 行与试卷袋里的节点 */
export async function createPaper(input: PaperDraft & { folderId: string | null }): Promise<{
  paper: Paper
  node: VNode
}> {
  const title = input.title.trim() || '未命名试卷'
  const parentId = input.folderId || rootId('paperbag')
  const paper = await papersRepo.create({
    title,
    subject: input.subject,
    kind: input.kind,
    durationMin: input.durationMin,
    description: input.description,
    tags: cleanTags(input.tags),
  })
  await db.papers.update(paper.id, { questionSettings: {} })
  const finalName = await uniqueName('paperbag', input.folderId, title)
  const node = await nodesRepo.createFile({
    scope: 'paperbag',
    parentId,
    name: finalName,
    mime: PAPER_MIME,
    paperId: paper.id,
  })
  if (finalName !== paper.title) {
    await papersRepo.update(paper.id, { title: finalName })
  }
  return { paper: (await db.papers.get(paper.id)) ?? paper, node }
}

/** 试卷袋里的试卷节点 */
export async function paperNode(paperId: string): Promise<VNode | undefined> {
  const nodes = await db.nodes.where('scope').equals('paperbag').toArray()
  return nodes.find((node) => node.paperId === paperId && !node.deletedAt)
}

/** 按 paper.questionIds 顺序返回题目（缺失的 id 自动忽略） */
export async function getQuestions(paperId: string): Promise<Question[]> {
  const paper = await findPaper(paperId)
  const rows = await db.questions.bulkGet(paper.questionIds)
  return rows.filter((question): question is Question => !!question)
}

/**
 * 按试卷顺序返回「题目 + 题号 + 分值」：
 * - 大题先占一项（groupStart，index=null），随后逐项展开小题 / 非题目内容；
 * - 小题题号全卷连续，跨大题不重新编号；
 * - 非题目内容（含大题内的材料）不占题号。
 */
export async function getPaperItems(paperId: string): Promise<PaperItem[]> {
  const paper = await findPaper(paperId)
  const top = (await db.questions.bulkGet(paper.questionIds)).filter((row): row is Question => !!row)
  const childIds = top.filter((row) => isGroupType(row.type)).flatMap((row) => row.children ?? [])
  const childMap = new Map<string, Question>()
  if (childIds.length > 0) {
    const rows = await db.questions.bulkGet(childIds)
    for (const row of rows) if (row) childMap.set(row.id, row)
  }

  let index = 0
  let groupNumber = 0
  const items: PaperItem[] = []

  /** 非题目内容与大题题干不占题号 */
  const scored = (question: Question) => !isMaterialType(question.type) && !isGroupType(question.type)

  for (const question of top) {
    if (isGroupType(question.type)) {
      groupNumber += 1
      const children = (question.children ?? []).map((id) => childMap.get(id)).filter((row): row is Question => !!row)
      items.push({
        question,
        index: null,
        score: 0,
        groupNumber,
        groupStart: true,
        groupChildCount: children.length,
      })
      for (const child of children) {
        if (scored(child)) index += 1
        const scoring = effectiveScoring(paper, child)
        items.push({
          question: child,
          index: scored(child) ? index : null,
          score: scoring.score,
          partialScore: scoring.partialScore,
          parentGroupId: question.id,
        })
      }
      continue
    }
    if (scored(question)) index += 1
    const scoring = effectiveScoring(paper, question)
    items.push({
      question,
      index: scored(question) ? index : null,
      score: scoring.score,
      partialScore: scoring.partialScore,
    })
  }
  return items
}

export async function paperStats(paperId: string): Promise<PaperStats> {
  const items = await getPaperItems(paperId)
  // 计分项 = 有题号的题（大题题干与材料不计分）
  const scoredItems = items.filter((item) => item.index !== null)
  const totalScore = scoredItems.reduce((sum, item) => sum + item.score, 0)
  const objectiveCount = scoredItems.filter((item) =>
    ['single', 'multiple', 'variant', 'judge', 'fill'].includes(item.question.type),
  ).length
  return {
    questionCount: scoredItems.length,
    materialCount: items.filter((item) => isMaterialType(item.question.type)).length,
    totalScore: Math.round(totalScore * 10) / 10,
    objectiveCount,
    subjectiveCount: scoredItems.length - objectiveCount,
  }
}

/** 更新试卷属性：标题变化时同步试卷袋节点名（同级去重） */
export async function updatePaper(paperId: string, patch: Partial<PaperDraft>): Promise<Paper> {
  const paper = await findPaper(paperId)
  const next: Partial<Paper> = {
    subject: patch.subject ?? paper.subject,
    kind: patch.kind ?? paper.kind,
    durationMin: patch.durationMin ?? paper.durationMin,
    description: patch.description ?? paper.description,
    tags: patch.tags ? cleanTags(patch.tags) : paper.tags,
  }
  if (patch.title !== undefined) {
    const raw = patch.title.trim() || paper.title
    const node = await paperNode(paperId)
    let title = raw
    if (node) {
      const finalName = await uniqueName('paperbag', node.parentId, raw, node.id)
      if (finalName !== node.name) await nodesRepo.rename(node.id, finalName)
      title = finalName
    }
    next.title = title
  }
  await papersRepo.update(paperId, next)
  return (await db.papers.get(paperId)) ?? { ...paper, ...next }
}

/** 设置某题在本试卷中的分值（正确分值 / 漏选分） */
export async function setQuestionScoring(
  paperId: string,
  questionId: string,
  scoring: QuestionScoring,
): Promise<PaperQuestionSetting> {
  const paper = await findPaper(paperId)
  const question = await db.questions.get(questionId)
  if (!question) throw new Error('题目不存在')
  const error = validateQuestionScoring(question.type, scoring)
  if (error) throw new Error(error)
  const normalized = normalizeQuestionScoring(question.type, scoring)
  await db.papers.update(paperId, {
    questionSettings: { ...(paper.questionSettings ?? {}), [questionId]: normalized },
    updatedAt: Date.now(),
  })
  return normalized
}

/**
 * 新增题目：默认追加到试卷末尾；
 * 传入 parentGroupId 时作为大题子项，只写入大题的 children（不占顶层题号）。
 */
export async function addQuestion(
  paperId: string,
  draft: QuestionDraft,
  scoring?: QuestionScoring,
  parentGroupId?: string,
): Promise<Question> {
  const paper = await findPaper(paperId)
  const normalized = normalizeQuestionDraft(draft)
  if (parentGroupId) normalized.parentId = parentGroupId
  const error = validateQuestionDraft(normalized)
  if (error) throw new Error(error)

  let group: Question | null = null
  if (parentGroupId) {
    group = (await db.questions.get(parentGroupId)) ?? null
    if (!group || !isGroupType(group.type)) throw new Error('所属大题不存在或已被删除')
  }

  const question = await questionsRepo.create(normalized)

  const nextScoring = isUnscoredType(question.type)
    ? { score: 0 }
    : normalizeQuestionScoring(question.type, scoring ?? { score: normalized.score })
  if (!isUnscoredType(question.type) && validateQuestionScoring(question.type, nextScoring)) {
    // 配置非法时回退到题目默认分，避免整题保存失败
    nextScoring.partialScore = undefined
  }

  if (group) {
    // 小题：挂到大题 children 末尾，不写 paper.questionIds（题号由大题展开）
    await questionsRepo.update(group.id, { children: [...(group.children ?? []), question.id] })
    await db.papers.update(paperId, {
      questionSettings: { ...(paper.questionSettings ?? {}), [question.id]: nextScoring },
      updatedAt: Date.now(),
    })
    return question
  }

  await db.papers.update(paperId, {
    questionIds: [...paper.questionIds, question.id],
    questionSettings: { ...(paper.questionSettings ?? {}), [question.id]: nextScoring },
    updatedAt: Date.now(),
  })
  return question
}

/** 更新题目（题目对象全局共享，改一次所有引用生效；分值走试卷配置） */
export async function updateQuestion(
  paperId: string,
  questionId: string,
  draft: QuestionDraft,
  scoring?: QuestionScoring,
): Promise<Question> {
  await findPaper(paperId)
  const existing = await db.questions.get(questionId)
  if (!existing) throw new Error('题目不存在')
  const normalized = normalizeQuestionDraft(draft)
  // 编辑试卷时只改题目内容；题目默认分值保持不变
  normalized.score = isUnscoredType(normalized.type) ? 0 : existing.score
  const error = validateQuestionDraft(normalized)
  if (error) throw new Error(error)
  // children / parentId 属于结构信息，编辑内容时不能覆盖（否则会清空大题子项）
  const patch: Partial<Question> = { ...normalized }
  delete patch.children
  delete patch.parentId
  await questionsRepo.update(questionId, patch)
  if (scoring) {
    await setQuestionScoring(paperId, questionId, scoring)
  }
  return (await db.questions.get(questionId)) ?? existing
}

/** 题目是否仍被某份试卷（顶层题号或大题子项）引用 */
async function isQuestionReferenced(questionId: string): Promise<boolean> {
  const papers = await db.papers.toArray()
  if (papers.some((row) => row.questionIds.includes(questionId))) return true
  const groups = await db.questions.where('type').equals('group').toArray()
  return groups.some((row) => (row.children ?? []).includes(questionId))
}

/** 删除题目行，并清理没有任何题目再引用的题干图片 blob */
async function deleteQuestionRow(question: Question): Promise<void> {
  await db.questions.delete(question.id)
  for (const blobId of question.stemImages ?? []) {
    const rows = await db.questions.toArray()
    if (!rows.some((row) => row.stemImages?.includes(blobId))) {
      await db.blobs.delete(blobId)
    }
  }
}

/**
 * 从试卷移除题目：
 * - 小题：先从所属大题的 children 里摘掉，再按引用情况删除题目行；
 * - 大题：整组移出（大题 + 其下小题 / 非题目内容一起清理）；
 * - 顶层题：从 questionIds 移除。
 */
export async function removeQuestion(
  paperId: string,
  questionId: string,
): Promise<{ deletedRow: boolean }> {
  const paper = await findPaper(paperId)
  const target = await db.questions.get(questionId)
  const settings = { ...(paper.questionSettings ?? {}) }
  delete settings[questionId]

  // 情况 1：大题子项
  if (target?.parentId) {
    const group = await db.questions.get(target.parentId)
    if (group) {
      await questionsRepo.update(group.id, {
        children: (group.children ?? []).filter((id) => id !== questionId),
      })
    }
    await db.papers.update(paperId, { questionSettings: settings, updatedAt: Date.now() })
    if (await isQuestionReferenced(questionId)) return { deletedRow: false }
    await deleteQuestionRow(target)
    return { deletedRow: true }
  }

  // 情况 2 / 3：顶层题（可能是大题）
  const childIds = target && isGroupType(target.type) ? (target.children ?? []) : []
  for (const childId of childIds) delete settings[childId]
  await setQuestionIds(
    paperId,
    paper.questionIds.filter((id) => id !== questionId),
  )
  await db.papers.update(paperId, { questionSettings: settings, updatedAt: Date.now() })

  if (target && isGroupType(target.type)) {
    // 先清空大题 children，避免小题被判定为「仍被大题引用」
    await questionsRepo.update(target.id, { children: [] })
    const childRows = (await db.questions.bulkGet(childIds)).filter((row): row is Question => !!row)
    for (const child of childRows) {
      if (!(await isQuestionReferenced(child.id))) await deleteQuestionRow(child)
    }
  }

  if (await isQuestionReferenced(questionId)) return { deletedRow: false }
  if (target) await deleteQuestionRow(target)
  return { deletedRow: true }
}

/** 重排题目（只接受属于本试卷的 id，其余保留在末尾） */
export async function reorderQuestions(paperId: string, orderedIds: string[]): Promise<string[]> {
  const paper = await findPaper(paperId)
  const valid = new Set(paper.questionIds)
  const next = orderedIds.filter((id) => valid.has(id))
  for (const id of paper.questionIds) if (!next.includes(id)) next.push(id)
  await setQuestionIds(paperId, next)
  return next
}

/** 上移 / 下移一道题，返回新的顺序 */
export async function moveQuestion(
  paperId: string,
  questionId: string,
  direction: -1 | 1,
): Promise<string[]> {
  const paper = await findPaper(paperId)
  const ids = [...paper.questionIds]
  const index = ids.indexOf(questionId)
  if (index < 0) throw new Error('题目不在本试卷中')
  const target = index + direction
  if (target < 0 || target >= ids.length) return ids
  ;[ids[index], ids[target]] = [ids[target], ids[index]]
  await setQuestionIds(paperId, ids)
  return ids
}

/** 删除试卷：优先软删除试卷袋节点（可撤销），无节点时删除数据行 */
export async function deletePaper(
  paperId: string,
): Promise<{ nodeId: string | null; affectedIds: string[] }> {
  const node = await paperNode(paperId)
  if (node) {
    const snapshots = await vfs.trash([node.id])
    return { nodeId: node.id, affectedIds: snapshots.map((item) => item.id) }
  }
  await papersRepo.remove(paperId)
  return { nodeId: null, affectedIds: [] }
}

/** 记录「最近打开」 */
export async function markPaperOpened(paper: Paper): Promise<void> {
  await kvRepo.pushRecent({ type: 'paper', id: paper.id, title: paper.title })
}

/** 读取大题的子项（按大题 children 顺序，自动跳过已删除行） */
export async function getGroupChildren(groupId: string): Promise<Question[]> {
  const group = await db.questions.get(groupId)
  if (!group || !isGroupType(group.type)) return []
  const rows = await db.questions.bulkGet(group.children ?? [])
  return rows.filter((row): row is Question => !!row)
}

/** 重排大题内子项顺序（只接受属于该大题的 id） */
export async function reorderGroupChildren(
  paperId: string,
  groupId: string,
  orderedIds: string[],
): Promise<string[]> {
  await findPaper(paperId)
  const group = await db.questions.get(groupId)
  if (!group || !isGroupType(group.type)) throw new Error('大题不存在或已被删除')
  const current = group.children ?? []
  const valid = new Set(current)
  const next = orderedIds.filter((id) => valid.has(id))
  for (const id of current) if (!next.includes(id)) next.push(id)
  await questionsRepo.update(groupId, { children: next })
  await db.papers.update(paperId, { updatedAt: Date.now() })
  return next
}

/** 上移 / 下移大题内的一道小题，返回新顺序 */
export async function moveGroupChild(
  paperId: string,
  groupId: string,
  childId: string,
  direction: -1 | 1,
): Promise<string[]> {
  const children = await getGroupChildren(groupId)
  const ids = children.map((row) => row.id)
  const index = ids.indexOf(childId)
  if (index < 0) throw new Error('小题不在该大题中')
  const target = index + direction
  if (target < 0 || target >= ids.length) return ids
  ;[ids[index], ids[target]] = [ids[target], ids[index]]
  return reorderGroupChildren(paperId, groupId, ids)
}

/**
 * 题库 → 试卷：按题目快照新建行（不共享原题对象，避免两边改动互相影响）。
 * 大题会连同 children 一起重建。
 */
export async function importQuestionSnapshot(
  paperId: string,
  snapshot: Question,
  children: Question[] = [],
  parentGroupId?: string,
): Promise<Question> {
  const draft: QuestionDraft = {
    type: snapshot.type,
    subject: snapshot.subject,
    stem: snapshot.stem,
    stemImages: snapshot.stemImages,
    options: snapshot.options,
    blankCount: snapshot.blankCount,
    blankWidth: snapshot.blankWidth,
    blankShape: snapshot.blankShape,
    blankLines: snapshot.blankLines,
    answer: snapshot.answer,
    analysis: snapshot.analysis,
    score: snapshot.score,
    difficulty: snapshot.difficulty,
    tags: snapshot.tags,
    source: snapshot.source,
    aiGrading: snapshot.aiGrading,
    rubric: snapshot.rubric,
    wordLimit: snapshot.wordLimit,
  }
  const created = await addQuestion(
    paperId,
    draft,
    isUnscoredType(snapshot.type) ? { score: 0 } : { score: snapshot.score },
    parentGroupId,
  )
  if (isGroupType(snapshot.type) && children.length > 0) {
    for (const child of children) {
      await importQuestionSnapshot(paperId, child, [], created.id)
    }
  }
  return created
}

export const paperService = {
  createPaper,
  updatePaper,
  getPaper: (id: string) => db.papers.get(id),
  paperNode,
  getQuestions,
  getPaperItems,
  paperStats,
  effectiveScoring,
  addQuestion,
  updateQuestion,
  setQuestionScoring,
  getGroupChildren,
  reorderGroupChildren,
  moveGroupChild,
  importQuestionSnapshot,
  removeQuestion,
  reorderQuestions,
  moveQuestion,
  deletePaper,
  markOpened: markPaperOpened,
}
