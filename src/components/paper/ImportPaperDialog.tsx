import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { FileJson, Upload } from 'lucide-react'
import { Modal } from '@/components/common/Modal'
import { toast } from '@/core/store/toast'
import { paperJsonService } from '@/core/export/paperJson'

export interface ImportPaperDialogProps {
  open: boolean
  folderId: string | null
  onClose: () => void
  onImported: (paperId: string) => void
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 导入试卷：选择 .vdesk-paper.json → 解析校验 → 创建新试卷（题目为独立副本） */
export function ImportPaperDialog({ open, folderId, onClose, onImported }: ImportPaperDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 每次打开重置状态
  useEffect(() => {
    if (!open) return
    setFileName('')
    setImporting(false)
    setError(null)
  }, [open])

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setFileName(file.name)
    setError(null)
    setImporting(true)
    try {
      const text = await file.text()
      const payload = paperJsonService.parsePaperPayload(text)
      const { paper, questionCount } = await paperJsonService.importPaperPayload(payload, folderId)
      toast.success(`已导入「${paper.title}」，共 ${questionCount} 题`)
      onImported(paper.id)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setImporting(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="导入试卷"
      description="支持 VDesk 导出的 .vdesk-paper.json 文件；导入会创建一份新试卷，题目为独立副本。"
      width={520}
      footer={
        <button
          type="button"
          onClick={onClose}
          disabled={importing}
          aria-label="取消导入"
          className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm text-ink transition hover:bg-paper focus-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          取消
        </button>
      }
    >
      <div className="space-y-4 px-5 py-4">
        {error && (
          <div
            role="alert"
            data-import-error
            className="rounded-ctrl border border-danger/30 bg-danger/10 px-3 py-2 text-xs leading-relaxed text-danger"
          >
            {error}
          </div>
        )}

        <div className="rounded-ctrl border border-dashed border-line bg-paper px-4 py-5 text-center">
          <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-xl bg-accentsoft text-accent">
            <FileJson size={20} />
          </div>
          <p className="text-sm text-ink">选择试卷文件</p>
          <p className="mt-1 text-xs text-muted">文件应带有 .json 后缀（.vdesk-paper.json）</p>
          <input
            ref={inputRef}
            type="file"
            accept=".json,application/json"
            aria-label="选择试卷文件"
            disabled={importing}
            onChange={(event) => void handleFileChange(event)}
            className="mx-auto mt-3 block w-full max-w-[320px] cursor-pointer text-xs text-muted file:mr-3 file:cursor-pointer file:rounded-ctrl file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-xs file:text-ink hover:file:border-accent hover:file:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>

        <div className="flex items-center gap-2 text-xs text-muted">
          <Upload size={13} className="shrink-0" aria-hidden="true" />
          {importing ? (
            <span data-import-status>正在导入{fileName ? `「${fileName}」` : ''}…</span>
          ) : fileName ? (
            <span data-import-status className="truncate">
              已选择：{fileName}
            </span>
          ) : (
            <span>导入后可继续编辑题目与分值配置。</span>
          )}
        </div>
      </div>
    </Modal>
  )
}
