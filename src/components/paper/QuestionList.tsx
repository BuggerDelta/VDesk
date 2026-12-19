import { useMemo, useState } from 'react'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { GripVertical } from 'lucide-react'
import type { PaperItem } from '@/core/papers'
import { isGroupType, isMaterialType, questionTypeLabel, stemPreview } from '@/core/utils/questions'
import { GroupCard, QuestionCard } from './QuestionCard'

export interface QuestionListProps {
  items: PaperItem[]
  onEdit: (item: PaperItem) => void
  onDelete: (item: PaperItem) => void
  /** 顶层项上移 / 下移（大题按整组移动） */
  onMove: (item: PaperItem, direction: -1 | 1) => void
  /** 拖拽结束后的新顺序（顶层 id 数组；大题子项不参与拖拽） */
  onReorder: (orderedIds: string[]) => void | Promise<void>
  /** 在大题内添加小题 */
  onAddChild: (item: PaperItem) => void
  /** 大题内小题上移 / 下移 */
  onMoveChild: (item: PaperItem, direction: -1 | 1) => void
}

/** 列表渲染项：大题题干项携带其有序小题；其余为独立题目 / 非题目内容 */
interface ListEntry {
  kind: 'group' | 'question' | 'material'
  item: PaperItem
  children: PaperItem[]
}

function buildEntries(items: PaperItem[]): ListEntry[] {
  const entries: ListEntry[] = []
  let group: ListEntry | null = null
  for (const item of items) {
    if (item.groupStart) {
      group = { kind: 'group', item, children: [] }
      entries.push(group)
      continue
    }
    if (item.parentGroupId) {
      // getPaperItems 保证大题子项紧跟大题题干项；异常时降级为独立项
      if (group && group.item.question.id === item.parentGroupId) {
        group.children.push(item)
        continue
      }
      group = null
      entries.push({
        kind: isMaterialType(item.question.type) ? 'material' : 'question',
        item,
        children: [],
      })
      continue
    }
    group = null
    entries.push({
      kind: isMaterialType(item.question.type) ? 'material' : 'question',
      item,
      children: [],
    })
  }
  return entries
}

/** 题目列表：顶层 @dnd-kit 拖拽排序 + 上移/下移；大题子项在组内用上移/下移维护 */
export function QuestionList({
  items,
  onEdit,
  onDelete,
  onMove,
  onReorder,
  onAddChild,
  onMoveChild,
}: QuestionListProps) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const [activeId, setActiveId] = useState<string | null>(null)

  const entries = useMemo(() => buildEntries(items), [items])
  const ids = useMemo(() => entries.map((entry) => entry.item.question.id), [entries])
  const materialNumbers = useMemo(() => {
    let count = 0
    return entries.map((entry) => (entry.kind === 'material' ? ++count : 0))
  }, [entries])

  const activeEntry = activeId ? entries.find((entry) => entry.item.question.id === activeId) ?? null : null

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id))
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null)
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = ids.indexOf(String(active.id))
    const newIndex = ids.indexOf(String(over.id))
    if (oldIndex < 0 || newIndex < 0) return
    void onReorder(arrayMove(ids, oldIndex, newIndex))
  }

  function handleDragCancel() {
    setActiveId(null)
  }

  function overlayLabel(entry: ListEntry): string {
    if (entry.kind === 'group') return `第 ${entry.item.groupNumber ?? ''} 大题`.replace(' 大题', ' 大题')
    if (entry.kind === 'material') return '非题目内容'
    return `第 ${entry.item.index} 题`
  }

  return (
    <div data-question-list className="space-y-2.5">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          {entries.map((entry, index) =>
            entry.kind === 'group' ? (
              <GroupCard
                key={entry.item.question.id}
                item={entry.item}
                children={entry.children}
                position={index}
                total={entries.length}
                onEdit={onEdit}
                onDelete={onDelete}
                onMove={onMove}
                onAddChild={onAddChild}
                onMoveChild={onMoveChild}
              />
            ) : (
              <QuestionCard
                key={entry.item.question.id}
                item={entry.item}
                position={index}
                total={entries.length}
                materialNumber={materialNumbers[index] ?? 0}
                onEdit={onEdit}
                onDelete={onDelete}
                onMove={onMove}
              />
            ),
          )}
        </SortableContext>

        <DragOverlay dropAnimation={null}>
          {activeEntry ? (
            <div className="flex max-w-[560px] items-center gap-2 rounded-card border border-accent bg-surface px-3 py-2 shadow-xl">
              <GripVertical size={15} className="shrink-0 text-muted" aria-hidden="true" />
              <span className="shrink-0 text-[13px] font-medium text-ink">{overlayLabel(activeEntry)}</span>
              <span className="shrink-0 rounded bg-accentsoft px-1.5 py-0.5 text-[11px] text-accent">
                {questionTypeLabel(activeEntry.item.question.type)}
              </span>
              <span className="truncate text-[12px] text-muted">
                {stemPreview(activeEntry.item.question.stem, 50) || '（暂无内容）'}
              </span>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  )
}
