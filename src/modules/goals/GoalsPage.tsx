import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { CalendarDays, CheckCircle2, Pencil, Pin, PinOff, Plus, RotateCcw, Target, Trash2 } from 'lucide-react'
import { Modal } from '@/components/common/Modal'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { toast } from '@/core/store/toast'
import { PINNED_GOAL_LIMIT } from '@/core/study/constants'
import { addGoal, deleteGoal, listGoals, toggleGoalDone, toggleGoalPin, updateGoal } from '@/core/study/goals'
import { GOAL_CATEGORY_LABEL, GOAL_CATEGORY_ORDER, type StudyGoal, type StudyGoalCategory } from '@/core/study/types'
import { logicalDaysUntil, parseLogicalDayKey } from '@/core/study/time'

interface GoalFormState {
  title: string
  description: string
  category: StudyGoalCategory
  targetDate: string
  progress: number
  pinned: boolean
}

const EMPTY_FORM: GoalFormState = { title: '', description: '', category: 'study', targetDate: '', progress: 0, pinned: false }

export function goalDeadlineText(goal: StudyGoal, now: number = Date.now()): string {
  if (!goal.targetDate) return '长期目标'
  const days = logicalDaysUntil(parseLogicalDayKey(goal.targetDate), now)
  if (days > 0) return `还剩 ${days} 天`
  if (days === 0) return '今天到期'
  return `已超期 ${Math.abs(days)} 天`
}

