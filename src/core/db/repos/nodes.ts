import { nanoid } from 'nanoid'
import { db } from '../schema'
import type { VNode, Scope } from '@/core/types'

export const ROOT_PREFIX = 'root:'

export function rootId(scope: Scope): string {
  return ROOT_PREFIX + scope
}

async function ensureRoot(scope: Scope): Promise<VNode> {
  const id = rootId(scope)
  const existing = await db.nodes.get(id)
  if (existing) return existing
  const now = Date.now()
  const node: VNode = {
    id, scope, parentId: null, kind: 'folder', name: '根',
    createdAt: now, updatedAt: now, order: 0,
  }
  await db.nodes.put(node)
  return node
}

async function nextOrder(scope: Scope, parentId: string): Promise<number> {
  const siblings = await db.nodes.where('parentId').equals(parentId).toArray()
  return siblings.reduce((m, n) => Math.max(m, n.order), 0) + 1
}

export const nodesRepo = {
  rootId,
  ensureRoot,

  async list(scope: Scope, parentId?: string | null, includeDeleted = false): Promise<VNode[]> {
    const root = await ensureRoot(scope)
    const pid = parentId ?? root.id
    const rows = await db.nodes.where('parentId').equals(pid).toArray()
    return rows
      .filter((n) => includeDeleted || !n.deletedAt)
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
        return a.order - b.order || a.name.localeCompare(b.name, 'zh')
      })
  },

  async get(id: string): Promise<VNode | undefined> {
    return db.nodes.get(id)
  },

  async path(id: string): Promise<VNode[]> {
    const chain: VNode[] = []
    let cur = await db.nodes.get(id)
    while (cur && cur.parentId) {
      chain.unshift(cur)
      cur = await db.nodes.get(cur.parentId)
    }
    return chain
  },

  async createFolder(scope: Scope, parentId: string, name: string): Promise<VNode> {
    const now = Date.now()
    const node: VNode = {
      id: nanoid(), scope, parentId, kind: 'folder', name,
      createdAt: now, updatedAt: now, order: await nextOrder(scope, parentId),
    }
    await db.nodes.put(node)
    return node
  },

  async createFile(input: {
    scope: Scope
    parentId: string
    name: string
    mime?: string
    size?: number
    blobId?: string
    text?: string
    paperId?: string
  }): Promise<VNode> {
    const now = Date.now()
    const node: VNode = {
      id: nanoid(),
      scope: input.scope,
      parentId: input.parentId,
      kind: 'file',
      name: input.name,
      mime: input.mime,
      size: input.size,
      blobId: input.blobId,
      text: input.text,
      paperId: input.paperId,
      createdAt: now,
      updatedAt: now,
      order: await nextOrder(input.scope, input.parentId),
    }
    await db.nodes.put(node)
    return node
  },

  async update(id: string, patch: Partial<VNode>): Promise<void> {
    await db.nodes.update(id, { ...patch, updatedAt: Date.now() })
  },

  async rename(id: string, name: string): Promise<void> {
    await db.nodes.update(id, { name, updatedAt: Date.now() })
  },

  async move(ids: string[], targetParentId: string): Promise<void> {
    const target = await db.nodes.get(targetParentId)
    if (!target) throw new Error('目标文件夹不存在')
    const now = Date.now()
    let order = await nextOrder(target.scope, targetParentId)
    await db.transaction('rw', db.nodes, async () => {
      for (const id of ids) {
        const node = await db.nodes.get(id)
        if (!node || node.id === targetParentId) continue
        if (targetParentId.startsWith(node.id)) continue
        await db.nodes.update(id, { parentId: targetParentId, order: order++, updatedAt: now })
      }
    })
  },

  async remove(ids: string[]): Promise<void> {
    const now = Date.now()
    await db.transaction('rw', db.nodes, async () => {
      const stack = [...ids]
      while (stack.length) {
        const id = stack.pop() as string
        const children = await db.nodes.where('parentId').equals(id).toArray()
        stack.push(...children.map((c) => c.id))
        await db.nodes.update(id, { deletedAt: now })
      }
    })
  },

  async restore(ids: string[]): Promise<void> {
    await db.transaction('rw', db.nodes, async () => {
      for (const id of ids) await db.nodes.update(id, { deletedAt: undefined })
    })
  },

  async purge(ids: string[]): Promise<void> {
    await db.transaction('rw', [db.nodes, db.blobs, db.papers, db.questions], async () => {
      const stack = [...ids]
      const blobIds: string[] = []
      const paperIds = new Set<string>()
      while (stack.length) {
        const id = stack.pop() as string
        const node = await db.nodes.get(id)
        const children = await db.nodes.where('parentId').equals(id).toArray()
        stack.push(...children.map((c) => c.id))
        if (node?.blobId) blobIds.push(node.blobId)
        if (node?.paperId) paperIds.add(node.paperId)
        await db.nodes.delete(id)
      }
      if (blobIds.length) await db.blobs.bulkDelete(blobIds)
      // 彻底删除试卷节点时，连带清理试卷数据与不再被引用的题目
      for (const paperId of paperIds) {
        const paper = await db.papers.get(paperId)
        if (!paper) continue
        await db.papers.delete(paperId)
        for (const questionId of paper.questionIds) {
          const otherRefs = await db.papers.toArray()
          if (!otherRefs.some((row) => row.questionIds.includes(questionId))) {
            const question = await db.questions.get(questionId)
            await db.questions.delete(questionId)
            for (const blobId of question?.stemImages ?? []) {
              const rows = await db.questions.toArray()
              if (!rows.some((row) => row.stemImages?.includes(blobId))) {
                await db.blobs.delete(blobId)
              }
            }
          }
        }
      }
    })
  },

  async search(scope: Scope, query: string): Promise<VNode[]> {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const rows = await db.nodes.where('scope').equals(scope).toArray()
    return rows
      .filter((n) => !n.deletedAt && n.name.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 100)
  },

  async stats(scope: Scope) {
    const rows = await db.nodes.where('scope').equals(scope).toArray()
    const live = rows.filter((n) => !n.deletedAt && !n.id.startsWith(ROOT_PREFIX))
    return {
      folders: live.filter((n) => n.kind === 'folder').length,
      files: live.filter((n) => n.kind === 'file').length,
    }
  },

  async saveBlob(blob: Blob, mime: string): Promise<string> {
    const id = nanoid()
    await db.blobs.put({ id, blob, mime, size: blob.size, createdAt: Date.now() })
    return id
  },

  async loadBlobUrl(blobId: string): Promise<string | null> {
    const row = await db.blobs.get(blobId)
    if (!row) return null
    return URL.createObjectURL(row.blob)
  },
}
