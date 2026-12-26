import { useEffect, useState } from 'react'
import { Modal } from '@/components/common/Modal'
import { toast } from '@/core/store/toast'
import { addTask, updateTask } from '@/core/study/repo'
import { IMPORTANCE_LABEL, IMPORTANCE_ORDER } from '@/core/study/types'
import type { StudyImportance, StudyTask, StudyZone } from '@/core/study/types'
import { fromDateTimeLocalValue, toDateTimeLocalValue } from '@/core/study/time'

const inputCls = 'w-full rounded-ctrl border border-line bg-paper px-3 py-2 text-sm text-ink outline-none focus-ring'

export interface TaskDialogProps {
  open: boolean
  onClose: () => void
  task?: StudyTask | null
  zones: StudyZone[]
  todayKey: string
  defaultZoneId?: string
  defaultPlannedDate?: string
  /** 非空时新建的是该父任务的子任务 */
  defaultParentId?: string | null
  hasChildren?: boolean
}

export function TaskDialog({ open, onClose, task, zones, todayKey, defaultZoneId, defaultPlannedDate, defaultParentId, hasChildren }: TaskDialogProps) {
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [zoneId, setZoneId] = useState('')
  const [importance, setImportance] = useState<StudyImportance>('medium')
  const [estimate, setEstimate] = useState('30')
  const [pacing, setPacing] = useState<'daily' | 'spacious'>('daily')
  const [plannedDate, setPlannedDate] = useState('')
  const [soft, setSoft] = useState('')
  const [hard, setHard] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    const fallbackZone = zones.find((z) => z.id !== 'zone-unassigned')?.id ?? zones[0]?.id ?? ''
    if (task) {
      setTitle(task.title)
      setNote(task.note ?? '')
      setZoneId(task.zoneId)
      setImportance(task.importance)
      setEstimate(String(task.estimateMinutes))
      setPacing(task.pacing)
      setPlannedDate(task.plannedDate ?? '')
      setSoft(task.softDeadlineAt ? toDateTimeLocalValue(task.softDeadlineAt) : '')
      setHard(task.hardDeadlineAt ? toDateTimeLocalValue(task.hardDeadlineAt) : '')
    } else {
      setTitle('')
      setNote('')
      setZoneId(defaultZoneId ?? fallbackZone)
      setImportance('medium')
      setEstimate('30')
      setPacing('daily')
      setPlannedDate(defaultPlannedDate ?? todayKey)
      setSoft('')
      setHard('')
    }
  }, [open, task, zones, todayKey, defaultZoneId, defaultPlannedDate])

  const submit = async () => {
    if (saving) return
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      toast.error('请先填写任务名称')
      return
    }
    const minutes = Math.round(Number(estimate))
    if (!Number.isFinite(minutes) || minutes < 5 || minutes > 1440) {
      toast.error('预估时间需在 5–1440 分钟之间')
      return
    }
    const softAt = soft ? fromDateTimeLocalValue(soft) : null
    const hardAt = hard ? fromDateTimeLocalValue(hard) : null
    if (softAt !== null && hardAt !== null && softAt >= hardAt) {
      toast.error('软截止时间需要早于硬截止时间')
      return
    }
    const resolvedZone = zones.some((z) => z.id === zoneId) ? zoneId : (zones[0]?.id ?? 'zone-study')
    setSaving(true)
    try {
      if (task) {
        await updateTask(task.id, {
          title: cleanTitle,
          note: note.trim(),
          zoneId: resolvedZone,
          importance,
          pacing,
          plannedDate: plannedDate || null,
          softDeadlineAt: softAt,
          hardDeadlineAt: hardAt,
          ...(hasChildren ? {} : { estimateMinutes: minutes }),
        })
        toast.success('任务已更新')
      } else {
        await addTask({
          title: cleanTitle,
          note: note.trim(),
          zoneId: resolvedZone,
          parentId: defaultParentId ?? null,
          importance,
          estimateMinutes: minutes,
          pacing,
          plannedDate: plannedDate || null,
          softDeadlineAt: softAt,
          hardDeadlineAt: hardAt,
        })
        toast.success('已加入计划')
      }
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={task ? '编辑任务' : defaultParentId ? '新建子任务' : '新建任务'}
      description={task ? '调整时间、重要程度或截止时间。' : defaultParentId ? '子任务继承父任务的分区，完成后进度会自动汇总。' : '把要做的事写下来，剩下的交给计划安排。'}
      bodyClassName="p-5 sm:p-6"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-ctrl border border-line px-4 py-2 text-sm text-ink hover:bg-paper">取消</button>
          <button type="button" data-study-task-save onClick={submit} disabled={saving} className="rounded-ctrl bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">{saving ? '保存中…' : task ? '保存修改' : '加入计划'}</button>
        </div>
      }
    >
      <div className="space-y-4">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted">任务名称</span>
          <input data-study-task-title value={title} onChange={(e) => setTitle(e.target.value)} autoFocus placeholder="例如：复习数学第三章错题" className={inputCls} />
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted">备注（可选）</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="补充说明、资料位置…" className={inputCls + ' resize-y'} />
        </label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className={defaultParentId ? 'block space-y-1.5 opacity-70' : 'block space-y-1.5'}>
            <span className="text-xs font-medium text-muted">所属分区</span>
            <select value={zoneId} disabled={!!defaultParentId} onChange={(e) => setZoneId(e.target.value)} className={inputCls + ' disabled:opacity-60'}>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>{z.name}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">重要程度</span>
            <select value={importance} onChange={(e) => setImportance(e.target.value as StudyImportance)} className={inputCls}>
              {IMPORTANCE_ORDER.map((k) => (
                <option key={k} value={k}>{IMPORTANCE_LABEL[k]}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">预估时间（分钟）</span>
            <input type="number" min={5} max={1440} step={5} value={estimate} disabled={!!hasChildren} onChange={(e) => setEstimate(e.target.value)} className={inputCls + ' disabled:opacity-60'} />
            {hasChildren && <span className="text-[11px] text-muted">含子任务，预估时间由子任务自动汇总。</span>}
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">安排日期（可选）</span>
            <div className="flex gap-1.5">
              <input type="date" value={plannedDate} onChange={(e) => setPlannedDate(e.target.value)} className={inputCls} />
              {plannedDate && <button type="button" onClick={() => setPlannedDate('')} className="shrink-0 rounded-ctrl border border-line px-2 text-xs text-muted hover:bg-paper">清空</button>}
            </div>
          </label>
        </div>
        <div className="space-y-1.5">
          <span className="text-xs font-medium text-muted">安排方式</span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {([
              ['daily', '按今天安排', '到计划日期就会出现在今日计划里'],
              ['spacious', '时间充裕时自动后延', '距离截止还远、今天不做也来得及，就先不占今天的时间'],
            ] as const).map(([value, label, desc]) => (
              <button
                key={value}
                type="button"
                onClick={() => setPacing(value)}
                className={'rounded-ctrl border p-3 text-left transition ' + (pacing === value ? 'border-accent bg-accentsoft' : 'border-line bg-paper hover:border-accent/50')}
              >
                <div className="text-sm font-medium text-ink">{label}</div>
                <div className="mt-0.5 text-[11px] leading-relaxed text-muted">{desc}</div>
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">软截止时间（可选，尽量完成）</span>
            <input type="datetime-local" value={soft} onChange={(e) => setSoft(e.target.value)} className={inputCls} />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">硬截止时间（可选，必须完成）</span>
            <input type="datetime-local" value={hard} onChange={(e) => setHard(e.target.value)} className={inputCls} />
          </label>
        </div>
      </div>
    </Modal>
  )
}
