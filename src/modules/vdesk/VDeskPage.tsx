import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { format } from 'date-fns'
import { zhCN } from 'date-fns/locale'
import {
  ArrowRight, Check, CheckCircle2, Circle, Clock, Info, Pencil, Plus, Sparkles, Trash2, Undo2,
} from 'lucide-react'
import { getDeskStats, kvRepo } from '@/core/db/repos'
import { DEMO_PAPER_ID, hasDemoData, loadDemoData } from '@/core/demo'
import { requestAssistant } from '@/core/ai'
import { toast } from '@/core/store/toast'
import { AnalogClock } from '@/components/common/AnalogClock'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { addSourceToPlan, addTask, completeTask, deleteTask, progressTask, undoLast, updateTask } from '@/core/study/repo'
import { IMPORTANCE_LABEL, type StudyImportance, type StudyLinkKind, type StudyTask } from '@/core/study/types'
import { DEFAULT_ZONE_ID, PROGRESS_OPTIONS } from '@/core/study/constants'
import { formatDuration, formatHHmm } from '@/core/study/time'
import { countSchedulableItems, taskProgress } from '@/core/study/schedule'
import { remainingMinutesOf } from '@/core/study/taskTree'
import { isTemplate } from '@/core/study/recurrence'
import { useStudyDesk } from './study/useStudyDesk'
import { TaskDialog } from './study/TaskDialog'
import { ZonePanel, WeeklyPlan, MaybePanel, taskWeekDate } from './study/StudyPanels'

