// 题库领域服务（0.3.7 / D31）
// 题库保存题目「快照」：从题库组卷时按快照新建行，原题后续修改不会污染题库。
import { nanoid } from 'nanoid'
import { db } from '@/core/db/schema'
import { bankRepo } from '@/core/db/repos'
import { importQuestionSnapshot, paperService } from '@/core/papers'
import { isGroupType, stemPreview } from '@/core/utils/questions'

function now() {
  return Date.now()
}
import type { BankItem, Question, QuestionType } from '@/core/types'

export interface BankFilter {
  subject?: string
  type?: QuestionType
  keyword?: string
  tag?: string
}

export interface BankAddResult {
  item: BankItem
  /** 同一来源题已经入过库 */
  duplicate: boolean
}

/** 深拷贝一道题及其大题子项，重新分配 id（快照与来源题彻底解耦） */
function cloneSnapshot(root: Question, children: Question[]): Question[] {
  const childIds = children.map(() => nanoid())
  const rootCopy: Question = {
    ...root,
    id: nanoid(),
    children: isGroupType(root.type) ? childIds : undefined,
    parentId: undefined,
    createdAt: now(),
    updatedAt: now(),
  }
  const childCopies = children.map((child, index) => ({
    ...child,
    id: childIds[index]!,
    parentId: rootCopy.id,
    children: undefined,
    createdAt: now(),
    updatedAt: now(),
  }))
  return [rootCopy, ...childCopies]
}

export function bankItemPreview(item: BankItem): string {
  return item.stemPreview
}

/**
 * 把一道题（含大题子项）收入题库。
 * 传入 originQuestionId 时用于去重：同一来源题重复入库会直接返回已有条目。
 */
export async function addQuestionToBank(
  root: Question,
  options: { children?: Question[]; source?: string } = {},
): Promise<BankAddResult> {
  const existing = root.id ? await bankRepo.findByOrigin(root.id) : undefined
  if (existing) return { item: existing, duplicate: true }

  const children = isGroupType(root.type)
    ? options.children ??
      (await db.questions.bulkGet(root.children ?? [])).filter((row): row is Question => !!row)
    : []
  const questions = cloneSnapshot(root, children)
  const item = await bankRepo.create({
    subject: root.subject,
    type: root.type,
    questions,
    stemPreview: stemPreview(root.stem, 60),
    tags: root.tags ?? [],
    source: options.source ?? '手动入库',
    originQuestionId: root.id,
  })
  return { item, duplicate: false }
}

/** 批量入库：按顶层题逐个收入（大题连同子项） */
export async function addQuestionsToBank(
  questions: Question[],
  options: { source?: string } = {},
): Promise<{ added: number; duplicates: number }> {
  let added = 0
  let duplicates = 0
  for (const question of questions) {
    const result = await addQuestionToBank(question, options)
    if (result.duplicate) duplicates += 1
    else added += 1
  }
  return { added, duplicates }
}

/** 试卷全部题目入库（大题自动带上子项） */
export async function addPaperToBank(
  paperId: string,
  options: { source?: string } = {},
): Promise<{ added: number; duplicates: number }> {
  const top = await paperService.getQuestions(paperId)
  return addQuestionsToBank(top, options)
}

export async function listBank(filter: BankFilter = {}): Promise<BankItem[]> {
  return bankRepo.list(filter)
}

export async function getBankItem(id: string): Promise<BankItem | undefined> {
  return bankRepo.get(id)
}

export async function updateBankItem(
  id: string,
  patch: { subject?: string; tags?: string[]; source?: string },
): Promise<BankItem | undefined> {
  return bankRepo.update(id, patch)
}

export async function removeBankItems(ids: string[]): Promise<void> {
  await bankRepo.remove(ids)
}

/** 题库 → 试卷：按快照新建题目行（大题连同子项一起重建） */
export async function importBankItemToPaper(
  paperId: string,
  itemId: string,
  parentGroupId?: string,
): Promise<Question | null> {
  const item = await bankRepo.get(itemId)
  if (!item) return null
  const [root, ...children] = item.questions
  if (!root) return null
  return importQuestionSnapshot(paperId, root, children, parentGroupId)
}

export async function bankStats() {
  return bankRepo.stats()
}

export const bankService = {
  addQuestionToBank,
  addQuestionsToBank,
  addPaperToBank,
  listBank,
  getBankItem,
  updateBankItem,
  removeBankItems,
  importBankItemToPaper,
  bankStats,
}
