// 文件类型 / 大小 / 时间等通用工具（对应 docs/02-数据模型.md 虚拟文件系统）
import type { VNode } from '@/core/types'

export function formatSize(bytes?: number): string {
  if (bytes === undefined || bytes === null) return '-'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB'
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB'
}

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

/** 去掉扩展名的文件名（`三角.png` -> `三角`）；无扩展名时原样返回 */
export function stripExt(name: string): string {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(0, i) : name
}

/** 保证文件名带指定扩展名（已有扩展名时直接替换） */
export function withExt(name: string, ext: string): string {
  if (!ext) return name
  return stripExt(name) + '.' + ext
}

export function isImageMime(mime?: string): boolean {
  return !!mime && mime.startsWith('image/')
}

export function isTextMime(mime?: string): boolean {
  return !!mime && mime.startsWith('text/')
}

export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'ico', 'avif']
export const TEXT_EXT = ['txt', 'md', 'markdown', 'bbcode', 'json', 'csv', 'log']
export const DOC_EXT = ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx']

export function isTextExt(name: string): boolean {
  return TEXT_EXT.includes(extOf(name))
}

export function isImageNode(node: VNode): boolean {
  return isImageMime(node.mime) || IMAGE_EXT.includes(extOf(node.name))
}

export function isPdfNode(node: VNode): boolean {
  return node.mime === 'application/pdf' || extOf(node.name) === 'pdf'
}

export function isTextNode(node: VNode): boolean {
  if (node.kind !== 'file') return false
  if (node.text !== undefined) return true
  if (node.blobId) return false
  return isTextMime(node.mime) || isTextExt(node.name)
}

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'application/pdf': 'pdf',
  'application/json': 'json',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
}

export function mimeToExt(mime?: string): string {
  if (!mime) return ''
  return MIME_EXT[mime] || ''
}

export function guessMime(name: string): string {
  const ext = extOf(name)
  if (IMAGE_EXT.includes(ext)) {
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
    if (ext === 'svg') return 'image/svg+xml'
    return 'image/' + ext
  }
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'json') return 'application/json'
  if (ext === 'md' || ext === 'markdown') return 'text/markdown'
  if (ext === 'csv') return 'text/csv'
  if (TEXT_EXT.includes(ext)) return 'text/plain'
  return 'application/octet-stream'
}

export function typeLabel(node: VNode): string {
  if (node.kind === 'folder') return '文件夹'
  if (node.paperId) return '试卷'
  const ext = extOf(node.name)
  if (!ext) return '文件'
  return ext.toUpperCase() + ' 文件'
}

export function fmtTime(ts?: number): string {
  if (!ts) return '-'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

export function fmtTimeShort(ts?: number): string {
  if (!ts) return '-'
  const d = new Date(ts)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (sameDay) return pad(d.getHours()) + ':' + pad(d.getMinutes())
  return (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '-') +
    pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

/**
 * 把图片 blob 转成给模型看的 dataURL（等比缩放到 maxSize 内，统一 JPEG 以控制体积）。
 * 供 AI 读取资料夹图片（多模态）使用；失败返回 null。
 */
export async function imageBlobToDataUrl(blob: Blob, maxSize = 1280, quality = 0.82): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(blob)
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', quality)
  } catch {
    return null
  }
}

/** 图片压缩：等比缩放到 maxSize 内，尽量保留原格式；无明显收益时返回原文件 */
export async function compressImage(file: File, maxSize = 1920, quality = 0.85): Promise<Blob> {
  const type = file.type
  if (!type.startsWith('image/') || type === 'image/svg+xml' || type === 'image/gif') {
    return file
  }
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height))
    // 已经足够小就不折腾
    if (scale >= 1 && file.size <= 1.5 * 1024 * 1024) return file
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return file
    const outType = type === 'image/jpeg' || type === 'image/webp' ? type : 'image/png'
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), outType, outType === 'image/png' ? undefined : quality),
    )
    if (blob && blob.size < file.size) return blob
    return file
  } catch {
    return file
  }
}
