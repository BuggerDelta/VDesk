// 全局搜索（docs/01 V5 / docs/05 §7）：Ctrl+K 跨模块检索资料夹文件、试卷、题目、笔记。
// 打开面板时一次性把索引读入内存，输入时在本地做子串匹配；本地单用户数据量下足够快。
import { db } from '@/core/db/schema'
import type { Note, Paper, Question, RecentOpened, VNode } from '@/core/types'
import { questionTypeLabel, stemPreview } from '@/core/utils/questions'

export type SearchKind = 'folder' | 'file' | 'paper' | 'question' | 'note'

export interface SearchHit {
  id: string
  kind: SearchKind
  title: string
  subtitle: string
  score: number
  updatedAt: number
  node?: VNode
  paper?: Paper
  question?: Question
  note?: Note
  /** 题目所属试卷（用于「打开所属试卷」） */
  paperId?: string
}

export interface SearchIndex {
  nodes: VNode[]
  papers: Paper[]
  questions: Question[]
  notes: Note[]
  nodeById: Map<string, VNode>
  paperById: Map<string, Paper>
  questionPaper: Map<string, string>
}

export interface SearchOptions {
  /** 每类最多返回条数，默认 6 */
  perKind?: number
  /** 总条数上限，默认 30 */
  total?: number
}

function isRoot(node: VNode): boolean {
  return node.id.startsWith('root:')
}

/** 构建内存索引：只在面板打开时调用一次 */
export async function buildSearchIndex(): Promise<SearchIndex> {
  const [nodes, papers, questions, notes] = await Promise.all([
    db.nodes.toArray(),
    db.papers.toArray(),
    db.questions.toArray(),
    db.notes.toArray(),
  ])
  const nodeById = new Map<string, VNode>()
  for (const node of nodes) nodeById.set(node.id, node)
  const paperById = new Map<string, Paper>()
  for (const paper of papers) paperById.set(paper.id, paper)
  const questionPaper = new Map<string, string>()
  for (const paper of papers) {
    for (const questionId of paper.questionIds) {
      if (!questionPaper.has(questionId)) questionPaper.set(questionId, paper.id)
    }
  }
  return {
    nodes: nodes.filter((node) => !node.deletedAt && !isRoot(node)),
    papers,
    questions,
    notes,
    nodeById,
    paperById,
    questionPaper,
  }
}

/** 从节点向上拼出目录路径，用于结果副标题 */
function folderPath(index: SearchIndex, node: VNode): string {
  const parts: string[] = []
  let cursor = node.parentId ? index.nodeById.get(node.parentId) : undefined
  let guard = 0
  while (cursor && guard < 50) {
    if (!isRoot(cursor)) parts.unshift(cursor.name)
    cursor = cursor.parentId ? index.nodeById.get(cursor.parentId) : undefined
    guard += 1
  }
  return parts.length > 0 ? parts.join(' / ') : '根目录'
}

