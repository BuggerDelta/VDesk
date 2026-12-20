// 试卷 JSON 导出 / 导入（docs/01 P12/P13；D10 全量备份会复用这里的结构思路）
import { papersRepo, questionsRepo } from '@/core/db/repos'
import { db } from '@/core/db/schema'
import { paperService, createPaper } from '@/core/papers'
import type { Paper, PaperQuestionSetting, Question } from '@/core/types'

export const PAPER_EXPORT_FORMAT = 'vdesk-paper'
export const PAPER_EXPORT_VERSION = 1

export interface PaperExportPayload {
  format: typeof PAPER_EXPORT_FORMAT
  version: number
  exportedAt: number
  paper: Paper
  questions: Question[]
}

function stripPaper(paper: Paper): Paper {
  const { createdAt: _created, updatedAt: _updated, ...rest } = paper
  return { ...rest, createdAt: paper.createdAt, updatedAt: paper.updatedAt }
}

/** 生成可下载的试卷 JSON：试卷 + 全部题目（含分值配置） */
export async function exportPaperPayload(paperId: string): Promise<PaperExportPayload> {
  const paper = await paperService.getPaper(paperId)
  if (!paper) throw new Error('试卷不存在或已被删除')
  const questions = await paperService.getQuestions(paperId)
  return {
    format: PAPER_EXPORT_FORMAT,
    version: PAPER_EXPORT_VERSION,
    exportedAt: Date.now(),
    paper: stripPaper(paper),
    questions,
  }
}

export function paperJsonFileName(paper: Pick<Paper, 'title'>): string {
  const safe = paper.title.replace(/[\\/:*?"<>|]/g, ' ').trim() || '试卷'
  return `${safe}.vdesk-paper.json`
}

/** 触发浏览器下载 */
export async function downloadPaperJson(paperId: string): Promise<string> {
  const payload = await exportPaperPayload(paperId)
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = paperJsonFileName(payload.paper)
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return link.download
}

/** 解析并校验导入文件内容 */
export function parsePaperPayload(text: string): PaperExportPayload {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('文件不是合法的 JSON')
  }
  if (!raw || typeof raw !== 'object') throw new Error('文件内容格式不正确')
  const payload = raw as Partial<PaperExportPayload>
  if (payload.format !== PAPER_EXPORT_FORMAT) {
    throw new Error('不是 VDesk 试卷文件（format 不匹配）')
  }
  if (!payload.paper || typeof payload.paper !== 'object' || !payload.paper.title) {
    throw new Error('文件缺少试卷信息')
  }
  if (!Array.isArray(payload.questions) || payload.questions.length === 0) {
    throw new Error('文件里没有题目')
  }
  return {
    format: PAPER_EXPORT_FORMAT,
    version: payload.version ?? 1,
    exportedAt: payload.exportedAt ?? Date.now(),
    paper: payload.paper as Paper,
    questions: payload.questions as Question[],
  }
}

/**
 * 导入试卷：为每道题创建独立副本（新 id），避免与现有题目/其它试卷互相影响。
 * 返回新试卷 id 与题目数量。
 */
export async function importPaperPayload(
  payload: PaperExportPayload,
  folderId: string | null,
): Promise<{ paper: Paper; questionCount: number }> {
  const { paper: sourcePaper, questions: sourceQuestions } = payload
  const created = await createPaper({
    title: sourcePaper.title || '导入的试卷',
    subject: sourcePaper.subject || '其他',
    kind: sourcePaper.kind === 'exam' ? 'exam' : 'homework',
    durationMin: sourcePaper.durationMin,
    description: sourcePaper.description,
    tags: sourcePaper.tags,
    folderId,
  })

  const idMap = new Map<string, string>()
  for (const question of sourceQuestions) {
    const row = await questionsRepo.create({
      type: question.type,
      subject: question.subject,
      stem: question.stem,
      stemImages: question.stemImages ?? [],
      options: question.options,
      blankCount: question.blankCount,
      blankWidth: question.blankWidth,
      blankShape: question.blankShape,
      blankLines: question.blankLines,
      answer: question.answer ?? '',
      analysis: question.analysis,
      score: question.score ?? 5,
      difficulty: question.difficulty ?? 3,
      tags: question.tags ?? [],
      source: question.source,
      aiGrading: question.aiGrading ?? false,
      rubric: question.rubric,
    })
    idMap.set(question.id, row.id)
  }

  const questionIds = sourceQuestions
    .map((question) => idMap.get(question.id))
    .filter((id): id is string => !!id)
  const questionSettings: Record<string, PaperQuestionSetting> = {}
  const sourceSettings = sourcePaper.questionSettings ?? {}
  for (const [oldId, setting] of Object.entries(sourceSettings)) {
    const newId = idMap.get(oldId)
    if (newId) questionSettings[newId] = setting
  }
  // 没有配置的题目回退到题目默认分值
  for (const question of sourceQuestions) {
    const newId = idMap.get(question.id)
    if (newId && !questionSettings[newId]) {
      questionSettings[newId] = { score: question.score ?? 5 }
    }
  }

  await papersRepo.update(created.paper.id, { questionIds, questionSettings })
  const paper = (await papersRepo.get(created.paper.id)) ?? created.paper
  return { paper, questionCount: questionIds.length }
}

export const paperJsonService = {
  exportPaperPayload,
  downloadPaperJson,
  parsePaperPayload,
  importPaperPayload,
  paperJsonFileName,
}

/** 供全量备份复用的导出器（D10） */
export async function exportAllPapersPayload(): Promise<PaperExportPayload[]> {
  const papers = await papersRepo.list()
  const result: PaperExportPayload[] = []
  for (const paper of papers) {
    result.push(await exportPaperPayload(paper.id))
  }
  return result
}
