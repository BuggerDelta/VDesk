// D10 全量备份：把 IndexedDB 全部业务表 + 附件导出为单个 JSON / ZIP，并支持覆盖 / 合并导入。
// 结构参考 src/core/export/paperJson.ts：顶层带 format / version / exportedAt。
// ZIP 里 backup.json 只存附件元信息，附件二进制放在 blobs/<id>，避免 base64 把整包撑大；
// JSON 备份则把附件 base64 内联，方便单文件传输。
import JSZip from 'jszip'
import { saveAs } from 'file-saver'
import type { Table } from 'dexie'
import { kvRepo } from '@/core/db/repos'
import { db, type KVRow } from '@/core/db/schema'
import { APP_VERSION } from '@/core/version'
import type {
  Attempt,
  ChatMessage,
  ChatSession,
  Note,
  OpLog,
  Paper,
  PlanItem,
  Question,
  VNode,
  WrongItem,
} from '@/core/types'

export const BACKUP_FORMAT = 'vdesk-backup'
/** 备份格式版本：结构发生不兼容变化时 +1 */
export const BACKUP_VERSION = 1
/** 对应的 IndexedDB schema 版本（与 db.version 保持一致） */
export const BACKUP_SCHEMA_VERSION = 1
export const BACKUP_APP_VERSION = APP_VERSION
/** kv 里记录上次导出时间（毫秒时间戳）的 key */
export const BACKUP_LAST_EXPORT_KEY = 'backup.lastExportAt'

export type BackupFormat = 'zip' | 'json'

/** 12 张业务表；附件 blobs 单独处理，不放进 data */
export const BACKUP_TABLES = [
  'nodes', 'papers', 'questions', 'attempts', 'wrongItems', 'notes',
  'plans', 'chats', 'messages', 'opLogs', 'settings', 'kv',
] as const
export type BackupTableName = (typeof BACKUP_TABLES)[number]

/** data 字段：除 blobs 外全部业务表的完整行 */
export interface BackupTableRows {
  nodes: VNode[]
  papers: Paper[]
  questions: Question[]
  attempts: Attempt[]
  wrongItems: WrongItem[]
  notes: Note[]
  plans: PlanItem[]
  chats: ChatSession[]
  messages: ChatMessage[]
  opLogs: OpLog[]
  settings: KVRow[]
  kv: KVRow[]
}

/** 各表行数 + 附件数 */
export type BackupCounts = Record<BackupTableName, number> & { blobs: number }
/** 导入时各表实际写入的行数 */
export type BackupWriteCounts = Record<BackupTableName, number>

/** JSON 备份里的附件条目：二进制 base64 内联 */
export interface BackupBlobJson {
  id: string
  mime: string
  size: number
  createdAt: number
  base64: string
}

/** ZIP 备份里的附件条目：二进制单独放在压缩包内 */
export interface BackupBlobFile {
  id: string
  mime: string
  size: number
  createdAt: number
  /** 压缩包内相对路径，形如 blobs/<id> */
  file: string
}

/** 解析后的附件：已还原为 Blob，可直接写回 IndexedDB */
export interface ParsedBackupBlob {
  id: string
  mime: string
  size: number
  createdAt: number
  blob: Blob
}

export interface BackupPayload<B> {
  format: typeof BACKUP_FORMAT
  version: number
  schemaVersion: number
  exportedAt: number
  appVersion: string
  counts: BackupCounts
  data: BackupTableRows
  blobs: B[]
}

export type BackupJsonPayload = BackupPayload<BackupBlobJson>
export type BackupZipPayload = BackupPayload<BackupBlobFile>

/** 设置页展示用的本机数据统计 */
export interface BackupStats {
  counts: BackupCounts
  /** 未删除的资料文件数（不含文件夹） */
  fileCount: number
  /** 附件总字节数 */
  blobBytes: number
  /** 浏览器存储占用 / 配额估算（不支持时为 undefined） */
  usage?: number
  quota?: number
}

export interface BackupExportResult {
  format: BackupFormat
  fileName: string
  bytes: number
  counts: BackupCounts
  blobBytes: number
}

/** 解析并校验完成、等待用户确认的备份文件 */
export interface ParsedBackup {
  fileName: string
  format: BackupFormat
  version: number
  schemaVersion: number
  exportedAt: number
  appVersion: string
  counts: BackupCounts
  /** 备份内未删除的资料文件数 */
  fileCount: number
  blobBytes: number
  data: BackupTableRows
  blobs: ParsedBackupBlob[]
}

/** replace = 覆盖本机全部数据；merge = 只补充本机不存在的记录 */
export type BackupMode = 'replace' | 'merge'

