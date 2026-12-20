import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import clsx from 'clsx'
import { CalendarDays, Check, Plus, X } from 'lucide-react'
import { db } from '@/core/db/schema'
import { readPrefsFromRow, saveStudyPrefs } from '@/core/study/repo'
import { DEFAULT_STUDY_PREFS } from '@/core/study/constants'
import type { StudyDayType, StudyPlanningMode } from '@/core/study/types'
import { toast } from '@/core/store/toast'

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]
const WEEKDAY_LABEL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const MODE_OPTIONS: { value: StudyPlanningMode; label: string; desc: string }[] = [
  { value: 'single', label: '专注单项', desc: '按重要程度逐项完成：一次只给你推荐一件事，做完再自动接下一样。' },
  { value: 'multi', label: '多项并进', desc: '按重要程度分配时间：把今天的可用时间按重要程度分给多项任务，同时推进。' },
]

export function StudySettingsSection({ embedded = false, className = '' }: { embedded?: boolean; className?: string }) {
  const row = useLiveQuery(() => db.kv.get('study.prefs'), [])
  const prefs = row === undefined ? undefined : readPrefsFromRow(row)
  const calendar = prefs?.calendar ?? DEFAULT_STUDY_PREFS.calendar
  const mode = prefs?.planningMode ?? DEFAULT_STUDY_PREFS.planningMode
  const [overrideDate, setOverrideDate] = useState('')
  const [overrideType, setOverrideType] = useState<StudyDayType>('holiday')
  const [busy, setBusy] = useState(false)

  async function persist(patch: Parameters<typeof saveStudyPrefs>[0], ok: string) {
    setBusy(true)
    try {
      await saveStudyPrefs(patch)
      toast.success(ok)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  function chooseMode(next: StudyPlanningMode) {
    if (next === mode || busy) return
    void persist({ planningMode: next }, next === 'single' ? '已切换为专注单项' : '已切换为多项并进')
  }

  function toggleWeekday(day: number) {
    const current = calendar.holidayWeekdays
    const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day].sort((a, b) => a - b)
    void persist({ calendar: { ...calendar, holidayWeekdays: next } }, '工作日 / 节假日已更新')
  }

  function toggleOverrideType(dayKey: string) {
    const nextType: StudyDayType = calendar.dayOverrides[dayKey] === 'holiday' ? 'workday' : 'holiday'
    void persist({ calendar: { ...calendar, dayOverrides: { ...calendar.dayOverrides, [dayKey]: nextType } } }, '已更新该日期的类型')
  }

  function addOverride() {
    if (!overrideDate) {
      toast.error('请先选择日期')
      return
    }
    void persist(
      { calendar: { ...calendar, dayOverrides: { ...calendar.dayOverrides, [overrideDate]: overrideType } } },
      `已把 ${overrideDate} 设为${overrideType === 'holiday' ? '节假日' : '工作日'}`,
    )
    setOverrideDate('')
  }

  function removeOverride(dayKey: string) {
    const next = { ...calendar.dayOverrides }
    delete next[dayKey]
    void persist({ calendar: { ...calendar, dayOverrides: next } }, '已移除自定义日期')
  }

  const overrideEntries = Object.entries(calendar.dayOverrides).sort(([a], [b]) => a.localeCompare(b))
  const allHoliday = calendar.holidayWeekdays.length >= 7

  return (
    <section data-study-settings-section className={clsx('card-surface px-5 py-4', embedded ? 'rounded-card' : 'mb-5 rounded-card', className)}>
      <div className="flex items-center gap-2">
        <CalendarDays size={16} className="text-accent" />
        <h2 className="text-sm font-medium">学习规划</h2>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        决定首页如何安排任务，以及每天可用的固定时间按「工作日」还是「节假日」计算。
      </p>

      <div className="mt-4">
        <h3 className="text-xs font-semibold text-ink">规划模式</h3>
        <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {MODE_OPTIONS.map((option) => {
            const active = option.value === mode
            return (
              <button
                key={option.value}
                type="button"
                data-study-mode-option={option.value}
                aria-pressed={active}
                disabled={busy}
                onClick={() => chooseMode(option.value)}
                className={clsx(
                  'rounded-card border p-3 text-left transition focus-ring disabled:opacity-70',
                  active ? 'border-accent bg-accentsoft/60' : 'border-line bg-surface hover:border-accent/50',
                )}
              >
                <span className="flex items-center justify-between">
                  <span className="text-sm font-medium text-ink">{option.label}</span>
                  {active && <Check size={15} className="text-accent" />}
                </span>
                <span className="mt-1 block text-[11px] leading-relaxed text-muted">{option.desc}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="mt-5">
        <h3 className="text-xs font-semibold text-ink">每周的工作日与节假日</h3>
        <p className="mt-0.5 text-[11px] text-muted">点亮的日子按「节假日」额度计算可用时间，其余按「工作日」计算。</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {WEEKDAY_ORDER.map((day) => {
            const isHoliday = calendar.holidayWeekdays.includes(day)
            return (
              <button
                key={day}
                type="button"
                data-study-weekday={day}
                data-study-weekday-type={isHoliday ? 'holiday' : 'workday'}
                aria-pressed={isHoliday}
                disabled={busy}
                onClick={() => toggleWeekday(day)}
                className={clsx(
                  'inline-flex items-center gap-1.5 rounded-ctrl border px-3 py-1.5 text-xs transition focus-ring disabled:opacity-60',
                  isHoliday
                    ? 'border-accent bg-accentsoft text-accent'
                    : 'border-line bg-surface text-muted hover:border-accent/50 hover:text-ink',
                )}
              >
                {isHoliday ? <Check size={13} /> : <span className="h-3 w-3 rounded-sm border border-line" />}
                {WEEKDAY_LABEL[day]}
                <span className="text-[10px] opacity-70">{isHoliday ? '节假日' : '工作日'}</span>
              </button>
            )
          })}
        </div>
        {allHoliday && (
          <p className="mt-2 text-[11px] text-warning">一周七天都设为节假日了，确认这是你想要的吗？</p>
        )}
      </div>

      <div className="mt-5">
        <h3 className="text-xs font-semibold text-ink">自定义日期</h3>
        <p className="mt-0.5 text-[11px] text-muted">临时调休、放假或某个周末要学习时，可以单独指定某一天的类型，优先级高于上面的每周设置。</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="date"
            data-study-override-date
            value={overrideDate}
            onChange={(e) => setOverrideDate(e.target.value)}
            className="rounded-ctrl border border-line bg-paper px-3 py-1.5 text-xs text-ink outline-none focus-ring"
          />
          <select
            data-study-override-type
            value={overrideType}
            onChange={(e) => setOverrideType(e.target.value as StudyDayType)}
            className="rounded-ctrl border border-line bg-paper px-3 py-1.5 text-xs text-ink outline-none focus-ring"
          >
            <option value="holiday">设为节假日</option>
            <option value="workday">设为工作日</option>
          </select>
          <button
            type="button"
            data-study-override-add
            disabled={busy}
            onClick={addOverride}
            className="inline-flex items-center gap-1 rounded-ctrl bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:brightness-105 disabled:opacity-50 focus-ring"
          >
            <Plus size={13} /> 添加
          </button>
        </div>
        {overrideEntries.length > 0 && (
          <ul className="mt-2.5 flex flex-col gap-1.5">
            {overrideEntries.map(([dayKey, type]) => (
              <li key={dayKey} data-study-override-item={dayKey} className="flex items-center gap-2 rounded-ctrl border border-line bg-paper/50 px-3 py-1.5 text-xs">
                <span className="font-medium text-ink">{dayKey}</span>
                <button
                  type="button"
                  onClick={() => toggleOverrideType(dayKey)}
                  title="点击切换类型"
                  className={clsx(
                    'rounded-full px-2 py-0.5 text-[11px] font-medium transition',
                    type === 'holiday' ? 'bg-accentsoft text-accent' : 'bg-surface text-muted hover:text-ink',
                  )}
                >
                  {type === 'holiday' ? '节假日' : '工作日'}
                </button>
                <button type="button" onClick={() => removeOverride(dayKey)} aria-label="移除自定义日期" className="ml-auto rounded p-1 text-muted transition hover:text-danger">
                  <X size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
