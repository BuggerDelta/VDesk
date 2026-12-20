import { nanoid } from 'nanoid'
import { db } from '../schema'
import { todayStr } from '@/core/utils/date'
import {
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_MODEL_ID,
  DEFAULT_AI_TEMPERATURE,
  normalizeAiSettings,
} from '@/core/ai/models'
import type {
  Paper, Question, Note, WrongItem, PlanItem, AppSettings, RecentOpened,
  OpLog, ChatSession, ChatMessage, QuestionType, BankItem, PermissionMode, ToolPackId,
} from '@/core/types'
import { normalizePermissionMode, TOOL_PACK_IDS } from '@/core/ai/permission'

const now = () => Date.now()

export const SUBJECTS = [
  '语文', '数学', '英语', '物理', '化学', '生物', '政治', '历史', '地理', '其他',
]

const TOOL_PACK_SET = new Set<string>(TOOL_PACK_IDS)

/** 归一化权限字段：permissionMode 优先，旧版 confirmWrites 兜底，并保持两字段镜像 */
function withPermission(ai: AppSettings['ai']): AppSettings['ai'] {
  const permissionMode = normalizePermissionMode(ai.permissionMode, ai.confirmWrites)
  const disabledPacks = Array.from(
    new Set((ai.disabledPacks ?? []).filter((pack): pack is ToolPackId => TOOL_PACK_SET.has(pack))),
  )
  return { ...ai, permissionMode, confirmWrites: permissionMode === 'restricted', disabledPacks }
}

export const DEFAULT_SETTINGS: AppSettings = {
  ai: {
    baseUrl: DEFAULT_AI_BASE_URL,
    apiKey: '',
    model: DEFAULT_AI_MODEL,
    temperature: DEFAULT_AI_TEMPERATURE,
    // 显式开关：默认关闭；未配置 API Key 时 agent 会自动走演示模式（!apiKey || demoMode）
    demoMode: false,
    // 权限四档默认「默认权限」：小改自动执行，危险 / 批量操作仍需审批
    permissionMode: 'default',
    // 兼容旧版字段：与 permissionMode 保持镜像（true ↔ restricted）
    confirmWrites: false,
    vision: false,
    // 思考强度：默认高（请求体下发 reasoning_effort: high）
    reasoningEffort: 'high',
    models: [
      {
        id: DEFAULT_AI_MODEL_ID,
        name: 'DeepSeek Chat',
        baseUrl: DEFAULT_AI_BASE_URL,
        apiKey: '',
        model: DEFAULT_AI_MODEL,
        temperature: DEFAULT_AI_TEMPERATURE,
        vision: false,
      },
    ],
    activeModelId: DEFAULT_AI_MODEL_ID,
  },
  ui: { theme: 'paper', viewMode: {}, fontSize: 15 },
  subjects: SUBJECTS,
}

export const papersRepo = {
  async list(filter?: { subject?: string; kind?: string; keyword?: string }) {
    let rows = await db.papers.toArray()
    if (filter?.subject) rows = rows.filter((p) => p.subject === filter.subject)
    if (filter?.kind) rows = rows.filter((p) => p.kind === filter.kind)
    if (filter?.keyword) rows = rows.filter((p) => p.title.includes(filter.keyword as string))
    return rows.sort((a, b) => b.updatedAt - a.updatedAt)
  },
  async get(id: string) { return db.papers.get(id) },
  async create(input: Partial<Paper> & { title: string; subject: string }) {
    const t = now()
    const paper: Paper = {
      id: nanoid(),
      title: input.title,
      subject: input.subject,
      kind: input.kind ?? 'homework',
      questionIds: input.questionIds ?? [],
      durationMin: input.durationMin,
      description: input.description,
      tags: input.tags ?? [],
      createdAt: t,
      updatedAt: t,
    }
    await db.papers.put(paper)
    return paper
  },
  async update(id: string, patch: Partial<Paper>) {
    await db.papers.update(id, { ...patch, updatedAt: now() })
  },
  async remove(id: string) {
    await db.papers.delete(id)
    const nodes = await db.nodes.toArray()
    const hit = nodes.find((n) => n.paperId === id)
    if (hit) await db.nodes.delete(hit.id)
  },
}

