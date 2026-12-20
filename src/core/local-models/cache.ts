// 内置本地模型文件缓存：使用 IndexedDB 保存模型权重与配置文件（按 仓库/文件路径 去重），
// 并实现 transformers.js 需要的 customCache 接口（match / put），让加载阶段完全离线读取本机缓存。
import { getBuiltinModel } from './catalog'

const DB_NAME = 'vdesk-local-models'
const DB_VERSION = 1
const STORE = 'files'

export interface LocalFileRecord {
  key: string
  repo: string
  path: string
  blob: Blob
  size: number
  type: string
  updatedAt: number
}

/** 把 transformers 传入的远程 URL / 本地路径统一为 "repo/path" 形式的稳定键 */
export function normalizeCacheKey(key: string): string {
  const clean = key.split(/[?#]/)[0] || ''
  const idx = clean.indexOf('/resolve/')
  if (idx >= 0) {
    const before = clean.slice(0, idx).split('/').filter(Boolean)
    const repoId = before.slice(-2).join('/')
    const rest = clean.slice(idx + '/resolve/'.length).split('/').slice(1).join('/')
    if (repoId && rest) return repoId + '/' + rest
  }
  return clean.replace(/^\/+/, '')
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB，无法缓存本地模型'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'key' })
        store.createIndex('repo', 'repo', { unique: false })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('打开本地模型缓存失败'))
    request.onblocked = () => reject(new Error('本地模型缓存数据库被其它页面占用，请关闭其它 VDesk 页面后重试'))
  }).catch((error) => {
    dbPromise = null
    throw error
  })
  return dbPromise
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('本地模型缓存操作失败'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('本地模型缓存写入失败'))
    tx.onabort = () => reject(tx.error || new Error('本地模型缓存写入被中止'))
  })
}

export async function getLocalFile(key: string): Promise<LocalFileRecord | null> {
  const normalized = normalizeCacheKey(key)
  const db = await openDb()
  const tx = db.transaction(STORE, 'readonly')
  const record = await requestToPromise<LocalFileRecord | undefined>(tx.objectStore(STORE).get(normalized))
  return record ?? null
}

export async function putLocalFile(
  repo: string,
  path: string,
  blob: Blob,
  type = 'application/octet-stream',
): Promise<void> {
  const key = repo + '/' + path
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const record: LocalFileRecord = {
    key,
    repo,
    path,
    blob,
    size: blob.size,
    type,
    updatedAt: Date.now(),
  }
  tx.objectStore(STORE).put(record)
  await txDone(tx)
}

/** 删除整组模型的所有量化/配置文件；返回删除的记录数 */
export async function deleteLocalRepo(repo: string): Promise<number> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  const store = tx.objectStore(STORE)
  const keys = await requestToPromise<IDBValidKey[]>(store.index('repo').getAllKeys(repo))
  for (const key of keys) store.delete(key)
  await txDone(tx)
  return keys.length
}

/** 每个仓库已缓存的字节数（repo -> bytes） */
export async function listCachedRepoBytes(): Promise<Record<string, number>> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readonly')
  const records = await requestToPromise<LocalFileRecord[]>(tx.objectStore(STORE).getAll())
  const result: Record<string, number> = {}
  for (const record of records) {
    result[record.repo] = (result[record.repo] ?? 0) + record.size
  }
  return result
}

/** 某个仓库已缓存的全部文件（path + size），用于校验某设备的模型是否完整 */
export async function listLocalRepoFiles(repo: string): Promise<Array<{ path: string; size: number }>> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readonly')
  const records = await requestToPromise<LocalFileRecord[]>(tx.objectStore(STORE).index('repo').getAll(repo))
  return records.map((record) => ({ path: record.path, size: record.size }))
}

/** 当前站点已用/可用存储配额估算（浏览器可能返回近似值） */
export async function estimateLocalStorage(): Promise<{ usage?: number; quota?: number }> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const { usage, quota } = await navigator.storage.estimate()
      return { usage, quota }
    }
  } catch {
    // 某些 WebView 不支持配额估算
  }
  return {}
}

/** 清空本地模型缓存（调试 / 重置用） */
export async function clearLocalModelCache(): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(STORE, 'readwrite')
  tx.objectStore(STORE).clear()
  await txDone(tx)
}

function guessContentType(path: string): string {
  if (path.endsWith('.json') || path.endsWith('.jinja')) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

/** transformers.js env.customCache 适配器：match 返回带 content-length 的 Response，put 读取后落库 */
export const transformersLocalCache = {
  async match(key: string): Promise<Response | undefined> {
    try {
      const normalized = normalizeCacheKey(key)
      const record = await getLocalFile(normalized)
      if (!record) return undefined
      return new Response(record.blob, {
        status: 200,
        headers: {
          'content-length': String(record.size),
          'content-type': record.type || guessContentType(record.path),
        },
      })
    } catch {
      return undefined
    }
  },
  async put(key: string, value: Response): Promise<void> {
    const normalized = normalizeCacheKey(key)
    const segments = normalized.split('/')
    const repoId = segments.slice(0, 2).join('/')
    const path = segments.slice(2).join('/')
    const blob = await value.blob()
    await putLocalFile(repoId, path, blob, value.headers.get('content-type') || guessContentType(path))
  },
}

/** 根据内置模型 id 取实际仓库 id */
export function repoIdForModel(modelId: string): string {
  return getBuiltinModel(modelId)?.repo ?? ''
}
