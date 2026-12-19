// 文件系统工具（docs/04 §2.1）：fs_list / fs_tree / fs_search / fs_read / fs_mkdir /
// fs_create_text / fs_write_text / fs_rename / fs_move / fs_copy / fs_delete / fs_restore / fs_stats。
// 读写全部复用 core/fs 与 core/db/repos（与 UI 同一条 Repository 路径）；写操作记录 OpLog，
// 只读工具不记录。参数名与 docs/04 保持一致，返回给模型的数据保持精简。
// D9：写 / 危险工具都带 undoPlan 快照（before.undoPlan.actions）与 opLogId，供 UI 撤销。
import { db } from '@/core/db/schema'
import type { BlobRow } from '@/core/db/schema'
import { nodesRepo } from '@/core/db/repos/nodes'
import {
  MAX_INLINE_TEXT,
  moveNodes,
  purgeNodes,
  renameNode,
  restoreNodes,
  rootId,
  sanitizeName,
  trashNodes,
  uniqueName,
  updateText,
} from '@/core/fs'
import { extOf, formatSize, imageBlobToDataUrl, isImageNode, isTextNode, withExt } from '@/core/utils/files'
import type { Paper, Question, Scope, VNode } from '@/core/types'
import type { JsonSchemaField, ToolContext, ToolDef, ToolResult } from '../types'
import { fail, internal, ok, readBool, readNumber, readString, readStringArray, recordOp, withOp } from './shared'
import type { UndoAction } from './shared'

const MAX_BATCH = 200
const SUMMARY_LIMIT = 50
const MAX_CONTENT = 20000
const MAX_COPY_NODES = 200
const MAX_TREE_FOLDERS = 200

const SCOPE_LABEL: Record<Scope, string> = { resource: '资料夹', paperbag: '试卷袋' }

/* ------------------------------- 失败与包装 ------------------------------- */

class ToolFailure extends Error {
  readonly result: ToolResult

  constructor(result: ToolResult) {
    super(result.ok ? '工具执行失败' : result.message)
    this.name = 'ToolFailure'
    this.result = result
  }
}

function reject(code: string, message: string, hint?: string): never {
  throw new ToolFailure(fail(code, message, hint))
}

