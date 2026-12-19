import type { CSSProperties } from 'react'
import { Fragment } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, GripVertical, Pencil, Plus, Trash2 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import clsx from 'clsx'
import type { PaperItem } from '@/core/papers'
import {
  difficultyLabel,
  isChoiceType,
  isGroupType,
  isMaterialType,
  isSubjectiveType,
  questionTypeLabel,
  stemPreview,
  typeBadgeClass,
} from '@/core/utils/questions'
import { AddToBankButton } from '@/components/bank/AddToBankButton'
import { StemImageList } from './StemImages'
import { BlankLine, hasInlineBlanks, splitBlankMarkerText } from './examBlanks'

export interface QuestionCardProps {
  item: PaperItem
  /** 在列表中的位置（0-based，用于上移/下移禁用） */
  position: number
  total: number
  /** material 的序号（1 起）；非 material 传 0 */
  materialNumber: number
  onEdit: (item: PaperItem) => void
  onDelete: (item: PaperItem) => void
  onMove: (item: PaperItem, direction: -1 | 1) => void
}

export interface GroupCardProps {
  /** 大题题干项（groupStart） */
  item: PaperItem
  /** 大题内的小题 / 非题目内容（有序） */
  children: PaperItem[]
  /** 大题在顶层列表中的位置 */
  position: number
  total: number
  onEdit: (item: PaperItem) => void
  onDelete: (item: PaperItem) => void
  /** 整组上移 / 下移（顶层 moveQuestion） */
  onMove: (item: PaperItem, direction: -1 | 1) => void
  /** 打开题目编辑器新增小题（归入该大题） */
  onAddChild: (item: PaperItem) => void
  /** 小题在组内上移 / 下移（moveGroupChild） */
  onMoveChild: (item: PaperItem, direction: -1 | 1) => void
}

function formatScore(score: number): string {
  return Number.isInteger(score) ? String(score) : score.toFixed(1)
}

/** 列表项可读标识 */
function itemLabel(item: PaperItem, materialNumber: number, position: number): string {
  if (isGroupType(item.question.type)) return `第 ${item.groupNumber ?? position + 1} 大题`
  if (isMaterialType(item.question.type)) return `第 ${materialNumber} 段材料`
  return `第 ${item.index ?? position + 1} 题`
}

/** 题干摘要：列表卡片保留纯文本，避免逐卡解析 BBCode / KaTeX */
function previewOf(item: PaperItem): string {
  const material = isMaterialType(item.question.type)
  return stemPreview(item.question.stem, material ? 220 : 140)
}

/** 头部元信息：题号 / 类型 / 分值 / 难度 / AI 判题 / 出处 */
function CardMeta({ item, label, labelData }: { item: PaperItem; label: string; labelData?: Record<string, string> }) {
  const { question, score, partialScore } = item
  const material = isMaterialType(question.type)
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-[13px] font-medium tabular-nums text-ink" {...labelData}>
        {label}
      </span>
      <span className={clsx('rounded px-1.5 py-0.5 text-[11px] font-medium', typeBadgeClass(question.type))}>
        {questionTypeLabel(question.type)}
      </span>
      {!material && (
        <>
          <span className="text-[12px] font-medium tabular-nums text-accent">{formatScore(score)} 分</span>
          {isChoiceType(question.type) && partialScore !== undefined && (
            <span data-partial-score={String(partialScore)} className="text-[11px] text-warning">
              漏选 {formatScore(partialScore)} 分
            </span>
          )}
          <span
            className="flex items-center gap-0.5"
            title={`难度：${difficultyLabel(question.difficulty)}`}
            aria-label={`难度 ${question.difficulty}`}
          >
            {[1, 2, 3, 4, 5].map((level) => (
              <span
                key={level}
                aria-hidden="true"
                className={clsx('h-1.5 w-1.5 rounded-full', level <= question.difficulty ? 'bg-accent/80' : 'bg-line')}
              />
            ))}
          </span>
          {isSubjectiveType(question.type) && question.aiGrading && (
            <span
              data-ai-grading="true"
              title="AI 判题"
              className="rounded bg-violetsoft px-1.5 py-0.5 text-[11px] font-medium text-violet"
            >
              AI 判题
            </span>
          )}
        </>
      )}
      {question.source && (
        <span className="max-w-[220px] truncate text-[11px] text-muted/80" title={question.source}>
          出处：{question.source}
        </span>
      )}
    </div>
  )
}

