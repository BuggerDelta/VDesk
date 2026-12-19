import { useEffect, useState } from 'react'
import { FilePlus2 } from 'lucide-react'
import { Modal } from '@/components/common/Modal'

export interface NewPaperInput {
  title: string
  subject: string
  kind: 'exam' | 'homework'
  durationMin?: number
}

export interface NewPaperDialogProps {
  open: boolean
  subjects: string[]
  defaultSubject?: string
  /** 当前所在试卷袋目录名，用于提示 */
  folderName?: string
  onClose: () => void
  onCreate: (input: NewPaperInput) => void | Promise<void>
}

const inputClass =
  'w-full rounded-ctrl border border-line bg-paper px-3 py-2 text-sm text-ink outline-none transition focus:border-accent focus:bg-surface focus-ring'

/** 新建试卷 / 作业：标题、学科、类型、建议时长 */
export function NewPaperDialog({ open, subjects, defaultSubject, folderName, onClose, onCreate }: NewPaperDialogProps) {
  const [title, setTitle] = useState('')
  const [subject, setSubject] = useState(defaultSubject ?? subjects[0] ?? '数学')
  const [kind, setKind] = useState<'exam' | 'homework'>('exam')
  const [duration, setDuration] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // 每次打开重置表单
  useEffect(() => {
    if (!open) return
    setTitle('')
    setKind('exam')
    setDuration('')
    setSubject(defaultSubject ?? subjects[0] ?? '数学')
    setSubmitting(false)
  }, [open, defaultSubject, subjects])

  const canSubmit = title.trim().length > 0 && !submitting

  async function submit() {
    if (!canSubmit) return
    const minutes = duration.trim() ? Number(duration) : undefined
    if (minutes !== undefined && (!Number.isFinite(minutes) || minutes <= 0)) return
    setSubmitting(true)
    try {
      await onCreate({
        title: title.trim(),
        subject,
        kind,
        durationMin: minutes,
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建试卷 / 作业"
      description={folderName ? `将创建在「${folderName}」中` : undefined}
      width={520}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm text-ink transition hover:bg-paper focus-ring disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!canSubmit}
            className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FilePlus2 size={15} />
            {submitting ? '创建中…' : '创建'}
          </button>
        </>
      }
    >
      <div className="space-y-4 px-5 py-4">
        <label className="block">
          <span className="mb-1.5 block text-xs text-muted">标题</span>
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit()
            }}
            placeholder="如：第三章 函数 单元测试"
            maxLength={80}
            aria-label="试卷标题"
            className={inputClass}
          />
        </label>

        <div className="grid grid-cols-2 gap-4">
          <label className="block">
            <span className="mb-1.5 block text-xs text-muted">学科</span>
            <select
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              aria-label="学科"
              className={inputClass}
            >
              {subjects.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>

          <div className="block">
            <span className="mb-1.5 block text-xs text-muted">类型</span>
            <div className="flex gap-1 rounded-ctrl border border-line bg-paper p-1">
              {(['exam', 'homework'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setKind(value)}
                  aria-pressed={kind === value}
                  className={
                    'flex-1 rounded-[7px] px-2 py-1.5 text-xs transition focus-ring ' +
                    (kind === value ? 'bg-accentsoft font-medium text-accent' : 'text-muted hover:text-ink')
                  }
                >
                  {value === 'exam' ? '试卷' : '作业'}
                </button>
              ))}
            </div>
          </div>
        </div>

        <label className="block">
          <span className="mb-1.5 block text-xs text-muted">建议时长（分钟，可选）</span>
          <input
            type="number"
            min={1}
            max={600}
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
            placeholder="如：60"
            aria-label="建议时长（分钟）"
            className={inputClass}
          />
        </label>

        <p className="text-xs leading-relaxed text-muted/80">
          创建后进入试卷编辑页，可以逐题录入题目；同一道题保存在题库中，可被多份试卷引用。
        </p>
      </div>
    </Modal>
  )
}