export interface BackupImportResult {
  mode: BackupMode
  /** 各表实际写入行数 */
  counts: BackupWriteCounts
  /** 实际写入的附件数 */
  blobs: number
  /** 因本机已存在而跳过的行数（含附件） */
  skipped: number
}

const BLOB_DIR = 'blobs'
const BACKUP_JSON = 'backup.json'

type AnyRow = Record<string, unknown>

/** 取 Dexie 表对象：12 张业务表主键都是 string（id 或 key） */
function tableOf(name: BackupTableName): Table<AnyRow, string> {
  return db.table<AnyRow, string>(name)
}

/** settings / kv 用 key 作主键，其它表用 id */
function keyFieldOf(name: BackupTableName): 'id' | 'key' {
  return name === 'settings' || name === 'kv' ? 'key' : 'id'
}

/** 从错误对象里取可读信息 */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/* ------------------------------ 时间 / 体积格式化 ------------------------------ */

/** 文件名形如 VDesk备份-20261114-1000.vdesk.zip / .vdesk.json */
export function backupFileName(format: BackupFormat, date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp =
    date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) +
    '-' + pad(date.getHours()) + pad(date.getMinutes())
  return 'VDesk备份-' + stamp + '.vdesk.' + format
}

/** YYYY-MM-DD HH:mm，用于「上次备份」与导入摘要 */
export function formatBackupTime(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return '未知时间'
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  )
}

/** 人类可读体积：0 B / 12 KB / 3.4 MB */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / Math.pow(1024, exponent)
  const text = exponent === 0 ? String(Math.round(value)) : value.toFixed(value >= 10 ? 0 : 1)
  return text + ' ' + units[exponent]
}

/* ------------------------------ base64 工具 ------------------------------ */

/** ArrayBuffer → base64（分块处理，避免超大附件触发栈溢出） */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

/** base64 → 字节；内容损坏时抛出异常由调用方翻译成中文提示 */
function base64ToBytes(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes.buffer
}

/** 复制出独立的 ArrayBuffer（Blob 构造函数需要非 SharedArrayBuffer 视图） */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/* ------------------------------ 读取本机数据 ------------------------------ */

/** 读取 12 张业务表的完整行 */
async function readAllRows(): Promise<BackupTableRows> {
  const rows: Record<string, AnyRow[]> = {}
  await Promise.all(
    BACKUP_TABLES.map(async (name) => {
      rows[name] = await tableOf(name).toArray()
    }),
  )
  return rows as unknown as BackupTableRows
}

function countRows(data: BackupTableRows, blobCount: number): BackupCounts {
  const raw = data as unknown as Record<string, unknown[]>
  const counts = {} as BackupCounts
  for (const name of BACKUP_TABLES) {
    counts[name] = raw[name]?.length ?? 0
  }
  counts.blobs = blobCount
  return counts
}

function countFiles(nodes: VNode[]): number {
  return nodes.filter((node) => node.kind === 'file' && !node.deletedAt).length
}

function sumBlobBytes(rows: { size: number }[]): number {
  return rows.reduce((total, row) => total + (Number.isFinite(row.size) ? row.size : 0), 0)
}

/** 设置页统计：各表行数、资料文件数、附件总大小、存储占用估算 */
export async function getBackupStats(): Promise<BackupStats> {
  const [data, blobRows] = await Promise.all([readAllRows(), db.blobs.toArray()])
  let usage: number | undefined
  let quota: number | undefined
  try {
    if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
      const estimate = await navigator.storage.estimate()
      usage = estimate.usage
      quota = estimate.quota
    }
  } catch {
    // 隐私模式 / 老浏览器不支持估算接口，忽略即可
  }
  return {
    counts: countRows(data, blobRows.length),
    fileCount: countFiles(data.nodes),
    blobBytes: sumBlobBytes(blobRows),
    usage,
    quota,
  }
}

/* ------------------------------ 导出 ------------------------------ */

/** JSON 备份：附件 base64 内联 */
export async function exportBackupJson(): Promise<BackupExportResult> {
  const exportedAt = Date.now()
  const [blobRows, data] = await Promise.all([db.blobs.toArray(), readAllRows()])
  const blobs: BackupBlobJson[] = []
  for (const row of blobRows) {
    const buffer = await row.blob.arrayBuffer()
    blobs.push({
      id: row.id,
      mime: row.mime,
      size: row.size,
      createdAt: row.createdAt,
      base64: arrayBufferToBase64(buffer),
    })
  }
  const payload: BackupJsonPayload = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt,
    appVersion: BACKUP_APP_VERSION,
    counts: countRows(data, blobs.length),
    data,
    blobs,
  }
  const fileName = backupFileName('json', new Date(exportedAt))
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
  saveAs(blob, fileName)
  await kvRepo.set(BACKUP_LAST_EXPORT_KEY, exportedAt)
  return {
    format: 'json',
    fileName,
    bytes: blob.size,
    counts: payload.counts,
    blobBytes: sumBlobBytes(blobRows),
  }
}

