// 笔记领域服务（docs/02 第 7 节、docs/01 M4）：列表/搜索/标签/置顶、自动保存更新、删除清理图片
import { db } from '@/core/db/schema'
import { notesRepo } from '@/core/db/repos'
import type { Note } from '@/core/types'
import { bbcodeToPlainText } from '@/core/bbcode/parser'

export interface NoteFilter {
  keyword?: string
  tag?: string | null
  pinnedOnly?: boolean
}

export interface NoteFacets {
  total: number
  pinned: number
  tags: { value: string; count: number }[]
}

const IMAGE_RE = /\[img(?:=[^\]]*)?\]([^[\]]+)\[\/img\]/gi

/** 提取笔记正文里引用的图片 blobId */
export function extractImageBlobIds(content: string): string[] {
  const ids = new Set<string>()
  let match: RegExpExecArray | null
  IMAGE_RE.lastIndex = 0
  while ((match = IMAGE_RE.exec(content ?? '')) !== null) {
    const id = match[1]?.trim()
    if (id) ids.add(id)
  }
  return [...ids]
}

/** 字数：BBCode 纯文本去掉空白后的字符数 */
export function noteWordCount(content: string): number {
  return bbcodeToPlainText(content ?? '').replace(/\s+/g, '').length
}

function keywordMatches(note: Note, keyword: string): boolean {
  const key = keyword.trim().toLocaleLowerCase()
  if (!key) return true
  return (
    note.title.toLocaleLowerCase().includes(key) ||
    note.content.toLocaleLowerCase().includes(key) ||
    note.tags.some((tag) => tag.toLocaleLowerCase().includes(key))
  )
}

export async function listNotes(filter: NoteFilter = {}): Promise<Note[]> {
  const rows = await db.notes.toArray()
  return rows
    .filter((note) => {
      if (filter.pinnedOnly && !note.pinned) return false
      if (filter.tag && !note.tags.includes(filter.tag)) return false
      if (!keywordMatches(note, filter.keyword ?? '')) return false
      return true
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}

export async function getNote(id: string): Promise<Note | undefined> {
  return db.notes.get(id)
}

export async function createNote(
  input: { title?: string; content?: string; tags?: string[] } = {},
): Promise<Note> {
  const content = input.content ?? ''
  const note = await notesRepo.create({
    title: input.title?.trim() || '无标题笔记',
    content,
    tags: input.tags ?? [],
  })
  if (note.wordCount === undefined) {
    await db.notes.update(note.id, { wordCount: noteWordCount(content) })
    return (await db.notes.get(note.id)) ?? note
  }
  return note
}

export async function updateNote(
  id: string,
  patch: Partial<Pick<Note, 'title' | 'content' | 'tags' | 'pinned'>>,
): Promise<Note> {
  const note = await db.notes.get(id)
  if (!note) throw new Error('笔记不存在或已被删除')
  const next: Partial<Note> = { ...patch, updatedAt: Date.now() }
  if (patch.content !== undefined) next.wordCount = noteWordCount(patch.content)
  if (patch.title !== undefined) {
    const title = patch.title.trim()
    next.title = title || '无标题笔记'
  }
  if (patch.tags !== undefined) {
    next.tags = Array.from(new Set(patch.tags.map((tag) => tag.trim()).filter(Boolean))).slice(0, 30)
  }
  await db.notes.update(id, next)
  return (await db.notes.get(id)) ?? { ...note, ...next }
}

/** 删除笔记，并清理仅被该笔记引用的图片 blob */
export async function deleteNote(id: string): Promise<void> {
  const note = await db.notes.get(id)
  if (!note) return
  const blobIds = extractImageBlobIds(note.content)
  await db.notes.delete(id)
  if (blobIds.length === 0) return
  const others = await db.notes.toArray()
  for (const blobId of blobIds) {
    const stillUsed = others.some((item) => item.content.includes(blobId))
    if (!stillUsed) {
      await db.blobs.delete(blobId)
    }
  }
}

export async function togglePinned(id: string): Promise<boolean> {
  const note = await db.notes.get(id)
  if (!note) throw new Error('笔记不存在')
  await db.notes.update(id, { pinned: !note.pinned, updatedAt: Date.now() })
  return !note.pinned
}

export async function noteFacets(): Promise<NoteFacets> {
  const rows = await db.notes.toArray()
  const tags = new Map<string, number>()
  for (const note of rows) {
    for (const tag of note.tags) tags.set(tag, (tags.get(tag) ?? 0) + 1)
  }
  return {
    total: rows.length,
    pinned: rows.filter((note) => note.pinned).length,
    tags: [...tags.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count),
  }
}

export const notesService = {
  listNotes,
  getNote,
  createNote,
  updateNote,
  deleteNote,
  togglePinned,
  noteFacets,
  noteWordCount,
  extractImageBlobIds,
}
