import {
  Folder, FileText, Image as ImageIcon, FileSpreadsheet, FileArchive,
  FileCode, FileAudio, FileVideo, Files, FileQuestion,
} from 'lucide-react'
import type { VNode } from '@/core/types'
import { extOf, isImageNode, isPdfNode, isTextNode } from '@/core/utils/files'

const CODE_EXT = ['js', 'ts', 'tsx', 'jsx', 'py', 'java', 'c', 'cpp', 'html', 'css', 'json', 'xml', 'sql']

export function FileIcon(props: { node: VNode; size?: number; className?: string }) {
  const size = props.size ?? 20
  const cls = props.className ?? ''
  const node = props.node
  if (node.kind === 'folder') {
    return <Folder size={size} className={'text-warning ' + cls} strokeWidth={1.7} />
  }
  if (node.paperId) return <Files size={size} className={'text-accent ' + cls} strokeWidth={1.7} />
  const ext = extOf(node.name)
  if (isImageNode(node)) return <ImageIcon size={size} className={'text-blue ' + cls} strokeWidth={1.7} />
  if (isPdfNode(node)) return <FileText size={size} className={'text-danger ' + cls} strokeWidth={1.7} />
  if (isTextNode(node)) return <FileText size={size} className={'text-muted ' + cls} strokeWidth={1.7} />
  if (CODE_EXT.includes(ext)) return <FileCode size={size} className={'text-blue ' + cls} strokeWidth={1.7} />
  if (['xlsx', 'xls', 'csv'].includes(ext)) return <FileSpreadsheet size={size} className={'text-success ' + cls} strokeWidth={1.7} />
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return <FileArchive size={size} className={'text-muted ' + cls} strokeWidth={1.7} />
  if (['mp3', 'wav', 'flac', 'm4a'].includes(ext)) return <FileAudio size={size} className={'text-muted ' + cls} strokeWidth={1.7} />
  if (['mp4', 'mov', 'webm', 'mkv'].includes(ext)) return <FileVideo size={size} className={'text-muted ' + cls} strokeWidth={1.7} />
  if (node.paperId) return <Files size={size} className={'text-accent ' + cls} strokeWidth={1.7} />
  return <FileQuestion size={size} className={'text-muted ' + cls} strokeWidth={1.7} />
}