/** ZIP 备份（推荐）：backup.json + blobs/<id> 二进制，附件不膨胀 */
export async function exportBackupZip(): Promise<BackupExportResult> {
  const exportedAt = Date.now()
  const [blobRows, data] = await Promise.all([db.blobs.toArray(), readAllRows()])
  const zip = new JSZip()
  const blobs: BackupBlobFile[] = []
  for (const row of blobRows) {
    const file = BLOB_DIR + '/' + row.id
    blobs.push({ id: row.id, mime: row.mime, size: row.size, createdAt: row.createdAt, file })
    // 图片 / PDF 等本身已压缩，直接 STORE，避免二次压缩耗时
    zip.file(file, row.blob, { compression: 'STORE' })
  }
  const payload: BackupZipPayload = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt,
    appVersion: BACKUP_APP_VERSION,
    counts: countRows(data, blobs.length),
    data,
    blobs,
  }
  zip.file(BACKUP_JSON, JSON.stringify(payload, null, 2), {
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
  let archive: Blob
  try {
    archive = await zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
      mimeType: 'application/zip',
    })
  } catch (error) {
    throw new Error('生成压缩包失败：' + errorText(error))
  }
  const fileName = backupFileName('zip', new Date(exportedAt))
  saveAs(archive, fileName)
  await kvRepo.set(BACKUP_LAST_EXPORT_KEY, exportedAt)
  return {
    format: 'zip',
    fileName,
    bytes: archive.size,
    counts: payload.counts,
    blobBytes: sumBlobBytes(blobRows),
  }
}

/** 按格式触发浏览器下载 */
export function exportBackup(format: BackupFormat): Promise<BackupExportResult> {
  return format === 'zip' ? exportBackupZip() : exportBackupJson()
}

/* ------------------------------ 解析 / 校验 ------------------------------ */

interface NormalizedPayload {
  version: number
  schemaVersion: number
  exportedAt: number
  appVersion: string
  data: BackupTableRows
  blobRefs: unknown[]
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('备份内容不是合法的 JSON')
  }
}

/** 校验顶层字段与 data 结构，返回可直接用于导入的规范化结果 */
function normalizePayload(raw: unknown): NormalizedPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('文件不是 VDesk 备份')
  }
  const obj = raw as Record<string, unknown>
  if (obj.format !== BACKUP_FORMAT) {
    throw new Error('文件不是 VDesk 备份（format 不匹配）')
  }
  const version =
    typeof obj.version === 'number' && Number.isFinite(obj.version) ? obj.version : Number.NaN
  if (Number.isNaN(version)) throw new Error('备份文件缺少版本号')
  const schemaVersion =
    typeof obj.schemaVersion === 'number' && Number.isFinite(obj.schemaVersion)
      ? obj.schemaVersion
      : version
  if (version > BACKUP_VERSION || schemaVersion > BACKUP_SCHEMA_VERSION) {
    throw new Error(
      '备份文件版本过高（v' + version + ' / schema v' + schemaVersion + '），' +
        '当前应用最高支持 v' + BACKUP_VERSION + '，请升级 VDesk 后再导入',
    )
  }
  if (!obj.data || typeof obj.data !== 'object' || Array.isArray(obj.data)) {
    throw new Error('备份缺少 data 字段')
  }
  const dataObj = obj.data as Record<string, unknown>
  for (const name of BACKUP_TABLES) {
    const rows = dataObj[name]
    if (!Array.isArray(rows)) {
      throw new Error('备份数据不完整：缺少 data.' + name + ' 字段')
    }
    const keyField = keyFieldOf(name)
    rows.forEach((row, index) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error('备份数据格式不正确：data.' + name + ' 第 ' + (index + 1) + ' 项不是对象')
      }
      const key = (row as Record<string, unknown>)[keyField]
      if (typeof key !== 'string' || key.length === 0) {
        throw new Error(
          '备份数据格式不正确：data.' + name + ' 第 ' + (index + 1) + ' 项缺少 ' + keyField,
        )
      }
    })
  }
  if (obj.blobs !== undefined && !Array.isArray(obj.blobs)) {
    throw new Error('备份数据格式不正确：blobs 必须是数组')
  }
  const exportedAt =
    typeof obj.exportedAt === 'number' && Number.isFinite(obj.exportedAt)
      ? obj.exportedAt
      : Date.now()
  return {
    version,
    schemaVersion,
    exportedAt,
    appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : '未知',
    data: dataObj as unknown as BackupTableRows,
    blobRefs: (obj.blobs as unknown[] | undefined) ?? [],
  }
}

