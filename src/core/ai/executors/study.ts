// 笔记本与计划工具（docs/04 §2.5 §2.6）：note_list / note_get / note_create / note_update /
// note_delete / note_append / plan_list / plan_add / plan_update / plan_delete / plan_generate
// 与 UI 共用 core/notes 与 core/db/repos；写操作记录 OpLog（含 undoPlan 快照与中文摘要）。
import { db } from '@/core/db/schema'
import { plansRepo, wrongRepo } from '@/core/db/repos'
import { createNote, deleteNote, getNote, listNotes, noteWordCount, updateNote } from '@/core/notes'
import { bbcodeToPlainText } from '@/core/bbcode'
import type { Note, PlanItem } from '@/core/types'
import {
  fail,
  invalid,
  ok,
  readBool,
  readNumber,
  readObject,
  readString,
  readStringArray,
  recordOp,
  withOp,
  type DbTable,
  type UndoPlan,
} from './shared'
import type { ToolDef } from '../types'

const MAX_LIST = 50
const DEFAULT_NOTE_LIMIT = 20
const NOTE_HINT = '先调用 note_list 获取有效 id'
const PLAN_HINT = '先调用 plan_list 获取有效 id'
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function iso(ts?: number): string | null {
  return ts ? new Date(ts).toISOString() : null
}

function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false
  // 按本地日历校验，不能用 toISOString（东八区会把 00:00 转成前一天，导致合法日期被拒）
  const parts = value.split('-').map((part) => Number(part))
  const year = parts[0] ?? 0
  const month = parts[1] ?? 0
  const day = parts[2] ?? 0
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

/** 日期加减（按本地日历，避免 UTC 偏移） */
function dateAdd(date: string, days: number): string {
  const parts = date.split('-').map((part) => Number(part))
  const value = new Date(parts[0], parts[1] - 1, parts[2] + days)
  const pad = (n: number) => String(n).padStart(2, '0')
  return value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate())
}