export const questionsRepo = {
  async list(filter?: { subject?: string; type?: QuestionType; tags?: string[]; keyword?: string; limit?: number }) {
    let rows = await db.questions.toArray()
    if (filter?.subject) rows = rows.filter((q) => q.subject === filter.subject)
    if (filter?.type) rows = rows.filter((q) => q.type === filter.type)
    const wantTags = filter?.tags
    if (wantTags?.length) rows = rows.filter((q) => q.tags.some((t) => wantTags.includes(t)))
    if (filter?.keyword) rows = rows.filter((q) => q.stem.includes(filter.keyword as string))
    rows.sort((a, b) => b.updatedAt - a.updatedAt)
    return filter?.limit ? rows.slice(0, filter.limit) : rows
  },
  async get(id: string) { return db.questions.get(id) },
  async create(input: Partial<Question> & { type: QuestionType; subject: string; stem: string }) {
    const t = now()
    const q: Question = {
      id: nanoid(),
      type: input.type,
      subject: input.subject,
      stem: input.stem,
      stemImages: input.stemImages ?? [],
      options: input.options,
      blankCount: input.blankCount,
      blankWidth: input.blankWidth,
      blankShape: input.blankShape,
      blankLines: input.blankLines,
      answer: input.answer ?? '',
      analysis: input.analysis,
      score: input.score ?? 5,
      difficulty: input.difficulty ?? 3,
      tags: input.tags ?? [],
      source: input.source,
      aiGrading: input.aiGrading ?? false,
      rubric: input.rubric,
      wordLimit: input.wordLimit,
      children: input.children ?? undefined,
      parentId: input.parentId ?? undefined,
      createdAt: t,
      updatedAt: t,
    }
    await db.questions.put(q)
    return q
  },
  async update(id: string, patch: Partial<Question>) {
    await db.questions.update(id, { ...patch, updatedAt: now() })
  },
  async remove(id: string) { await db.questions.delete(id) },
}

export const notesRepo = {
  async list(filter?: { keyword?: string; tags?: string[] }) {
    let rows = await db.notes.toArray()
    if (filter?.keyword) {
      const k = filter.keyword
      rows = rows.filter((n) => n.title.includes(k) || n.content.includes(k))
    }
    const wantTags = filter?.tags
    if (wantTags?.length) rows = rows.filter((n) => n.tags.some((t) => wantTags.includes(t)))
    return rows.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updatedAt - a.updatedAt)
  },
  async get(id: string) { return db.notes.get(id) },
  async create(input: Partial<Note> & { title: string; content: string }) {
    const t = now()
    const note: Note = {
      id: nanoid(),
      title: input.title,
      content: input.content,
      tags: input.tags ?? [],
      pinned: input.pinned ?? false,
      createdAt: t,
      updatedAt: t,
    }
    await db.notes.put(note)
    return note
  },
  async update(id: string, patch: Partial<Note>) {
    await db.notes.update(id, { ...patch, updatedAt: now() })
  },
  async remove(id: string) { await db.notes.delete(id) },
}

export const wrongRepo = {
  async list(filter?: { subject?: string; mastery?: number; tags?: string[]; keyword?: string }) {
    let rows = await db.wrongItems.toArray()
    if (filter?.subject) rows = rows.filter((w) => w.subject === filter.subject)
    if (filter?.mastery !== undefined) rows = rows.filter((w) => w.mastery === filter.mastery)
    const wantTags = filter?.tags
    if (wantTags?.length) rows = rows.filter((w) => w.tags.some((t) => wantTags.includes(t)))
    return rows.sort((a, b) => b.createdAt - a.createdAt)
  },
  async get(id: string) { return db.wrongItems.get(id) },
  async add(input: { questionId: string; subject: string; myAnswer?: string; note?: string; tags?: string[]; attemptId?: string }) {
    const t = now()
    const item: WrongItem = {
      id: nanoid(),
      questionId: input.questionId,
      subject: input.subject,
      myAnswer: input.myAnswer,
      note: input.note,
      tags: input.tags ?? [],
      mastery: 0,
      reviewCount: 0,
      nextReviewAt: t,
      attemptId: input.attemptId,
      createdAt: t,
      updatedAt: t,
    }
    await db.wrongItems.put(item)
    return item
  },
  async update(id: string, patch: Partial<WrongItem>) {
    await db.wrongItems.update(id, { ...patch, updatedAt: now() })
  },
  async remove(ids: string[]) { await db.wrongItems.bulkDelete(ids) },
  async stats() {
    const rows = await db.wrongItems.toArray()
    return {
      total: rows.length,
      unmastered: rows.filter((w) => w.mastery === 0).length,
      reviewToday: rows.filter((w) => w.mastery < 2 && (w.nextReviewAt ?? 0) <= now()).length,
    }
  },
}