function rejectInvalid(message: string, hint?: string): never {
  reject('INVALID_ARGS', message, hint)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 统一捕获参数错误（返回结构化错误）与异常（返回 INTERNAL） */
function wrap(run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>): ToolDef['run'] {
  return async (args, ctx) => {
    try {
      return await run(args, ctx)
    } catch (error) {
      if (error instanceof ToolFailure) return error.result
      return internal(error)
    }
  }
}

/* ------------------------------- 参数 Schema ------------------------------ */

const scopeField: JsonSchemaField = {
  type: 'string',
  enum: ['resource', 'paperbag'],
  description: 'resource＝资料夹，paperbag＝试卷袋',
}

const parentIdField: JsonSchemaField = {
  type: 'string',
  description: '父文件夹 id；省略或传 null 表示根目录（也可传 root:resource / root:paperbag）',
}

const targetParentIdField: JsonSchemaField = {
  type: 'string',
  description: '目标文件夹 id；必须是文件夹，根目录可传 root:resource / root:paperbag',
}

const idsField: JsonSchemaField = {
  type: 'array',
  items: { type: 'string' },
  description: `节点 id 数组，单次最多 ${MAX_BATCH} 个`,
}

/* ------------------------------- 参数读取校验 ----------------------------- */

function parseScope(args: Record<string, unknown>): Scope {
  const raw = readString(args, 'scope')
  if (!raw) rejectInvalid('缺少 scope 参数', 'scope 取 resource（资料夹）或 paperbag（试卷袋）')
  if (raw !== 'resource' && raw !== 'paperbag') rejectInvalid(`未知 scope：${raw}`, 'scope 只能是 resource 或 paperbag')
  return raw
}

function parseOptionalScope(args: Record<string, unknown>): Scope | undefined {
  const raw = readString(args, 'scope')
  if (!raw) return undefined
  if (raw !== 'resource' && raw !== 'paperbag') rejectInvalid(`未知 scope：${raw}`, 'scope 只能是 resource 或 paperbag')
  return raw
}

function requireString(args: Record<string, unknown>, key: string, label: string, hint?: string): string {
  const value = readString(args, key)
  if (!value) rejectInvalid(`缺少参数 ${key}（${label}）`, hint ?? `请在参数中提供 ${key}`)
  return value
}

function requireContent(args: Record<string, unknown>): string {
  const value = args.content
  if (typeof value !== 'string') rejectInvalid('缺少 content（文本内容，可为空字符串）', '新建或清空文本时传 content: ""')
  if (new Blob([value]).size > MAX_INLINE_TEXT) {
    reject('LIMIT', `content 超过内联文本上限 ${formatSize(MAX_INLINE_TEXT)}`, '请拆分为多个文本文件写入')
  }
  return value
}

function readStrictBool(args: Record<string, unknown>, key: string): boolean | undefined {
  if (args[key] === undefined || args[key] === null) return undefined
  const value = readBool(args, key)
  if (value === undefined) rejectInvalid(`${key} 必须是布尔值`, '传 true 或 false')
  return value
}

function readStrictNumber(args: Record<string, unknown>, key: string): number | undefined {
  if (args[key] === undefined || args[key] === null) return undefined
  const value = readNumber(args, key)
  if (value === undefined) rejectInvalid(`${key} 必须是数字`, '请传数字')
  return value
}

function readOptionalId(args: Record<string, unknown>, key: string): string | null {
  const value = args[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') rejectInvalid(`${key} 必须是字符串 id`, '省略或传 null 表示根目录')
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return null
  return trimmed
}

function parseIds(args: Record<string, unknown>, key = 'ids'): string[] {
  const list = readStringArray(args, key)
  if (!list) rejectInvalid(`缺少参数 ${key}（非空字符串数组）`, `示例：{"${key}":["id1","id2"]}`)
  const ids = [...new Set(list)]
  if (ids.length > MAX_BATCH) {
    reject('LIMIT', `单次最多处理 ${MAX_BATCH} 个对象，当前 ${ids.length} 个`, `请分批调用，每批不超过 ${MAX_BATCH} 个`)
  }
  return ids
}

function previewList(items: string[]): string {
  const head = items.slice(0, 5).join('、')
  return items.length > 5 ? `${head} 等 ${items.length} 个` : head
}

/* ------------------------------- 节点读取辅助 ----------------------------- */

async function requireNode(id: string): Promise<VNode> {
  const node = await db.nodes.get(id)
  if (!node) reject('NOT_FOUND', `节点 ${id} 不存在`, '先用 fs_list / fs_search 获取有效 id')
  if (node.deletedAt) reject('NOT_FOUND', `节点「${node.name}」在回收站中`, '先调用 fs_restore 恢复，或重新检索可用节点')
  return node
}

async function loadLiveNodes(ids: string[]): Promise<VNode[]> {
  const rows = await db.nodes.bulkGet(ids)
  const missing = ids.filter((_, index) => !rows[index])
  if (missing.length > 0) reject('NOT_FOUND', `节点不存在：${previewList(missing)}`, '先用 fs_search / fs_list 获取有效 id')
  const nodes = rows.filter((node): node is VNode => !!node)
  const trashed = nodes.filter((node) => node.deletedAt)
  if (trashed.length > 0) {
    reject('NOT_FOUND', `节点在回收站中：${previewList(trashed.map((node) => node.name))}`, '先调用 fs_restore 恢复，或重新检索可用节点')
  }
  return nodes
}

async function resolveParentFolder(scope: Scope, args: Record<string, unknown>, key = 'parentId'): Promise<VNode> {
  const parentId = readOptionalId(args, key)
  if (parentId === null || parentId === rootId(scope)) return nodesRepo.ensureRoot(scope)
  if (parentId.startsWith('root:')) {
    rejectInvalid(`父目录 ${parentId} 与 scope=${scope} 不匹配`, `scope=${scope} 时根目录是 ${rootId(scope)}`)
  }
  const node = await db.nodes.get(parentId)
  if (!node) reject('NOT_FOUND', `父文件夹 ${parentId} 不存在`, `先用 fs_list / fs_tree 获取有效的 ${key}`)
  if (node.kind !== 'folder') rejectInvalid(`「${node.name}」不是文件夹，不能作为父目录`, `${key} 必须是文件夹 id`)
  if (node.scope !== scope) {
    rejectInvalid(`「${node.name}」属于${SCOPE_LABEL[node.scope]}，与 scope=${scope} 不一致`, '只能在同一个模块内操作节点')
  }
  if (node.deletedAt) reject('NOT_FOUND', `父文件夹「${node.name}」在回收站中`, '先调用 fs_restore 恢复该文件夹')
  return node
}

async function resolveFolderById(id: string): Promise<VNode> {
  if (id.startsWith('root:')) {
    const scope = id.slice('root:'.length)
    if (scope !== 'resource' && scope !== 'paperbag') rejectInvalid(`未知根目录 ${id}`, '根目录只能是 root:resource 或 root:paperbag')
    return nodesRepo.ensureRoot(scope)
  }
  const node = await db.nodes.get(id)
  if (!node) reject('NOT_FOUND', `目标文件夹 ${id} 不存在`, '先用 fs_tree / fs_list 获取有效的文件夹 id')
  if (node.kind !== 'folder') rejectInvalid(`「${node.name}」不是文件夹`, 'targetParentId 必须是文件夹 id')
  if (node.deletedAt) reject('NOT_FOUND', `目标文件夹「${node.name}」在回收站中`, '先调用 fs_restore 恢复该文件夹')
  return node
}

/* ------------------------------- 摘要 / 树 -------------------------------- */

interface NodeSummary {
  id: string
  name: string
  kind: 'folder' | 'file'
  parentId: string | null
  scope: Scope
  size?: number
  mime?: string
  paperId?: string
  deletedAt?: number
}

/** 列表 / 搜索结果摘要：id / name / kind / parentId / scope 为演示模式与模型定位所需字段 */
function summarize(node: VNode): NodeSummary {
  const summary: NodeSummary = {
    id: node.id,
    name: node.name,
    kind: node.kind,
    parentId: node.parentId,
    scope: node.scope,
  }
  if (node.size !== undefined) summary.size = node.size
  if (node.mime) summary.mime = node.mime
  if (node.paperId) summary.paperId = node.paperId
  if (node.deletedAt) summary.deletedAt = node.deletedAt
  return summary
}

interface TreeFolderSummary {
  id: string
  name: string
  folders: number
  files: number
  children?: TreeFolderSummary[]
  truncated?: boolean
}

/** 生成「从根到父目录」的路径解析器（一次读取、内存内复用） */
function makePathResolver(all: VNode[]): (node: VNode) => string {
  const byId = new Map(all.map((node) => [node.id, node]))
  return (node) => {
    const parts: string[] = []
    let current = node.parentId ? byId.get(node.parentId) : undefined
    let guard = 0
    while (current && guard++ < 200) {
      if (current.parentId === null) break
      parts.unshift(current.name)
      current = current.parentId ? byId.get(current.parentId) : undefined
    }
    return parts.join('/')
  }
}

/** 复制成普通对象行，写入 OpLog 撤销快照（避免把 Dexie 对象引用带进去） */
function rowsOf<T extends object>(rows: T[]): Array<Record<string, unknown>> {
  return rows.map((row) => ({ ...row }) as unknown as Record<string, unknown>)
}

interface DeleteSnapshot {
  nodes: VNode[]
  blobs: BlobRow[]
  papers: Paper[]
  questions: Question[]
}

/** 永久删除前抓取将被 purge 清理的全部旧行：节点 + blob + 关联试卷 / 题目 */
async function snapshotDelete(ids: string[]): Promise<DeleteSnapshot> {
  const nodes: VNode[] = []
  const blobs: BlobRow[] = []
  const papers: Paper[] = []
  const questions: Question[] = []
  const seenNodes = new Set<string>()
  const seenBlobs = new Set<string>()
  const seenPapers = new Set<string>()
  const seenQuestions = new Set<string>()
  const stack = [...ids]
  while (stack.length > 0) {
    const id = stack.pop() as string
    if (seenNodes.has(id)) continue
    seenNodes.add(id)
    const node = await db.nodes.get(id)
    if (!node) continue
    nodes.push(node)
    if (node.blobId && !seenBlobs.has(node.blobId)) {
      seenBlobs.add(node.blobId)
      const row = await db.blobs.get(node.blobId)
      if (row) blobs.push(row)
    }
    if (node.paperId && !seenPapers.has(node.paperId)) {
      seenPapers.add(node.paperId)
      const paper = await db.papers.get(node.paperId)
      if (paper) {
        papers.push(paper)
        for (const questionId of paper.questionIds) {
          if (seenQuestions.has(questionId)) continue
          seenQuestions.add(questionId)
          const question = await db.questions.get(questionId)
          if (!question) continue
          questions.push(question)
          for (const blobId of question.stemImages ?? []) {
            if (seenBlobs.has(blobId)) continue
            seenBlobs.add(blobId)
            const blobRow = await db.blobs.get(blobId)
            if (blobRow) blobs.push(blobRow)
          }
        }
      }
    }
    const children = await db.nodes.where('parentId').equals(id).toArray()
    stack.push(...children.map((child) => child.id))
  }
  return { nodes, blobs, papers, questions }
}

/** 把删除快照转成撤销动作：恢复被删除的旧行（blob 行带上原始负载，否则文件内容无法还原） */
function restoreActions(snapshot: DeleteSnapshot): UndoAction[] {
  const actions: UndoAction[] = []
  if (snapshot.nodes.length > 0) actions.push({ kind: 'restore', table: 'nodes', rows: rowsOf(snapshot.nodes) })
  if (snapshot.blobs.length > 0) actions.push({ kind: 'restore', table: 'blobs', rows: rowsOf(snapshot.blobs) })
  if (snapshot.papers.length > 0) actions.push({ kind: 'restore', table: 'papers', rows: rowsOf(snapshot.papers) })
  if (snapshot.questions.length > 0) actions.push({ kind: 'restore', table: 'questions', rows: rowsOf(snapshot.questions) })
  return actions
}

/** 预估复制规模（仅统计可见子节点）并检查是否含试卷节点，超过上限提前返回 */
async function inspectCopy(ids: string[], limit: number): Promise<{ total: number; paper: number }> {
  let total = 0
  let paper = 0
  const stack = [...ids]
  while (stack.length > 0) {
    const id = stack.pop() as string
    total += 1
    if (total > limit) return { total, paper }
    const node = await db.nodes.get(id)
    if (node?.paperId) paper += 1
    const children = await db.nodes.where('parentId').equals(id).toArray()
    stack.push(...children.filter((child) => !child.deletedAt).map((child) => child.id))
  }
  return { total, paper }
}

/** 目标文件夹是否位于某个被复制/移动的文件夹内部 */
async function isInsideFolder(targetId: string, folderIds: Set<string>): Promise<boolean> {
  let current: VNode | undefined = await db.nodes.get(targetId)
  let guard = 0
  while (current && guard++ < 200) {
    if (folderIds.has(current.id)) return true
    current = current.parentId ? await db.nodes.get(current.parentId) : undefined
  }
  return false
}

/** 深拷贝一个节点（文件共享内容则复制文本 / 另存 blob）到目标目录 */
async function copyNode(
  source: VNode,
  targetParentId: string,
  scope: Scope,
  affectedIds: string[],
  blobIds: string[],
): Promise<VNode> {
  const name = await uniqueName(scope, targetParentId, source.name)
  if (source.kind === 'folder') {
    const folder = await nodesRepo.createFolder(scope, targetParentId, name)
    affectedIds.push(folder.id)
    const children = (await db.nodes.where('parentId').equals(source.id).toArray())
      .filter((child) => !child.deletedAt)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'zh'))
    for (const child of children) await copyNode(child, folder.id, scope, affectedIds, blobIds)
    return folder
  }
  const input: {
    scope: Scope
    parentId: string
    name: string
    mime?: string
    size?: number
    blobId?: string
    text?: string
  } = { scope, parentId: targetParentId, name }
  if (source.mime) input.mime = source.mime
  if (source.size !== undefined) input.size = source.size
  if (source.text !== undefined) input.text = source.text
  if (source.blobId) {
    const row = await db.blobs.get(source.blobId)
    if (row) {
      const newBlobId = await nodesRepo.saveBlob(row.blob, row.mime || source.mime || 'application/octet-stream')
      input.blobId = newBlobId
      blobIds.push(newBlobId)
    }
  }
  const file = await nodesRepo.createFile(input)
  affectedIds.push(file.id)
  return file
}