function plainPreview(content: string, maxLength = 60): string {
  const text = bbcodeToPlainText(content ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > maxLength ? text.slice(0, maxLength) + '…' : text
}

function noteWord(note: Note): number {
  return note.wordCount ?? noteWordCount(note.content)
}

/** 撤销计划：新建类 -> 删除新建实体 */
function undoCreate(table: DbTable, ids: string[]): UndoPlan {
  return { actions: [{ kind: 'delete', table, ids }] }
}

/** 撤销计划：修改 / 删除类 -> 用旧行覆盖回去 */
function undoRestore(table: DbTable, rows: unknown[]): UndoPlan {
  return { actions: [{ kind: 'restore', table, rows: rows as Array<Record<string, unknown>> }] }
}

function noteSummary(note: Note) {
  return {
    id: note.id,
    title: note.title,
    tags: note.tags,
    pinned: note.pinned,
    wordCount: noteWord(note),
    preview: plainPreview(note.content, 60),
    updatedAt: iso(note.updatedAt),
  }
}

const PRIORITY_RANK: Record<PlanItem['priority'], number> = { high: 0, normal: 1, low: 2 }

function planSummary(plan: PlanItem) {
  return {
    id: plan.id,
    title: plan.title,
    date: plan.date,
    done: plan.done,
    priority: plan.priority,
    subject: plan.subject ?? null,
    note: plan.note ? plainPreview(plan.note, 60) : null,
    source: plan.source,
  }
}

interface PlanCandidate {
  title: string
  date: string
  priority: PlanItem['priority']
  subject?: string
  note?: string
}

export const studyTools: ToolDef[] = [
  {
    name: 'note_list',
    description:
      '查询笔记列表，返回摘要（id / 标题 / 标签 / 字数 / 正文预览）。可按关键词与标签筛选，最多返回 50 条，默认 20 条。预览已去掉 BBCode 标签；完整正文（BBCode 原文）请用 note_get 读取。',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '关键词，匹配标题 / 正文 / 标签' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '标签筛选，需同时包含全部给定标签',
        },
        limit: {
          type: 'number',
          minimum: 1,
          maximum: MAX_LIST,
          default: DEFAULT_NOTE_LIMIT,
          description: '返回条数，1–50，默认 20',
        },
      },
    },
    risk: 'read',
    run: async (args) => {
      const keyword = readString(args, 'keyword')
      const tags = readStringArray(args, 'tags')
      const limitRaw = readNumber(args, 'limit')
      let limit = DEFAULT_NOTE_LIMIT
      if (limitRaw !== undefined) {
        if (!Number.isInteger(limitRaw) || limitRaw < 1) {
          return invalid('limit 必须是 ≥1 的整数', '取值范围 1–' + MAX_LIST)
        }
        limit = Math.min(MAX_LIST, limitRaw)
      }
      const rows = await listNotes({ keyword })
      const filtered = tags?.length
        ? rows.filter((note) => tags.every((tag) => note.tags.includes(tag)))
        : rows
      const items = filtered.slice(0, limit).map(noteSummary)
      return ok({
        total: filtered.length,
        count: filtered.length,
        shown: items.length,
        limit,
        items,
        ...(filtered.length > items.length
          ? { truncated: true, hint: '还有 ' + (filtered.length - items.length) + ' 条未返回，可用关键词 / 标签缩小范围' }
          : {}),
      })
    },
  },
  {
    name: 'note_get',
    description: '读取一篇笔记的完整内容（BBCode 原文）与元信息（标签 / 置顶 / 字数 / 更新时间）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '笔记 id，可从 note_list 获取' },
      },
      required: ['id'],
    },
    risk: 'read',
    run: async (args) => {
      const id = readString(args, 'id')
      if (!id) return invalid('缺少参数 id', NOTE_HINT)
      const note = await getNote(id)
      if (!note) return fail('NOT_FOUND', '笔记 ' + id + ' 不存在', NOTE_HINT)
      return ok({
        id: note.id,
        title: note.title,
        content: note.content,
        tags: note.tags,
        pinned: note.pinned,
        wordCount: noteWord(note),
        createdAt: iso(note.createdAt),
        updatedAt: iso(note.updatedAt),
      })
    },
  },
  {
    name: 'note_create',
    description:
      '新建一篇笔记。内容为 BBCode 原文（支持 [b] / [img] / [math] 等标签），不要转义或清洗；标题不能为空，正文可为空字符串。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '笔记标题' },
        content: { type: 'string', description: '笔记正文（BBCode 原文）' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签，如「函数」「错题整理」' },
      },
      required: ['title', 'content'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const title = readString(args, 'title')
      if (!title) return invalid('缺少参数 title', '给笔记起一个标题')
      if (typeof args.content !== 'string') {
        return invalid('缺少参数 content（字符串）', '正文为 BBCode 原文，可为空字符串')
      }
      const content = args.content
      const tags = readStringArray(args, 'tags')
      const note = await createNote({ title, content, tags })
      const opLogId = await recordOp({
        tool: 'note_create',
        risk: 'write',
        args,
        affectedIds: [note.id],
        before: { undoPlan: undoCreate('notes', [note.id]) },
        summary: '新建笔记《' + note.title + '》',
        chatId: ctx.chatId,
      })
      return withOp(opLogId, { ...note, wordCount: noteWord(note) })
    },
  },
  {
    name: 'note_update',
    description:
      '修改笔记的标题 / 正文 / 标签 / 置顶。只需在 patch 中传要改的字段，至少传一个；正文按 BBCode 原文整体覆盖（不是追加）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '笔记 id，可从 note_list 获取' },
        patch: {
          type: 'object',
          description: '要修改的字段：{ title?: string, content?: string, tags?: string[], pinned?: boolean }',
        },
      },
      required: ['id', 'patch'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const id = readString(args, 'id')
      if (!id) return invalid('缺少参数 id', NOTE_HINT)
      const patch = readObject(args, 'patch')
      if (!patch) return invalid('缺少参数 patch（对象）', '例如 { "title": "新标题", "pinned": true }')
      const before = await getNote(id)
      if (!before) return fail('NOT_FOUND', '笔记 ' + id + ' 不存在', NOTE_HINT)
      const next: Partial<Pick<Note, 'title' | 'content' | 'tags' | 'pinned'>> = {}
      let touched = 0
      if ('title' in patch) {
        if (typeof patch.title !== 'string' || !patch.title.trim()) {
          return invalid('title 必须是非空字符串', '标题为空时请保留原标题，不要传 title')
        }
        next.title = patch.title.trim()
        touched += 1
      }
      if ('content' in patch) {
        if (typeof patch.content !== 'string') {
          return invalid('content 必须是字符串（BBCode 原文）', '需要追加内容请改用 note_append')
        }
        next.content = patch.content
        touched += 1
      }
      if ('tags' in patch) {
        if (!Array.isArray(patch.tags)) return invalid('tags 必须是字符串数组', '传 [] 表示清空标签')
        const tags = patch.tags
          .filter((tag): tag is string => typeof tag === 'string')
          .map((tag) => tag.trim())
          .filter(Boolean)
        next.tags = Array.from(new Set(tags)).slice(0, 30)
        touched += 1
      }
      if ('pinned' in patch) {
        const pinned = readBool(patch, 'pinned')
        if (pinned === undefined) return invalid('pinned 必须是布尔值', '传 true 置顶 / false 取消置顶')
        next.pinned = pinned
        touched += 1
      }
      if (touched === 0) {
        return invalid('patch 中没有可更新的字段', '可更新字段：title / content / tags / pinned')
      }
      const updated = await updateNote(id, next)
      const opLogId = await recordOp({
        tool: 'note_update',
        risk: 'write',
        args,
        affectedIds: [id],
        before: { undoPlan: undoRestore('notes', [before]) },
        summary: '修改笔记《' + before.title + '》',
        chatId: ctx.chatId,
      })
      return withOp(opLogId, {
        id: updated.id,
        title: updated.title,
        tags: updated.tags,
        pinned: updated.pinned,
        wordCount: noteWord(updated),
        updatedAt: iso(updated.updatedAt),
      })
    },
  },
  {
    name: 'note_delete',
    description: '删除一篇笔记（同时清理仅被该笔记引用的图片）。这是危险操作，需要用户确认，可通过 OpLog 撤销恢复。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '笔记 id，可从 note_list 获取' },
      },
      required: ['id'],
    },
    risk: 'danger',
    run: async (args, ctx) => {
      const id = readString(args, 'id')
      if (!id) return invalid('缺少参数 id', NOTE_HINT)
      const before = await getNote(id)
      if (!before) return fail('NOT_FOUND', '笔记 ' + id + ' 不存在', NOTE_HINT)
      await deleteNote(id)
      const opLogId = await recordOp({
        tool: 'note_delete',
        risk: 'danger',
        args,
        affectedIds: [id],
        before: { undoPlan: undoRestore('notes', [before]) },
        summary: '删除笔记《' + before.title + '》',
        chatId: ctx.chatId,
      })
      return withOp(opLogId, { id, title: before.title, deleted: true })
    },
  },
  {
    name: 'note_append',
    description:
      '把一段 BBCode 内容原样追加到笔记正文末尾（不做标签清洗或格式转换）。适合在已有笔记后补充当天记录 / 新结论，可通过 OpLog 撤销。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '笔记 id，可从 note_list 获取' },
        content: { type: 'string', description: '要追加的 BBCode 原文' },
      },
      required: ['id', 'content'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const id = readString(args, 'id')
      if (!id) return invalid('缺少参数 id', NOTE_HINT)
      if (typeof args.content !== 'string' || !args.content.trim()) {
        return invalid('缺少参数 content（非空字符串）', '要追加的内容为 BBCode 原文，例如「[b]今日补充[/b]」')
      }
      const content = args.content
      const before = await getNote(id)
      if (!before) return fail('NOT_FOUND', '笔记 ' + id + ' 不存在', NOTE_HINT)
      const updated = await updateNote(id, { content: before.content + content })
      const opLogId = await recordOp({
        tool: 'note_append',
        risk: 'write',
        args,
        affectedIds: [id],
        before: { undoPlan: undoRestore('notes', [before]) },
        summary: '在笔记《' + before.title + '》末尾追加内容',
        chatId: ctx.chatId,
      })
      return withOp(opLogId, {
        id: updated.id,
        title: updated.title,
        appendedLength: content.length,
        wordCount: noteWord(updated),
        updatedAt: iso(updated.updatedAt),
      })
    },
  },
  {
    name: 'plan_list',
    description: '查询一段日期区间内的学习计划（按日期升序、高优先级在前），最多返回 50 条。',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: '起始日期 YYYY-MM-DD（含）' },
        to: { type: 'string', description: '结束日期 YYYY-MM-DD（含）' },
      },
      required: ['from', 'to'],
    },
    risk: 'read',
    run: async (args) => {
      const from = readString(args, 'from')
      if (!from) return invalid('缺少参数 from', '格式 YYYY-MM-DD，例如 2026-03-01')
      if (!isValidDate(from)) return invalid('from 不是有效日期：' + from, '格式 YYYY-MM-DD，例如 2026-03-01')
      const to = readString(args, 'to')
      if (!to) return invalid('缺少参数 to', '格式 YYYY-MM-DD，例如 2026-03-07')
      if (!isValidDate(to)) return invalid('to 不是有效日期：' + to, '格式 YYYY-MM-DD，例如 2026-03-07')
      if (from > to) return invalid('from 不能晚于 to', '例如 from=2026-03-01, to=2026-03-07')
      const rows = await plansRepo.range(from, to)
      rows.sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          Number(a.done) - Number(b.done) ||
          PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
          a.createdAt - b.createdAt,
      )
      const items = rows.slice(0, MAX_LIST).map(planSummary)
      return ok({
        from,
        to,
        total: rows.length,
        count: rows.length,
        shown: items.length,
        items,
        ...(rows.length > items.length
          ? { truncated: true, hint: '仅返回前 ' + MAX_LIST + ' 条，请缩小日期区间后重试' }
          : {}),
      })
    },
  },
  {
    name: 'plan_add',
    description: '添加一条学习计划。日期为 YYYY-MM-DD；优先级默认 normal。AI 创建的计划 source 记为 ai，可通过 OpLog 撤销。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '计划标题，如「复习二次函数错题」' },
        date: { type: 'string', description: '计划日期 YYYY-MM-DD' },
        priority: { type: 'string', enum: ['high', 'normal', 'low'], description: '优先级：high / normal / low，默认 normal' },
        subject: { type: 'string', description: '学科，如「数学」' },
        note: { type: 'string', description: '备注（自由文本）' },
      },
      required: ['title', 'date'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const title = readString(args, 'title')
      if (!title) return invalid('缺少参数 title', '给计划起一个标题，例如「复习二次函数错题」')
      const date = readString(args, 'date')
      if (!date) return invalid('缺少参数 date', '格式 YYYY-MM-DD，例如 2026-03-01')
      if (!isValidDate(date)) return invalid('date 不是有效日期：' + date, '格式 YYYY-MM-DD，例如 2026-03-01')
      const priorityRaw = readString(args, 'priority')
      let priority: PlanItem['priority'] = 'normal'
      if (priorityRaw) {
        if (priorityRaw !== 'high' && priorityRaw !== 'normal' && priorityRaw !== 'low') {
          return invalid('priority 不合法：' + priorityRaw, '可选值：high / normal / low')
        }
        priority = priorityRaw
      }
      const item = await plansRepo.add({
        title,
        date,
        priority,
        subject: readString(args, 'subject'),
        note: readString(args, 'note'),
        source: 'ai',
      })
      const opLogId = await recordOp({
        tool: 'plan_add',
        risk: 'write',
        args,
        affectedIds: [item.id],
        before: { undoPlan: undoCreate('plans', [item.id]) },
        summary: '添加计划「' + item.title + '」（' + item.date + '）',
        chatId: ctx.chatId,
      })
      return withOp(opLogId, { ...item })
    },
  },
  {
    name: 'plan_update',
    description:
      '修改计划：完成 / 取消完成、改标题、改日期、改优先级、改学科 / 备注。只需在 patch 中传要改的字段，至少传一个，可通过 OpLog 撤销。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '计划 id，可从 plan_list 获取' },
        patch: {
          type: 'object',
          description:
            '要修改的字段：{ title?: string, date?: YYYY-MM-DD, done?: boolean, priority?: high|normal|low, subject?: string, note?: string }；空串表示清空 subject / note',
        },
      },
      required: ['id', 'patch'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const id = readString(args, 'id')
      if (!id) return invalid('缺少参数 id', PLAN_HINT)
      const patch = readObject(args, 'patch')
      if (!patch) return invalid('缺少参数 patch（对象）', '例如 { "done": true } 或 { "date": "2026-03-02" }')
      const before = await db.plans.get(id)
      if (!before) return fail('NOT_FOUND', '计划 ' + id + ' 不存在', PLAN_HINT)
      const next: Partial<PlanItem> = {}
      let touched = 0
      if ('title' in patch) {
        if (typeof patch.title !== 'string' || !patch.title.trim()) {
          return invalid('title 必须是非空字符串', '只传需要修改的字段')
        }
        next.title = patch.title.trim()
        touched += 1
      }
      if ('date' in patch) {
        const date = typeof patch.date === 'string' ? patch.date.trim() : ''
        if (!isValidDate(date)) {
          return invalid('date 不是有效日期', '格式 YYYY-MM-DD，例如 2026-03-02')
        }
        next.date = date
        touched += 1
      }
      if ('done' in patch) {
        const done = readBool(patch, 'done')
        if (done === undefined) return invalid('done 必须是布尔值', '传 true 标记完成 / false 取消完成')
        next.done = done
        touched += 1
      }
      if ('priority' in patch) {
        const priority = typeof patch.priority === 'string' ? patch.priority.trim() : ''
        if (priority !== 'high' && priority !== 'normal' && priority !== 'low') {
          return invalid('priority 不合法：' + String(patch.priority), '可选值：high / normal / low')
        }
        next.priority = priority
        touched += 1
      }
      if ('subject' in patch) {
        if (typeof patch.subject !== 'string') return invalid('subject 必须是字符串', '传空串表示清空学科')
        next.subject = patch.subject.trim() || undefined
        touched += 1
      }
      if ('note' in patch) {
        if (typeof patch.note !== 'string') return invalid('note 必须是字符串', '传空串表示清空备注')
        next.note = patch.note.trim() || undefined
        touched += 1
      }
      if (touched === 0) {
        return invalid('patch 中没有可更新的字段', '可更新字段：title / date / done / priority / subject / note')
      }
      await plansRepo.update(id, next)
      const opLogId = await recordOp({
        tool: 'plan_update',
        risk: 'write',
        args,
        affectedIds: [id],
        before: { undoPlan: undoRestore('plans', [before]) },
        summary: '修改计划「' + before.title + '」',
        chatId: ctx.chatId,
      })
      const updated = (await db.plans.get(id)) ?? before
      return withOp(opLogId, {
        id: updated.id,
        title: updated.title,
        date: updated.date,
        done: updated.done,
        priority: updated.priority,
        subject: updated.subject ?? null,
        note: updated.note ?? null,
        updatedAt: iso(updated.updatedAt),
      })
    },
  },
  {
    name: 'plan_delete',
    description: '删除一条学习计划。这是危险操作，需要用户确认，可通过 OpLog 撤销恢复。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '计划 id，可从 plan_list 获取' },
      },
      required: ['id'],
    },
    risk: 'danger',
    run: async (args, ctx) => {
      const id = readString(args, 'id')
      if (!id) return invalid('缺少参数 id', PLAN_HINT)
      const before = await db.plans.get(id)
      if (!before) return fail('NOT_FOUND', '计划 ' + id + ' 不存在', PLAN_HINT)
      await plansRepo.remove(id)
      const opLogId = await recordOp({
        tool: 'plan_delete',
        risk: 'danger',
        args,
        affectedIds: [id],
        before: { undoPlan: undoRestore('plans', [before]) },
        summary: '删除计划「' + before.title + '」',
        chatId: ctx.chatId,
      })
      return withOp(opLogId, { id, title: before.title, date: before.date, deleted: true })
    },
  },
  {
    name: 'plan_generate',
    description:
      '依据错题本统计与已有计划，在指定日期区间内规则化生成 3–5 条学习计划（错题复习 / 笔记整理 / 英语阅读 / 复盘等），source 记为 ai。生成结果可通过 OpLog 整体撤销。',
    parameters: {
      type: 'object',
      properties: {
        dateFrom: { type: 'string', description: '起始日期 YYYY-MM-DD（含）' },
        dateTo: { type: 'string', description: '结束日期 YYYY-MM-DD（含），不能早于 dateFrom' },
        strategy: {
          type: 'string',
          description: '可选策略关键词：wrong_first / 错题优先；note_first / 笔记优先；缺省均衡生成',
        },
      },
      required: ['dateFrom', 'dateTo'],
    },
    risk: 'write',
    run: async (args, ctx) => {
      const dateFrom = readString(args, 'dateFrom')
      if (!dateFrom) return invalid('缺少参数 dateFrom', '格式 YYYY-MM-DD，例如 2026-03-01')
      if (!isValidDate(dateFrom)) {
        return invalid('dateFrom 不是有效日期：' + dateFrom, '格式 YYYY-MM-DD，例如 2026-03-01')
      }
      const dateTo = readString(args, 'dateTo')
      if (!dateTo) return invalid('缺少参数 dateTo', '格式 YYYY-MM-DD，例如 2026-03-07')
      if (!isValidDate(dateTo)) return invalid('dateTo 不是有效日期：' + dateTo, '格式 YYYY-MM-DD，例如 2026-03-07')
      if (dateFrom > dateTo) return invalid('dateFrom 不能晚于 dateTo', '例如 dateFrom=2026-03-01, dateTo=2026-03-07')
      const dayCount =
        Math.round((Date.parse(dateTo + 'T00:00:00') - Date.parse(dateFrom + 'T00:00:00')) / 86400000) + 1
      if (dayCount > 90) {
        return fail('LIMIT', '单次最多为 90 天生成计划，本次 ' + dayCount + ' 天', '请缩小日期区间，分批生成')
      }

      const stats = await wrongRepo.stats()
      const wrongRows = await wrongRepo.list()
      const now = Date.now()
      const due = wrongRows.filter((row) => row.mastery < 2 && (row.nextReviewAt ?? 0) <= now).length
      const subjectCount = new Map<string, number>()
      for (const row of wrongRows) subjectCount.set(row.subject, (subjectCount.get(row.subject) ?? 0) + 1)
      const topSubject = [...subjectCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '其他'

      const clampDate = (value: string) => (value < dateFrom ? dateFrom : value > dateTo ? dateTo : value)
      const second = clampDate(dateAdd(dateFrom, 1))
      const middle = clampDate(dateAdd(dateFrom, Math.max(1, Math.floor((dayCount - 1) / 2))))
      const nearEnd = clampDate(dateAdd(dateTo, -1))
      const strategyRaw = readString(args, 'strategy') ?? ''
      const preferWrong = /wrong|错题|薄弱/i.test(strategyRaw)
      const preferNote = /note|笔记|整理/i.test(strategyRaw)

      const candidates: PlanCandidate[] = []
      if (stats.total === 0) {
        candidates.push(
          { title: '建立错题本：录入本周 3 道错题', date: dateFrom, priority: 'high', note: '拍照或手动录入，并标注错误原因' },
          { title: '复盘本周作业与测验，标记薄弱点', date: second, priority: 'high' },
        )
      } else {
        candidates.push(
          {
            title:
              stats.unmastered > 0
                ? '复习未掌握错题（' + stats.unmastered + ' 道）'
                : '复习错题保持记忆（共 ' + stats.total + ' 道）',
            date: dateFrom,
            priority: 'high',
            subject: topSubject,
            note: '每道题先重做再看解析，完成后更新掌握度',
          },
          {
            title: due > 0 ? '重做今日到期错题（' + due + ' 道）并更新掌握度' : '重做错题：挑 3 道再练一遍',
            date: second,
            priority: 'high',
            subject: topSubject,
          },
        )
      }
      if (preferWrong) {
        candidates.push({
          title: '错题限时训练：易错题 5 道',
          date: middle,
          priority: 'normal',
          subject: topSubject,
          note: '限时 20 分钟，做完对照解析',
        })
      } else if (preferNote) {
        candidates.push({ title: '整理笔记：合并重复内容并补目录', date: middle, priority: 'normal' })
      }
      candidates.push(
        { title: '整理本周笔记，补充错题要点', date: middle, priority: 'normal' },
        { title: '英语阅读练习 2 篇并整理生词', date: nearEnd, priority: 'normal', subject: '英语' },
        { title: '复盘本周学习计划完成情况', date: dateTo, priority: 'low' },
      )
      const reserve: PlanCandidate[] = [
        { title: '错题回顾：整理错因标签', date: clampDate(dateAdd(dateFrom, 2)), priority: 'normal', subject: topSubject },
        { title: '阅读练习：英语短文 1 篇', date: clampDate(dateAdd(dateFrom, 3)), priority: 'low', subject: '英语' },
        { title: '学习复盘：记录本周收获与问题', date: dateTo, priority: 'low' },
      ]

      const seenKeys = new Set<string>()
      const uniqueCandidates = candidates.filter((item) => {
        const key = item.date + '|' + item.title
        if (seenKeys.has(key)) return false
        seenKeys.add(key)
        return true
      })
      const existing = await plansRepo.range(dateFrom, dateTo)
      const existingKeys = new Set(existing.map((plan) => plan.date + '|' + plan.title))
      const picked = uniqueCandidates
        .filter((item) => !existingKeys.has(item.date + '|' + item.title))
        .slice(0, 5)
      for (const item of reserve) {
        if (picked.length >= 3) break
        const key = item.date + '|' + item.title
        if (existingKeys.has(key) || picked.some((plan) => plan.date === item.date && plan.title === item.title)) continue
        picked.push(item)
      }
      if (picked.length === 0) {
        return ok({
          items: [],
          count: 0,
          hint: '该日期区间内已有相同计划，未重复生成；可调整区间或换一个策略',
        })
      }
      const created: PlanItem[] = []
      for (const candidate of picked) {
        const plan = await plansRepo.add({
          title: candidate.title,
          date: candidate.date,
          priority: candidate.priority,
          subject: candidate.subject,
          note: candidate.note,
          source: 'ai',
        })
        created.push(plan)
      }
      const ids = created.map((plan) => plan.id)
      const opLogId = await recordOp({
        tool: 'plan_generate',
        risk: 'write',
        args,
        affectedIds: ids,
        before: { undoPlan: undoCreate('plans', ids) },
        summary: '生成 ' + created.length + ' 条学习计划',
        chatId: ctx.chatId,
      })
      return withOp(opLogId, {
        items: created.map((plan) => ({ id: plan.id, title: plan.title, date: plan.date })),
        count: created.length,
      })
    },
  },
]