/** 题干摘要 + 配图 + 标签（题目 / 材料 / 大题通用） */
function CardBody({ item }: { item: PaperItem }) {
  const { question } = item
  const material = isMaterialType(question.type)
  const preview = previewOf(item)
  const inlineBlanks = !material && question.type === 'fill' && hasInlineBlanks(preview)
  const tags = isGroupType(question.type) || material ? [] : (question.tags ?? []).slice(0, 6)
  return (
    <>
      <p
        className={clsx(
          'mt-1.5 line-clamp-2 text-[13px] leading-relaxed',
          material ? 'text-muted' : 'text-ink',
        )}
      >
        {preview ? (
          inlineBlanks ? (
            splitBlankMarkerText(preview).map((part, i) =>
              part.kind === 'blank' ? (
                <BlankLine key={`b${i}`} width={question.blankWidth} />
              ) : (
                <Fragment key={`t${i}`}>{part.value}</Fragment>
              ),
            )
          ) : (
            preview
          )
        ) : (
          <span className="text-muted/70">{material ? '（暂无内容）' : '（暂无题干）'}</span>
        )}
      </p>
      {question.stemImages && question.stemImages.length > 0 && (
        <div className="mt-1.5" data-card-stem-images>
          <StemImageList blobIds={question.stemImages} size="sm" />
        </div>
      )}
      {tags.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {tags.map((tag) => (
            <span key={tag} className="rounded bg-accentsoft/70 px-1.5 py-0.5 text-[11px] text-accent">
              {tag}
            </span>
          ))}
        </div>
      )}
    </>
  )
}

/** 题目 / 非题目内容卡片：顶层可拖拽排序 */
export function QuestionCard({ item, position, total, materialNumber, onEdit, onDelete, onMove }: QuestionCardProps) {
  const { question, index } = item
  const material = isMaterialType(question.type)
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: question.id })

  const label = itemLabel(item, materialNumber, position)
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  return (
    <article
      ref={setNodeRef}
      style={style}
      data-question-card
      data-question-id={question.id}
      data-question-index={material ? undefined : (index ?? undefined)}
      data-question-type={question.type}
      data-material={material ? 'true' : undefined}
      data-partial-score={item.partialScore !== undefined ? String(item.partialScore) : undefined}
      data-ai-grading={question.aiGrading ? 'true' : undefined}
      className={clsx(
        'group relative rounded-card border p-3 shadow-sm transition-[box-shadow,opacity]',
        material ? 'border-line bg-warning/5' : 'border-line bg-surface',
        isDragging ? 'opacity-40 shadow-lg' : 'hover:shadow',
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          type="button"
          aria-label={`拖动${label}`}
          title="拖拽排序"
          className="mt-0.5 flex h-7 w-6 shrink-0 cursor-grab items-center justify-center rounded text-muted/60 transition-colors hover:bg-paper hover:text-ink focus-ring active:cursor-grabbing"
        >
          <GripVertical size={15} />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <CardMeta item={item} label={label} />
            {!material && (
              <AddToBankButton question={question} size="sm" source="试卷编辑入库" className="ml-auto" />
            )}
          </div>
          <CardBody item={item} />
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            icon={ArrowUp}
            label={`上移${label}`}
            dataAttr={{ 'data-question-move': '-1' }}
            disabled={position === 0}
            onClick={() => onMove(item, -1)}
          />
          <IconButton
            icon={ArrowDown}
            label={`下移${label}`}
            dataAttr={{ 'data-question-move': '1' }}
            disabled={position === total - 1}
            onClick={() => onMove(item, 1)}
          />
          <IconButton icon={Pencil} label={`编辑${label}`} dataAttr={{ 'data-question-edit': 'true' }} onClick={() => onEdit(item)} />
          <IconButton icon={Trash2} label={`删除${label}`} dataAttr={{ 'data-question-delete': 'true' }} danger onClick={() => onDelete(item)} />
        </div>
      </div>
    </article>
  )
}

/** 大题卡片：标题 + 题干 / 配图 + 小题列表 + 整组操作 */
export function GroupCard({
  item,
  children,
  position,
  total,
  onEdit,
  onDelete,
  onMove,
  onAddChild,
  onMoveChild,
}: GroupCardProps) {
  const { question } = item
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: question.id })
  const groupNumber = item.groupNumber ?? position + 1
  const label = `第 ${groupNumber} 大题`
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  let materials = 0

  return (
    <article
      ref={setNodeRef}
      style={style}
      data-question-group
      data-group-id={question.id}
      data-group-number={groupNumber}
      data-group-child-count={children.length}
      data-question-id={question.id}
      className={clsx(
        'relative rounded-card border border-accent/35 bg-surface shadow-sm transition-[box-shadow,opacity]',
        isDragging ? 'opacity-40 shadow-lg' : 'hover:shadow',
      )}
    >
      <div className="flex items-start gap-2.5 p-3">
        <button
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          type="button"
          aria-label={`拖动${label}`}
          title="拖拽排序"
          className="mt-0.5 flex h-7 w-6 shrink-0 cursor-grab items-center justify-center rounded text-muted/60 transition-colors hover:bg-paper hover:text-ink focus-ring active:cursor-grabbing"
        >
          <GripVertical size={15} />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span
              data-group-title
              className="rounded bg-accentsoft px-1.5 py-0.5 text-[12px] font-medium text-accent"
            >
              {label}
            </span>
            <span data-group-child-count className="text-[11px] text-muted">
              共 {children.length} 小题
            </span>
            {question.source && (
              <span className="max-w-[220px] truncate text-[11px] text-muted/80" title={question.source}>
                出处：{question.source}
              </span>
            )}
            <AddToBankButton
              question={question}
              size="sm"
              source="试卷编辑入库"
              className="ml-auto"
            />
          </div>
          <CardBody item={item} />
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => onAddChild(item)}
            aria-label={`向${label}添加小题`}
            title="添加小题"
            data-add-group-child
            className="mr-0.5 flex h-7 items-center gap-1 rounded-ctrl border border-accent/40 bg-accentsoft px-2 text-[12px] text-accent transition-colors hover:border-accent focus-ring"
          >
            <Plus size={13} />
            <span>小题</span>
          </button>
          <IconButton
            icon={ArrowUp}
            label={`上移${label}`}
            dataAttr={{ 'data-group-move': '-1' }}
            disabled={position === 0}
            onClick={() => onMove(item, -1)}
          />
          <IconButton
            icon={ArrowDown}
            label={`下移${label}`}
            dataAttr={{ 'data-group-move': '1' }}
            disabled={position === total - 1}
            onClick={() => onMove(item, 1)}
          />
          <IconButton icon={Pencil} label={`编辑${label}`} dataAttr={{ 'data-group-edit': 'true' }} onClick={() => onEdit(item)} />
          <IconButton icon={Trash2} label={`删除${label}`} dataAttr={{ 'data-group-delete': 'true' }} danger onClick={() => onDelete(item)} />
        </div>
      </div>

      {children.length === 0 ? (
        <p data-group-empty className="border-t border-line/70 px-3 py-2.5 text-[12px] text-muted">
          还没有小题，点击右上角「小题」开始添加。
        </p>
      ) : (
        <div data-group-children className="space-y-2 border-t border-line/70 px-2.5 pb-2.5 pt-2">
          {children.map((child, childIndex) => {
            const material = isMaterialType(child.question.type)
            if (material) materials += 1
            return (
              <ChildCard
                key={child.question.id}
                item={child}
                position={childIndex}
                total={children.length}
                materialNumber={material ? materials : 0}
                onEdit={onEdit}
                onDelete={onDelete}
                onMoveChild={onMoveChild}
              />
            )
          })}
        </div>
      )}
    </article>
  )
}

