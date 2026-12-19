import { BookX, FilterX, Pin, Plus, Search, X } from 'lucide-react'
import clsx from 'clsx'
import type { Note } from '@/core/types'
import type { NoteFacets } from '@/core/notes'
import { EmptyState } from '@/components/common/EmptyState'
import { stripBBCode } from '@/core/utils/questions'
import { fmtTimeShort } from '@/core/utils/files'

export interface NoteListFilter {
  tag: string | null
  pinnedOnly: boolean
}

export interface NoteListProps {
  notes: Note[]
  facets: NoteFacets
  selectedId: string | null
  keywordInput: string
  filter: NoteListFilter
  onKeywordChange: (value: string) => void
  onFilterChange: (filter: NoteListFilter) => void
  onSelect: (id: string) => void
  onCreate: () => void
  onClearFilters: () => void
  /** 覆盖根节点宽度类名（默认 w-[260px]；手机抽屉里传 h-full w-full） */
  className?: string
}

function displayTitle(note: Note): string {
  const title = note.title?.trim()
  return !title || title === '无标题笔记' ? '无标题笔记' : title
}

function contentPreview(content: string): string {
  const text = stripBBCode(content || '')
  return text.length > 60 ? text.slice(0, 60) + '…' : text
}

/** 笔记左栏：搜索 + 全部/置顶/标签筛选 + 列表 + 空态 */
export function NoteList(props: NoteListProps) {
  const { notes, facets, selectedId, keywordInput, filter } = props
  const hasFilter = !!keywordInput.trim() || !!filter.tag || filter.pinnedOnly
  const allActive = !filter.tag && !filter.pinnedOnly

  return (
    <aside
      data-note-list
      className={clsx('flex shrink-0 flex-col border-r border-line bg-paper', props.className ?? 'w-[260px]')}
    >
      {/* 搜索 */}
      <div className="shrink-0 border-b border-line px-3 py-2">
        <div className="relative">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            value={keywordInput}
            onChange={(event) => props.onKeywordChange(event.target.value)}
            aria-label="搜索笔记"
            placeholder="搜索标题 / 正文 / 标签"
            spellCheck={false}
            className="h-8 w-full rounded-ctrl border border-line bg-surface pl-8 pr-7 text-[13px] text-ink transition-colors placeholder:text-muted/70 focus:border-accent focus-ring"
          />
          {keywordInput && (
            <button
              type="button"
              onClick={() => props.onKeywordChange('')}
              aria-label="清空搜索"
              className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-muted transition-colors hover:bg-paper hover:text-ink focus-ring"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* 筛选 */}
      <div className="shrink-0 border-b border-line px-2 py-2">
        <div className="flex flex-wrap gap-1">
          <FilterButton
            label={`全部 ${facets.total}`}
            active={allActive}
            dataFilter="all"
            onClick={() => props.onFilterChange({ tag: null, pinnedOnly: false })}
          />
          <FilterButton
            label={`置顶 ${facets.pinned}`}
            active={filter.pinnedOnly}
            dataFilter="pinned"
            onClick={() => props.onFilterChange({ tag: null, pinnedOnly: !filter.pinnedOnly })}
          />
        </div>

        {facets.tags.length > 0 && (
          <div className="mt-2 max-h-[132px] space-y-0.5 overflow-auto pr-0.5">
            {facets.tags.map((item) => {
              const active = filter.tag === item.value
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() =>
                    props.onFilterChange({
                      pinnedOnly: false,
                      tag: active ? null : item.value,
                    })
                  }
                  aria-pressed={active}
                  data-note-filter="tag"
                  data-note-filter-value={item.value}
                  title={item.value}
                  className={clsx(
                    'flex w-full items-center gap-2 rounded-ctrl px-2 py-1 text-left text-[12px] transition-colors focus-ring',
                    active ? 'bg-accentsoft font-medium text-accent' : 'text-ink hover:bg-paper',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">#{item.value}</span>
                  <span
                    className={clsx(
                      'shrink-0 text-[10px] tabular-nums',
                      active ? 'text-accent/80' : 'text-muted/70',
                    )}
                  >
                    {item.count}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* 列表 */}
      {notes.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-4">
          {!hasFilter && facets.total === 0 ? (
            <EmptyState
              icon={BookX}
              title="还没有笔记"
              description="随手记下灵感、错因与总结，支持 BBCode 图文混排。"
              action={{ label: '新建笔记', icon: Plus, primary: true, onClick: props.onCreate }}
            />
          ) : (
            <EmptyState
              icon={FilterX}
              title="没有符合条件的笔记"
              description="试试更换关键词或标签筛选。"
              action={{ label: '清除筛选', icon: FilterX, onClick: props.onClearFilters }}
            />
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-1 overflow-auto p-2">
          {notes.map((note) => {
            const selected = note.id === selectedId
            const preview = contentPreview(note.content)
            return (
              <button
                key={note.id}
                type="button"
                data-note-item
                data-note-id={note.id}
                aria-current={selected ? 'true' : undefined}
                onClick={() => props.onSelect(note.id)}
                className={clsx(
                  'block w-full rounded-card border px-2.5 py-2 text-left transition-colors focus-ring',
                  selected
                    ? 'border-accent bg-accentsoft/50 shadow-sm'
                    : 'border-transparent bg-transparent hover:border-line hover:bg-surface',
                )}
              >
                <div className="flex items-center gap-1.5">
                  {note.pinned && <Pin size={11} className="shrink-0 fill-accent text-accent" aria-label="已置顶" />}
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
                    {displayTitle(note)}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted/70">{fmtTimeShort(note.updatedAt)}</span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-muted">
                  {preview || '（空笔记）'}
                </p>
                {note.tags.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {note.tags.slice(0, 3).map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-accentsoft/70 px-1.5 py-0.5 text-[10px] text-accent"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </button>
            )
          })}
        </div>
      )}
    </aside>
  )
}

function FilterButton(props: {
  label: string
  active: boolean
  dataFilter: 'all' | 'pinned'
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={props.active}
      data-note-filter={props.dataFilter}
      className={clsx(
        'rounded-ctrl px-2 py-1 text-[12px] transition-colors focus-ring',
        props.active ? 'bg-accentsoft font-medium text-accent' : 'text-muted hover:bg-paper hover:text-ink',
      )}
    >
      {props.label}
    </button>
  )
}
