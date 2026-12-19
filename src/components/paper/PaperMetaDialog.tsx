import { useEffect, useState } from 'react'
import { Save } from 'lucide-react'
import clsx from 'clsx'
import type { Paper } from '@/core/types'
import { Modal } from '@/components/common/Modal'

export interface PaperMetaDraft {
  title: string
  subject: string
  kind: 'exam' | 'homework'
  durationMin?: number
  description?: string
}

export interface PaperMetaDialogProps {
  open: boolean
  paper: Paper | null
  subjects: string[]
  onClose: () => void
  onSave: (draft: PaperMetaDraft) => Promise<void> | void
}

const inputClass =
  'w-full rounded-ctrl border border-line bg-paper px-3 py-2 text-sm text-ink outline-none transition focus:border-accent focus:bg-surface focus-ring'

/** 试卷属性弹层：标题 / 学科 / 类型 / 建议时长 / 说明 */
export function PaperMetaDialog({ open, paper, subjects, onClose, onSave }: PaperMetaDialogProps) {
  const [title, setTitle] = useState('')
  const [subject, setSubject] = useState('数学')
  const [kind, setKind] = useState<'exam' | 'homework'>('exam')
  const [duration, setDuration] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !paper) return
    setTitle(paper.title)
    setSubject(paper.subject)
    setKind(paper.kind)
    setDuration(paper.durationMin ? String(paper.durationMin) : '')
    setDescription(paper.description ?? '')
    setSaving(false)
    setError(null)
  }, [open, paper])

  const canSubmit = title.trim().length > 0 && !saving

  async function submit() {
    if (!canSubmit) return
    setError(null)
    const minutes = duration.trim() ? Number(duration) : undefined
    if (minutes !== undefined && (!Number.isFinite(minutes) || minutes <= 0)) {
      setError('建议时长必须大于 0')
      return
    }
    setSaving(true)
    try {
      await onSave({
        title: title.trim(),
        subject,
        kind,
        durationMin: minutes,
        description: description.trim() || undefined,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="编辑试卷属性"
      description="标题会同步到试卷袋中的名称"
      width={560}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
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
            <Save size={15} />
            {saving ? '保存中…' : '保存属性'}
          </button>
        </>
      }
    >
      <div className="space-y-4 px-5 py-4">
        {error && (
          <div role="alert" className="rounded-ctrl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}

        <label className="block">
          <span className="mb-1.5 block text-xs text-muted">标题</span>
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit()
            }}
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
              {(subjects.length > 0 ? subjects : [subject]).map((item) => (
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
                  className={clsx(
                    'flex-1 rounded-[7px] px-2 py-1.5 text-xs transition focus-ring',
                    kind === value ? 'bg-accentsoft font-medium text-accent' : 'text-muted hover:text-ink',
                  )}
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

        <label className="block">
          <span className="mb-1.5 block text-xs text-muted">说明（可选）</span>
          <textarea
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={3}
            placeholder="考试范围、注意事项…"
            aria-label="说明"
            className={inputClass + ' resize-none leading-relaxed'}
          />
        </label>
      </div>
    </Modal>
  )
}
