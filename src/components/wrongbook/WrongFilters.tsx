import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import clsx from 'clsx'
import type { WrongFacets, WrongFilter, WrongStats } from '@/core/wrongbook'
import { MASTERY_LABELS } from '@/core/wrongbook'

export interface WrongFiltersProps {
  filter: WrongFilter
  stats: WrongStats
  facets: WrongFacets
  onChange: (patch: Partial<WrongFilter>) => void
  onReset: () => void
}

const TIME_OPTIONS: { value: 'today' | '7d' | '30d'; label: string }[] = [
  { value: 'today', label: '今天' },
  { value: '7d', label: '最近 7 天' },
  { value: '30d', label: '最近 30 天' },
]

const MASTERY_TONE: Record<0 | 1 | 2, string> = {
  0: 'bg-danger',
  1: 'bg-warning',
  2: 'bg-success',
}

function FilterRow(props: {
  label: string
  count?: number
  active?: boolean
  tone?: string
  dataGroup?: string
  dataValue?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={!!props.active}
      data-wrong-filter={props.dataGroup}
      data-wrong-filter-value={props.dataValue}
      title={props.label}
      className={clsx(
        'flex w-full items-center gap-2 rounded-ctrl px-2 py-1.5 text-left text-[13px] transition-colors focus-ring',
        props.active ? 'bg-accentsoft font-medium text-accent' : 'text-ink hover:bg-paper',
      )}
    >
      {props.tone && <span className={clsx('h-1.5 w-1.5 shrink-0 rounded-full', props.tone)} aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {typeof props.count === 'number' && (
        <span
          className={clsx(
            'shrink-0 text-[11px] tabular-nums',
            props.active ? 'text-accent/80' : 'text-muted/70',
          )}
        >
          {props.count}
        </span>
      )}
    </button>
  )
}

function FilterSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-1 px-2 text-[11px] font-medium text-muted/80">{title}</h3>
      <div className="space-y-0.5">{children}</div>
    </div>
  )
}

/** 左侧分类树：全部 / 今日待复习 / 学科 / 掌握度 / 标签 / 错误原因 / 时间 */
export function WrongFilters({ filter, stats, facets, onChange, onReset }: WrongFiltersProps) {
  const hasFilter =
    !!filter.subject ||
    (filter.mastery !== undefined && filter.mastery !== null) ||
    !!filter.tag ||
    !!filter.reason ||
    !!filter.dueOnly ||
    (!!filter.timeRange && filter.timeRange !== 'all') ||
    !!filter.keyword

  function toggleMastery(value: 0 | 1 | 2) {
    onChange({ mastery: filter.mastery === value ? null : value })
  }

  function toggleTime(value: 'today' | '7d' | '30d') {
    onChange({ timeRange: filter.timeRange === value ? 'all' : value })
  }

  return (
    <div data-wrong-filters className="flex flex-col gap-4 p-3">
      <div className="space-y-0.5">
        <FilterRow
          label="全部错题"
          count={stats.total}
          active={!hasFilter}
          dataGroup="all"
          onClick={onReset}
        />
        <FilterRow
          label="今日待复习"
          count={stats.dueToday}
          active={!!filter.dueOnly}
          tone="bg-warning"
          dataGroup="due"
          onClick={() => onChange({ dueOnly: filter.dueOnly ? undefined : true })}
        />
      </div>

      {facets.subjects.length > 0 && (
        <FilterSection title="学科">
          {facets.subjects.map((item) => (
            <FilterRow
              key={item.value}
              label={item.value}
              count={item.count}
              active={filter.subject === item.value}
              dataGroup="subject"
              dataValue={item.value}
              onClick={() => onChange({ subject: filter.subject === item.value ? null : item.value })}
            />
          ))}
        </FilterSection>
      )}

      <FilterSection title="掌握度">
        {([0, 1, 2] as const).map((value) => (
          <FilterRow
            key={value}
            label={MASTERY_LABELS[value]}
            count={value === 0 ? stats.unmastered : value === 1 ? stats.reviewing : stats.mastered}
            active={filter.mastery === value}
            tone={MASTERY_TONE[value]}
            dataGroup="mastery"
            dataValue={String(value)}
            onClick={() => toggleMastery(value)}
          />
        ))}
      </FilterSection>

      {facets.tags.length > 0 && (
        <FilterSection title="知识点标签">
          {facets.tags.map((item) => (
            <FilterRow
              key={item.value}
              label={item.value}
              count={item.count}
              active={filter.tag === item.value}
              dataGroup="tag"
              dataValue={item.value}
              onClick={() => onChange({ tag: filter.tag === item.value ? null : item.value })}
            />
          ))}
        </FilterSection>
      )}

      <FilterSection title="错误原因">
        {facets.reasons.map((item) => (
          <FilterRow
            key={item.value}
            label={item.label}
            count={item.count}
            active={filter.reason === item.value}
            dataGroup="reason"
            dataValue={item.value}
            onClick={() => onChange({ reason: filter.reason === item.value ? null : item.value })}
          />
        ))}
      </FilterSection>

      <FilterSection title="时间">
        {TIME_OPTIONS.map((item) => (
          <FilterRow
            key={item.value}
            label={item.label}
            active={filter.timeRange === item.value}
            dataGroup="time"
            dataValue={item.value}
            onClick={() => toggleTime(item.value)}
          />
        ))}
      </FilterSection>

      {hasFilter && (
        <button
          type="button"
          onClick={onReset}
          aria-label="清除筛选"
          className="flex items-center justify-center gap-1 rounded-ctrl border border-line bg-surface px-2 py-1.5 text-[12px] text-muted transition-colors hover:border-accent hover:text-accent focus-ring"
        >
          <X size={12} />
          清除筛选
        </button>
      )}
    </div>
  )
}
