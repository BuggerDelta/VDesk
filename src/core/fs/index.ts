// 虚拟文件系统（Virtual File System）操作层
// docs/03-技术架构.md：core/fs 负责建 / 删 / 改 / 移 / 复制 / 搜索；
// 所有读写都经过 Repository，AI 工具（D8+）与 UI 复用同一套实现。
import { db } from '@/core/db/schema'
import { kvRepo } from '@/core/db/repos'
import { nodesRepo, rootId } from '@/core/db/repos/nodes'
import type {
  FileFilter,
  FileHit,
  FileSort,
  FileTimeRange,
  FileTypeFilter,
  Scope,
  VNode,
} from '@/core/types'
import {
  compressImage,
  extOf,
  guessMime,
  isImageNode,
  isPdfNode,
  isTextExt,
  isTextNode,
  mimeToExt,
  stripExt,
  withExt,
} from '@/core/utils/files'

/** 小文本直接内联进 nodes.text；超过该大小的文本仍然走 blob */
export const MAX_INLINE_TEXT = 512 * 1024
export const DEFAULT_FOLDER_NAME = '新建文件夹'
export const DEFAULT_TEXT_NAME = '新建文本.txt'

const ILLEGAL_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g

/** 去掉文件系统非法字符，压缩空白 */
export function sanitizeName(raw: string): string {
  return (raw || '').replace(ILLEGAL_NAME_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
}

/** 拆成「主名 + 扩展名（不含点）」 */
export function splitName(name: string): { base: string; ext: string } {
  const base = stripExt(name)
  return { base: base || name, ext: extOf(name) }
}

function stamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

async function siblingsOf(scope: Scope, parentId: string | null): Promise<VNode[]> {
  const pid = parentId || rootId(scope)
  return db.nodes.where('parentId').equals(pid).toArray()
}

/** 在同级目录中生成不会重名的名称（Windows 风格 `名称 (1).ext`） */
export async function uniqueName(
  scope: Scope,
  parentId: string | null,
  desired: string,
  excludeId?: string,
): Promise<string> {
  const rows = await siblingsOf(scope, parentId)
  const taken = new Set(
    rows.filter((n) => !n.deletedAt && n.id !== excludeId).map((n) => n.name.toLocaleLowerCase()),
  )
  const target = sanitizeName(desired) || '未命名'
  if (!taken.has(target.toLocaleLowerCase())) return target
  const { base, ext } = splitName(target)
  for (let i = 1; i < 1000; i++) {
    const candidate = `${base} (${i})${ext ? '.' + ext : ''}`
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate
  }
  return `${base} (${stamp()})${ext ? '.' + ext : ''}`
}

/** 列出某目录下的子节点（默认根目录） */
export async function list(scope: Scope, parentId?: string | null): Promise<VNode[]> {
  return nodesRepo.list(scope, parentId ?? undefined)
}

/** 从根到当前目录的面包屑（含根节点） */
export async function breadcrumb(scope: Scope, folderId?: string | null): Promise<VNode[]> {
  const root = await nodesRepo.ensureRoot(scope)
  if (!folderId || folderId === root.id) return [root]
  try {
    const chain = await nodesRepo.path(folderId)
    return [root, ...chain]
  } catch {
    return [root]
  }
}

/** 新建文件夹（自动去重） */
export async function mkdir(
  scope: Scope,
  parentId: string | null,
  name = DEFAULT_FOLDER_NAME,
): Promise<VNode> {
  const folderId = parentId || rootId(scope)
  const finalName = await uniqueName(scope, folderId, name || DEFAULT_FOLDER_NAME)
  return nodesRepo.createFolder(scope, folderId, finalName)
}

/** 新建文本文件，内容内联在 nodes.text */
export async function createText(
  scope: Scope,
  parentId: string | null,
  name = DEFAULT_TEXT_NAME,
  text = '',
): Promise<VNode> {
  const folderId = parentId || rootId(scope)
  let desired = sanitizeName(name) || DEFAULT_TEXT_NAME
  if (!extOf(desired)) desired = withExt(desired, 'txt')
  const finalName = await uniqueName(scope, folderId, desired)
  return nodesRepo.createFile({
    scope,
    parentId: folderId,
    name: finalName,
    mime: 'text/plain',
    size: new Blob([text]).size,
    text,
  })
}

/** 从浏览器 File 对象落库：文本内联、图片压缩后存 blob、其它原样存 blob */
export async function createFromFile(scope: Scope, parentId: string | null, file: File): Promise<VNode> {
  const folderId = parentId || rootId(scope)
  const safe = sanitizeName(file.name || '未命名文件') || '未命名文件'
  let name = safe
  let mime = file.type || guessMime(safe)
  let text: string | undefined
  let blobId: string | undefined
  let size = file.size

  const textLike = isTextExt(safe) || (mime.startsWith('text/') && mime !== 'text/csv')
  if (textLike && file.size <= MAX_INLINE_TEXT) {
    text = await file.text()
    mime = mime.startsWith('text/') ? mime : 'text/plain'
    size = new Blob([text]).size
  } else if (mime.startsWith('image/')) {
    const blob = await compressImage(file)
    mime = blob.type || mime || 'image/png'
    const targetExt = mimeToExt(mime)
    if (targetExt && extOf(name) !== targetExt) name = withExt(name, targetExt)
    blobId = await nodesRepo.saveBlob(blob, mime)
    size = blob.size
  } else {
    blobId = await nodesRepo.saveBlob(file, mime)
  }

  const finalName = await uniqueName(scope, folderId, name)
  return nodesRepo.createFile({
    scope,
    parentId: folderId,
    name: finalName,
    mime,
    size,
    blobId,
    text,
  })
}

/** 批量上传；单个失败不影响其它文件 */
export async function uploadFiles(
  scope: Scope,
  parentId: string | null,
  files: File[] | FileList,
): Promise<{ created: VNode[]; failed: { name: string; error: string }[] }> {
  const list = Array.from(files)
  const created: VNode[] = []
  const failed: { name: string; error: string }[] = []
  for (const file of list) {
    try {
      created.push(await createFromFile(scope, parentId, file))
    } catch (e) {
      failed.push({
        name: file.name || '未命名文件',
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }
  return { created, failed }
}

/** 剪贴板图片落库 */
export async function pasteImage(
  scope: Scope,
  parentId: string | null,
  blob: Blob,
  name?: string,
): Promise<VNode> {
  const ext = mimeToExt(blob.type) || 'png'
  const fileName = name || `粘贴图片-${stamp()}.${ext}`
  const file = new File([blob], fileName, { type: blob.type || 'image/png' })
  return createFromFile(scope, parentId, file)
}

/** 重命名：保留扩展名、同级去重、同步试卷标题 */
export async function renameNode(id: string, rawName: string): Promise<VNode> {
  const node = await db.nodes.get(id)
  if (!node) throw new Error('文件不存在')
  if (node.parentId === null) throw new Error('根目录不能重命名')

  let next = sanitizeName(rawName)
  if (!next) throw new Error('名称不能为空')
  if (node.kind === 'file' && !extOf(next) && extOf(node.name)) {
    next = withExt(next, extOf(node.name))
  }
  const finalName = await uniqueName(node.scope, node.parentId, next, id)
  if (finalName !== node.name) {
    await nodesRepo.rename(id, finalName)
    if (node.paperId) {
      await db.papers.update(node.paperId, { title: finalName, updatedAt: Date.now() })
    }
  }
  return (await db.nodes.get(id)) ?? { ...node, name: finalName }
}

/** 保存文本文件内容（内联） */
export async function updateText(id: string, text: string): Promise<VNode> {
  const node = await db.nodes.get(id)
  if (!node) throw new Error('文件不存在')
  if (node.kind !== 'file') throw new Error('文件夹不能编辑文本')
  if (node.paperId) throw new Error('试卷内容请在试卷袋中编辑')
  const size = new Blob([text]).size
  await nodesRepo.update(id, { text, size, mime: node.mime ?? 'text/plain' })
  return (await db.nodes.get(id)) ?? { ...node, text, size }
}

/** 移动（拖拽 / AI 归类都会用到）：校验目标、防环、防重名，返回实际移动数量 */
export async function moveNodes(ids: string[], targetParentId: string): Promise<number> {
  const target = await db.nodes.get(targetParentId)
  if (!target || target.kind !== 'folder') throw new Error('目标文件夹不存在')
  if (target.deletedAt) throw new Error('目标文件夹在回收站中')

  const nodes = (await db.nodes.bulkGet(ids)).filter((node): node is VNode => !!node)
  if (nodes.length === 0) throw new Error('没有可移动的内容')

  for (const node of nodes) {
    if (node.deletedAt) throw new Error('回收站中的内容不能移动')
    if (node.parentId === null) throw new Error('根目录不能移动')
    if (node.id === target.id) throw new Error('不能移动到自身')
    if (node.kind === 'folder') {
      // 目标不能是自身的子孙目录
      let cur: VNode | undefined = target
      let depth = 0
      while (cur && depth++ < 200) {
        if (cur.id === node.id) throw new Error('不能移动到自己的子文件夹')
        cur = cur.parentId ? await db.nodes.get(cur.parentId) : undefined
      }
    }
  }

  const movable = nodes.filter((node) => node.parentId !== target.id)
  if (movable.length === 0) return 0

  for (const node of movable) {
    const finalName = await uniqueName(target.scope, target.id, node.name, node.id)
    if (finalName !== node.name) await nodesRepo.rename(node.id, finalName)
  }
  await nodesRepo.move(movable.map((node) => node.id), target.id)
  return movable.length
}

/** 移入回收站（软删除），返回被删除节点的完整快照（含级联子节点），便于撤销 */
export async function trashNodes(ids: string[]): Promise<VNode[]> {
  const snapshots = new Map<string, VNode>()
  for (const id of ids) {
    const stack = [id]
    while (stack.length) {
      const currentId = stack.pop() as string
      const node = await db.nodes.get(currentId)
      if (node) snapshots.set(node.id, node)
      const children = await db.nodes.where('parentId').equals(currentId).toArray()
      stack.push(...children.map((child) => child.id))
    }
  }
  await nodesRepo.remove(ids)
  return [...snapshots.values()]
}

/** 从回收站恢复；自动恢复被一并删除的祖先目录与级联子节点，并处理同级重名 */
export async function restoreNodes(ids: string[]): Promise<VNode[]> {
  const restoreSet = new Map<string, VNode>()

  // 1) 祖先目录：恢复目标节点时它所在的目录链也必须可见
  for (const id of ids) {
    let cur = await db.nodes.get(id)
    while (cur) {
      if (cur.deletedAt && !restoreSet.has(cur.id)) restoreSet.set(cur.id, cur)
      if (cur.parentId === null) break
      cur = await db.nodes.get(cur.parentId)
    }
  }

  // 2) 级联子节点：只恢复与根节点同一次删除（deletedAt 相同或更晚）的子树，
  //    更早单独删除的子节点仍留在回收站。
  for (const id of ids) {
    const root = await db.nodes.get(id)
    if (!root?.deletedAt) continue
    const stack = [root.id]
    while (stack.length) {
      const parentId = stack.pop() as string
      const children = await db.nodes.where('parentId').equals(parentId).toArray()
      for (const child of children) {
        if (child.deletedAt && child.deletedAt >= root.deletedAt && !restoreSet.has(child.id)) {
          restoreSet.set(child.id, child)
        }
        stack.push(child.id)
      }
    }
  }

  const deleted = [...restoreSet.values()]
  for (const node of deleted) {
    if (node.parentId === null) continue
    const finalName = await uniqueName(node.scope, node.parentId, node.name, node.id)
    if (finalName !== node.name) await nodesRepo.rename(node.id, finalName)
  }
  await nodesRepo.restore(deleted.map((node) => node.id))
  return deleted
}

/** 彻底删除（连同子节点与孤立 blob） */
export async function purgeNodes(ids: string[]): Promise<void> {
  await nodesRepo.purge(ids)
}

/** 触发浏览器下载 */
export async function downloadNode(nodeOrId: VNode | string): Promise<void> {
  const node = typeof nodeOrId === 'string' ? await db.nodes.get(nodeOrId) : nodeOrId
  if (!node || node.kind !== 'file') throw new Error('该节点没有可下载的内容')
  let blob: Blob | null = null
  if (node.blobId) {
    const row = await db.blobs.get(node.blobId)
    blob = row?.blob ?? null
  }
  if (!blob && node.text !== undefined) {
    blob = new Blob([node.text], { type: 'text/plain;charset=utf-8' })
  }
  if (!blob) throw new Error('文件内容不存在')
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = node.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 保存一张图片到 blobs（题干图片等场景），返回 blobId / mime / size */
export async function saveImageBlob(
  file: File | Blob,
  name = 'image.png',
): Promise<{ blobId: string; mime: string; size: number }> {
  const source =
    file instanceof File ? file : new File([file], name, { type: file.type || 'image/png' })
  const compressed = await compressImage(source)
  const mime = compressed.type || source.type || 'image/png'
  const blobId = await nodesRepo.saveBlob(compressed, mime)
  return { blobId, mime, size: compressed.size }
}

/** 删除一个 blob（没有其它引用时使用） */
export async function removeBlob(blobId: string): Promise<void> {
  await db.blobs.delete(blobId)
}

/** 读取 blob 并生成 object URL（调用方负责 revoke） */
export async function loadBlobUrl(blobId: string): Promise<string | null> {
  return nodesRepo.loadBlobUrl(blobId)
}

/** 记录「最近打开」并更新节点最后一次打开时间 */
export async function markOpened(node: VNode): Promise<void> {
  if (node.kind === 'file' && node.paperId) {
    // 试卷节点记录到试卷而不是节点，便于「最近打开」直接跳回试卷编辑
    await kvRepo.pushRecent({ type: 'paper', id: node.paperId, title: node.name })
    return
  }
  await nodesRepo.update(node.id, { lastOpenedAt: Date.now() })
  await kvRepo.pushRecent({
    type: node.scope === 'resource' ? 'resource' : 'paper',
    id: node.id,
    title: node.name,
  })
}

/** 目录统计（用于工具栏 / 空态文案） */
export async function folderSummary(scope: Scope, folderId?: string | null) {
  const rows = await list(scope, folderId)
  return {
    total: rows.length,
    folders: rows.filter((n) => n.kind === 'folder').length,
    files: rows.filter((n) => n.kind === 'file').length,
  }
}

/* --------------------------- D3：搜索 / 筛选 / 排序 --------------------------- */

export const DEFAULT_FILE_SORT: FileSort = { field: 'name', dir: 'asc' }
export const EMPTY_FILE_FILTER: FileFilter = { query: '', types: [], timeRange: 'all' }

/** 按扩展名 / MIME 归类，用于筛选与排序 */
export function classifyFile(node: VNode): FileTypeFilter {
  if (node.kind === 'folder') return 'folder'
  if (isImageNode(node)) return 'image'
  if (isPdfNode(node)) return 'pdf'
  if (isTextNode(node)) return 'text'
  return 'other'
}

function fileSortKey(node: VNode): string {
  const order: Record<FileTypeFilter, string> = {
    folder: '0',
    image: '1',
    text: '2',
    pdf: '3',
    other: '4',
  }
  return order[classifyFile(node)] + ':' + extOf(node.name)
}

function timeThreshold(range: FileTimeRange): number {
  if (range === 'all') return 0
  if (range === 'today') {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    return start.getTime()
  }
  const days = range === '7d' ? 7 : 30
  return Date.now() - days * 24 * 3600 * 1000
}

/** 名称模糊 + 类型 + 时间筛选（文件名包含关键字，忽略大小写） */
export function matchesFileFilter(node: VNode, filter: FileFilter): boolean {
  const keyword = filter.query.trim().toLocaleLowerCase()
  if (keyword && !node.name.toLocaleLowerCase().includes(keyword)) return false
  if (filter.types.length > 0 && !filter.types.includes(classifyFile(node))) return false
  if (filter.timeRange !== 'all' && node.updatedAt < timeThreshold(filter.timeRange)) return false
  return true
}

/** 排序：文件夹永远在前，同组内按字段与方向排序 */
export function sortNodes(nodes: VNode[], sort: FileSort = DEFAULT_FILE_SORT): VNode[] {
  const direction = sort.dir === 'desc' ? -1 : 1
  return [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
    let result = 0
    switch (sort.field) {
      case 'name':
        result = a.name.localeCompare(b.name, 'zh')
        break
      case 'updatedAt':
        result = a.updatedAt - b.updatedAt
        break
      case 'size':
        result = (a.size ?? 0) - (b.size ?? 0)
        break
      case 'type':
        result = fileSortKey(a).localeCompare(fileSortKey(b)) || a.name.localeCompare(b.name, 'zh')
        break
    }
    return result * direction
  })
}

/** 列出目录并按排序规则返回 */
export async function listSorted(
  scope: Scope,
  parentId?: string | null,
  sort: FileSort = DEFAULT_FILE_SORT,
): Promise<VNode[]> {
  const rows = await nodesRepo.list(scope, parentId ?? undefined)
  return sortNodes(rows, sort)
}

/** 生成「从根到父级」的路径解析器（一次读取、内存内复用） */
function createPathResolver(all: VNode[]) {
  const byId = new Map(all.map((node) => [node.id, node]))
  return function resolvePath(node: VNode): VNode[] {
    const chain: VNode[] = []
    let cur = node.parentId ? byId.get(node.parentId) : undefined
    let depth = 0
    while (cur && depth++ < 200) {
      chain.unshift(cur)
      if (cur.parentId === null) break
      cur = byId.get(cur.parentId)
    }
    return chain
  }
}

/** 资料夹内搜索：跨当前 scope 全部目录（不含根与回收站），返回结果与所在位置 */
export async function searchNodes(
  scope: Scope,
  filter: FileFilter,
  sort: FileSort = DEFAULT_FILE_SORT,
): Promise<FileHit[]> {
  const all = await db.nodes.where('scope').equals(scope).toArray()
  const root = rootId(scope)
  const resolvePath = createPathResolver(all)
  const hits = all
    .filter((node) => !node.deletedAt && node.id !== root && matchesFileFilter(node, filter))
    .map((node) => ({ node, path: resolvePath(node) }))
  const byId = new Map(hits.map((hit) => [hit.node.id, hit]))
  return sortNodes(hits.map((hit) => hit.node), sort)
    .map((node) => byId.get(node.id))
    .filter((hit): hit is FileHit => !!hit)
    .slice(0, 500)
}

/** 回收站条目：只展示「被删除的顶层节点」（子节点随父级一起回收） */
export async function trashList(scope: Scope): Promise<(FileHit & { deletedAt: number })[]> {
  const all = await db.nodes.where('scope').equals(scope).toArray()
  const byId = new Map(all.map((node) => [node.id, node]))
  const resolvePath = createPathResolver(all)
  const roots = all.filter((node) => {
    if (!node.deletedAt) return false
    if (!node.parentId) return true
    return !byId.get(node.parentId)?.deletedAt
  })
  return roots
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
    .map((node) => ({ node, path: resolvePath(node), deletedAt: node.deletedAt as number }))
}

/** 回收站顶层条目数（工具栏角标用） */
export async function trashCount(scope: Scope): Promise<number> {
  return (await trashList(scope)).length
}

/** 某节点下的子孙数量（回收站条目显示「含 N 项」） */
export async function subtreeCount(id: string): Promise<number> {
  let count = 0
  const stack = [id]
  while (stack.length) {
    const current = stack.pop() as string
    const children = await db.nodes.where('parentId').equals(current).toArray()
    count += children.length
    stack.push(...children.map((child) => child.id))
  }
  return count
}

/** 清空回收站，返回清掉的顶层条目数 */
export async function emptyTrash(scope: Scope): Promise<number> {
  const roots = await trashList(scope)
  if (roots.length === 0) return 0
  await nodesRepo.purge(roots.map((hit) => hit.node.id))
  return roots.length
}

/** 30 天自动清理：彻底删除过期回收站内容（应用启动时调用），返回清理的顶层条目数 */
export async function purgeExpiredTrash(days = 30): Promise<number> {
  const cutoff = Date.now() - days * 24 * 3600 * 1000
  const all = await db.nodes.toArray()
  const expired = all.filter((node) => !!node.deletedAt && (node.deletedAt as number) < cutoff)
  if (expired.length === 0) return 0
  const expiredIds = new Set(expired.map((node) => node.id))
  const roots = expired.filter((node) => !node.parentId || !expiredIds.has(node.parentId))
  if (roots.length === 0) return 0
  await nodesRepo.purge(roots.map((node) => node.id))
  return roots.length
}

export const vfs = {
  list,
  breadcrumb,
  mkdir,
  createText,
  createFromFile,
  uploadFiles,
  pasteImage,
  rename: renameNode,
  updateText,
  move: moveNodes,
  trash: trashNodes,
  restore: restoreNodes,
  purge: purgeNodes,
  download: downloadNode,
  markOpened,
  saveImage: saveImageBlob,
  removeBlob,
  loadBlobUrl,
  folderSummary,
  classifyFile,
  matchesFileFilter,
  sortNodes,
  listSorted,
  searchNodes,
  trashList,
  trashCount,
  subtreeCount,
  emptyTrash,
  purgeExpiredTrash,
  DEFAULT_FILE_SORT,
  EMPTY_FILE_FILTER,
  uniqueName,
  sanitizeName,
  splitName,
  rootId,
  MAX_INLINE_TEXT,
  DEFAULT_FOLDER_NAME,
  DEFAULT_TEXT_NAME,
}

export { rootId }
