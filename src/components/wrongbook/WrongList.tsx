import { BookX, FilterX, Plus, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { WrongCard, WrongStats } from '@/core/wrongbook'
import { EmptyState } from '@/components/common/EmptyState'
import { WrongCardItem } from './WrongCardItem'

export interface WrongListProps {
  cards: WrongCard[]
  stats: WrongStats
  selectedId: string | null
  selectedIds: ReadonlySet<string>
  hasFilter: boolean
  busy?: boolean
  onSelect: (id: string) => void
  onToggleCheck: (id: string, checked: boolean) => void
  onClearSelection: () => void
  onBatchMastery: (mastery: 0 | 1 | 2) => void
  onBatchDelete: () => void
  onBatchGroup: () => void
  onClearFilters: () => void
  onGoPaper: () => void
  /** 空态：手动添加错题（与 header 入口一致） */
  onManualAdd: () => void
}

/** 中栏：错题列表 + 批量操作条 + 空态 */
export function WrongList(props: WrongListProps) {
  const { cards, stats, selectedId, selectedIds, hasFilter, busy } = props
  const checkedCount = selectedIds.size

  return (
    <div data-wrong-list className="flex min-h-0 flex-1 flex-col">
      {/* 列表头 */}
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="text-[12px] text-muted">
          共 <span data-wrong-list-count className="font-medium tabular-nums text-ink">{cards.length}</span> 道
        </span>
        {checkedCount > 0 && (
          <span className="rounded bg-accentsoft px-1.5 py-0.5 text-[11px] text-accent">已选 {checkedCount} 道</span>
        )}
        <div className="flex-1" />
        {checkedCount > 0 && (
          <button
            type="button"
            onClick={props.onClearSelection}
            aria-label="清空选择"
            className="rounded px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:bg-paper hover:text-ink focus-ring"
          >
            清空
          </button>
        )}
      </div>

      {/* 批量操作条 */}
      {checkedCount > 0 && (
        <div
          data-batch-bar
          className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-accentsoft/40 px-3 py-1.5"
        >
          <span className="text-[11px] text-accent">已选 {checkedCount} 道</span>
          <div className="flex flex-wrap items-center gap-1">
            <BatchButton label="批量设为未掌握" tone="danger" disabled={busy} onClick={() => props.onBatchMastery(0)}>
              未掌握
            </BatchButton>
            <BatchButton label="批量设为复习中" tone="warning" disabled={busy} onClick={() => props.onBatchMastery(1)}>
              复习中
            </BatchButton>
            <BatchButton label="批量设为已掌握" tone="success" disabled={busy} onClick={() => props.onBatchMastery(2)}>
              已掌握
            </BatchButton>
            <BatchButton label="把选中错题组卷" disabled={busy} onClick={props.onBatchGroup}>
              组卷复习
            </BatchButton>
            <button
              type="button"
              onClick={props.onBatchDelete}
              disabled={busy}
              aria-label="删除选中错题"
              title="删除选中错题"
              className="flex h-6 items-center gap-1 rounded-ctrl border border-danger/40 bg-surface px-2 text-[11px] text-danger transition-colors hover:bg-danger/10 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 size={12} />
              删除
            </button>
          </div>
        </div>
      )}

      {/* 列表 / 空态 */}
      {cards.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-4">
          {!hasFilter && stats.total === 0 ? (
            <EmptyState
              icon={BookX}
              title="还没有错题"
              description="做错的题会自动收录到这里；也可以手动录入一道错题。"
              action={{ label: '去试卷袋作答', icon: BookX, primary: true, onClick: props.onGoPaper }}
              secondaryAction={{ label: '手动添加错题', icon: Plus, onClick: props.onManualAdd }}
            />
          ) : (
            <EmptyState
              icon={FilterX}
              title="没有符合条件的错题"
              description="试试更换学科 / 掌握度 / 标签筛选，或清空搜索关键词。"
              action={{ label: '清除筛选', icon: FilterX, onClick: props.onClearFilters }}
            />
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2">
          {cards.map((card) => (
            <WrongCardItem
              key={card.item.id}
              card={card}
              selected={selectedId === card.item.id}
              checked={selectedIds.has(card.item.id)}
              onSelect={props.onSelect}
              onToggleCheck={props.onToggleCheck}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function BatchButton(props: {
  label: string
  tone?: 'danger' | 'warning' | 'success'
  disabled?: boolean
  onClick: () => void
  children: string
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      aria-label={props.label}
      title={props.label}
      className={clsx(
        'flex h-6 items-center rounded-ctrl border bg-surface px-2 text-[11px] transition-colors focus-ring disabled:cursor-not-allowed disabled:opacity-50',
        props.tone === 'danger'
          ? 'border-danger/30 text-danger hover:bg-danger/10'
          : props.tone === 'warning'
            ? 'border-warning/40 text-warning hover:bg-warning/10'
            : props.tone === 'success'
              ? 'border-success/40 text-success hover:bg-success/10'
              : 'border-line text-ink hover:border-accent hover:text-accent',
      )}
    >
      {props.children}
    </button>
  )
}