function dateLabel(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => (n < 10 ? '0' + n : String(n))
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

function textScore(text: string | undefined, query: string): number {
  if (!text) return 0
  const value = text.toLocaleLowerCase()
  if (value === query) return 100
  if (value.startsWith(query)) return 85
  if (value.includes(query)) return 65
  return 0
}

/** 标题命中优先；标题不中时按次要字段降权计分 */
function multiScore(query: string, primary: string | undefined, secondary: Array<string | undefined>): number {
  const base = textScore(primary, query)
  if (base > 0) return base + 5
  let extra = 0
  for (const field of secondary) {
    const score = textScore(field, query)
    if (score > extra) extra = score
  }
  return extra > 0 ? Math.round(extra * 0.5) : 0
}

const KIND_ORDER: SearchKind[] = ['folder', 'file', 'paper', 'question', 'note']

/** 在索引上执行检索；返回按相关度排序、每类数量受控的结果 */
export function searchAll(index: SearchIndex, rawQuery: string, options: SearchOptions = {}): SearchHit[] {
  const query = rawQuery.trim().toLocaleLowerCase()
  if (!query) return []
  const perKind = options.perKind ?? 6
  const total = options.total ?? 30
  const buckets: Record<SearchKind, SearchHit[]> = { folder: [], file: [], paper: [], question: [], note: [] }

  for (const node of index.nodes) {
    const score = multiScore(query, node.name, [node.tags ? node.tags.join(' ') : undefined, node.note])
    if (score <= 0) continue
    const kind: SearchKind = node.kind === 'folder' ? 'folder' : 'file'
    const paper = node.paperId ? index.paperById.get(node.paperId) : undefined
    buckets[kind].push({
      id: node.id,
      kind,
      score,
      updatedAt: node.updatedAt,
      node,
      title: node.name,
      subtitle:
        (node.kind === 'folder' ? '文件夹' : paper ? '试卷：' + paper.title : '文件') +
        ' · ' +
        folderPath(index, node),
    })
  }

  for (const paper of index.papers) {
    const score = multiScore(query, paper.title, [
      paper.description,
      paper.subject,
      paper.tags ? paper.tags.join(' ') : undefined,
    ])
    if (score <= 0) continue
    buckets.paper.push({
      id: paper.id,
      kind: 'paper',
      score,
      updatedAt: paper.updatedAt,
      paper,
      title: paper.title,
      subtitle:
        paper.subject + ' · ' + (paper.kind === 'exam' ? '试卷' : '作业') + ' · ' + paper.questionIds.length + ' 题',
    })
  }

  for (const question of index.questions) {
    const score = multiScore(query, question.stem, [
      question.tags ? question.tags.join(' ') : undefined,
      question.source,
    ])
    if (score <= 0) continue
    const paperId = index.questionPaper.get(question.id)
    const paper = paperId ? index.paperById.get(paperId) : undefined
    buckets.question.push({
      id: question.id,
      kind: 'question',
      score,
      updatedAt: question.updatedAt,
      question,
      paperId,
      paper,
      title: stemPreview(question.stem, 70) || '（空题干）',
      subtitle:
        question.subject +
        ' · ' +
        questionTypeLabel(question.type) +
        (paper ? ' · ' + paper.title : '') +
        (question.source ? ' · ' + question.source : ''),
    })
  }

  for (const note of index.notes) {
    const score = multiScore(query, note.title, [note.content, note.tags ? note.tags.join(' ') : undefined])
    if (score <= 0) continue
    buckets.note.push({
      id: note.id,
      kind: 'note',
      score,
      updatedAt: note.updatedAt,
      note,
      title: note.title.trim() || '无标题笔记',
      subtitle: '笔记 · 更新于 ' + dateLabel(note.updatedAt),
    })
  }

  const merged: SearchHit[] = []
  for (const kind of KIND_ORDER) {
    const rows = buckets[kind]
      .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
      .slice(0, perKind)
    merged.push(...rows)
  }
  return merged.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt).slice(0, total)
}

/** 把「最近打开」映射为可点击结果（题目 / 错题类型暂不索引） */
export function recentToHits(index: SearchIndex, recents: RecentOpened[]): SearchHit[] {
  const hits: SearchHit[] = []
  for (const item of recents) {
    if (item.type === 'resource') {
      const node = index.nodeById.get(item.id)
      if (!node || node.deletedAt) continue
      const kind: SearchKind = node.kind === 'folder' ? 'folder' : 'file'
      hits.push({
        id: node.id,
        kind,
        title: node.name,
        subtitle: '最近打开 · ' + folderPath(index, node),
        score: 0,
        updatedAt: node.updatedAt,
        node,
      })
    } else if (item.type === 'paper') {
      const paper = index.paperById.get(item.id)
      if (!paper) continue
      hits.push({
        id: paper.id,
        kind: 'paper',
        title: paper.title,
        subtitle: '最近打开 · 试卷',
        score: 0,
        updatedAt: paper.updatedAt,
        paper,
      })
    } else if (item.type === 'note') {
      const note = index.notes.find((row) => row.id === item.id)
      if (!note) continue
      hits.push({
        id: note.id,
        kind: 'note',
        title: note.title.trim() || '无标题笔记',
        subtitle: '最近打开 · 笔记',
        score: 0,
        updatedAt: note.updatedAt,
        note,
      })
    }
  }
  return hits.slice(0, 8)
}
