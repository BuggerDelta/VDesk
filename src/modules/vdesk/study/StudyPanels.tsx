import { useMemo, useState } from 'react'
import { BookX, Check, ChevronLeft, ChevronRight, Clock, FileText, NotebookPen, Pencil, Plus, Trash2 } from 'lucide-react'
import { Modal } from '@/components/common/Modal'
import { useNavigate } from 'react-router-dom'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { toast } from '@/core/store/toast'
import {
  addTime, addZone, clearTime, deleteZone, updateZone,
} from '@/core/study/repo'
import { IMPORTANCE_LABEL } from '@/core/study/types'
import type { StudyZoneCapacity, StudyImportance, StudyLinkKind, StudyTask, StudyZone, StudyCalendar, StudyDayType } from '@/core/study/types'
import { START_TIME_OPTIONS } from '@/core/study/constants'
import { dayTypeOfLogicalKey, weekDayKeys } from '@/core/study/calendar'
import { formatDuration, formatHHmm, formatMonthDay, logicalDayKey, shiftDayKey } from '@/core/study/time'
import { isTemplate } from '@/core/study/recurrence'
import { remainingMinutesOf as remainingOf } from '@/core/study/taskTree'
import type { SourceCandidate } from './useStudyDesk'

const inputCls = 'w-full rounded-ctrl border border-line bg-paper px-3 py-2 text-sm text-ink outline-none focus-ring'
const ZONE_COLORS = ['#4f6ef7', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#64748b']
const IMPORTANCE_DOT: Record<StudyImportance, string> = { low: 'bg-slate-400', medium: 'bg-sky-500', high: 'bg-amber-500', critical: 'bg-rose-500' }

async function guard(fn: () => Promise<unknown>, ok?: string) {
  try {
    await fn()
    if (ok) toast.success(ok)
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
  }
}

/* ============================ 可用时间 & 分区 ============================ */

export interface ZonePanelProps {
  zones: StudyZone[]
  capacities: Map<string, StudyZoneCapacity>
  globalRemaining: number
  dayType: StudyDayType
}

export function ZonePanel({ zones, capacities, globalRemaining, dayType }: ZonePanelProps) {
  const [editing, setEditing] = useState<StudyZone | null | 'new'>(null)
  const [name, setName] = useState('')
  const [color, setColor] = useState(ZONE_COLORS[0])
  const [workdayMinutes, setWorkdayMinutes] = useState('120')
  const [holidayMinutes, setHolidayMinutes] = useState('180')
  const [deleting, setDeleting] = useState<StudyZone | null>(null)

  const dayLabelText = dayType === 'holiday' ? '节假日' : '工作日'

  function openEditor(zone: StudyZone | 'new') {
    setEditing(zone)
    if (zone === 'new') {
      setName('')
      setColor(ZONE_COLORS[Math.floor(Math.random() * ZONE_COLORS.length)])
      setWorkdayMinutes('60')
      setHolidayMinutes('90')
    } else {
      setName(zone.name)
      setColor(zone.color)
      setWorkdayMinutes(String(zone.workdayMinutes))
      setHolidayMinutes(String(zone.holidayMinutes))
    }
  }

  async function saveZone() {
    const clean = name.trim()
    if (!clean) {
      toast.error('请填写分区名称')
      return
    }
    const wd = Math.round(Number(workdayMinutes))
    const hd = Math.round(Number(holidayMinutes))
    if (!Number.isFinite(wd) || !Number.isFinite(hd) || wd < 0 || hd < 0 || wd > 1440 || hd > 1440) {
      toast.error('固定额度需在 0–1440 分钟之间')
      return
    }
    try {
      if (editing === 'new') {
        await addZone({ name: clean, color, workdayMinutes: wd, holidayMinutes: hd })
        toast.success('分区已创建')
      } else if (editing) {
        await updateZone(editing.id, { name: clean, color, workdayMinutes: wd, holidayMinutes: hd })
        toast.success('分区已更新')
      }
      setEditing(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <section data-study-time-section className="card-surface rounded-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-serif text-lg font-semibold text-ink">
            <Clock className="h-4 w-4 text-accent" /> 可用时间
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            今天是{dayLabelText}。固定额度每天自动恢复；当前可用池是你此刻能用的额外时间，用一点少一点，结束时只结束计时、不会清空已添加的可用时间。
          </p>
        </div>
        <button type="button" onClick={() => openEditor('new')} className="inline-flex shrink-0 items-center gap-1 rounded-ctrl border border-line px-2.5 py-1.5 text-xs text-muted hover:border-accent hover:text-accent">
          <Plus className="h-3.5 w-3.5" /> 分区
        </button>
      </div>

      <div className="mt-4 rounded-ctrl border border-line bg-paper/60 p-3" data-study-global-pool>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-medium text-ink">公共时间池</div>
            <div className="mt-0.5 text-xs text-muted">所有分区共享，当前剩余 <span data-study-global-remaining className="font-semibold text-accent">{formatDuration(globalRemaining)}</span></div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {START_TIME_OPTIONS.map((m) => (
              <button key={m} type="button" data-study-add-global={m} onClick={() => void guard(() => addTime(null, m), `已增加 ${m} 分钟公共时间`)} className="rounded-ctrl border border-line bg-surface px-2 py-1 text-xs text-ink hover:border-accent hover:text-accent">+{m}</button>
            ))}
            <button type="button" data-study-clear-global onClick={() => void guard(() => clearTime('all'), '已清空当前可用时间')} className="rounded-ctrl border border-line bg-surface px-2 py-1 text-xs text-muted hover:border-danger hover:text-danger">清空</button>
          </div>
        </div>
      </div>

      <div className="mt-3 space-y-2.5">
        {zones.map((zone) => {
          const cap = capacities.get(zone.id)
          if (!cap) return null
          return (
            <div key={zone.id} data-study-zone={zone.id} className="rounded-ctrl border border-line bg-paper/40 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: zone.color }} />
                  <span className="truncate text-sm font-medium text-ink">{zone.name}</span>
                  <span className="shrink-0 rounded-full bg-paper px-1.5 py-0.5 text-[10px] text-muted">今日固定 {Math.round(cap.dailyFixedMinutes)} 分钟</span>
                </div>
                <div className="flex shrink-0 items-center gap-1 text-muted">
                  <button type="button" title="编辑分区" onClick={() => openEditor(zone)} className="rounded p-1 hover:bg-paper hover:text-accent"><Pencil className="h-3.5 w-3.5" /></button>
                  {zone.id !== 'zone-unassigned' && (
                    <button type="button" title="删除分区" onClick={() => setDeleting(zone)} className="rounded p-1 hover:bg-paper hover:text-danger"><Trash2 className="h-3.5 w-3.5" /></button>
                  )}
                </div>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                <div>
                  <div className="text-muted">固定剩余</div>
                  <div className="mt-0.5 font-semibold text-ink">{formatDuration(cap.fixedRemainingMinutes)}</div>
                </div>
                <div>
                  <div className="text-muted">当前池</div>
                  <div className="mt-0.5 font-semibold text-ink">{formatDuration(cap.currentRemainingMinutes)}</div>
                </div>
                <div>
                  <div className="text-muted">今日还可用</div>
                  <div className="mt-0.5 font-semibold text-accent" data-study-zone-effective>{formatDuration(cap.effectiveMinutes)}</div>
                </div>
              </div>
              {cap.overusedMinutes > 0 && (
                <div className="mt-1.5 text-[11px] text-danger">已超出固定额度 {formatDuration(cap.overusedMinutes)}，将从当前池扣除。</div>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {START_TIME_OPTIONS.map((m) => (
                  <button key={m} type="button" data-study-add-zone={m} onClick={() => void guard(() => addTime(zone.id, m), `已为「${zone.name}」增加 ${m} 分钟`)} className="rounded-ctrl border border-line bg-surface px-2 py-1 text-xs text-ink hover:border-accent hover:text-accent">+{m}</button>
                ))}
                <button type="button" onClick={() => void guard(() => clearTime(zone.id), `已清空「${zone.name}」的当前可用时间`)} className="rounded-ctrl border border-line bg-surface px-2 py-1 text-xs text-muted hover:border-danger hover:text-danger">清空</button>
                <span className="ml-auto text-[11px] text-muted">工作日 {zone.workdayMinutes}′ · 节假日 {zone.holidayMinutes}′</span>
              </div>
            </div>
          )
        })}
      </div>

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? '新建分区' : '编辑分区'}
        description="给不同类别的任务划分可用时间。固定额度按工作日 / 节假日分别设置，每天自动恢复。"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(null)} className="rounded-ctrl border border-line px-4 py-2 text-sm text-ink hover:bg-paper">取消</button>
            <button type="button" data-study-zone-save onClick={saveZone} className="rounded-ctrl bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90">保存</button>
          </div>
        }
      >
        <div className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-muted">分区名称</span>
            <input data-study-zone-name value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="例如：数学、英语、复习" className={inputCls} />
          </label>
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-muted">颜色</span>
            <div className="flex flex-wrap items-center gap-2">
              {ZONE_COLORS.map((c) => (
                <button key={c} type="button" onClick={() => setColor(c)} className={'h-6 w-6 rounded-full border-2 ' + (color === c ? 'border-ink' : 'border-transparent')} style={{ backgroundColor: c }} aria-label={c} />
              ))}
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-6 w-8 cursor-pointer rounded border border-line bg-transparent" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted">工作日固定额度（分钟/天）</span>
              <input type="number" min={0} max={1440} step={15} value={workdayMinutes} onChange={(e) => setWorkdayMinutes(e.target.value)} className={inputCls} />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted">节假日固定额度（分钟/天）</span>
              <input type="number" min={0} max={1440} step={15} value={holidayMinutes} onChange={(e) => setHolidayMinutes(e.target.value)} className={inputCls} />
            </label>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={deleting !== null}
        title="删除分区"
        message={deleting ? `确定删除分区「${deleting.name}」吗？该分区下的任务会移到「未分配」，已用时间记录会保留。` : ''}
        confirmLabel="删除"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) void guard(() => deleteZone(deleting.id, 'moveToUnassigned'), '分区已删除')
          setDeleting(null)
        }}
      />
    </section>
  )
}