function readBlobMeta(entry: Record<string, unknown>) {
  const mime = typeof entry.mime === 'string' && entry.mime ? entry.mime : 'application/octet-stream'
  const size = typeof entry.size === 'number' && Number.isFinite(entry.size) ? entry.size : 0
  const createdAt =
    typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now()
  return { mime, size, createdAt }
}

/** 解析 JSON 备份里的附件（base64） */
function parseJsonBlobs(refs: unknown[]): ParsedBackupBlob[] {
  return refs.map((ref, index) => {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
      throw new Error('备份中的附件第 ' + (index + 1) + ' 项格式不正确')
    }
    const entry = ref as Record<string, unknown>
    if (typeof entry.id !== 'string' || entry.id.length === 0) {
      throw new Error('备份中的附件第 ' + (index + 1) + ' 项缺少 id')
    }
    if (typeof entry.base64 !== 'string') {
      throw new Error('备份中的附件 ' + entry.id + ' 缺少 base64 数据')
    }
    let bytes: ArrayBuffer
    try {
      bytes = base64ToBytes(entry.base64)
    } catch {
      throw new Error('备份中的附件 ' + entry.id + ' 数据损坏（base64 解析失败）')
    }
    const meta = readBlobMeta(entry)
    return {
      id: entry.id,
      mime: meta.mime,
      size: meta.size || bytes.byteLength,
      createdAt: meta.createdAt,
      blob: new Blob([bytes], { type: meta.mime }),
    }
  })
}

/** 解析 ZIP 备份里的附件（blobs/<id> 二进制） */
async function parseZipBlobs(zip: JSZip, refs: unknown[]): Promise<ParsedBackupBlob[]> {
  const blobs: ParsedBackupBlob[] = []
  for (let index = 0; index < refs.length; index += 1) {
    const ref = refs[index]
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
      throw new Error('备份中的附件第 ' + (index + 1) + ' 项格式不正确')
    }
    const entry = ref as Record<string, unknown>
    if (typeof entry.id !== 'string' || entry.id.length === 0) {
      throw new Error('备份中的附件第 ' + (index + 1) + ' 项缺少 id')
    }
    const filePath =
      typeof entry.file === 'string' && entry.file.length > 0
        ? entry.file
        : BLOB_DIR + '/' + entry.id
    const zipFile = zip.file(filePath)
    if (!zipFile) throw new Error('压缩包内缺少附件文件：' + filePath)
    let bytes: Uint8Array
    try {
      bytes = await zipFile.async('uint8array')
    } catch (error) {
      throw new Error('读取附件文件失败：' + filePath + '（' + errorText(error) + '）')
    }
    const meta = readBlobMeta(entry)
    blobs.push({
      id: entry.id,
      mime: meta.mime,
      size: meta.size || bytes.byteLength,
      createdAt: meta.createdAt,
      blob: new Blob([toArrayBuffer(bytes)], { type: meta.mime }),
    })
  }
  return blobs
}

function toParsedBackup(
  file: File,
  format: BackupFormat,
  payload: NormalizedPayload,
  blobs: ParsedBackupBlob[],
): ParsedBackup {
  return {
    fileName: file.name,
    format,
    version: payload.version,
    schemaVersion: payload.schemaVersion,
    exportedAt: payload.exportedAt,
    appVersion: payload.appVersion,
    counts: countRows(payload.data, blobs.length),
    fileCount: countFiles(payload.data.nodes),
    blobBytes: blobs.reduce((total, blob) => total + blob.blob.size, 0),
    data: payload.data,
    blobs,
  }
}

async function parseZipBackup(file: File): Promise<ParsedBackup> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(file)
  } catch (error) {
    throw new Error('解压失败：' + errorText(error))
  }
  const jsonFile = zip.file(BACKUP_JSON)
  if (!jsonFile) throw new Error('压缩包里缺少 backup.json，可能不是 VDesk 备份')
  let text: string
  try {
    text = await jsonFile.async('string')
  } catch (error) {
    throw new Error('读取 backup.json 失败：' + errorText(error))
  }
  const payload = normalizePayload(parseJsonText(text))
  const blobs = await parseZipBlobs(zip, payload.blobRefs)
  return toParsedBackup(file, 'zip', payload, blobs)
}

