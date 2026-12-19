import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNavigate } from 'react-router-dom'
import { format } from 'date-fns'
import { zhCN } from 'date-fns/locale'
import {
  FolderOpen, FileText, BookX, NotebookPen, CalendarCheck, BarChart3, Sparkles, Info,
  Plus, ArrowRight, CheckCircle2, Circle, Clock, Pencil, Trash2, Check, X,
} from 'lucide-react'
import { getDeskStats, kvRepo, plansRepo } from '@/core/db/repos'
import { db } from '@/core/db/schema'
import type { PlanItem } from '@/core/types'
import { DEMO_PAPER_ID, hasDemoData, loadDemoData } from '@/core/demo'
import { requestAssistant } from '@/core/ai'
import { toast } from '@/core/store/toast'
import { todayStr } from '@/core/utils/date'
import { AnalogClock } from '@/components/common/AnalogClock'

/** 当前时间 HH:MM:SS（桌面实时时钟） */
function clockText(date: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

/** 按当前小时返回时间段问候（D20 恢复） */
function greeting(date: Date = new Date()): string {
  const hour = date.getHours()
  if (hour < 5) return '凌晨好，同学'
  if (hour < 11) return '早上好，同学'
  if (hour < 13) return '中午好，同学'
  if (hour < 18) return '下午好，同学'
  return '晚上好，同学'
}

/** 最近打开记录的落地路由（D2 资料夹、D4 试卷、D7 笔记均可直达） */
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

export function VDeskPage() {
  const navigate = useNavigate()
  const [draft, setDraft] = useState('')
  /** 桌面实时时钟：每 1 秒刷新（D20） */
  const [clock, setClock] = useState(clockText)
  useEffect(() => {
    const timer = window.setInterval(() => setClock(clockText()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  // 今日计划：新计划输入 / 优先级、行内编辑状态
  const [newPlanTitle, setNewPlanTitle] = useState('')
  const [newPlanPriority, setNewPlanPriority] = useState<'normal' | 'high'>('normal')
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [editingPriority, setEditingPriority] = useState<'normal' | 'high'>('normal')

  const stats = useLiveQuery(() => getDeskStats(), [])
  const plans = useLiveQuery(() => plansRepo.byDate(todayStr()), [])
  const recent = useLiveQuery(() => kvRepo.recent(), [])
  /** 是否载入过示例数据（D14）；首次使用且数据为空时显示引导条 */
  const demoLoaded = useLiveQuery(() => hasDemoData(), [])
  const [demoLoading, setDemoLoading] = useState(false)
  const showDemoBanner =
    !!stats && demoLoaded === false && stats.papers === 0 && stats.wrongTotal === 0 && stats.notes <= 1

  const dateLabel = useMemo(
    () => format(new Date(), 'yyyy 年 M 月 d 日 EEEE', { locale: zhCN }),
    [],
  )

  const tiles = [
    { key: 'resource', label: '资料夹', icon: FolderOpen, stat: stats?.resourceFiles ?? 0, unit: '个文件', to: '/resource' },
    { key: 'paper', label: '试卷袋', icon: FileText, stat: stats?.papers ?? 0, unit: '份试卷', to: '/paper' },
    { key: 'wrong', label: '错题本', icon: BookX, stat: stats?.wrongTotal ?? 0, unit: '道错题', to: '/wrong' },
    { key: 'note', label: '笔记本', icon: NotebookPen, stat: stats?.notes ?? 0, unit: '条笔记', to: '/note' },
    { key: 'plan', label: '今日计划', icon: CalendarCheck, stat: stats?.plansToday ?? 0, unit: '项待办', to: '/' },
    { key: 'overview', label: '学习概览', icon: BarChart3, stat: stats?.wrongDueToday ?? 0, unit: '道今日待复习', to: '/wrong' },
  ]

  async function togglePlan(id: string, done: boolean) {
    await plansRepo.update(id, { done: !done })
  }

  async function addPlan() {
    const title = newPlanTitle.trim()
    if (!title) return
    try {
      await plansRepo.add({ title, date: todayStr(), priority: newPlanPriority, source: 'user' })
      setNewPlanTitle('')
      setNewPlanPriority('normal')
      toast.success('已添加今日计划')
    } catch (error) {
      toast.error('添加计划失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  function startEditPlan(plan: PlanItem) {
    setEditingPlanId(plan.id)
    setEditingTitle(plan.title)
    setEditingPriority(plan.priority === 'high' ? 'high' : 'normal')
  }

  function cancelEditPlan() {
    setEditingPlanId(null)
    setEditingTitle('')
  }

  async function savePlan(id: string) {
    const title = editingTitle.trim()
    if (!title) {
      toast.error('计划内容不能为空')
      return
    }
    try {
      await plansRepo.update(id, { title, priority: editingPriority })
      setEditingPlanId(null)
      toast.success('计划已更新')
    } catch (error) {
      toast.error('保存计划失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  async function removePlan(plan: PlanItem) {
    try {
      await plansRepo.remove(plan.id)
      toast.info('已删除计划「' + plan.title + '」', {
        action: {
          label: '撤销',
          onClick: async () => {
            await db.plans.put(plan)
          },
        },
      })
    } catch (error) {
      toast.error('删除计划失败：' + (error instanceof Error ? error.message : String(error)))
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

  return (
    <div className="mx-auto max-w-[1080px] px-4 py-4 md:px-8 md:py-8">
      <header className="mb-6 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-[26px] font-semibold leading-tight serif" data-desk-welcome>
            Welcome back, VLearner!
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted">
            <span data-desk-greeting>{greeting()}</span>
            <span aria-hidden="true" className="text-line">·</span>
            <span data-desk-date>{dateLabel}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-desk-clock
            aria-label={'当前时间 ' + clock}
            title={'当前时间 ' + clock}
            className="inline-flex items-center rounded-full shadow-sm"
          >
            <AnalogClock time={clock} size={40} />
            {/* 数字时间只给读屏与验收脚本，界面上展示的是钟面 */}
            <span className="sr-only" data-desk-clock-value>{clock}</span>
          </span>
          <button
            onClick={() => navigate('/resource')}
            className="flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm transition hover:border-accent hover:text-accent"
          >
            <Plus size={15} /> 新建资料
          </button>
          <button
            onClick={() => navigate('/paper')}
            className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3 py-2 text-sm text-white shadow-sm transition hover:brightness-105"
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
        <section
          className="mb-6 flex flex-wrap items-center gap-3 rounded-card border border-dashed border-accent/40 bg-accentsoft/60 px-4 py-3"
          data-demo-banner="on"
        >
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

      <section className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        {tiles.map((t) => (
          <button
            key={t.key}
            onClick={() => navigate(t.to)}
            className="card-surface group flex flex-col items-start gap-2 p-4 text-left transition hover:-translate-y-0.5 hover:border-accent/40"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-accentsoft text-accent">
              <t.icon size={18} strokeWidth={1.8} />
            </span>
            <span className="text-2xl font-semibold leading-none">{t.stat}</span>
            <span className="text-xs text-muted">
              {t.label} · {t.unit}
            </span>
          </button>
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="card-surface p-5 lg:col-span-2" data-plan-section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-medium">今日计划</h2>
            <span className="text-xs text-muted" data-plan-progress>
              {stats?.plansDone ?? 0} / {stats?.plansToday ?? 0} 已完成
            </span>
          </div>
          <form
            className="mb-2 flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void addPlan()
            }}
          >
            <input
              value={newPlanTitle}
              onChange={(event) => setNewPlanTitle(event.target.value)}
              placeholder="添加今日计划，回车保存"
              aria-label="新计划内容"
              data-plan-add-input
              className="min-w-0 flex-1 rounded-ctrl border border-line bg-paper px-3 py-2 text-sm outline-none transition placeholder:text-muted/60 focus:border-accent focus-ring"
            />
            <button
              type="button"
              onClick={() => setNewPlanPriority((value) => (value === 'high' ? 'normal' : 'high'))}
              aria-label="切换新计划优先级"
              aria-pressed={newPlanPriority === 'high'}
              title="切换优先级"
              data-plan-add-priority
              className={
                newPlanPriority === 'high'
                  ? 'shrink-0 rounded-ctrl bg-accentsoft px-2.5 py-2 text-xs text-accent focus-ring'
                  : 'shrink-0 rounded-ctrl border border-line bg-surface px-2.5 py-2 text-xs text-muted transition hover:text-ink focus-ring'
              }
            >
              {newPlanPriority === 'high' ? '重要' : '普通'}
            </button>
            <button
              type="submit"
              disabled={!newPlanTitle.trim()}
              aria-label="添加计划"
              data-plan-add-submit
              className="shrink-0 rounded-ctrl bg-accent px-3 py-2 text-xs text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40 focus-ring"
            >
              添加
            </button>
          </form>
          <ul className="flex flex-col gap-1">
            {(plans ?? []).map((p) => (
              <li
                key={p.id}
                data-plan-item
                data-plan-id={p.id}
                data-plan-done={p.done ? 'on' : 'off'}
                className="group flex items-center gap-2 rounded-ctrl px-2 py-2 transition hover:bg-paper"
              >
                <button
                  type="button"
                  onClick={() => void togglePlan(p.id, p.done)}
                  className="focus-ring shrink-0 rounded"
                  aria-label="切换完成状态"
                  data-plan-toggle
                >
                  {p.done ? <CheckCircle2 size={18} className="text-success" /> : <Circle size={18} className="text-muted/60" />}
                </button>
                {editingPlanId === p.id ? (
                  <>
                    <input
                      autoFocus
                      value={editingTitle}
                      onChange={(event) => setEditingTitle(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.preventDefault()
                          void savePlan(p.id)
                        } else if (event.key === 'Escape') {
                          cancelEditPlan()
                        }
                      }}
                      aria-label="编辑计划内容"
                      data-plan-edit-input
                      className="min-w-0 flex-1 rounded-ctrl border border-line bg-paper px-2 py-1 text-sm outline-none transition focus:border-accent focus-ring"
                    />
                    <button
                      type="button"
                      onClick={() => setEditingPriority((value) => (value === 'high' ? 'normal' : 'high'))}
                      aria-label="切换编辑优先级"
                      aria-pressed={editingPriority === 'high'}
                      title="切换优先级"
                      data-plan-edit-priority
                      className={
                        editingPriority === 'high'
                          ? 'shrink-0 rounded-ctrl bg-accentsoft px-2 py-1 text-[11px] text-accent focus-ring'
                          : 'shrink-0 rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-muted transition hover:text-ink focus-ring'
                      }
                    >
                      {editingPriority === 'high' ? '重要' : '普通'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void savePlan(p.id)}
                      aria-label="保存计划"
                      data-plan-save
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-ctrl text-success transition hover:bg-successsoft focus-ring"
                    >
                      <Check size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={cancelEditPlan}
                      aria-label="取消编辑"
                      data-plan-cancel
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-ink focus-ring"
                    >
                      <X size={15} />
                    </button>
                  </>
                ) : (
                  <>
                    <span data-plan-title className={p.done ? 'text-sm text-muted line-through' : 'text-sm'}>
                      {p.title}
                    </span>
                    {p.priority === 'high' && (
                      <span data-plan-badge className="shrink-0 rounded bg-accentsoft px-1.5 py-0.5 text-[10px] text-accent">
                        重要
                      </span>
                    )}
                    <div className="flex-1" />
                    <Clock size={13} className="shrink-0 text-muted/50" />
                    <button
                      type="button"
                      onClick={() => startEditPlan(p)}
                      aria-label="编辑计划"
                      title="编辑计划"
                      data-plan-edit
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-ink focus-ring"
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void removePlan(p)}
                      aria-label="删除计划"
                      title="删除计划"
                      data-plan-delete
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-danger focus-ring"
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </li>
            ))}
            {(plans ?? []).length === 0 && (
              <li className="rounded-ctrl bg-paper px-3 py-6 text-center text-sm text-muted" data-plan-empty>
                今天还没有计划，先添加一条吧
              </li>
            )}
          </ul>
        </section>

        <section className="card-surface p-5">
          <h2 className="mb-3 text-sm font-medium">最近打开</h2>
          {(recent ?? []).length === 0 ? (
            <p className="rounded-ctrl bg-paper px-3 py-6 text-center text-sm text-muted">还没有打开过任何内容</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {(recent ?? []).map((r) => (
                <li key={r.type + r.id}>
                  <button
                    onClick={() => navigate(recentRoute(r))}
                    className="flex w-full items-center justify-between gap-2 rounded-ctrl px-2 py-2 text-left transition hover:bg-paper focus-ring"
                  >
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
  )
}