/** 大题内小题：缩进显示，用组内上移/下移维护顺序（不参与拖拽） */
function ChildCard({
  item,
  position,
  total,
  materialNumber,
  onEdit,
  onDelete,
  onMoveChild,
}: {
  item: PaperItem
  position: number
  total: number
  materialNumber: number
  onEdit: (item: PaperItem) => void
  onDelete: (item: PaperItem) => void
  onMoveChild: (item: PaperItem, direction: -1 | 1) => void
}) {
  const { question } = item
  const material = isMaterialType(question.type)
  const label = material ? `第 ${materialNumber} 段材料` : `第 ${item.index ?? position + 1} 题`

  return (
    <article
      data-question-card
      data-question-child="true"
      data-parent-group-id={item.parentGroupId}
      data-question-id={question.id}
      data-question-index={material ? undefined : (item.index ?? undefined)}
      data-question-type={question.type}
      data-material={material ? 'true' : undefined}
      data-partial-score={item.partialScore !== undefined ? String(item.partialScore) : undefined}
      data-ai-grading={question.aiGrading ? 'true' : undefined}
      className={clsx(
        'relative rounded-ctrl border p-2.5',
        material ? 'border-line bg-warning/5' : 'border-line bg-paper',
      )}
    >
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-0.5 h-7 w-6 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <CardMeta item={item} label={label} />
            {!material && (
              <AddToBankButton question={question} size="sm" source="试卷编辑入库" className="ml-auto" />
            )}
          </div>
          <CardBody item={item} />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            icon={ArrowUp}
            label={`上移${label}`}
            dataAttr={{ 'data-child-move': '-1' }}
            disabled={position === 0}
            onClick={() => onMoveChild(item, -1)}
          />
          <IconButton
            icon={ArrowDown}
            label={`下移${label}`}
            dataAttr={{ 'data-child-move': '1' }}
            disabled={position === total - 1}
            onClick={() => onMoveChild(item, 1)}
          />
          <IconButton icon={Pencil} label={`编辑${label}`} dataAttr={{ 'data-question-edit': 'true' }} onClick={() => onEdit(item)} />
          <IconButton icon={Trash2} label={`删除${label}`} dataAttr={{ 'data-question-delete': 'true' }} danger onClick={() => onDelete(item)} />
        </div>
      </div>
    </article>
  )
}

function IconButton(props: {
  icon: LucideIcon
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
  dataAttr?: Record<string, string>
}) {
  const Icon = props.icon
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      aria-label={props.label}
      title={props.label}
      {...props.dataAttr}
      className={clsx(
        'flex h-7 w-7 items-center justify-center rounded transition-colors focus-ring',
        props.disabled
          ? 'cursor-not-allowed text-muted/25'
          : props.danger
            ? 'text-muted/70 hover:bg-danger/10 hover:text-danger'
            : 'text-muted/70 hover:bg-paper hover:text-ink',
      )}
    >
      <Icon size={14} />
    </button>
  )
}
