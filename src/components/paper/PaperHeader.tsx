import { useRef, useState } from 'react'
import { ArrowLeft, Download, FileJson, FileText, Pencil, Play, Printer, Settings2, Trash2 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import clsx from 'clsx'
import type { Paper } from '@/core/types'
import type { PaperStats } from '@/core/papers'
import { DropdownMenu, type DropdownMenuItem } from '@/components/common/DropdownMenu'
import { AddToPlanButton } from '@/modules/vdesk/study/AddToPlanButton'

export interface PaperHeaderProps {
  paper: Paper
  stats: PaperStats
  /** 保存标题（Enter 提交 / Esc 取消 / 失焦提交） */
  onSaveTitle: (title: string) => Promise<void> | void
  onBack: () => void
  onEditMeta: () => void
  onDeletePaper: () => void
  /** 开始 / 继续作答 */
  onStartAnswer: () => void
  /** 导出 JSON */
  onExportJson: () => void
  /** 打印试卷 */
  onPrintPaper: () => void
  /** 是否存在未交卷的作答（按钮文案变「继续作答」） */
  hasInProgress?: boolean
}

function formatScore(score: number): string {
  return Number.isInteger(score) ? String(score) : score.toFixed(1)
}

/** 试卷编辑页头部：返回、可编辑标题、学科/类型/统计、属性与操作 */
export function PaperHeader({
  paper,
  stats,
  onSaveTitle,
  onBack,
  onEditMeta,
  onDeletePaper,
  onStartAnswer,
  onExportJson,
  onPrintPaper,
  hasInProgress = false,
}: PaperHeaderProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(paper.title)
  const [saving, setSaving] = useState(false)
  const settledRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  function startEdit() {
    settledRef.current = false
    setDraft(paper.title)
    setEditing(true)
    window.setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 0)
  }

  async function commit() {
    if (settledRef.current) return
    settledRef.current = true
    setEditing(false)
    const next = draft.trim()
    if (!next || next === paper.title) return
    setSaving(true)
    try {
      await onSaveTitle(next)
    } catch {
      /* 错误提示由父级 toast 负责，这里只需收起编辑态 */
    } finally {
      setSaving(false)
    }
  }

  function cancel() {
    if (settledRef.current) return
    settledRef.current = true
    setEditing(false)
  }

  const durationText = paper.durationMin ? `建议 ${paper.durationMin} 分钟` : '未设置时长'

  return (
    <header
      data-paper-header
      className="flex min-h-[60px] shrink-0 flex-wrap items-center gap-3 border-b border-line bg-paper px-6 py-2.5"
    >
      <button
        type="button"
        onClick={onBack}
        aria-label="返回试卷袋"
        title="返回试卷袋"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-ctrl border border-line bg-surface text-muted transition-colors hover:border-accent hover:text-accent focus-ring"
      >
        <ArrowLeft size={16} />
      </button>

      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-ctrl bg-accentsoft text-accent">
        <FileText size={17} strokeWidth={1.8} />
      </div>

      <div className="min-w-0 basis-full flex-1 md:basis-auto">
        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void commit()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                cancel()
              }
            }}
            onBlur={() => void commit()}
            aria-label="试卷标题"
            maxLength={80}
            disabled={saving}
            className="w-full max-w-[420px] rounded-[7px] border border-accent bg-surface px-2 py-1 text-[15px] font-semibold text-ink shadow-sm outline-none focus-ring"
          />
        ) : (
          <div className="flex min-w-0 items-center gap-1.5">
            <h1
              data-paper-title
              title={`${paper.title}（点击编辑标题）`}
              onClick={startEdit}
              className="cursor-text truncate text-[15px] font-semibold leading-6 text-ink serif"
            >
              {paper.title}
            </h1>
            <button
              type="button"
              onClick={startEdit}
              aria-label="编辑标题"
              title="编辑标题"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-paper hover:text-accent focus-ring"
            >
              <Pencil size={13} />
            </button>
          </div>
        )}

        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
          <span className="rounded bg-accentsoft px-1.5 py-0.5 font-medium text-accent">{paper.subject}</span>
          <span className="rounded bg-paper px-1.5 py-0.5 font-medium text-muted ring-1 ring-inset ring-line">
            {paper.kind === 'exam' ? '试卷' : '作业'}
          </span>
          <span data-paper-stats className="tabular-nums">
            共 {stats.questionCount} 题 · 总分 {formatScore(stats.totalScore)}
          </span>
          <span className="tabular-nums text-muted/80">· {durationText}</span>
          {stats.materialCount > 0 && (
            <span data-material-count className="tabular-nums text-muted/80">
              · 含 {stats.materialCount} 段材料
            </span>
          )}
          <span className="hidden text-muted/70 sm:inline">
            客观题 {stats.objectiveCount} · 主观题 {stats.subjectiveCount}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <AddToPlanButton kind="paper" sourceId={paper.id} title={paper.title} />
        <HeaderButton icon={Settings2} label="编辑属性" onClick={onEditMeta} />
        <HeaderButton
          icon={Play}
          label={hasInProgress ? '继续作答' : '开始作答'}
          onClick={onStartAnswer}
          disabled={stats.questionCount === 0}
          title={
            stats.questionCount === 0 ? '试卷还没有题目' : hasInProgress ? '继续上次作答' : '开始作答'
          }
        />
        {stats.questionCount > 0 ? (
          <div data-export-menu className="shrink-0">
            <DropdownMenu
              label="导出"
              icon={Download}
              variant="button"
              buttonText="导出"
              align="right"
              width={190}
              items={buildExportItems(onExportJson, onPrintPaper)}
            />
          </div>
        ) : (
          <HeaderButton icon={Download} label="导出" disabled title="试卷还没有题目" />
        )}
        <button
          type="button"
          onClick={onDeletePaper}
          aria-label="删除试卷"
          title="删除试卷"
          className="flex h-8 items-center gap-1.5 rounded-ctrl border border-danger/40 bg-surface px-2.5 text-[13px] text-danger transition-colors hover:bg-danger/10 focus-ring"
        >
          <Trash2 size={14} />
          <span className="hidden lg:inline">删除试卷</span>
        </button>
      </div>
    </header>
  )
}

function buildExportItems(onExportJson: () => void, onPrintPaper: () => void): DropdownMenuItem[] {
  return [
    { key: 'json', label: '导出 JSON', icon: FileJson, onSelect: onExportJson },
    { key: 'print', label: '打印试卷', icon: Printer, onSelect: onPrintPaper },
  ]
}

function HeaderButton(props: {
  icon: LucideIcon
  label: string
  onClick?: () => void
  disabled?: boolean
  title?: string
}) {
  const Icon = props.icon
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      aria-label={props.label}
      title={props.title ?? props.label}
      className={clsx(
        'flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors focus-ring',
        props.disabled
          ? 'cursor-not-allowed text-muted/40 hover:border-line'
          : 'hover:border-accent hover:text-accent',
      )}
    >
      <Icon size={14} />
      <span className="hidden md:inline">{props.label}</span>
    </button>
  )
}