/* ============================ 每周计划 ============================ */

export interface WeeklyPlanProps {
  tasks: StudyTask[]
  zones: StudyZone[]
  todayKey: string
  calendar: StudyCalendar
  onEdit: (task: StudyTask) => void
  onAddForDay: (dayKey: string) => void
}

export function WeeklyPlan({ tasks, zones, todayKey, calendar, onEdit, onAddForDay }: WeeklyPlanProps) {
  const navigate = useNavigate()
  const [offset, setOffset] = useState(0)
  const zoneById = useMemo(() => new Map(zones.map((z) => [z.id, z])), [zones])
  const weekDays = useMemo(() => {
    const anchor = offset === 0 ? todayKey : shiftDayKey(todayKey, offset * 7)
    return weekDayKeys(anchor)
  }, [todayKey, offset])
  const rangeLabel = `${formatMonthDay(weekDays[0])} – ${formatMonthDay(weekDays[6])}`

  const byDay = useMemo(() => {
    const map = new Map<string, StudyTask[]>()
    for (const task of tasks) {
      if (isTemplate(task) || task.status === 'done') continue
      const dayKey = taskWeekDate(task)
      if (!dayKey) continue
      const list = map.get(dayKey) ?? []
      list.push(task)
      map.set(dayKey, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => importanceRank(b.importance) - importanceRank(a.importance) || remainingOf(a) - remainingOf(b))
    }
    return map
  }, [tasks])

  return (
    <section data-study-week-section className="card-surface rounded-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-serif text-lg font-semibold text-ink">每周计划</h2>
          <p className="mt-1 text-xs text-muted">这一周要做的事一目了然。点击任务可以调整安排日期；没有写日期的任务会按截止时间落到对应日期。</p>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" data-study-week-settings onClick={() => navigate('/settings?tab=study&section=study-calendar')} className="hidden rounded-ctrl border border-line px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-accent sm:inline-flex">工作日 / 节假日设置</button>
          <button type="button" onClick={() => setOffset((v) => v - 1)} className="rounded-ctrl border border-line p-1.5 text-muted hover:border-accent hover:text-accent" aria-label="上一周"><ChevronLeft className="h-4 w-4" /></button>
          <button type="button" onClick={() => setOffset(0)} className="rounded-ctrl border border-line px-3 py-1.5 text-xs font-medium text-ink hover:border-accent hover:text-accent">{offset === 0 ? '本周' : '回到本周'}</button>
          <button type="button" onClick={() => setOffset((v) => v + 1)} className="rounded-ctrl border border-line p-1.5 text-muted hover:border-accent hover:text-accent" aria-label="下一周"><ChevronRight className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="mt-2 text-xs font-medium text-muted" data-study-week-range>{rangeLabel}</div>
      <div className="mt-3 grid gap-2 md:grid-cols-7">
        {weekDays.map((dayKey, index) => {
          const isToday = dayKey === todayKey
          const dayType = dayTypeOfLogicalKey(dayKey, calendar)
          const list = byDay.get(dayKey) ?? []
          const weekday = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'][index]
          return (
            <div key={dayKey} data-study-week-day={dayKey} data-study-week-today={isToday ? 'on' : 'off'} className={'flex min-h-[112px] flex-col rounded-ctrl border p-2 ' + (isToday ? 'border-accent bg-accentsoft' : 'border-line bg-paper/40')}>
              <div className="flex items-center justify-between gap-1">
                <div className="text-xs font-semibold text-ink">{weekday} <span className="font-normal text-muted">{formatMonthDay(dayKey)}</span></div>
                <span className="text-[10px] text-muted">{dayType === 'holiday' ? '休' : '学'}</span>
              </div>
              <div className="mt-1.5 flex-1 space-y-1">
                {list.map((task) => {
                  const zone = zoneById.get(task.zoneId)
                  return (
                    <button key={task.id} type="button" data-study-week-task={task.id} onClick={() => onEdit(task)} title={`${task.title} · 剩余 ${remainingOf(task)} 分钟`} className="block w-full rounded-md border border-line bg-surface px-1.5 py-1 text-left transition hover:border-accent">
                      <div className="flex items-center gap-1">
                        <span className={'h-1.5 w-1.5 shrink-0 rounded-full ' + IMPORTANCE_DOT[task.importance]} />
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: zone?.color ?? '#94a3b8' }} />
                        <span className="truncate text-[11px] font-medium text-ink">{task.title}</span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 text-[10px] text-muted">
                        <span>{formatDuration(remainingOf(task))}</span>
                        {task.hardDeadlineAt !== null && <span className="text-danger">硬 {formatHHmm(task.hardDeadlineAt)}</span>}
                        {task.hardDeadlineAt === null && task.softDeadlineAt !== null && <span className="text-warning">软 {formatHHmm(task.softDeadlineAt)}</span>}
                      </div>
                    </button>
                  )
                })}
                {list.length === 0 && <div className="pt-2 text-center text-[10px] text-muted/70">暂无安排</div>}
              </div>
              <button type="button" onClick={() => onAddForDay(dayKey)} className="mt-1 flex items-center justify-center gap-0.5 rounded-md py-1 text-[10px] text-muted hover:bg-surface hover:text-accent"><Plus className="h-3 w-3" /> 添加</button>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function importanceRank(importance: StudyImportance): number {
  return { low: 0, medium: 1, high: 2, critical: 3 }[importance] ?? 1
}

export function taskWeekDate(task: StudyTask): string | null {
  if (task.plannedDate) return task.plannedDate
  if (task.hardDeadlineAt !== null) return logicalDayKey(task.hardDeadlineAt)
  if (task.softDeadlineAt !== null) return logicalDayKey(task.softDeadlineAt)
  return null
}

/* ============================ 还可以干 ============================ */

export interface MaybePanelProps {
  candidates: SourceCandidate[]
  linked: Set<string>
  onAdd: (kind: StudyLinkKind, id: string, title: string) => void
}

const KIND_META: Record<StudyLinkKind, { label: string; icon: typeof FileText }> = {
  paper: { label: '试卷', icon: FileText },
  note: { label: '笔记', icon: NotebookPen },
  wrong: { label: '错题', icon: BookX },
}

export function MaybePanel({ candidates, linked, onAdd }: MaybePanelProps) {
  const [expanded, setExpanded] = useState(false)
  const pending = candidates.filter((c) => !linked.has(c.key))
  const shown = expanded ? pending : pending.slice(0, 6)
  return (
    <section data-study-maybe-section className="card-surface rounded-card p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-serif text-lg font-semibold text-ink">还可以干</h2>
          <p className="mt-1 text-xs text-muted">还没加入计划的试卷、笔记，以及快到期的错题，一键排进今天的计划。</p>
        </div>
        {pending.length > 0 && <span className="shrink-0 rounded-full bg-accentsoft px-2 py-0.5 text-[11px] font-medium text-accent">{pending.length} 项可选</span>}
      </div>
      {pending.length === 0 ? (
        <div data-study-maybe-empty className="mt-4 rounded-ctrl border border-dashed border-line px-4 py-6 text-center text-xs text-muted">暂时没有待加入的试卷、笔记或到期错题，干得不错。</div>
      ) : (
        <div className="mt-3 space-y-1.5">
          {shown.map((c) => {
            const meta = KIND_META[c.kind]
            const Icon = meta.icon
            return (
              <div key={c.key} data-study-maybe-item={c.key} className="flex items-center gap-3 rounded-ctrl border border-line bg-paper/40 px-3 py-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accentsoft text-accent"><Icon className="h-4 w-4" /></span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-ink">{c.title}</div>
                  <div className="mt-0.5 truncate text-[11px] text-muted">{c.meta}</div>
                </div>
                <button type="button" data-study-maybe-add={c.key} onClick={() => onAdd(c.kind, c.id, c.title)} className="inline-flex shrink-0 items-center gap-1 rounded-ctrl border border-accent/30 bg-accentsoft px-2.5 py-1.5 text-xs font-medium text-accent hover:bg-accent hover:text-white"><Plus className="h-3.5 w-3.5" /> 加入计划</button>
              </div>
            )
          })}
          {pending.length > 6 && (
            <button type="button" onClick={() => setExpanded((v) => !v)} className="w-full rounded-ctrl py-1.5 text-xs text-muted hover:text-accent">{expanded ? '收起' : `展开全部 ${pending.length} 项`}</button>
          )}
        </div>
      )}
    </section>
  )
}
