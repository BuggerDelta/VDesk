// 题库页面：列表 + 学科 / 类型 / 关键词筛选 + 多选删除 + 编辑标签 + 大题子项折叠预览 + 加入试卷
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { BookPlus, ChevronDown, ChevronRight, FilePlus2, Library, Loader2, Pencil, Search, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { BankItem, Question, QuestionType } from '@/core/types'
import { bankRepo, papersRepo, settingsRepo } from '@/core/db/repos'
import { importBankItemToPaper, removeBankItems, updateBankItem } from '@/core/bank'
import { paperService, type PaperItem } from '@/core/papers'
import { QUESTION_TYPES, isGroupType, questionTypeLabel, stemPreview, typeBadgeClass } from '@/core/utils/questions'
import { toast } from '@/core/store/toast'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { EmptyState } from '@/components/common/EmptyState'
import { Modal } from '@/components/common/Modal'
import { PageHeader } from '@/components/common/PageHeader'
import { TagInput } from '@/components/common/TagInput'

const CONTROL_CLASS =
  'h-8 rounded-ctrl border border-line bg-paper px-2 text-[12px] text-ink outline-none transition-colors focus:border-accent focus:bg-surface focus-ring'
const SECONDARY_BUTTON_CLASS =
  'inline-flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[12px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-50'
const PRIMARY_BUTTON_CLASS =
  'inline-flex h-8 items-center gap-1.5 rounded-ctrl bg-accent px-3 text-[12px] text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-50'
const ICON_BUTTON_CLASS =
  'flex h-7 w-7 items-center justify-center rounded-ctrl border border-line bg-surface text-muted transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-50'

/** 类型筛选：QUESTION_TYPES 不含「大题」，这里单独补上 */
const TYPE_FILTERS: Array<{ value: QuestionType | ''; label: string }> = [
  { value: '', label: '全部类型' },
  ...QUESTION_TYPES.map((meta) => ({ value: meta.value as QuestionType | '', label: meta.label })),
  { value: 'group', label: '大题' },
]

function formatTime(ts: number): string {
  if (!ts) return '—'
  const date = new Date(ts)
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  )
}

function bankItemChildren(item: BankItem): Question[] {
  return item.questions.slice(1)
}