export const plansRepo = {
  async byDate(date: string) {
    const rows = await db.plans.where('date').equals(date).toArray()
    return rows.sort((a, b) => Number(b.priority === 'high') - Number(a.priority === 'high'))
  },
  async range(from: string, to: string) {
    const rows = await db.plans.toArray()
    return rows.filter((p) => p.date >= from && p.date <= to)
  },
  async add(input: Partial<PlanItem> & { title: string; date: string }) {
    const t = now()
    const item: PlanItem = {
      id: nanoid(),
      title: input.title,
      date: input.date,
      done: false,
      priority: input.priority ?? 'normal',
      subject: input.subject,
      note: input.note,
      source: input.source ?? 'user',
      createdAt: t,
      updatedAt: t,
    }
    await db.plans.put(item)
    return item
  },
  async update(id: string, patch: Partial<PlanItem>) {
    await db.plans.update(id, { ...patch, updatedAt: now() })
  },
  async remove(id: string) { await db.plans.delete(id) },
}

export const settingsRepo = {
  async get(): Promise<AppSettings> {
    const row = await db.settings.get('app')
    if (!row) return DEFAULT_SETTINGS
    const stored = row.value as Partial<AppSettings>
    const merged: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...stored,
      // ai 需要深合并：旧版数据没有 models / activeModelId，不能直接覆盖默认值
      ai: { ...DEFAULT_SETTINGS.ai, ...(stored.ai ?? {}) },
    }
    return { ...merged, ai: normalizeAiSettings(withPermission(merged.ai)) }
  },
  async save(patch: Partial<AppSettings>) {
    const current = await settingsRepo.get()
    const merged: AppSettings = {
      ...current,
      ...patch,
      ai: { ...current.ai, ...(patch.ai ?? {}) },
    }
    const next: AppSettings = { ...merged, ai: normalizeAiSettings(withPermission(merged.ai)) }
    await db.settings.put({ key: 'app', value: next })
    return next
  },
}

export const kvRepo = {
  async get<T>(key: string, fallback: T): Promise<T> {
    const row = await db.kv.get(key)
    return row ? (row.value as T) : fallback
  },
  async set(key: string, value: unknown) {
    await db.kv.put({ key, value })
  },
  async pushRecent(item: Omit<RecentOpened, 'ts'>) {
    const list = await kvRepo.get<RecentOpened[]>('recentOpened', [])
    const next = [{ ...item, ts: now() }, ...list.filter((x) => !(x.type === item.type && x.id === item.id))].slice(0, 8)
    await kvRepo.set('recentOpened', next)
    return next
  },
  async recent() {
    return kvRepo.get<RecentOpened[]>('recentOpened', [])
  },
}

export const oplogRepo = {
  async add(log: Omit<OpLog, 'id'>) {
    const row: OpLog = { ...log, id: nanoid() }
    await db.opLogs.put(row)
    return row
  },
  async get(id: string) {
    return db.opLogs.get(id)
  },
  async list(options: number | { chatId?: string; limit?: number } = 50) {
    const conf = typeof options === 'number' ? { limit: options } : options
    const limit = conf.limit ?? 50
    const rows = await db.opLogs.orderBy('ts').reverse().limit(limit).toArray()
    const filtered = conf.chatId ? rows.filter((row) => row.chatId === conf.chatId) : rows
    return filtered
  },
  async markUndone(id: string) { await db.opLogs.update(id, { undone: true }) },
}