function clockText(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

function greeting(date: Date = new Date()): string {
  const hour = date.getHours()
  if (hour < 5) return '凌晨好，同学'
  if (hour < 11) return '早上好，同学'
  if (hour < 13) return '中午好，同学'
  if (hour < 18) return '下午好，同学'
  return '晚上好，同学'
}

function recentRoute(item: { type: 'resource' | 'paper' | 'wrong' | 'note'; id: string }): string {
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

const IMPORTANCE_STYLE: Record<StudyImportance, string> = {
  low: 'bg-slate-100 text-slate-500',
  medium: 'bg-sky-50 text-sky-600',
  high: 'bg-amber-50 text-amber-600',
  critical: 'bg-rose-50 text-rose-600',
}
const LINK_LABEL: Record<StudyLinkKind, string> = { paper: '试卷', note: '笔记', wrong: '错题' }
const HERO_PROGRESS = [15, 25, 45]
const WEEKDAY_SHORT = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

export function VDeskPage() {
  const navigate = useNavigate()
  const [draft, setDraft] = useState('')
  const [clock, setClock] = useState(clockText)
  useEffect(() => {
    const timer = window.setInterval(() => setClock(clockText()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const study = useStudyDesk()
  const { now, todayKey, data, plan, derived, currentItem, currentProgress } = study
  const zones = data?.zones ?? []
  const tasks = data?.tasks ?? []
  const mode = data?.prefs.planningMode ?? 'single'

  const stats = useLiveQuery(() => getDeskStats(), [])
  const demoLoaded = useLiveQuery(() => hasDemoData(), [])
  const [demoLoading, setDemoLoading] = useState(false)
  const showDemoBanner =
    !!stats && demoLoaded === false && stats.papers === 0 && stats.wrongTotal === 0 && stats.notes <= 1

  const dateLabel = useMemo(
    () => format(new Date(now), 'yyyy 年 M 月 d 日 EEEE', { locale: zhCN }),
    [todayKey],
  )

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

  const heroItem = useMemo(() => {
    if (!plan) return undefined
    if (currentItem) return currentItem
    return undefined
  }, [plan, currentItem])

  const heroTask = heroItem?.task ?? currentItem?.task ?? null
  const heroProgress = heroTask ? taskProgress(heroTask) : currentProgress
  const heroZone = heroTask ? zoneById.get(heroTask.zoneId) : undefined

  const todayActiveCount = useMemo(() => {
    if (!plan) return 0
    return plan.groups.filter((g) => g.key !== 'deferred').reduce((sum, g) => sum + g.items.length, 0)
  }, [plan])
  const schedulableCount = plan ? countSchedulableItems(plan) : 0
  const totalToday = (derived?.doneToday.length ?? 0) + todayActiveCount

  const remainingPool = useMemo(() => {
    if (!derived) return 0
    let sum = 0
    for (const cap of derived.capacities.byZone.values()) sum += cap.effectiveMinutes
    return sum
  }, [derived])

  const todayDone = derived?.doneToday ?? []
  const lastUndoable = derived?.lastUndoable ?? null

  async function openTaskDialog(task: StudyTask | null, dayKey?: string) {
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
          action: { label: '撤销', onClick: () => void handleUndo() },
        })
      } else {
        toast.info('这个任务还有未完成的子任务')
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  async function handleUndo() {
    try {
      const ok = await undoLast()
      if (ok) toast.success('已撤销上一步')
      else toast.info('没有可以撤销的操作')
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

  function askAI() {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    requestAssistant(text)
  }

  async function handleLoadDemo() {
    if (demoLoading) return
    setDemoLoading(true)
    try {
      const result = await loadDemoData()
      toast.success(
        '示例数据已载入：试卷 ' + result.papers + ' 份 · 题目 ' + result.questions +
          ' 道 · 错题 ' + result.wrongItems + ' 道 · 笔记 ' + result.notes + ' 条',
        { action: { label: '打开示例试卷', onClick: () => navigate('/paper/' + DEMO_PAPER_ID) } },
      )
    } catch (error) {
      toast.error('载入示例数据失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setDemoLoading(false)
    }
  }

  const allGroups = plan?.groups ?? []
  const activeGroups = allGroups.filter((g) => g.items.length > 0)
  const leftColumnGroups = activeGroups.filter((g) => g.key !== 'deferred')
  const deferredGroup = allGroups.find((g) => g.key === 'deferred')
  const doneTodayVisible = todayDone

  return (
    <div className="mx-auto max-w-[1120px] px-4 py-4 md:px-8 md:py-8">
      <header className="mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-[28px] font-semibold leading-tight serif" data-desk-welcome>
            现在学点啥？
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted">
            <span data-desk-greeting>{greeting()}</span>
            <span aria-hidden="true" className="text-line">·</span>
            <span data-desk-date>{dateLabel}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span data-desk-clock aria-label={'当前时间 ' + clock} title={'当前时间 ' + clock} className="inline-flex items-center rounded-full shadow-sm">
            <AnalogClock time={clock} size={40} />
            <span className="sr-only" data-desk-clock-value>{clock}</span>
          </span>
          <button
            onClick={() => void openTaskDialog(null)}
            data-study-new-task
            className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3 py-2 text-sm text-white shadow-sm transition hover:brightness-105 focus-ring"
          >
            <Plus size={15} /> 新建任务
          </button>
          <button
            onClick={() => navigate('/resource')}
            className="flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm transition hover:border-accent hover:text-accent"
          >
            <Plus size={15} /> 新建资料
          </button>
          <button
            onClick={() => navigate('/paper')}
            className="flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm transition hover:border-accent hover:text-accent"
          >
            <Plus size={15} /> 新建试卷
          </button>
        </div>
      </header>

      <div className="mb-6 rounded-card border border-line bg-surface p-2 shadow-sm">
        <div className="flex items-center gap-2 rounded-ctrl border border-line bg-paper px-4 py-3">
          <Sparkles size={18} className="shrink-0 text-accent" />
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) askAI()
            }}
            placeholder="一句话指挥 AI：帮我整理这周的数学错题..."
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted/70"
          />
          <button
            onClick={askAI}
            disabled={!draft.trim()}
            className="rounded-lg bg-accent px-3 py-1.5 text-xs text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
          >
            发送
          </button>
        </div>
        <p className="px-2 pt-2 text-xs text-muted/70">
          AI 会真实操作资料夹 / 试卷 / 错题 / 笔记；回车发送，Ctrl+J 可随时打开 AI 助手页面。
        </p>
      </div>

      {showDemoBanner && (
        <section className="mb-6 flex flex-wrap items-center gap-3 rounded-card border border-dashed border-accent/40 bg-accentsoft/60 px-4 py-3" data-demo-banner="on">
          <Info size={18} className="shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">第一次使用？先载入一套示例数据</p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              含数学资料、5 题试卷与作答记录、2 道错题、2 条 BBCode 笔记和今日计划；只新增示例记录，不会影响你的数据。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLoadDemo()}
            disabled={demoLoading}
            aria-label="载入示例数据"
            data-demo-desktop-load="on"
            className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 disabled:opacity-50 focus-ring"
          >
            {demoLoading ? '载入中…' : '一键载入'}
          </button>
        </section>
      )}

      {/* 顶部：现在推荐 + 今日概况 */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <section data-study-hero className="card-surface relative overflow-hidden rounded-card p-5 lg:col-span-2 md:p-6">
          <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-accentsoft opacity-70 blur-2xl" aria-hidden="true" />
          <div className="relative">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 rounded-full bg-accentsoft px-2.5 py-1 font-medium text-accent">
                <Sparkles className="h-3.5 w-3.5" /> {currentItem ? '现在推荐' : '现在'}
              </span>
              <span className="rounded-full border border-line bg-paper px-2.5 py-1 text-muted">
                {mode === 'single' ? '专注单项 · 一次只做一件' : '多项并进 · 按重要程度分配时间'}
              </span>
            </div>

            {currentItem && heroTask ? (
              <>
                <h2 data-study-current-title className="mt-4 font-serif text-2xl font-semibold leading-snug text-ink">{heroTask.title}</h2>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
                  {heroZone && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: heroZone.color }} />
                      {heroZone.name}
                    </span>
                  )}
                  <span className={'rounded-full px-2 py-0.5 text-xs font-medium ' + IMPORTANCE_STYLE[heroTask.importance]}>{IMPORTANCE_LABEL[heroTask.importance]}</span>
                  <span>剩余 {formatDuration(remainingMinutesOf(heroTask))}</span>
                  <span data-study-current-slot className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    {currentItem.scheduledMinutes > 0
                      ? `${formatHHmm(currentItem.startAt)} – ${formatHHmm(currentItem.endAt)} 建议做 ${currentItem.scheduledMinutes} 分钟`
                      : '等前面的任务做完再开始'}
                  </span>
                </div>
                {heroProgress && (
                  <div className="mt-4">
                    <div className="flex items-center justify-between text-xs text-muted">
                      <span>已投入 {heroProgress.investedMinutes} 分钟 / 预估 {heroProgress.estimateMinutes} 分钟</span>
                      <span>{heroProgress.percent}%</span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-paper">
                      <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${heroProgress.percent}%` }} />
                    </div>
                  </div>
                )}
                <div className="mt-5 flex flex-wrap items-center gap-2">
                  {HERO_PROGRESS.filter((m) => PROGRESS_OPTIONS.includes(m)).map((m) => (
                    <button
                      key={m}
                      type="button"
                      data-study-progress={m}
                      onClick={() => void handleProgress(heroTask, m)}
                      className="rounded-ctrl border border-line bg-surface px-3 py-2 text-sm text-ink transition hover:border-accent hover:text-accent focus-ring"
                    >
                      做了 {m} 分钟
                    </button>
                  ))}
                  <button
                    type="button"
                    data-study-complete
                    onClick={() => void handleComplete(heroTask)}
                    className="inline-flex items-center gap-1.5 rounded-ctrl bg-accent px-4 py-2 text-sm font-medium text-white transition hover:brightness-105 focus-ring"
                  >
                    <Check size={16} /> 完成这项
                  </button>
                  {lastUndoable && (
                    <button type="button" data-study-undo onClick={() => void handleUndo()} className="ml-auto inline-flex items-center gap-1 rounded-ctrl px-2 py-1.5 text-xs text-muted transition hover:text-accent focus-ring">
                      <Undo2 size={14} /> 撤销上一步
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div data-study-current-empty className="mt-4">
                <h2 className="font-serif text-2xl font-semibold leading-snug text-ink">现在没有需要立刻做的事</h2>
                <p className="mt-2 max-w-lg text-sm leading-relaxed text-muted">
                  写下接下来想做的事，或者从「还可以干」里挑一份试卷、笔记加入计划。时间充裕的任务不会硬塞进今天。
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void openTaskDialog(null)} className="inline-flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-2 text-sm font-medium text-white transition hover:brightness-105">
                    <Plus size={15} /> 新建任务
                  </button>
                  <button type="button" onClick={() => navigate('/paper')} className="rounded-ctrl border border-line bg-surface px-3.5 py-2 text-sm text-ink transition hover:border-accent hover:text-accent">
                    看看试卷袋
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="card-surface rounded-card p-5" data-study-today-summary>
          <h2 className="font-serif text-lg font-semibold text-ink">今日概况</h2>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <div className="rounded-ctrl bg-paper px-3 py-2.5">
              <div className="text-[11px] text-muted">今日已投入</div>
              <div className="mt-0.5 text-lg font-semibold text-ink">{formatDuration(derived?.investedToday ?? 0)}</div>
            </div>
            <div className="rounded-ctrl bg-paper px-3 py-2.5">
              <div className="text-[11px] text-muted">今日还可用</div>
              <div className="mt-0.5 text-lg font-semibold text-accent">{formatDuration(remainingPool)}</div>
            </div>
            <div className="rounded-ctrl bg-paper px-3 py-2.5">
              <div className="text-[11px] text-muted">今日已完成</div>
              <div className="mt-0.5 text-lg font-semibold text-ink">{todayDone.length} 项</div>
            </div>
            <div className="rounded-ctrl bg-paper px-3 py-2.5">
              <div className="text-[11px] text-muted">今日待办</div>
              <div className="mt-0.5 text-lg font-semibold text-ink">{todayActiveCount} 项</div>
            </div>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted">
            今天是{derived?.todayDayType === 'holiday' ? '节假日' : '工作日'}。{mode === 'single' ? '一次只专注一项，做完自动接下一样。' : '并进模式会按重要程度把今天的可用时间分给多项任务。'}
          </p>
          {todayDone.length > 0 && (
            <button type="button" data-study-undo onClick={() => void handleUndo()} className="mt-3 inline-flex items-center gap-1 text-xs text-muted transition hover:text-accent">
              <Undo2 size={13} /> 撤销上一步操作
            </button>
          )}
        </section>
      </div>

      {/* 今日计划 + 还可以干/最近打开 */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <section className="card-surface rounded-card p-5 lg:col-span-2" data-plan-section>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 font-serif text-lg font-semibold text-ink">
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
              onClick={() => void openTaskDialog(null)}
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
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span data-plan-title className="text-sm font-medium text-ink">{task.title}</span>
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
                            onClick={() => void openTaskDialog(task)}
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
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span data-plan-title className="text-sm text-muted">{task.title}</span>
                            <span className="text-[11px] text-muted">剩余 {formatDuration(remainingMinutesOf(task))}</span>
                            {zone && <span className="text-[11px] text-muted">· {zone.name}</span>}
                            {taskWeekDate(task) && <span className="text-[11px] text-muted">· 截止 {taskWeekDate(task)}</span>}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button type="button" onClick={() => void handleDeferToToday(task)} className="rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-muted transition hover:border-accent hover:text-accent">今天做</button>
                          <button type="button" onClick={() => void openTaskDialog(task)} aria-label="编辑任务" data-plan-edit className="flex h-7 w-7 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-ink"><Pencil size={14} /></button>
                          <button type="button" onClick={() => setDeletingTask(task)} aria-label="删除任务" data-plan-delete className="flex h-7 w-7 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-danger"><Trash2 size={14} /></button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </div>

          {doneTodayVisible.length > 0 && (
            <div className="mt-4 border-t border-line pt-3" data-study-done-today>
              <h3 className="text-sm font-semibold text-ink">今日已完成 <span className="font-normal text-muted">{doneTodayVisible.length} 项</span></h3>
              <ul className="mt-2 flex flex-col gap-1">
                {doneTodayVisible.map((task) => (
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

        <div className="flex flex-col gap-4">
          <MaybePanel candidates={derived?.candidates ?? []} linked={derived?.linked ?? new Set<string>()} onAdd={(kind, id, title) => void handleAddSource(kind, id, title)} />
          <section className="card-surface rounded-card p-5">
            <h2 className="mb-3 font-serif text-lg font-semibold text-ink">最近打开</h2>
            {(data?.recent ?? []).length === 0 ? (
              <p className="rounded-ctrl bg-paper px-3 py-6 text-center text-sm text-muted">还没有打开过任何内容</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {(data?.recent ?? []).map((r) => (
                  <li key={r.type + r.id}>
                    <button onClick={() => navigate(recentRoute(r))} className="flex w-full items-center justify-between gap-2 rounded-ctrl px-2 py-2 text-left transition hover:bg-paper focus-ring">
                      <span className="truncate text-sm">{r.title}</span>
                      <ArrowRight size={14} className="shrink-0 text-muted/50" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {derived && (
        <div className="mb-4">
          <ZonePanel zones={zones} capacities={derived.capacities.byZone} globalRemaining={derived.capacities.globalRemaining} dayType={derived.todayDayType} />
        </div>
      )}

      <div className="mb-4">
        <WeeklyPlan
          tasks={tasks}
          zones={zones}
          todayKey={todayKey}
          calendar={data?.prefs.calendar ?? { holidayWeekdays: [0, 6], dayOverrides: {} }}
          onEdit={(task) => void openTaskDialog(task)}
          onAddForDay={(dayKey) => void openTaskDialog(null, dayKey)}
        />
      </div>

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
    </div>
  )
}