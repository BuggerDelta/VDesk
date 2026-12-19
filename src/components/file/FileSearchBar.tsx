// 资料夹搜索栏：关键字 + 类型筛选 + 时间筛选（D3）
import type { RefObject } from 'react'
import {
  Clock, FileQuestion, FileText, FileType, Filter, Folder, Image as ImageIcon, Search, X, XCircle,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import clsx from 'clsx'
import type { FileFilter, FileTimeRange, FileTypeFilter } from '@/core/types'
import { DropdownMenu, type DropdownMenuItem } from '@/components/common/DropdownMenu'

interface TypeOption {
  value: FileTypeFilter
  label: string
  icon: LucideIcon
}

const TYPE_OPTIONS: TypeOption[] = [
  { value: 'image', label: '图片', icon: ImageIcon },
  { value: 'text', label: '文本', icon: FileText },
  { value: 'pdf', label: 'PDF', icon: FileType },
  { value: 'folder', label: '文件夹', icon: Folder },
  { value: 'other', label: '其它', icon: FileQuestion },
]

const TIME_OPTIONS: { value: FileTimeRange; label: string }[] = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
]

const EMPTY_FILTER: FileFilter = { query: '', types: [], timeRange: 'all' }

export interface FileSearchBarProps {
  value: FileFilter
  onChange: (next: FileFilter) => void
  inputRef?: RefObject<HTMLInputElement>
  className?: string
  resultCount?: number
}

/** 搜索栏：输入即筛选，Esc 清空；类型多选、时间单选；所有变更都回传新对象 */
export function FileSearchBar({ value, onChange, inputRef, className, resultCount }: FileSearchBarProps) {
  const hasKeyword = value.query.trim().length > 0
  const typeActive = value.types.length > 0
  const timeActive = value.timeRange !== 'all'
  const active = hasKeyword || typeActive || timeActive

  const update = (patch: Partial<FileFilter>) => onChange({ ...value, ...patch })

  const toggleType = (type: FileTypeFilter) => {
    const types = value.types.includes(type)
      ? value.types.filter((item) => item !== type)
      : [...value.types, type]
    update({ types })
  }

  const clearAll = () => onChange({ ...EMPTY_FILTER, types: [] })

  const typeItems: DropdownMenuItem[] = [
    {
      key: 'all-types',
      label: '全部类型',
      checked: value.types.length === 0,
      onSelect: () => update({ types: [] }),
    },
    ...TYPE_OPTIONS.map<DropdownMenuItem>((option) => ({
      key: option.value,
      label: option.label,
      icon: option.icon,
      checked: value.types.includes(option.value),
      separatorBefore: option.value === TYPE_OPTIONS[0].value,
      onSelect: () => toggleType(option.value),
    })),
  ]

  const timeItems: DropdownMenuItem[] = TIME_OPTIONS.map<DropdownMenuItem>((option) => ({
    key: option.value,
    label: option.label,
    checked: value.timeRange === option.value,
    onSelect: () => update({ timeRange: option.value }),
  }))

  return (
    <div className={clsx('flex flex-wrap items-center gap-1.5', className)} data-file-search-bar="">
      <div className="relative w-full sm:w-auto">
        <Search
          size={14}
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
        />
        <input
          ref={inputRef}
          type="search"
          value={value.query}
          onChange={(event) => update({ query: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !active) return
            event.preventDefault()
            event.stopPropagation()
            clearAll()
          }}
          placeholder="搜索资料夹…"
          aria-label="搜索资料夹"
          spellCheck={false}
          className={clsx(
            'h-8 w-full rounded-ctrl border bg-surface pl-8 pr-7 text-[13px] text-ink transition-colors placeholder:text-muted/70 focus:border-accent focus-ring sm:w-56',
            '[&::-webkit-search-cancel-button]:appearance-none',
            active ? 'border-accent/50' : 'border-line',
          )}
        />
        {hasKeyword && (
          <button
            type="button"
            aria-label="清空搜索"
            title="清空搜索"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => update({ query: '' })}
            className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-muted transition hover:bg-paper hover:text-ink focus-ring"
          >
            <X size={12} />
          </button>
        )}
      </div>

      <DropdownMenu
        label="类型筛选"
        icon={Filter}
        variant="button"
        buttonText={typeActive ? `类型 ${value.types.length}` : '类型'}
        active={typeActive}
        items={typeItems}
        width={200}
      />

      <DropdownMenu
        label="时间筛选"
        icon={Clock}
        variant="button"
        buttonText={timeActive ? TIME_OPTIONS.find((option) => option.value === value.timeRange)?.label ?? '时间' : '时间'}
        active={timeActive}
        items={timeItems}
        width={176}
      />

      {active && (
        <button
          type="button"
          aria-label="清除筛选"
          title="清除筛选"
          onClick={clearAll}
          className="flex h-8 shrink-0 items-center gap-1 rounded-ctrl px-2 text-[12px] text-muted transition-colors hover:bg-paper hover:text-danger focus-ring"
        >
          <XCircle size={14} aria-hidden="true" />
          <span className="hidden lg:inline">清除筛选</span>
        </button>
      )}

      {active && typeof resultCount === 'number' && (
        <span className="hidden shrink-0 text-[11px] tabular-nums text-muted xl:inline" aria-live="polite">
          找到 {resultCount} 项
        </span>
      )}
    </div>
  )
}