/* --------------------------------- 工具 ---------------------------------- */

export const fsTools: ToolDef[] = [
  {
    name: 'fs_list',
    description:
      '列出资料夹或试卷袋中某个目录的内容，返回最多 50 条摘要（id / 名称 / 类型 / 大小）。不传 parentId 表示根目录；列表中的 id 可直接用于 fs_read / fs_move / fs_copy / fs_delete 等工具。',
    parameters: {
      type: 'object',
      properties: {
        scope: scopeField,
        parentId: parentIdField,
        includeDeleted: { type: 'boolean', description: '是否包含回收站中的条目，默认 false' },
      },
      required: ['scope'],
    },
    risk: 'read',
    run: wrap(async (args) => {
      const scope = parseScope(args)
      const parent = await resolveParentFolder(scope, args)
      const includeDeleted = readStrictBool(args, 'includeDeleted') ?? false
      const rows = await nodesRepo.list(scope, parent.id, includeDeleted)
      const items = rows.slice(0, SUMMARY_LIMIT).map(summarize)
      return ok({
        scope,
        parent: { id: parent.id, name: parent.name },
        count: rows.length,
        items,
        ...(rows.length > SUMMARY_LIMIT ? { truncated: true } : {}),
      })
    }),
  },
  {
    name: 'fs_tree',
    description:
      '返回资料夹或试卷袋的目录树摘要（只含文件夹层级与每层的文件数），用于快速了解整体结构；具体文件请用 fs_list。',
    parameters: {
      type: 'object',
      properties: {
        scope: scopeField,
        depth: { type: 'number', description: '展开层数 1-6，默认 3' },
      },
      required: ['scope'],
    },
    risk: 'read',
    run: wrap(async (args) => {
      const scope = parseScope(args)
      const depthRaw = readStrictNumber(args, 'depth')
      const depth = depthRaw ?? 3
      if (!Number.isInteger(depth) || depth < 1 || depth > 6) rejectInvalid('depth 必须是 1-6 的整数', '省略时默认 3 层')
      const root = await nodesRepo.ensureRoot(scope)
      const all = await db.nodes.where('scope').equals(scope).toArray()
      const live = all.filter((node) => !node.deletedAt && node.id !== root.id)
      const children = new Map<string, VNode[]>()
      for (const node of live) {
        const parentKey = node.parentId ?? root.id
        const list = children.get(parentKey)
        if (list) list.push(node)
        else children.set(parentKey, [node])
      }
      for (const list of children.values()) {
        list.sort((a, b) => {
          if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
          return a.order - b.order || a.name.localeCompare(b.name, 'zh')
        })
      }
      let remaining = MAX_TREE_FOLDERS - 1
      let truncated = false
      function buildFolder(node: VNode, level: number): TreeFolderSummary {
        const kids = children.get(node.id) ?? []
        const folders = kids.filter((child) => child.kind === 'folder')
        const files = kids.filter((child) => child.kind === 'file')
        const summary: TreeFolderSummary = { id: node.id, name: node.name, folders: folders.length, files: files.length }
        if (level < depth && folders.length > 0) {
          const expanded: TreeFolderSummary[] = []
          for (const folder of folders) {
            if (remaining <= 0) {
              truncated = true
              break
            }
            remaining -= 1
            expanded.push(buildFolder(folder, level + 1))
          }
          if (expanded.length > 0) summary.children = expanded
          if (expanded.length < folders.length) summary.truncated = true
        } else if (folders.length > 0) {
          summary.truncated = true
        }
        return summary
      }
      const items = live
        .slice()
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'zh') : a.kind === 'folder' ? -1 : 1))
        .slice(0, SUMMARY_LIMIT)
        .map(summarize)
      return ok({
        scope,
        count: live.length,
        items,
        root: buildFolder(root, 0),
        totalFolders: live.filter((node) => node.kind === 'folder').length,
        totalFiles: live.filter((node) => node.kind === 'file').length,
        ...(live.length > SUMMARY_LIMIT || truncated ? { truncated: true } : {}),
      })
    }),
  },
  {
    name: 'fs_search',
    description:
      '按名称关键词在资料夹或试卷袋中模糊搜索节点（不区分大小写），可按 kind / tags 过滤。不传 scope 时同时搜索两个模块；结果最多 50 条，含所在路径。',
    parameters: {
      type: 'object',
      properties: {
        scope: { ...scopeField, description: '可选；省略时同时搜索资料夹与试卷袋' },
        query: { type: 'string', description: '名称关键词，支持部分匹配' },
        kind: { type: 'string', enum: ['folder', 'file'], description: '可选，限定文件或文件夹' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选，标签过滤（命中任意一个即可）' },
      },
      required: ['query'],
    },
    risk: 'read',
    run: wrap(async (args) => {
      const query = requireString(args, 'query', '名称关键词', '先用 fs_tree / fs_list 了解目录，再用名称关键词搜索')
      const scope = parseOptionalScope(args)
      const kindRaw = readString(args, 'kind')
      if (kindRaw && kindRaw !== 'folder' && kindRaw !== 'file') rejectInvalid('kind 只能是 folder 或 file', '省略 kind 表示文件与文件夹都搜索')
      const wantTags = readStringArray(args, 'tags')
      const tagKeys = wantTags?.map((tag) => tag.toLocaleLowerCase())
      const all = scope
        ? await db.nodes.where('scope').equals(scope).toArray()
        : await db.nodes.where('scope').anyOf(['resource', 'paperbag']).toArray()
      const pathOf = makePathResolver(all)
      const keyword = query.toLocaleLowerCase()
      const hits = all
        .filter((node) => {
          if (node.deletedAt) return false
          if (node.parentId === null) return false
          if (kindRaw && node.kind !== kindRaw) return false
          if (tagKeys && !(node.tags ?? []).some((tag) => tagKeys.includes(tag.toLocaleLowerCase()))) return false
          return node.name.toLocaleLowerCase().includes(keyword)
        })
        .sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name, 'zh'))
      const items = hits.slice(0, SUMMARY_LIMIT).map((node) => ({ ...summarize(node), path: pathOf(node) }))
      return ok({ query, count: hits.length, items, ...(hits.length > SUMMARY_LIMIT ? { truncated: true } : {}) })
    }),
  },
  {
    name: 'fs_read',
    description:
      '读取一个文件节点：文本文件返回 content（正文）；图片会把图片内容直接附给你看（imageAttached=true），所有模型都会尝试附带，若当前模型接口不支持图片或内容超限，系统会自动降级为只返回 blobId / mime / size 等文件信息；其它文件返回元信息；文件夹请用 fs_list。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '文件节点 id' },
        includeImage: {
          type: 'boolean',
          description: '读取图片时是否把图片附给模型，默认 true；false 表示只返回文件信息',
        },
      },
      required: ['id'],
    },
    risk: 'read',
    run: wrap(async (args, ctx) => {
      const id = requireString(args, 'id', '节点 id', '先用 fs_list / fs_search 获取有效 id')
      const node = await requireNode(id)
      if (node.kind === 'folder') rejectInvalid(`「${node.name}」是文件夹`, '文件夹内容请用 fs_list，目录结构请用 fs_tree')
      if (isTextNode(node)) {
        const full = node.text ?? ''
        const truncated = full.length > MAX_CONTENT
        return ok({
          id: node.id,
          name: node.name,
          kind: 'file',
          mime: node.mime ?? 'text/plain',
          size: node.size ?? full.length,
          content: truncated ? full.slice(0, MAX_CONTENT) : full,
          ...(truncated ? { truncated: true, contentLength: full.length } : {}),
        })
      }
      if (isImageNode(node)) {
        const base = {
          id: node.id,
          name: node.name,
          kind: 'file' as const,
          mime: node.mime,
          size: node.size,
          blobId: node.blobId,
          image: true as const,
        }
        // 所有模型都尝试附带图片内容：模型不支持图片 / 内容超限时由 agent 捕获接口报错，
        // 自动降级为只返回文件信息并在对话里提示用户（不再按 vision 开关直接拒绝）
        if (readBool(args, 'includeImage') === false) {
          return ok({ ...base, imageAttached: false, note: '调用方要求只返回图片元信息' })
        }
        const row = node.blobId ? await db.blobs.get(node.blobId) : undefined
        if (!row?.blob) return ok({ ...base, imageAttached: false, note: '图片内容不存在或已被清理' })
        const dataUrl = await imageBlobToDataUrl(row.blob)
        if (!dataUrl) return ok({ ...base, imageAttached: false, note: '图片解码失败，无法附带' })
        ctx.onProgress?.({ kind: 'stage', delta: '已读取图片，正在交给模型…' })
        return {
          ok: true,
          data: { ...base, imageAttached: true },
          attachments: [{ kind: 'image' as const, mime: 'image/jpeg', dataUrl, name: node.name }],
        }
      }
      return ok({ id: node.id, name: node.name, kind: 'file', mime: node.mime, size: node.size, blobId: node.blobId })
    }),
  },
  {
    name: 'fs_mkdir',
    description: '新建文件夹；同级重名返回 CONFLICT。parentId 省略或为 null 表示根目录。写操作会记录 OpLog。',
    parameters: {
      type: 'object',
      properties: {
        scope: scopeField,
        parentId: parentIdField,
        name: { type: 'string', description: '文件夹名称（不能为空）' },
      },
      required: ['scope', 'name'],
    },
    risk: 'write',
    run: wrap(async (args, ctx) => {
      const scope = parseScope(args)
      const rawName = requireString(args, 'name', '文件夹名称', '请提供包含有效字符的名称')
      const name = sanitizeName(rawName)
      if (!name) rejectInvalid('文件夹名称不能为空（或只包含非法字符）', '请换一个只含文字、数字、空格的名称')
      const parent = await resolveParentFolder(scope, args)
      const siblings = await nodesRepo.list(scope, parent.id)
      if (siblings.some((node) => node.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        reject('CONFLICT', `「${parent.name}」下已存在同名节点：${name}`, '改用其它名称，或直接用 fs_list 找到已有节点')
      }
      const node = await nodesRepo.createFolder(scope, parent.id, name)
      const actions: UndoAction[] = [{ kind: 'delete', table: 'nodes', ids: [node.id] }]
      const opLogId = await recordOp({
        tool: 'fs_mkdir',
        risk: 'write',
        args,
        affectedIds: [node.id],
        chatId: ctx.chatId,
        summary: '在「' + parent.name + '」新建文件夹「' + node.name + '」',
        before: { undoPlan: { actions } },
      })
      return withOp(opLogId, { ...node })
    }),
  },
  {
    name: 'fs_create_text',
    description:
      '新建文本文件（txt / md / bbcode），内容直接写入（内联存储，单文件不超过 512KB）；同级重名返回 CONFLICT。写操作会记录 OpLog。',
    parameters: {
      type: 'object',
      properties: {
        scope: scopeField,
        parentId: parentIdField,
        name: { type: 'string', description: '文件名；缺扩展名时按 format 补齐' },
        content: { type: 'string', description: '文本内容，可为空字符串' },
        format: { type: 'string', enum: ['txt', 'md', 'bbcode'], description: '可选，省略时按文件名扩展名判断，默认 txt' },
      },
      required: ['scope', 'name', 'content'],
    },
    risk: 'write',
    run: wrap(async (args, ctx) => {
      const scope = parseScope(args)
      const rawName = requireString(args, 'name', '文件名', '请提供包含有效字符的文件名')
      const content = requireContent(args)
      const formatRaw = readString(args, 'format')
      if (formatRaw && formatRaw !== 'txt' && formatRaw !== 'md' && formatRaw !== 'bbcode') {
        rejectInvalid('format 只能是 txt / md / bbcode', '省略时按文件名扩展名判断')
      }
      const baseName = sanitizeName(rawName)
      if (!baseName) rejectInvalid('文件名不能为空（或只包含非法字符）', '请换一个只含文字、数字、空格的名称')
      let finalName: string
      let mime: string
      if (formatRaw) {
        finalName = withExt(baseName, formatRaw)
        mime = formatRaw === 'md' ? 'text/markdown' : 'text/plain'
      } else {
        const ext = extOf(baseName)
        finalName = ext ? baseName : withExt(baseName, 'txt')
        mime = ext === 'md' ? 'text/markdown' : 'text/plain'
      }
      const parent = await resolveParentFolder(scope, args)
      const siblings = await nodesRepo.list(scope, parent.id)
      if (siblings.some((node) => node.name.toLocaleLowerCase() === finalName.toLocaleLowerCase())) {
        reject('CONFLICT', `「${parent.name}」下已存在同名文件：${finalName}`, '改用其它名称，或先用 fs_read 读取已有文件')
      }
      const size = new Blob([content]).size
      const node = await nodesRepo.createFile({ scope, parentId: parent.id, name: finalName, mime, size, text: content })
      const actions: UndoAction[] = [{ kind: 'delete', table: 'nodes', ids: [node.id] }]
      const opLogId = await recordOp({
        tool: 'fs_create_text',
        risk: 'write',
        args,
        affectedIds: [node.id],
        chatId: ctx.chatId,
        summary: '新建文本文件「' + node.name + '」（' + formatSize(size) + '）',
        before: { undoPlan: { actions } },
      })
      return withOp(opLogId, {
        id: node.id,
        name: node.name,
        kind: 'file',
        parentId: node.parentId,
        parentName: parent.name,
        scope,
        size,
        format: formatRaw ?? (extOf(finalName) || 'txt'),
      })
    }),
  },
  {
    name: 'fs_write_text',
    description:
      '覆盖一个文本文件的全部内容（会替换原内容，读取当前内容用 fs_read）；图片、试卷等非文本文件返回 CONFLICT / INVALID_ARGS。写操作会记录 OpLog。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '文本文件节点 id' },
        content: { type: 'string', description: '新的文本内容，可为空字符串' },
      },
      required: ['id', 'content'],
    },
    risk: 'write',
    run: wrap(async (args, ctx) => {
      const id = requireString(args, 'id', '节点 id', '先用 fs_read 或 fs_list 获取文本文件 id')
      const content = requireContent(args)
      const node = await requireNode(id)
      if (node.kind !== 'file') rejectInvalid(`「${node.name}」是文件夹`, '只有文件可以写入文本')
      if (node.paperId) reject('CONFLICT', `「${node.name}」是试卷文件`, '试卷内容请在试卷袋中编辑')
      if (!isTextNode(node)) rejectInvalid(`「${node.name}」不是文本文件`, '只支持写入 txt / md / bbcode 等文本节点，先 fs_read 确认类型')
      const updated = await updateText(id, content)
      const size = updated.size ?? new Blob([content]).size
      const actions: UndoAction[] = [{ kind: 'restore', table: 'nodes', rows: rowsOf([node]) }]
      const opLogId = await recordOp({
        tool: 'fs_write_text',
        risk: 'write',
        args,
        affectedIds: [id],
        chatId: ctx.chatId,
        summary: '更新文本文件「' + updated.name + '」（' + formatSize(size) + '）',
        before: { undoPlan: { actions } },
      })
      return withOp(opLogId, {
        id,
        name: updated.name,
        kind: 'file',
        parentId: node.parentId,
        scope: node.scope,
        size,
      })
    }),
  },
  {
    name: 'fs_rename',
    description:
      '重命名文件或文件夹（文件缺少扩展名时保留原扩展名）；同级重名返回 CONFLICT。写操作会记录 OpLog。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '节点 id' },
        name: { type: 'string', description: '新名称' },
      },
      required: ['id', 'name'],
    },
    risk: 'write',
    run: wrap(async (args, ctx) => {
      const id = requireString(args, 'id', '节点 id', '先用 fs_list / fs_search 获取有效 id')
      const rawName = requireString(args, 'name', '新名称', '请提供包含有效字符的名称')
      const node = await requireNode(id)
      if (node.parentId === null) reject('CONFLICT', '根目录不能重命名', 'root 节点是固定目录')
      const next = sanitizeName(rawName)
      if (!next) rejectInvalid('名称不能为空（或只包含非法字符）', '请提供包含有效字符的名称')
      if (next === node.name) return ok({ id, name: node.name, unchanged: true })
      const preserved =
        node.kind === 'file' && !extOf(next) && extOf(node.name) ? withExt(next, extOf(node.name)) : next
      const siblings = await nodesRepo.list(node.scope, node.parentId)
      if (siblings.some((item) => item.id !== node.id && item.name.toLocaleLowerCase() === preserved.toLocaleLowerCase())) {
        reject('CONFLICT', `同级已存在「${preserved}」`, '换一个名称，或先用 fs_list 查看同级内容')
      }
      const paperRow = node.paperId ? await db.papers.get(node.paperId) : undefined
      const updated = await renameNode(id, next)
      const actions: UndoAction[] = [{ kind: 'restore', table: 'nodes', rows: rowsOf([node]) }]
      if (paperRow) actions.push({ kind: 'restore', table: 'papers', rows: rowsOf([paperRow]) })
      const opLogId = await recordOp({
        tool: 'fs_rename',
        risk: 'write',
        args,
        affectedIds: [id],
        chatId: ctx.chatId,
        summary: '重命名「' + node.name + '」为「' + updated.name + '」',
        before: { undoPlan: { actions } },
      })
      return withOp(opLogId, { id, name: updated.name, previousName: node.name })
    }),
  },
  {
    name: 'fs_move',
    description:
      '把一批节点（≤200）移动到目标文件夹；只能在同一模块内移动，不能移动到自身或子目录，同名会自动改名。写操作会记录 OpLog。',
    parameters: {
      type: 'object',
      properties: {
        ids: idsField,
        targetParentId: targetParentIdField,
      },
      required: ['ids', 'targetParentId'],
    },
    risk: 'write',
    run: wrap(async (args, ctx) => {
      const ids = parseIds(args)
      const targetRaw = readOptionalId(args, 'targetParentId')
      if (targetRaw === null) rejectInvalid('缺少 targetParentId（目标文件夹 id）', '根目录可传 root:resource 或 root:paperbag')
      const nodes = await loadLiveNodes(ids)
      const target = await resolveFolderById(targetRaw)
      for (const node of nodes) {
        if (node.parentId === null) reject('CONFLICT', '根目录不能移动', 'root 节点是固定目录')
        if (node.scope !== target.scope) {
          rejectInvalid(`「${node.name}」属于${SCOPE_LABEL[node.scope]}，目标在${SCOPE_LABEL[target.scope]}`, '只能在同一模块内移动')
        }
        if (node.id === target.id) reject('CONFLICT', '不能移动到自身', 'targetParentId 不能是被移动的节点')
      }
      let moved = 0
      try {
        moved = await moveNodes(ids, target.id)
      } catch (error) {
        reject('CONFLICT', errorMessage(error), '确认目标文件夹不在被移动的文件夹内部，且目标不在回收站中')
      }
      const after = await db.nodes.bulkGet(ids)
      const items = after.filter((node): node is VNode => !!node).map(summarize)
      const actions: UndoAction[] = [{ kind: 'restore', table: 'nodes', rows: rowsOf(nodes) }]
      const opLogId = await recordOp({
        tool: 'fs_move',
        risk: 'write',
        args,
        affectedIds: ids,
        chatId: ctx.chatId,
        summary: '移动 ' + moved + ' 个节点到「' + target.name + '」',
        before: { undoPlan: { actions } },
      })
      return withOp(opLogId, {
        moved,
        ids,
        items,
        target: { id: target.id, name: target.name },
        ...(moved < ids.length ? { note: '部分节点已在目标文件夹中，未重复移动' } : {}),
      })
    }),
  },
  {
    name: 'fs_copy',
    description:
      '把一批节点（≤200）复制到目标文件夹；文件夹会连同子内容一起复制，同名自动改名。试卷节点不支持复制，写操作会记录 OpLog。',
    parameters: {
      type: 'object',
      properties: {
        ids: idsField,
        targetParentId: targetParentIdField,
      },
      required: ['ids', 'targetParentId'],
    },
    risk: 'write',
    run: wrap(async (args, ctx) => {
      const ids = parseIds(args)
      const targetRaw = readOptionalId(args, 'targetParentId')
      if (targetRaw === null) rejectInvalid('缺少 targetParentId（目标文件夹 id）', '根目录可传 root:resource 或 root:paperbag')
      const nodes = await loadLiveNodes(ids)
      const target = await resolveFolderById(targetRaw)
      for (const node of nodes) {
        if (node.parentId === null) reject('CONFLICT', '根目录不能复制', 'root 节点是固定目录')
        if (node.scope !== target.scope) {
          rejectInvalid(`「${node.name}」属于${SCOPE_LABEL[node.scope]}，目标在${SCOPE_LABEL[target.scope]}`, '只能在同一模块内复制')
        }
        if (node.id === target.id) reject('CONFLICT', '不能复制到自身', 'targetParentId 不能是被复制的节点')
        if (node.paperId) reject('CONFLICT', `「${node.name}」是试卷节点`, '试卷请在试卷袋中新建或导入，不支持复制文件节点')
      }
      const folderIds = new Set(nodes.filter((node) => node.kind === 'folder').map((node) => node.id))
      if (folderIds.size > 0 && (await isInsideFolder(target.id, folderIds))) {
        reject('CONFLICT', '不能复制到被复制文件夹自身或其子目录中', '请选择其它目标文件夹')
      }
      const inspection = await inspectCopy(ids, MAX_COPY_NODES)
      if (inspection.total > MAX_COPY_NODES) {
        reject('LIMIT', `待复制内容共 ${inspection.total} 项，超过单次上限 ${MAX_COPY_NODES} 项`, '请分批复制子文件夹，单次复制节点不超过 200 项')
      }
      if (inspection.paper > 0) {
        reject('CONFLICT', `待复制内容中含 ${inspection.paper} 个试卷节点`, '请先在试卷袋中处理这些试卷，或只复制不含试卷的文件夹')
      }
      const affectedIds: string[] = []
      const blobIds: string[] = []
      const created: VNode[] = []
      for (const node of nodes) created.push(await copyNode(node, target.id, target.scope, affectedIds, blobIds))
      const actions: UndoAction[] = []
      if (affectedIds.length > 0) actions.push({ kind: 'delete', table: 'nodes', ids: affectedIds })
      if (blobIds.length > 0) actions.push({ kind: 'delete', table: 'blobs', ids: blobIds })
      const opLogId = await recordOp({
        tool: 'fs_copy',
        risk: 'write',
        args,
        affectedIds,
        chatId: ctx.chatId,
        summary: '复制 ' + affectedIds.length + ' 个节点到「' + target.name + '」',
        before: { undoPlan: { actions } },
      })
      return withOp(opLogId, {
        copied: affectedIds.length,
        target: { id: target.id, name: target.name },
        ids: created.map((node) => node.id),
        items: created.map(summarize),
      })
    }),
  },
  {
    name: 'fs_delete',
    description:
      '删除一批节点（≤200）。默认移入回收站（可用 fs_restore 恢复）；permanent:true 会彻底删除且不可恢复，试卷节点会连带删除试卷数据。危险操作，需要用户确认。',
    parameters: {
      type: 'object',
      properties: {
        ids: idsField,
        permanent: { type: 'boolean', description: '是否彻底删除，默认 false（进回收站）' },
      },
      required: ['ids'],
    },
    risk: 'danger',
    run: wrap(async (args, ctx) => {
      const ids = parseIds(args)
      const permanent = readStrictBool(args, 'permanent') ?? false
      const rows = await db.nodes.bulkGet(ids)
      const missing = ids.filter((_, index) => !rows[index])
      if (missing.length > 0) reject('NOT_FOUND', `节点不存在：${previewList(missing)}`, '先用 fs_list 获取有效 id')
      const nodes = rows.filter((node): node is VNode => !!node)
      if (nodes.some((node) => node.parentId === null)) reject('CONFLICT', '根目录不能删除', 'root 节点是固定目录')
      if (!permanent) {
        const trashed = nodes.filter((node) => node.deletedAt)
        if (trashed.length > 0) {
          reject('NOT_FOUND', `节点已在回收站中：${previewList(trashed.map((node) => node.name))}`, '如需彻底删除请传 permanent: true，恢复请用 fs_restore')
        }
        const snapshots = await trashNodes(ids)
        const affectedIds = snapshots.map((node) => node.id)
        const actions: UndoAction[] = [{ kind: 'restore', table: 'nodes', rows: rowsOf(snapshots) }]
        const opLogId = await recordOp({
          tool: 'fs_delete',
          risk: 'danger',
          args,
          affectedIds,
          chatId: ctx.chatId,
          summary: '删除 ' + ids.length + ' 个节点到回收站（含 ' + affectedIds.length + ' 项）',
          before: { undoPlan: { actions } },
        })
        return withOp(opLogId, {
          deleted: ids.length,
          affected: affectedIds.length,
          permanent: false,
          ids,
          note: '已移入回收站，可用 fs_restore 恢复',
        })
      }
      const snapshot = await snapshotDelete(ids)
      const affectedIds = snapshot.nodes.map((node) => node.id)
      const hasPaper = nodes.some((node) => !!node.paperId)
      const actions = restoreActions(snapshot)
      await purgeNodes(ids)
      const opLogId = await recordOp({
        tool: 'fs_delete',
        risk: 'danger',
        args,
        affectedIds,
        chatId: ctx.chatId,
        summary: '彻底删除 ' + ids.length + ' 个节点（含 ' + affectedIds.length + ' 项）',
        before: { undoPlan: { actions } },
      })
      return withOp(opLogId, {
        deleted: ids.length,
        affected: affectedIds.length,
        permanent: true,
        ids,
        ...(hasPaper ? { warning: '试卷节点及其试卷数据已被彻底删除' } : {}),
      })
    }),
  },
  {
    name: 'fs_restore',
    description:
      '把回收站中的一批节点（≤200）恢复到原目录；需要时会自动恢复被一并回收的上级目录与级联子节点。写操作会记录 OpLog。',
    parameters: {
      type: 'object',
      properties: {
        ids: idsField,
      },
      required: ['ids'],
    },
    risk: 'write',
    run: wrap(async (args, ctx) => {
      const ids = parseIds(args)
      const rows = await db.nodes.bulkGet(ids)
      const missing = ids.filter((_, index) => !rows[index])
      if (missing.length > 0) reject('NOT_FOUND', `节点不存在：${previewList(missing)}`, '先用 fs_list(scope, parentId, includeDeleted:true) 查看回收站')
      const nodes = rows.filter((node): node is VNode => !!node)
      const trashed = nodes.filter((node) => !!node.deletedAt)
      if (trashed.length === 0) {
        rejectInvalid(`节点不在回收站中：${previewList(nodes.map((node) => node.name))}`, '只有已删除（回收站中）的节点才能恢复')
      }
      const restored = await restoreNodes(ids)
      const restoredIds = restored.map((node) => node.id)
      const fresh = await db.nodes.bulkGet(restoredIds)
      const items = fresh
        .filter((node): node is VNode => !!node)
        .slice(0, SUMMARY_LIMIT)
        .map(summarize)
      const actions: UndoAction[] = [{ kind: 'restore', table: 'nodes', rows: rowsOf(restored) }]
      const opLogId = await recordOp({
        tool: 'fs_restore',
        risk: 'write',
        args,
        affectedIds: restoredIds,
        chatId: ctx.chatId,
        summary: '从回收站恢复 ' + restored.length + ' 个节点',
        before: { undoPlan: { actions } },
      })
      return withOp(opLogId, {
        restored: restored.length,
        items,
        ...(restoredIds.length > SUMMARY_LIMIT ? { truncated: true } : {}),
      })
    }),
  },
  {
    name: 'fs_stats',
    description: '统计资料夹或试卷袋的文件数、文件夹数与占用空间，用于汇报或整理前评估。',
    parameters: {
      type: 'object',
      properties: {
        scope: scopeField,
      },
      required: ['scope'],
    },
    risk: 'read',
    run: wrap(async (args) => {
      const scope = parseScope(args)
      await nodesRepo.ensureRoot(scope)
      const rows = await db.nodes.where('scope').equals(scope).toArray()
      const live = rows.filter((node) => !node.deletedAt && node.parentId !== null)
      const files = live.filter((node) => node.kind === 'file')
      const folders = live.filter((node) => node.kind === 'folder')
      const sizeBytes = files.reduce((sum, node) => sum + (node.size ?? 0), 0)
      return ok({
        scope,
        files: files.length,
        folders: folders.length,
        sizeBytes,
        sizeText: formatSize(sizeBytes),
      })
    }),
  },
]

