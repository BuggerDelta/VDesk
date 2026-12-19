import { BookOpen, FileText, HelpCircle, TriangleAlert } from 'lucide-react'
import type { ChatAttachment } from '@/core/types'

export const ATTACHMENT_KIND_LABELS: Record<ChatAttachment['kind'], string> = {
  resource: '资料',
  paper: '试卷',
  wrong: '错题',
  question: '题目',
}

/** 附件类型图标：输入条 chips、选择弹窗与用户消息气泡共用 */
export function AttachmentKindIcon({
  kind,
  size = 12,
  className,
}: {
  kind: ChatAttachment['kind']
  size?: number
  className?: string
}) {
  if (kind === 'paper') return <FileText size={size} className={className} />
  if (kind === 'wrong') return <TriangleAlert size={size} className={className} />
  if (kind === 'question') return <HelpCircle size={size} className={className} />
  return <BookOpen size={size} className={className} />
}
