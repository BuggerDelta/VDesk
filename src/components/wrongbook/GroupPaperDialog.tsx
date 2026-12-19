import { useEffect, useState } from 'react'
import { FilePlus2 } from 'lucide-react'
import clsx from 'clsx'
import { Modal } from '@/components/common/Modal'

export interface GroupPaperInput {
  title: string
  subject: string
  kind: 'exam' | 'homework'
}

export interface GroupPaperDialogProps {
  open: boolean
  /** 选中的错题数量 */
  count: number
  /** 可选学科（错题中出现过的学科 + 设置里的学科） */
  subjects: string[]
  defaultSubject?: string
  onClose: () => void
  onConfirm: (input: GroupPaperInput) => Promise<void> | void
}

const inputClass =
  'w-full rounded-ctrl border border-line bg-paper px-3 py-2 text-sm text-ink outline-none transition focus:border-accent focus:bg-surface focus-ring'

function defaultTitle(): string {
  const date = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `错题复习卷 · ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 组卷复习弹窗：把勾选的错题生成一份复习卷（进入试卷袋） */
export function GroupPaperDialog({
  open,
  count,
  subjects,
  defaultSubject,
  onClose,
  onConfirm,
}: GroupPaperDialogProps) {
  const [title, setTitle] = useState('')
  const [subject, setSubject] = useState('其他')
  const [kind, setKind] = useState<'exam' | 'homework'>('exam')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setTitle(defaultTitle())
    setSubject(defaultSubject ?? subjects[0] ?? '其他')
    setKind('exam')
    setSaving(false)
    setError(null)
    // 只在打开时初始化；subjects/defaultSubject 的引用变化不应重置正在输入的表单
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const options = subjects.length > 0 ? subjects : [subject]

  async function submit() {
    if (saving) return
    const nextTitle = title.trim()
    if (!nextTitle) {
      setError('请填写复习卷标题')
      return
    }
    setError(null)
    setSaving(true)
    try {
      await onConfirm({ title: nextTitle, subject, kind })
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
      title="组卷复习"
      description={`将选中的 ${count} 道错题生成一份复习卷，放进试卷袋`}
      width={520}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="取消组卷"
            className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm text-ink transition hover:bg-paper focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={saving}
            aria-label="生成复习卷"
            className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FilePlus2 size={15} />
            {saving ? '生成中…' : '生成复习卷'}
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
          <span className="mb-1.5 block text-xs text-muted">复习卷标题</span>
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit()
            }}
            maxLength={80}
            aria-label="复习卷标题"
            className={inputClass}
          />
        </label>

        <div className="grid grid-cols-2 gap-4">
          <label className="block">
            <span className="mb-1.5 block text-xs text-muted">学科</span>
            <select
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              aria-label="复习卷学科"
              className={inputClass}
            >
              {options.map((item) => (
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

        <p className="text-xs leading-relaxed text-muted/80">
          生成的复习卷会引用原题目（不复制题目），共 {count} 道错题；可在试卷袋中继续编辑。
        </p>
      </div>
    </Modal>
  )
}