function summarizeQuestions(item: BankItem): string {
  const children = bankItemChildren(item)
  if (isGroupType(item.type)) return '大题 · ' + children.length + ' 道小题'
  return '单题'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function BankPage() {
  const [subject, setSubject] = useState('')
  const [typeFilter, setTypeFilter] = useState<QuestionType | ''>('')
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set<string>())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set<string>())
  const [editing, setEditing] = useState<BankItem | null>(null)
  const [addTarget, setAddTarget] = useState<BankItem | null>(null)
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null)
  const [deleting, setDeleting] = useState(false)

  const settings = useLiveQuery(() => settingsRepo.get(), [])
  const subjects = settings?.subjects ?? []

  const itemsQuery = useLiveQuery(
    () =>
      bankRepo.list({
        subject: subject || undefined,
        type: typeFilter || undefined,
        keyword: keyword.trim() || undefined,
      }),
    [subject, typeFilter, keyword],
  )
  const items = itemsQuery ?? []
  const loading = itemsQuery === undefined
  const filtering = Boolean(subject || typeFilter || keyword.trim())

  // 过滤条件变化后，已选集合中已不可见的条目自动清理
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const visible = new Set(items.map((item) => item.id))
      const next = new Set(Array.from(prev).filter((value) => visible.has(value)))
      return next.size === prev.size ? prev : next
    })
  }, [items])

  const tagSuggestions = useMemo(() => {
    const set = new Set<string>()
    for (const item of items) for (const tag of item.tags ?? []) set.add(tag)
    return Array.from(set).slice(0, 60)
  }, [items])

  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id))

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      if (items.length === 0) return prev
      if (items.every((item) => prev.has(item.id))) return new Set<string>()
      return new Set(items.map((item) => item.id))
    })
  }, [items])

  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const clearFilters = useCallback(() => {
    setSubject('')
    setTypeFilter('')
    setKeyword('')
  }, [])

  const confirmDelete = useCallback(async () => {
    if (!deleteIds || deleteIds.length === 0 || deleting) return
    setDeleting(true)
    try {
      await removeBankItems(deleteIds)
      toast.success(deleteIds.length > 1 ? '已删除 ' + deleteIds.length + ' 个题库条目' : '已删除题库条目')
      setSelected((prev) => {
        const next = new Set(prev)
        for (const id of deleteIds) next.delete(id)
        return next
      })
      setDeleteIds(null)
    } catch (error) {
      toast.error('删除失败：' + errorText(error))
    } finally {
      setDeleting(false)
    }
  }, [deleteIds, deleting])

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col" data-bank-page>
      <PageHeader
        icon={<Library size={16} strokeWidth={1.8} />}
        title="题库"
        subtitle="集中管理题目，可从任意题目一键入库。"
        actions={
          <>
          <span data-bank-count className="rounded-ctrl bg-paper px-2 py-1 text-[12px] tabular-nums text-muted">
            共 {items.length} 条
          </span>
          <button
            type="button"
            data-bank-select-all
            onClick={toggleSelectAll}
            disabled={items.length === 0}
            aria-label={allSelected ? '取消全选' : '全选当前列表'}
            className={SECONDARY_BUTTON_CLASS}
          >
            {allSelected ? '取消全选' : '全选'}
          </button>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-auto" data-bank-scroll>
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 md:p-6">

      {/* 筛选区 */}
      <div
        data-bank-toolbar
        className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface p-3 shadow-sm"
      >
        <div className="relative min-w-[180px] flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-2.5 text-muted" aria-hidden="true" />
          <input
            data-bank-filter-keyword
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            aria-label="搜索题库"
            placeholder="搜索题干 / 标签…"
            className={clsx(CONTROL_CLASS, 'w-full pl-8')}
          />
        </div>
        <select
          data-bank-filter-subject
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          aria-label="按学科筛选"
          className={CONTROL_CLASS}
        >
          <option value="">全部学科</option>
          {subjects.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <select
          data-bank-filter-type
          value={typeFilter}
          onChange={(event) => setTypeFilter(event.target.value as QuestionType | '')}
          aria-label="按题型筛选"
          className={CONTROL_CLASS}
        >
          {TYPE_FILTERS.map((option) => (
            <option key={option.value || 'all'} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {filtering && (
          <button type="button" data-bank-filter-clear onClick={clearFilters} className={SECONDARY_BUTTON_CLASS}>
            清空筛选
          </button>
        )}
      </div>

      {/* 多选操作条 */}
      {selected.size > 0 && (
        <div
          data-bank-bulk
          className="flex flex-wrap items-center gap-2 rounded-card border border-accent/40 bg-accentsoft px-3 py-2 text-[12px] text-accent"
        >
          <span data-bank-selected-count className="tabular-nums">
            已选 {selected.size} 项
          </span>
          <button
            type="button"
            data-bank-clear-selection
            onClick={() => setSelected(new Set<string>())}
            className="rounded px-1 text-[12px] underline-offset-2 hover:underline focus-ring"
          >
            清空选择
          </button>
          <div className="flex-1" />
          <button
            type="button"
            data-bank-bulk-delete
            onClick={() => setDeleteIds(Array.from(selected))}
            className="inline-flex h-7 items-center gap-1 rounded-ctrl border border-danger/40 bg-surface px-2 text-[12px] text-danger transition-colors hover:bg-danger/10 focus-ring"
          >
            <Trash2 size={12} aria-hidden="true" />
            批量删除
          </button>
        </div>
      )}

      {/* 列表 */}
      {loading ? (
        <div data-bank-loading className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          加载中…
        </div>
      ) : items.length === 0 ? (
        filtering ? (
          <EmptyState
            icon={Search}
            title="没有匹配的题目"
            description="试试更换学科 / 题型，或清空关键词后重新查找。"
            action={{ label: '清空筛选', onClick: clearFilters }}
          />
        ) : (
          <EmptyState
            icon={Library}
            title="题库还是空的"
            description="在题目卡片、题目编辑器或答题 / 结果页点击「加入题库」，即可把题目（大题连同小题）收藏到这里。"
          />
        )
      ) : (
        <div data-bank-list className="space-y-2.5">
          {items.map((item) => (
            <BankItemCard
              key={item.id}
              item={item}
              selected={selected.has(item.id)}
              expanded={expanded.has(item.id)}
              onToggleSelect={toggleSelect}
              onToggleExpand={toggleExpanded}
              onEdit={setEditing}
              onDelete={(target) => setDeleteIds([target.id])}
              onAddToPaper={setAddTarget}
            />
          ))}
        </div>
      )}

      {/* 编辑标签 */}
      {editing && (
        <EditBankDialog
          key={editing.id}
          item={editing}
          subjects={subjects}
          tagSuggestions={tagSuggestions}
          onClose={() => setEditing(null)}
        />
      )}

      {/* 加入试卷 */}
      {addTarget && <AddToPaperDialog key={addTarget.id} item={addTarget} onClose={() => setAddTarget(null)} />}

      {/* 删除确认（单条 / 批量共用） */}
      <ConfirmDialog
        open={deleteIds !== null}
        title={
          (deleteIds?.length ?? 0) > 1
            ? '删除 ' + (deleteIds?.length ?? 0) + ' 个题库条目？'
            : '删除这个题库条目？'
        }
        message="删除只影响题库收藏，不会影响已经加入试卷的题目。"
        confirmLabel="确认删除"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteIds(null)}
      />
      </div>
      </div>
    </div>
  )
}

interface BankItemCardProps {
  item: BankItem
  selected: boolean
  expanded: boolean
  onToggleSelect: (id: string) => void
  onToggleExpand: (id: string) => void
  onEdit: (item: BankItem) => void
  onDelete: (item: BankItem) => void
  onAddToPaper: (item: BankItem) => void
}

/** 题库条目卡片：题干摘要 + 标签 + 大题子项折叠预览 + 操作按钮 */
function BankItemCard({
  item,
  selected,
  expanded,
  onToggleSelect,
  onToggleExpand,
  onEdit,
  onDelete,
  onAddToPaper,
}: BankItemCardProps) {
  const group = isGroupType(item.type)
  const children = bankItemChildren(item)
  const selectLabel = '选择题库条目：' + (item.stemPreview || item.id)
  const expandLabel = expanded ? '收起小题' : '展开 ' + children.length + ' 道小题'

  return (
    <article
      data-bank-item
      data-bank-item-id={item.id}
      data-bank-item-type={item.type}
      data-bank-item-selected={selected ? 'true' : undefined}
      className={clsx(
        'rounded-card border bg-surface p-3 shadow-sm transition-colors',
        selected ? 'border-accent/50 bg-accentsoft/40' : 'border-line',
      )}
    >
      <div className="flex items-start gap-2.5">
        <input
          type="checkbox"
          data-bank-select
          data-bank-select-id={item.id}
          checked={selected}
          onChange={() => onToggleSelect(item.id)}
          aria-label={selectLabel}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-accent"
        />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={clsx('rounded px-1.5 py-0.5 text-[11px] font-medium', typeBadgeClass(item.type))}>
              {questionTypeLabel(item.type)}
            </span>
            <span data-bank-item-subject className="rounded bg-paper px-1.5 py-0.5 text-[11px] text-muted">
              {item.subject}
            </span>
            <span className="text-[11px] text-muted">{summarizeQuestions(item)}</span>
            {item.source && (
              <span data-bank-item-source className="text-[11px] text-muted">
                来源：{item.source}
              </span>
            )}
            <span className="ml-auto text-[11px] tabular-nums text-muted">{formatTime(item.updatedAt)}</span>
          </div>

          <p data-bank-item-preview className="mt-1 line-clamp-2 break-words text-[13px] leading-relaxed text-ink">
            {item.stemPreview || '（空题干）'}
          </p>

          {(item.tags?.length ?? 0) > 0 && (
            <div data-bank-item-tags className="mt-1.5 flex flex-wrap gap-1">
              {(item.tags ?? []).map((tag) => (
                <span
                  key={tag}
                  data-bank-item-tag
                  className="rounded bg-paper px-1.5 py-0.5 text-[10px] text-muted ring-1 ring-inset ring-line"
                >
                  #{tag}
                </span>
              ))}
            </div>
          )}

          {group && children.length > 0 && (
            <div className="mt-2">
              <button
                type="button"
                data-bank-expand
                data-bank-expand-id={item.id}
                aria-expanded={expanded}
                onClick={() => onToggleExpand(item.id)}
                className="inline-flex items-center gap-1 rounded text-[11px] text-muted transition-colors hover:text-accent focus-ring"
              >
                {expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                {expandLabel}
              </button>
              {expanded && (
                <div data-bank-children className="mt-1.5 space-y-1 border-t border-dashed border-line pt-1.5">
                  {children.map((child, position) => (
                    <div key={child.id} data-bank-child className="flex items-start gap-1.5 text-[12px]">
                      <span className="shrink-0 tabular-nums text-muted">{position + 1}.</span>
                      <span className={clsx('shrink-0 rounded px-1 py-0.5 text-[10px]', typeBadgeClass(child.type))}>
                        {questionTypeLabel(child.type)}
                      </span>
                      <span className="min-w-0 flex-1 break-words text-ink/90">
                        {stemPreview(child.stem, 48) || '（空题干）'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 self-start">
          <button
            type="button"
            data-bank-add-to-paper
            data-bank-add-to-paper-id={item.id}
            onClick={() => onAddToPaper(item)}
            aria-label="加入试卷"
            className={SECONDARY_BUTTON_CLASS}
          >
            <FilePlus2 size={13} aria-hidden="true" />
            加入试卷
          </button>
          <button
            type="button"
            data-bank-edit
            data-bank-edit-id={item.id}
            onClick={() => onEdit(item)}
            aria-label="编辑题库条目"
            title="编辑学科 / 标签 / 来源"
            className={ICON_BUTTON_CLASS}
          >
            <Pencil size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            data-bank-delete
            data-bank-delete-id={item.id}
            onClick={() => onDelete(item)}
            aria-label="删除题库条目"
            title="从题库删除"
            className={clsx(ICON_BUTTON_CLASS, 'hover:border-danger hover:text-danger')}
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>
  )
}

interface EditBankDialogProps {
  item: BankItem
  subjects: string[]
  tagSuggestions: string[]
  onClose: () => void
}

/** 编辑题库条目的学科 / 标签 / 来源 */
function EditBankDialog({ item, subjects, tagSuggestions, onClose }: EditBankDialogProps) {
  const [subject, setSubject] = useState(item.subject)
  const [tags, setTags] = useState<string[]>(item.tags ?? [])
  const [source, setSource] = useState(item.source ?? '')
  const [saving, setSaving] = useState(false)

  const subjectOptions = subject && !subjects.includes(subject) ? [subject, ...subjects] : subjects

  async function handleSave() {
    if (saving) return
    setSaving(true)
    try {
      await updateBankItem(item.id, { subject: subject.trim() || item.subject, tags, source: source.trim() })
      toast.success('题库条目已更新')
      onClose()
    } catch (error) {
      toast.error('保存失败：' + errorText(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="编辑题库条目"
      description={item.stemPreview || '（空题干）'}
      width={520}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm transition hover:bg-paper focus-ring"
          >
            取消
          </button>
          <button
            type="button"
            data-bank-edit-save
            disabled={saving}
            onClick={() => void handleSave()}
            className={PRIMARY_BUTTON_CLASS}
          >
            {saving && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
            保存
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1.5 block text-[12px] text-muted">学科</span>
          <select
            data-bank-edit-subject
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            aria-label="题库条目学科"
            className={clsx(CONTROL_CLASS, 'w-full')}
          >
            {subjectOptions.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <div>
          <p className="mb-1.5 text-[12px] text-muted">标签（最多 20 个）</p>
          <TagInput value={tags} onChange={setTags} suggestions={tagSuggestions} ariaLabel="编辑题库标签" />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-[12px] text-muted">来源说明</span>
          <input
            data-bank-edit-source
            value={source}
            onChange={(event) => setSource(event.target.value)}
            aria-label="题库条目来源"
            placeholder="如：期中卷 第 3 题"
            className={clsx(CONTROL_CLASS, 'w-full')}
          />
        </label>
      </div>
    </Modal>
  )
}

interface AddToPaperDialogProps {
  item: BankItem
  onClose: () => void
}

/** 加入试卷：选择目标试卷 + 可选目标大题（大题条目只能作为顶层题目导入） */
function AddToPaperDialog({ item, onClose }: AddToPaperDialogProps) {
  const papers = useLiveQuery(() => papersRepo.list(), []) ?? []
  const [paperId, setPaperId] = useState('')
  const [groupId, setGroupId] = useState('')
  const [groups, setGroups] = useState<Array<{ id: string; number: number; count: number }>>([])
  const [saving, setSaving] = useState(false)
  const groupItem = isGroupType(item.type)

  useEffect(() => {
    setGroupId('')
    if (!paperId) {
      setGroups([])
      return
    }
    let alive = true
    void (async () => {
      try {
        const entries: PaperItem[] = await paperService.getPaperItems(paperId)
        if (!alive) return
        setGroups(
          entries
            .filter((entry) => entry.groupStart)
            .map((entry) => ({
              id: entry.question.id,
              number: entry.groupNumber ?? 0,
              count: entry.groupChildCount ?? 0,
            })),
        )
      } catch {
        if (alive) setGroups([])
      }
    })()
    return () => {
      alive = false
    }
  }, [paperId])

  async function handleConfirm() {
    if (!paperId || saving) return
    setSaving(true)
    try {
      const created = await importBankItemToPaper(paperId, item.id, !groupItem && groupId ? groupId : undefined)
      if (!created) {
        toast.error('加入失败：题库条目已不存在')
        return
      }
      const paper = papers.find((entry) => entry.id === paperId)
      toast.success('已加入试卷' + (paper ? '《' + paper.title + '》' : ''))
      onClose()
    } catch (error) {
      toast.error('加入试卷失败：' + errorText(error))
    } finally {
      setSaving(false)
    }
  }

  const canConfirm = Boolean(paperId) && !saving

  return (
    <Modal
      open
      onClose={onClose}
      title="加入试卷"
      description={item.stemPreview || '（空题干）'}
      width={480}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm transition hover:bg-paper focus-ring"
          >
            取消
          </button>
          <button
            type="button"
            data-bank-add-confirm
            disabled={!canConfirm}
            onClick={() => void handleConfirm()}
            className={PRIMARY_BUTTON_CLASS}
          >
            {saving && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
            加入试卷
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {papers.length === 0 ? (
          <div className="flex items-start gap-2 rounded-ctrl border border-line bg-paper px-3 py-2.5 text-[12px] text-muted">
            <BookPlus size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            还没有试卷：先到「试卷袋」创建一份试卷，再回来加入题目。
          </div>
        ) : (
          <label className="block">
            <span className="mb-1.5 block text-[12px] text-muted">目标试卷</span>
            <select
              data-bank-add-paper
              value={paperId}
              onChange={(event) => setPaperId(event.target.value)}
              aria-label="选择目标试卷"
              className={clsx(CONTROL_CLASS, 'w-full')}
            >
              <option value="">请选择试卷</option>
              {papers.map((paper) => (
                <option key={paper.id} value={paper.id}>
                  {paper.title}（{paper.subject} · {paper.kind === 'exam' ? '试卷' : '作业'}）
                </option>
              ))}
            </select>
          </label>
        )}

        {groupItem ? (
          <p className="text-[11px] leading-relaxed text-muted">
            大题为顶层题目，导入时连同全部小题一起加入试卷，不能并入其它大题。
          </p>
        ) : (
          <label className="block">
            <span className="mb-1.5 block text-[12px] text-muted">目标大题（可选）</span>
            <select
              data-bank-add-group
              value={groupId}
              onChange={(event) => setGroupId(event.target.value)}
              aria-label="选择目标大题"
              disabled={!paperId}
              className={clsx(CONTROL_CLASS, 'w-full disabled:cursor-not-allowed disabled:opacity-60')}
            >
              <option value="">作为顶层题目（不并入大题）</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {'第 ' + group.number + ' 大题（' + group.count + ' 小题）'}
                </option>
              ))}
            </select>
            {paperId && groups.length === 0 && (
              <span className="mt-1 block text-[11px] text-muted">这份试卷还没有大题，导入后作为顶层题目。</span>
            )}
          </label>
        )}
      </div>
    </Modal>
  )
}