async function parseJsonBackup(file: File): Promise<ParsedBackup> {
  let text: string
  try {
    text = await file.text()
  } catch (error) {
    throw new Error('读取文件失败：' + errorText(error))
  }
  const payload = normalizePayload(parseJsonText(text))
  const blobs = parseJsonBlobs(payload.blobRefs)
  return toParsedBackup(file, 'json', payload, blobs)
}

/**
 * 解析备份文件：按内容魔数识别 ZIP（PK\x03\x04）或 JSON，不信任文件后缀。
 * 只做解析与校验，不写数据库；返回的摘要供确认弹窗展示。
 */
export async function parseBackupFile(file: File): Promise<ParsedBackup> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  const isZip =
    head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04
  return isZip ? parseZipBackup(file) : parseJsonBackup(file)
}

/* ------------------------------ 导入 ------------------------------ */

function emptyWriteCounts(): BackupWriteCounts {
  const counts = {} as BackupWriteCounts
  for (const name of BACKUP_TABLES) counts[name] = 0
  return counts
}

function rowsByTable(parsed: ParsedBackup): Record<string, AnyRow[]> {
  return parsed.data as unknown as Record<string, AnyRow[]>
}

function blobRowsOf(parsed: ParsedBackup) {
  return parsed.blobs.map((item) => ({
    id: item.id,
    blob: item.blob,
    mime: item.mime,
    size: item.size,
    createdAt: item.createdAt,
  }))
}

/** 覆盖导入：清空全部表后写入备份数据 */
async function importReplace(parsed: ParsedBackup): Promise<BackupImportResult> {
  const counts = emptyWriteCounts()
  const rows = rowsByTable(parsed)
  const blobRows = blobRowsOf(parsed)
  let writtenBlobs = 0
  try {
    await db.transaction('rw', db.tables, async () => {
      for (const name of BACKUP_TABLES) await tableOf(name).clear()
      await db.blobs.clear()
      for (const name of BACKUP_TABLES) {
        const tableRows = rows[name]
        if (!tableRows || tableRows.length === 0) continue
        await tableOf(name).bulkPut(tableRows)
        counts[name] = tableRows.length
      }
      if (blobRows.length > 0) {
        await db.blobs.bulkPut(blobRows)
        writtenBlobs = blobRows.length
      }
    })
  } catch (error) {
    throw new Error('写入本机数据库失败：' + errorText(error))
  }
  return { mode: 'replace', counts, blobs: writtenBlobs, skipped: 0 }
}

/** 合并导入：只写入本机不存在的行；settings / kv 只补不存在的 key（保留本机 AI Key） */
async function importMerge(parsed: ParsedBackup): Promise<BackupImportResult> {
  const counts = emptyWriteCounts()
  const rows = rowsByTable(parsed)
  const blobRows = blobRowsOf(parsed)
  let writtenBlobs = 0
  let skipped = 0
  try {
    await db.transaction('rw', db.tables, async () => {
      for (const name of BACKUP_TABLES) {
        const tableRows = rows[name]
        if (!tableRows || tableRows.length === 0) continue
        const keyField = keyFieldOf(name)
        const existingKeys = new Set((await tableOf(name).toCollection().primaryKeys()).map(String))
        const fresh = tableRows.filter((row) => !existingKeys.has(String(row[keyField])))
        skipped += tableRows.length - fresh.length
        if (fresh.length > 0) {
          await tableOf(name).bulkPut(fresh)
          counts[name] = fresh.length
        }
      }
      const existingBlobIds = new Set((await db.blobs.toCollection().primaryKeys()).map(String))
      const freshBlobs = blobRows.filter((row) => !existingBlobIds.has(row.id))
      skipped += blobRows.length - freshBlobs.length
      if (freshBlobs.length > 0) {
        await db.blobs.bulkPut(freshBlobs)
        writtenBlobs = freshBlobs.length
      }
    })
  } catch (error) {
    throw new Error('写入本机数据库失败：' + errorText(error))
  }
  return { mode: 'merge', counts, blobs: writtenBlobs, skipped }
}

/** 执行导入（需先 parseBackupFile；调用方负责成功后刷新页面） */
export async function importBackup(
  parsed: ParsedBackup,
  mode: BackupMode,
): Promise<BackupImportResult> {
  return mode === 'merge' ? importMerge(parsed) : importReplace(parsed)
}

export const backupService = {
  getBackupStats,
  exportBackup,
  exportBackupZip,
  exportBackupJson,
  parseBackupFile,
  importBackup,
  backupFileName,
  formatBackupTime,
  formatBytes,
}
