import { useMemo, useState } from 'react'
import { CheckCircle2, Circle, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from '@/core/store/toast'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { addSourceToPlan, addTask, completeTask, deleteTask, progressTask, undoLast, updateTask } from '@/core/study/repo'
import { IMPORTANCE_LABEL, type StudyImportance, type StudyLinkKind, type StudyTask } from '@/core/study/types'
import { DEFAULT_ZONE_ID } from '@/core/study/constants'
import { formatDuration, formatHHmm } from '@/core/study/time'
import { taskProgress } from '@/core/study/schedule'
import { remainingMinutesOf } from '@/core/study/taskTree'
import { useStudyDesk } from './useStudyDesk'
import { TaskDialog } from './TaskDialog'
import { MaybePanel, taskWeekDate } from './StudyPanels'

export const IMPORTANCE_STYLE: Record<StudyImportance, string> = {
  low: 'bg-slate-100 text-slate-500',
  medium: 'bg-sky-50 text-sky-600',
  high: 'bg-amber-50 text-amber-600',
  critical: 'bg-rose-50 text-rose-600',
}
export const LINK_LABEL: Record<StudyLinkKind, string> = { paper: '试卷', note: '笔记', wrong: '错题' }

export function greeting(date: Date = new Date()): string {
  const hour = date.getHours()
  if (hour < 5) return '凌晨好，同学'
  if (hour < 11) return '早上好，同学'
  if (hour < 13) return '中午好，同学'
  if (hour < 18) return '下午好，同学'
  return '晚上好，同学'
}

export function recentRoute(item: { type: 'resource' | 'paper' | 'wrong' | 'note'; id: string }): string {
  switch (item.type) {
    case 'resource':
      return '/resource'
    case 'paper':
      return '/paper/' + item.id
    case 'wrong':
      return '/wrong'
    case 'note':
      return '/note/' + item.id
  }
}

/** 今日计划面板：快速添加 + 分组列表 + 完成区 + 编辑/删除弹层。首页与「计划」页共用。 */
export function TodayPlanPanel({ className = '' }: { className?: string }) {
  const study = useStudyDesk()
  const { todayKey, data, plan, derived } = study
  const zones = data?.zones ?? []
  const tasks = data?.tasks ?? []
  const mode = data?.prefs.planningMode ?? 'single'

  const [quickTitle, setQuickTitle] = useState('')
  const [quickHigh, setQuickHigh] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingTask, setEditingTask] = useState<StudyTask | null>(null)
  const [dialogDay, setDialogDay] = useState<string | undefined>(undefined)
  const [deletingTask, setDeletingTask] = useState<StudyTask | null>(null)

  const zoneById = useMemo(() => new Map(zones.map((z) => [z.id, z])), [zones])
  const defaultZoneId = useMemo(() => {
    if (zones.some((z) => z.id === DEFAULT_ZONE_ID)) return DEFAULT_ZONE_ID
    return zones.find((z) => z.id !== 'zone-unassigned')?.id ?? zones[0]?.id ?? DEFAULT_ZONE_ID
  }, [zones])

  const todayDone = derived?.doneToday ?? []

  function openTaskDialog(task: StudyTask | null, dayKey?: string) {
    setEditingTask(task)
    setDialogDay(dayKey)
    setDialogOpen(true)
  }

  async function handleQuickAdd() {
    const title = quickTitle.trim()
    if (!title) return
    try {
      await addTask({
        title,
        zoneId: defaultZoneId,
        estimateMinutes: 30,
        importance: quickHigh ? 'high' : 'medium',
        pacing: 'daily',
        plannedDate: todayKey,
      })
      setQuickTitle('')
      setQuickHigh(false)
      toast.success('已加入今日计划')
    } catch (error) {
      toast.error('添加任务失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  async function handleProgress(task: StudyTask, minutes: number) {
    try {
      const ok = await progressTask(task.id, minutes)
      if (ok) toast.success(`已记录 ${minutes} 分钟：${task.title}`)
      else toast.info('当前没有可用时间，先加一点可用时间吧')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function handleComplete(task: StudyTask) {
    try {
      const ok = await completeTask(task.id)
      if (ok) {
        toast.success(`已完成「${task.title}」`, {
          action: {
            label: '撤销',
            onClick: () => {
              void undoLast().then((undone) => {
                if (undone) toast.success('已撤销上一步')
                else toast.info('没有可以撤销的操作')
              }).catch((error) => toast.error(error instanceof Error ? error.message : String(error)))
            },
          },
        })
      }
      else toast.info('这个任务还有未完成的子任务')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function handleDeleteTask(task: StudyTask) {
    try {
      await deleteTask(task.id)
      toast.success(`已删除「${task.title}」`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setDeletingTask(null)
    }
  }

  async function handleAddSource(kind: StudyLinkKind, id: string, title: string) {
    try {
      const result = await addSourceToPlan(kind, id, title)
      if (result.added) toast.success(`已把「${title}」加入今日计划`)
      else toast.info('这项已经在计划中了')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function handleDeferToToday(task: StudyTask) {
    try {
      await updateTask(task.id, { plannedDate: todayKey })
      toast.success('已排进今日计划')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  const allGroups = plan?.groups ?? []
  const activeGroups = allGroups.filter((g) => g.items.length > 0)
  const leftColumnGroups = activeGroups.filter((g) => g.key !== 'deferred')
  const deferredGroup = allGroups.find((g) => g.key === 'deferred')
  const todayActiveCount = allGroups.filter((g) => g.key !== 'deferred').reduce((sum, g) => sum + g.items.length, 0)
  const totalToday = todayDone.length + todayActiveCount

  return (
    <>
      <section className={`card-surface rounded-card p-4 sm:p-5 ${className}`} data-plan-section>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-2 font-serif text-lg font-semibold text-ink">
              今日计划
              <span className="rounded-full bg-accentsoft px-2 py-0.5 text-[11px] font-medium text-accent">{mode === 'single' ? '专注单项' : '多项并进'}</span>
            </h2>
            <p className="mt-1 text-xs text-muted">按重要程度和截止时间自动排序，前面的先做。</p>
          </div>
          <span className="shrink-0 text-xs text-muted" data-plan-progress>{todayDone.length} / {totalToday} 已完成</span>
        </div>
        <form
          className="mt-3 mb-3 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void handleQuickAdd()
          }}
        >
          <input
            value={quickTitle}
            onChange={(event) => setQuickTitle(event.target.value)}
            placeholder="添加今日任务，回车保存"
            aria-label="新任务内容"
            data-plan-add-input
            className="min-w-0 flex-1 rounded-ctrl border border-line bg-paper px-3 py-2 text-sm outline-none transition placeholder:text-muted/60 focus:border-accent focus-ring"
          />
          <button
            type="button"
            onClick={() => setQuickHigh((v) => !v)}
            aria-label="切换新任务重要程度"
            aria-pressed={quickHigh}
            title="切换重要程度"
            data-plan-add-priority
            className={quickHigh ? 'shrink-0 rounded-ctrl bg-accentsoft px-2.5 py-2 text-xs text-accent focus-ring' : 'shrink-0 rounded-ctrl border border-line bg-surface px-2.5 py-2 text-xs text-muted transition hover:text-ink focus-ring'}
          >
            {quickHigh ? '重要' : '普通'}
          </button>
          <button
            type="submit"
            disabled={!quickTitle.trim()}
            aria-label="添加任务"
            data-plan-add-submit
            className="shrink-0 rounded-ctrl bg-accent px-3 py-2 text-xs text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40 focus-ring"
          >
            添加
          </button>
          <button
            type="button"
            onClick={() => openTaskDialog(null)}
            title="更多选项（预估时间、截止时间、安排方式…）"
            aria-label="新建任务（更多选项）"
            data-study-new-task-more
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-ctrl border border-line bg-surface text-muted transition hover:border-accent hover:text-accent focus-ring"
          >
            <Plus size={15} />
          </button>
        </form>

        {activeGroups.length === 0 && todayDone.length === 0 && (
          <div className="rounded-ctrl bg-paper px-4 py-8 text-center text-sm text-muted" data-plan-empty>
            今天还没有任务。写一件想做的事，或者从右侧「还可以干」挑一项吧。
          </div>
        )}

        <div className="space-y-4">
          {leftColumnGroups.map((group) => (
            <div key={group.key} data-study-group={group.key}>
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink">{group.title}</h3>
                <span className="text-[11px] text-muted">{group.items.length} 项</span>
              </div>
              {group.description && <p className="mb-2 text-[11px] leading-relaxed text-muted">{group.description}</p>}
              <ul className="flex flex-col gap-1.5">
                {group.items.map((item) => {
                  const task = item.task
                  const zone = zoneById.get(task.zoneId)
                  const progress = taskProgress(task)
                  return (
                    <li
                      key={task.id}
                      data-plan-item
                      data-plan-id={task.id}
                      data-plan-done="off"
                      data-study-group-item={group.key}
                      className="group flex flex-wrap items-start gap-2 rounded-ctrl border border-transparent px-2 py-2.5 transition hover:border-line hover:bg-paper/70"
                    >
                      <button
                        type="button"
                        onClick={() => void handleComplete(task)}
                        className="focus-ring mt-0.5 shrink-0 rounded"
                        aria-label="完成任务"
                        data-plan-toggle
                      >
                        <Circle size={18} className="text-muted/50 transition group-hover:text-accent" />
                      </button>
                      <div className="min-w-0 flex-1 basis-[180px]">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span data-plan-title className="break-words text-sm font-medium text-ink">{task.title}</span>
                          <span data-plan-badge className={'rounded-full px-1.5 py-0.5 text-[10px] font-medium ' + IMPORTANCE_STYLE[task.importance]}>{IMPORTANCE_LABEL[task.importance]}</span>
                          {task.linkKind && task.linkId && (
                            <span className="rounded-full bg-accentsoft px-1.5 py-0.5 text-[10px] text-accent">{LINK_LABEL[task.linkKind]}</span>
                          )}
                          {group.key === 'atRisk' && (
                            <span className="rounded-full bg-danger/10 px-1.5 py-0.5 text-[10px] text-danger">时间可能不够{item.shortfallMinutes > 0 ? ` · 缺 ${formatDuration(item.shortfallMinutes)}` : ''}</span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted">
                          {zone && (
                            <span className="inline-flex items-center gap-1">
                              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: zone.color }} />{zone.name}
                            </span>
                          )}
                          <span>剩余 {formatDuration(remainingMinutesOf(task))}</span>
                          {item.scheduledMinutes > 0 && (
                            <span className="text-accent">建议 {formatHHmm(item.startAt)}–{formatHHmm(item.endAt)}（{item.scheduledMinutes} 分钟）</span>
                          )}
                          {item.scheduledMinutes === 0 && group.key !== 'atRisk' && (
                            <span>排在后面，等前面的做完</span>
                          )}
                          {progress.investedMinutes > 0 && (
                            <span>已投入 {progress.investedMinutes}′ · {progress.percent}%</span>
                          )}
                          {item.truncated && (
                            <span className="text-warning">这次先做 {item.scheduledMinutes} 分钟</span>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {group.key === 'deferred' ? (
                          <button type="button" onClick={() => void handleDeferToToday(task)} className="rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-muted transition hover:border-accent hover:text-accent">今天做</button>
                        ) : (
                          <button type="button" data-study-progress-item onClick={() => void handleProgress(task, 15)} title="记录 15 分钟" className="rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-muted transition hover:border-accent hover:text-accent">＋15′</button>
                        )}
                        <button
                          type="button"
                          onClick={() => openTaskDialog(task)}
                          aria-label="编辑任务"
                          title="编辑任务"
                          data-plan-edit
                          className="flex h-7 w-7 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-ink focus-ring"
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingTask(task)}
                          aria-label="删除任务"
                          title="删除任务"
                          data-plan-delete
                          className="flex h-7 w-7 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-danger focus-ring"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}

          {deferredGroup && deferredGroup.items.length > 0 && (
            <div data-study-group="deferred">
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-muted">{deferredGroup.title}</h3>
                <span className="text-[11px] text-muted">{deferredGroup.items.length} 项</span>
              </div>
              <p className="mb-2 text-[11px] leading-relaxed text-muted">{deferredGroup.description}</p>
              <ul className="flex flex-col gap-1">
                {deferredGroup.items.map((item) => {
                  const task = item.task
                  const zone = zoneById.get(task.zoneId)
                  return (
                    <li
                      key={task.id}
                      data-plan-item
                      data-plan-id={task.id}
                      data-plan-done="off"
                      data-study-group-item="deferred"
                      className="group flex flex-wrap items-center gap-2 rounded-ctrl border border-dashed border-line px-2 py-2 transition hover:bg-paper/60"
                    >
                      <div className="min-w-0 flex-1 basis-[180px]">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span data-plan-title className="break-words text-sm text-muted">{task.title}</span>
                          <span className="text-[11px] text-muted">剩余 {formatDuration(remainingMinutesOf(task))}</span>
                          {zone && <span className="text-[11px] text-muted">· {zone.name}</span>}
                          {taskWeekDate(task) && <span className="text-[11px] text-muted">· 截止 {taskWeekDate(task)}</span>}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button type="button" onClick={() => void handleDeferToToday(task)} className="rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-muted transition hover:border-accent hover:text-accent">今天做</button>
                        <button type="button" onClick={() => openTaskDialog(task)} aria-label="编辑任务" data-plan-edit className="flex h-7 w-7 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-ink"><Pencil size={14} /></button>
                        <button type="button" onClick={() => setDeletingTask(task)} aria-label="删除任务" data-plan-delete className="flex h-7 w-7 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-danger"><Trash2 size={14} /></button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </div>

        {todayDone.length > 0 && (
          <div className="mt-4 border-t border-line pt-3" data-study-done-today>
            <h3 className="text-sm font-semibold text-ink">今日已完成 <span className="font-normal text-muted">{todayDone.length} 项</span></h3>
            <ul className="mt-2 flex flex-col gap-1">
              {todayDone.map((task) => (
                <li key={task.id} className="flex items-center gap-2 rounded-ctrl px-2 py-1.5 text-sm text-muted">
                  <CheckCircle2 size={16} className="shrink-0 text-success" />
                  <span className="truncate line-through">{task.title}</span>
                  <span className="ml-auto shrink-0 text-[11px]">投入 {formatDuration(task.spentMinutes)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <TaskDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        task={editingTask}
        zones={zones.length > 0 ? zones : [{ id: DEFAULT_ZONE_ID, name: '学习', color: '#4f6ef7', workdayMinutes: 120, holidayMinutes: 180, createdAt: 0 }]}
        todayKey={todayKey}
        defaultZoneId={defaultZoneId}
        defaultPlannedDate={dialogDay}
        hasChildren={editingTask ? tasks.some((t) => t.parentId === editingTask.id) : false}
      />

      <ConfirmDialog
        open={deletingTask !== null}
        title="删除任务"
        message={deletingTask ? `确定删除「${deletingTask.title}」吗？它的子任务和已记录的时间也会一并删除。` : ''}
        confirmLabel="删除"
        danger
        onCancel={() => setDeletingTask(null)}
        onConfirm={() => {
          if (deletingTask) void handleDeleteTask(deletingTask)
        }}
      />
    </>
  )
}