export const chatsRepo = {
  async list() { return (await db.chats.toArray()).sort((a, b) => b.updatedAt - a.updatedAt) },
  async get(id: string) { return db.chats.get(id) },
  async create(title = '新对话') {
    const t = now()
    const chat: ChatSession = { id: nanoid(), title, createdAt: t, updatedAt: t }
    await db.chats.put(chat)
    return chat
  },
  async update(id: string, patch: Partial<ChatSession>) {
    await db.chats.update(id, { ...patch, updatedAt: now() })
  },
  async messages(chatId: string) {
    return db.messages.where('chatId').equals(chatId).sortBy('ts')
  },
  async addMessage(msg: Omit<ChatMessage, 'id'>) {
    const row: ChatMessage = { ...msg, id: nanoid() }
    await db.messages.put(row)
    return row
  },
  async updateMessage(id: string, patch: Partial<ChatMessage>) {
    await db.messages.update(id, patch)
  },
  async remove(chatId: string) {
    await db.messages.where('chatId').equals(chatId).delete()
    await db.chats.delete(chatId)
  },
}

export const bankRepo = {
  async list(filter: { subject?: string; type?: QuestionType; keyword?: string; tag?: string } = {}): Promise<BankItem[]> {
    const rows = await db.bankItems.toArray()
    const keyword = filter.keyword?.trim().toLowerCase()
    return rows
      .filter((row) => (filter.subject ? row.subject === filter.subject : true))
      .filter((row) => (filter.type ? row.type === filter.type : true))
      .filter((row) => (filter.tag ? row.tags.includes(filter.tag) : true))
      .filter((row) =>
        keyword
          ? row.stemPreview.toLowerCase().includes(keyword) || row.tags.some((tag) => tag.toLowerCase().includes(keyword))
          : true,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
  },
  async get(id: string) {
    return db.bankItems.get(id)
  },
  async findByOrigin(originQuestionId: string) {
    if (!originQuestionId) return undefined
    // originQuestionId 未建索引（题库规模小，全表扫描足够），用 filter 避免 IndexedDB 索引依赖
    return db.bankItems.filter(item => item.originQuestionId === originQuestionId).first()
  },
  async create(input: Omit<BankItem, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): Promise<BankItem> {
    const t = now()
    const row: BankItem = { ...input, id: input.id ?? nanoid(), createdAt: t, updatedAt: t }
    await db.bankItems.put(row)
    return row
  },
  async update(id: string, patch: Partial<BankItem>) {
    await db.bankItems.update(id, { ...patch, updatedAt: now() })
    return db.bankItems.get(id)
  },
  async remove(ids: string[]) {
    await db.bankItems.bulkDelete(ids)
  },
  async stats() {
    const rows = await db.bankItems.toArray()
    const bySubject: Record<string, number> = {}
    const byType: Record<string, number> = {}
    for (const row of rows) {
      bySubject[row.subject] = (bySubject[row.subject] ?? 0) + 1
      byType[row.type] = (byType[row.type] ?? 0) + 1
    }
    return { total: rows.length, bySubject, byType }
  },
}

export async function getDeskStats() {
  const [nodes, papers, wrong, notes, plans] = await Promise.all([
    db.nodes.toArray(), db.papers.count(), db.wrongItems.toArray(), db.notes.count(),
    plansRepo.byDate(todayStr()),
  ])
  const live = nodes.filter((n) => !n.deletedAt && !n.id.startsWith('root:'))
  return {
    resourceFiles: live.filter((n) => n.scope === 'resource').length,
    papers,
    wrongTotal: wrong.length,
    wrongUnmastered: wrong.filter((w) => w.mastery === 0).length,
    wrongDueToday: wrong.filter((w) => w.mastery < 2 && (w.nextReviewAt ?? 0) <= Date.now()).length,
    notes,
    plansToday: plans.length,
    plansDone: plans.filter((p) => p.done).length,
  }
}