export function GoalsPage() {
  const goals = useLiveQuery(() => listGoals(), []) ?? []
  const [filter, setFilter] = useState<'all' | StudyGoalCategory>('all')
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<StudyGoal | null>(null)
  const [form, setForm] = useState<GoalFormState>(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState<StudyGoal | null>(null)

  const active = goals.filter((g) => g.status === 'active')
  const done = goals.filter((g) => g.status !== 'active')
  const pinnedCount = active.filter((g) => g.pinned).length
  const visibleActive = useMemo(() => (filter === 'all' ? active : active.filter((g) => g.category === filter)), [active, filter])

  function openCreate() {
    setEditing(null)
    setForm(EMPTY_FORM)
    setFormOpen(true)
  }

  function openEdit(goal: StudyGoal) {
    setEditing(goal)
    setForm({
      title: goal.title,
      description: goal.description,
      category: goal.category,
      targetDate: goal.targetDate ?? '',
      progress: goal.progress,
      pinned: goal.pinned,
    })
    setFormOpen(true)
  }

  async function handleSave() {
    if (saving) return
    const title = form.title.trim()
    if (!title) {
      toast.info('先给目标起个名字吧')
      return
    }
    setSaving(true)
    try {
      const payload = {
        title,
        description: form.description,
        category: form.category,
        targetDate: form.targetDate || null,
        progress: form.progress,
        pinned: form.pinned,
      }
      if (editing) {
        await updateGoal(editing.id, payload)
        toast.success(`已更新目标「${title}」`)
      } else {
        await addGoal(payload)
        toast.success(`已添加目标「${title}」`)
      }
      setFormOpen(false)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  async function handlePin(goal: StudyGoal) {
    try {
      const next = await toggleGoalPin(goal.id)
      toast.success(next?.pinned ? `已把「${goal.title}」钉到首页右上角` : `已取消钉选「${goal.title}」`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function handleDone(goal: StudyGoal) {
    try {
      const next = await toggleGoalDone(goal.id)
      toast.success(next?.status === 'done' ? `已完成目标「${goal.title}」` : `已恢复目标「${goal.title}」`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function handleDelete(goal: StudyGoal) {
    try {
      await deleteGoal(goal.id)
      toast.success(`已删除目标「${goal.title}」`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setDeleting(null)
    }
  }

  function renderCard(goal: StudyGoal) {
    const isDone = goal.status === 'done'
    return (
      <li key={goal.id} data-goal-item={goal.id} className={'card-surface rounded-card p-4 ' + (isDone ? 'opacity-75' : '')}>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 basis-[200px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className={'rounded-full px-2 py-0.5 text-[11px] font-medium ' + (isDone ? 'bg-success/10 text-success' : 'bg-accentsoft text-accent')}>{GOAL_CATEGORY_LABEL[goal.category]}</span>
              {goal.pinned && !isDone && (
                <span className="inline-flex items-center gap-1 rounded-full bg-paper px-2 py-0.5 text-[11px] text-muted" data-goal-pinned>
                  <Pin size={11} /> 已钉在首页
                </span>
              )}
              {goal.targetDate && (
                <span className={'inline-flex items-center gap-1 text-[11px] ' + (isDone ? 'text-muted' : 'text-muted')}>
                  <CalendarDays size={12} /> {goal.targetDate} · {isDone ? '已完成' : goalDeadlineText(goal)}
                </span>
              )}
              {!goal.targetDate && <span className="text-[11px] text-muted">长期目标</span>}
            </div>
            <h3 data-goal-title className={'mt-2 break-words text-[15px] font-semibold ' + (isDone ? 'text-muted line-through' : 'text-ink')}>{goal.title}</h3>
            {goal.description && <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-muted">{goal.description}</p>}
            <div className="mt-3 flex items-center gap-2">
              <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-paper">
                <div className={'h-full rounded-full ' + (isDone ? 'bg-success' : 'bg-accent')} style={{ width: `${Math.min(100, Math.max(0, goal.progress))}%` }} />
              </div>
              <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-muted" data-goal-progress>{goal.progress}%</span>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1">
            {!isDone && (
              <button
                type="button"
                data-goal-pin-toggle
                onClick={() => void handlePin(goal)}
                aria-label={goal.pinned ? '取消钉选' : '钉到首页'}
                title={goal.pinned ? '取消钉选' : '钉到首页右上角'}
                className={'flex h-8 items-center gap-1 rounded-ctrl border px-2 text-[11px] transition focus-ring ' + (goal.pinned ? 'border-accent bg-accentsoft text-accent' : 'border-line bg-surface text-muted hover:border-accent hover:text-accent')}
              >
                {goal.pinned ? <PinOff size={13} /> : <Pin size={13} />}{goal.pinned ? '取消钉选' : '钉到首页'}
              </button>
            )}
            <button
              type="button"
              data-goal-done-toggle
              onClick={() => void handleDone(goal)}
              aria-label={isDone ? '恢复目标' : '完成目标'}
              title={isDone ? '恢复目标' : '标记为完成'}
              className="flex h-8 w-8 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-success focus-ring"
            >
              {isDone ? <RotateCcw size={14} /> : <CheckCircle2 size={15} />}
            </button>
            <button
              type="button"
              data-goal-edit
              onClick={() => openEdit(goal)}
              aria-label="编辑目标"
              title="编辑目标"
              className="flex h-8 w-8 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-ink focus-ring"
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              data-goal-delete
              onClick={() => setDeleting(goal)}
              aria-label="删除目标"
              title="删除目标"
              className="flex h-8 w-8 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-danger focus-ring"
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      </li>
    )
  }

  return (
    <div data-goals-page className="mx-auto w-full min-w-0 max-w-[1120px] px-3 py-4 sm:px-4 md:px-8 md:py-8">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-serif text-[24px] font-semibold leading-tight text-ink md:text-[28px]">目标</h1>
          <p className="mt-1 text-sm text-muted">
            写下想实现的目标，设定实现时间；最多钉选 <span data-goal-pin-limit>{PINNED_GOAL_LIMIT}</span> 个到首页右上角。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-accentsoft px-2.5 py-1 text-xs text-accent" data-goal-pin-count>已钉选 {pinnedCount} / {PINNED_GOAL_LIMIT}</span>
          <button
            type="button"
            data-goal-new
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:brightness-105 focus-ring"
          >
            <Plus size={15} /> 新建目标
          </button>
        </div>
      </header>

      <div className="mb-4 flex flex-wrap gap-1.5" role="tablist" aria-label="按分类筛选目标">
        <button
          type="button"
          data-goal-filter="all"
          aria-pressed={filter === 'all'}
          onClick={() => setFilter('all')}
          className={'rounded-full px-3 py-1.5 text-xs transition focus-ring ' + (filter === 'all' ? 'bg-accent text-white' : 'border border-line bg-surface text-muted hover:text-ink')}
        >
          全部 {active.length}
        </button>
        {GOAL_CATEGORY_ORDER.map((category) => (
          <button
            key={category}
            type="button"
            data-goal-filter={category}
            aria-pressed={filter === category}
            onClick={() => setFilter(category)}
            className={'rounded-full px-3 py-1.5 text-xs transition focus-ring ' + (filter === category ? 'bg-accent text-white' : 'border border-line bg-surface text-muted hover:text-ink')}
          >
            {GOAL_CATEGORY_LABEL[category]} {active.filter((g) => g.category === category).length}
          </button>
        ))}
      </div>

      {goals.length === 0 ? (
        <div data-goals-empty className="card-surface flex flex-col items-center rounded-card px-4 py-12 text-center">
          <Target size={28} className="text-accent/70" />
          <p className="mt-3 text-sm text-muted">还没有目标。先写下一个最想实现的目标吧。</p>
          <button type="button" onClick={openCreate} className="mt-4 inline-flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-2 text-sm text-white transition hover:brightness-105 focus-ring">
            <Plus size={15} /> 新建目标
          </button>
        </div>
      ) : (
        <>
          {visibleActive.length > 0 ? (
            <ul className="grid gap-3 md:grid-cols-2" data-goals-active>{visibleActive.map(renderCard)}</ul>
          ) : (
            <p className="rounded-ctrl bg-paper px-4 py-8 text-center text-sm text-muted">这个分类下还没有进行中的目标。</p>
          )}
          {done.length > 0 && (
            <div className="mt-6" data-goals-done>
              <h2 className="mb-2 text-sm font-semibold text-muted">已完成 {done.length} 个</h2>
              <ul className="grid gap-3 md:grid-cols-2">{done.map(renderCard)}</ul>
            </div>
          )}
        </>
      )}

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? '编辑目标' : '新建目标'}
        description="目标会显示在「目标」页；钉选后会出现在首页右上角。"
        width={520}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setFormOpen(false)} className="rounded-ctrl border border-line bg-surface px-3.5 py-2 text-sm text-ink transition hover:border-accent hover:text-accent focus-ring">取消</button>
            <button
              type="button"
              data-goal-save
              disabled={saving}
              onClick={() => void handleSave()}
              className="rounded-ctrl bg-accent px-4 py-2 text-sm font-medium text-white transition hover:brightness-105 disabled:opacity-50 focus-ring"
            >
              {saving ? '保存中…' : editing ? '保存修改' : '添加目标'}
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">目标名称</span>
            <input
              data-goal-title-input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="例如：期末数学进入年级前 20%"
              className="w-full rounded-ctrl border border-line bg-paper px-3 py-2 text-sm outline-none transition focus:border-accent focus-ring"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">具体说明（可选）</span>
            <textarea
              data-goal-description
              rows={3}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="怎么衡量做到了？需要每周做些什么？"
              className="w-full resize-y rounded-ctrl border border-line bg-paper px-3 py-2 text-sm outline-none transition focus:border-accent focus-ring"
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted">分类</span>
              <select
                data-goal-category
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value as StudyGoalCategory })}
                className="w-full rounded-ctrl border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-accent focus-ring"
              >
                {GOAL_CATEGORY_ORDER.map((category) => (
                  <option key={category} value={category}>{GOAL_CATEGORY_LABEL[category]}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted">实现时间（可选）</span>
              <input
                type="date"
                data-goal-date
                value={form.targetDate}
                onChange={(e) => setForm({ ...form, targetDate: e.target.value })}
                className="w-full rounded-ctrl border border-line bg-paper px-3 py-2 text-sm outline-none focus:border-accent focus-ring"
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 flex items-center justify-between text-xs font-medium text-muted">
              <span>当前进度</span>
              <span data-goal-progress-value>{form.progress}%</span>
            </span>
            <input
              type="range"
              data-goal-progress-input
              min={0}
              max={100}
              step={5}
              value={form.progress}
              onChange={(e) => setForm({ ...form, progress: Number(e.target.value) })}
              className="w-full accent-[rgb(var(--accent-rgb))]"
            />
          </label>
          <label className="flex items-center gap-2 rounded-ctrl bg-paper px-3 py-2 text-sm">
            <input
              type="checkbox"
              data-goal-pin
              checked={form.pinned}
              onChange={(e) => setForm({ ...form, pinned: e.target.checked })}
              className="h-4 w-4 accent-[rgb(var(--accent-rgb))]"
            />
            <span>钉在首页右上角</span>
            <span className="ml-auto text-[11px] text-muted">已钉选 {pinnedCount} / {PINNED_GOAL_LIMIT}</span>
          </label>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleting !== null}
        title="删除目标"
        message={deleting ? `确定删除目标「${deleting.title}」吗？` : ''}
        confirmLabel="删除"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void handleDelete(deleting)
        }}
      />
    </div>
  )
}
