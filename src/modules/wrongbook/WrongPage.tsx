import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { BookOpenCheck, BookX, Layers, List, Plus, Search, SlidersHorizontal, X } from 'lucide-react'
import clsx from 'clsx'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { SideDrawer } from '@/components/common/SideDrawer'
import { useIsDesktop } from '@/components/common/useIsDesktop'
import { GroupPaperDialog, type GroupPaperInput } from '@/components/wrongbook/GroupPaperDialog'
import { ManualWrongDialog } from '@/components/wrongbook/ManualWrongDialog'
import { WrongDetail } from '@/components/wrongbook/WrongDetail'
import { WrongFilters } from '@/components/wrongbook/WrongFilters'
import { WrongList } from '@/components/wrongbook/WrongList'
import { WrongReviewMode } from '@/components/wrongbook/WrongReviewMode'
import { settingsRepo } from '@/core/db/repos'
import { toast } from '@/core/store/toast'
import type { WrongCard, WrongFacets, WrongFilter, WrongStats } from '@/core/wrongbook'
import { wrongbookService } from '@/core/wrongbook'

const EMPTY_STATS: WrongStats = { total: 0, unmastered: 0, reviewing: 0, mastered: 0, dueToday: 0 }
const EMPTY_FACETS: WrongFacets = { subjects: [], tags: [], reasons: [] }

const SEARCH_DEBOUNCE_MS = 200

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 错题本（/wrong）：三栏布局（分类树 / 错题列表 / 详情）＋ 筛选搜索 / 批量掌握度 / 复习 / 组卷 */
export function WrongPage() {
  const navigate = useNavigate()
  // 桌面端（>=768px）：筛选 / 列表 / 详情三栏；手机端：筛选与列表改为抽屉
  const isDesktop = useIsDesktop()

  const [filter, setFilter] = useState<WrongFilter>({})
  const [keywordInput, setKeywordInput] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set<string>())
  const [reviewOpen, setReviewOpen] = useState(false)
  const [groupOpen, setGroupOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  // 手机端抽屉：筛选 / 错题列表
  const [filterOpen, setFilterOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  // 手动添加后待选中的错题 id（列表 live query 刷新后生效）
  const pendingSelectRef = useRef<string | null>(null)

  /* ---------------------------------- 数据 ---------------------------------- */

  const filterKey = [
    filter.subject ?? '',
    filter.mastery ?? '',
    filter.tag ?? '',
    filter.reason ?? '',
    filter.keyword ?? '',
    filter.timeRange ?? '',
    filter.dueOnly ? '1' : '0',
  ].join('|')

  const cardsQuery = useLiveQuery(async () => {
    try {
      return await wrongbookService.listWrongCards(filter)
    } catch (err) {
      console.error('[WrongPage] 读取错题失败', err)
      return [] as WrongCard[]
    }
  }, [filterKey])
  const cards = useMemo<WrongCard[]>(() => cardsQuery ?? [], [cardsQuery])

  const statsQuery = useLiveQuery(async () => {
    try {
      return await wrongbookService.stats()
    } catch {
      return EMPTY_STATS
    }
  }, [])
  const stats = statsQuery ?? EMPTY_STATS

  const facetsQuery = useLiveQuery(async () => {
    try {
      return await wrongbookService.facets()
    } catch {
      return EMPTY_FACETS
    }
  }, [])
  const facets = facetsQuery ?? EMPTY_FACETS

  const settingsSubjects = useLiveQuery(async () => (await settingsRepo.get()).subjects, []) ?? []

  // 搜索关键词 200ms 防抖
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilter((prev) => {
        const next = keywordInput.trim()
        if ((prev.keyword ?? '') === next) return prev
        return { ...prev, keyword: next || undefined }
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [keywordInput])

  // 数据变化后修正选中项
  useEffect(() => {
    if (cards.length === 0) {
      setSelectedId(null)
      return
    }
    const pending = pendingSelectRef.current
    if (pending) {
      if (cards.some((card) => card.item.id === pending)) {
        pendingSelectRef.current = null
        setSelectedId(pending)
        return
      }
    }
    setSelectedId((prev) => (prev && cards.some((card) => card.item.id === prev) ? prev : cards[0].item.id))
  }, [cards])

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const valid = new Set(cards.map((card) => card.item.id))
      const next = new Set<string>()
      for (const id of prev) if (valid.has(id)) next.add(id)
      return next.size === prev.size ? prev : next
    })
  }, [cards])

  /* -------------------------------- 派生数据 -------------------------------- */

  const hasFilter =
    !!filter.subject ||
    (filter.mastery !== undefined && filter.mastery !== null) ||
    !!filter.tag ||
    !!filter.reason ||
    !!filter.dueOnly ||
    (!!filter.timeRange && filter.timeRange !== 'all') ||
    !!filter.keyword

  const selectedCard = useMemo(
    () => cards.find((card) => card.item.id === selectedId) ?? null,
    [cards, selectedId],
  )
  const selectedCards = useMemo(
    () => cards.filter((card) => selectedIds.has(card.item.id)),
    [cards, selectedIds],
  )

  const groupSubjects = useMemo(() => {
    const set = new Set<string>()
    for (const item of facets.subjects) set.add(item.value)
    for (const card of selectedCards) set.add(card.item.subject)
    for (const item of settingsSubjects) set.add(item)
    return [...set]
  }, [facets.subjects, selectedCards, settingsSubjects])

  const defaultSubject =
    selectedCards[0]?.item.subject ?? cards[0]?.item.subject ?? settingsSubjects[0] ?? '其他'

  // 手动添加错题时的默认学科：已有错题学科优先，其次设置里的学科
  const manualDefaultSubject = facets.subjects[0]?.value ?? settingsSubjects[0] ?? '数学'

  /* -------------------------------- 操作回调 -------------------------------- */

  const handleSelect = useCallback((id: string) => {
    setSelectedId(id)
    // 手机端：选中错题后收起错题列表抽屉
    setListOpen(false)
  }, [])

  const handleToggleCheck = useCallback((id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const handleClearSelection = useCallback(() => setSelectedIds(new Set<string>()), [])

  const handleFilterChange = useCallback((patch: Partial<WrongFilter>) => {
    setFilter((prev) => ({ ...prev, ...patch }))
    setSelectedIds(new Set<string>())
  }, [])

  const handleResetFilters = useCallback(() => {
    setFilter({})
    setKeywordInput('')
    setSelectedIds(new Set<string>())
  }, [])

  const handleBatchMastery = useCallback(
    async (mastery: 0 | 1 | 2) => {
      const ids = [...selectedIds]
      if (ids.length === 0) return
      setBusy(true)
      try {
        const updated = await wrongbookService.setMastery(ids, mastery)
        toast.success(`已更新 ${updated} 道错题的掌握度`)
        setSelectedIds(new Set<string>())
      } catch (err) {
        toast.error('更新掌握度失败：' + errorMessage(err))
      } finally {
        setBusy(false)
      }
    },
    [selectedIds],
  )

  const handleDeleteConfirm = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) {
      setDeleteOpen(false)
      return
    }
    try {
      const removed = await wrongbookService.removeWrongItems(ids)
      setSelectedIds(new Set<string>())
      setDeleteOpen(false)
      toast.success(`已删除 ${removed} 道错题`)
    } catch (err) {
      toast.error('删除错题失败：' + errorMessage(err))
    }
  }, [selectedIds])

  const handleGroupConfirm = useCallback(
    async (input: GroupPaperInput) => {
      const ids = [...selectedIds]
      if (ids.length === 0) throw new Error('请先选择错题')
      const { paper, questionCount } = await wrongbookService.groupIntoPaper({
        wrongItemIds: ids,
        title: input.title,
        subject: input.subject,
        kind: input.kind,
      })
      setGroupOpen(false)
      toast.success(`已生成复习卷「${paper.title}」（${questionCount} 题）`)
      navigate(`/paper/${paper.id}`)
    },
    [navigate, selectedIds],
  )

  const handleDetailRemove = useCallback((id: string) => {
    setSelectedIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }, [])

  const handleChanged = useCallback(() => {
    /* live query 自动刷新 */
  }, [])

  const openReview = useCallback(() => {
    if (cards.length === 0) return
    setReviewOpen(true)
  }, [cards.length])

  const openGroup = useCallback(() => {
    if (selectedIds.size === 0) return
    setGroupOpen(true)
  }, [selectedIds.size])

  const openManualAdd = useCallback(() => setManualOpen(true), [])

  // 弹窗内部已有「已添加错题」toast，这里只负责关弹窗、清筛选并选中新错题
  const handleManualAdded = useCallback((wrongItemId: string) => {
    pendingSelectRef.current = wrongItemId
    setManualOpen(false)
    setFilter({})
    setKeywordInput('')
    setSelectedIds(new Set<string>())
    setSelectedId(wrongItemId)
  }, [])

  /* ----------------------------------- 渲染 --------------------------------- */

  return (
    <div data-wrong-page className="flex h-full min-h-0 flex-col bg-paper">
      {/* 顶部：标题 + 统计 + 搜索 + 复习/组卷 */}
      <header className="flex min-h-[52px] shrink-0 flex-wrap items-center gap-2 border-b border-line bg-paper px-4 py-2 md:h-[52px] md:flex-nowrap md:gap-3 md:px-6 md:py-0">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accentsoft text-accent">
          <BookX size={16} strokeWidth={1.8} />
        </div>
        <h1 className="shrink-0 text-[15px] font-semibold leading-none serif">错题本</h1>

        <div className="flex flex-wrap items-center gap-1.5">
          <StatChip label="总错题" stat="total" value={stats.total} />
          <StatChip label="未掌握" stat="unmastered" value={stats.unmastered} />
          <StatChip label="复习中" stat="reviewing" value={stats.reviewing} />
          <StatChip label="已掌握" stat="mastered" value={stats.mastered} />
          <StatChip label="今日待复习" stat="dueToday" value={stats.dueToday} />
        </div>

        <div className="flex-1" />

        <div className="relative w-full sm:w-auto sm:shrink-0">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            value={keywordInput}
            onChange={(event) => setKeywordInput(event.target.value)}
            aria-label="搜索错题"
            placeholder="搜索题干 / 标签 / 我的答案 / 反思"
            spellCheck={false}
            className="h-8 w-full rounded-ctrl sm:w-60 border border-line bg-surface pl-8 pr-7 text-[13px] text-ink transition-colors placeholder:text-muted/70 focus:border-accent focus-ring"
          />
          {keywordInput && (
            <button
              type="button"
              onClick={() => setKeywordInput('')}
              aria-label="清空搜索"
              className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-muted transition-colors hover:bg-paper hover:text-ink focus-ring"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={openManualAdd}
          aria-label="手动添加错题"
          title="手动添加错题"
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-4 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring"
        >
          <Plus size={14} />
          <span className="hidden md:inline">手动添加</span>
        </button>

        <button
          type="button"
          onClick={openReview}
          disabled={cards.length === 0}
          aria-label="复习模式"
          title="复习模式"
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-4 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-40"
        >
          <BookOpenCheck size={14} />
          <span className="hidden md:inline">复习模式</span>
        </button>

        <button
          type="button"
          onClick={openGroup}
          disabled={selectedIds.size === 0}
          aria-label="组卷复习"
          title="组卷复习"
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl bg-accent px-4 text-[13px] text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Layers size={14} />
          <span className="hidden md:inline">组卷复习</span>
        </button>
      </header>

      {/* 手机端：筛选 / 错题列表入口（桌面端为固定三栏，无这两个按钮） */}
      {!isDesktop ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-paper px-3 py-2 md:hidden">
          <button
            type="button"
            onClick={() => setFilterOpen(true)}
            aria-label="筛选"
            title="筛选"
            data-mobile-wrong-filter-toggle
            className="focus-ring flex h-10 flex-1 items-center justify-center gap-1.5 rounded-ctrl border border-line bg-surface text-[13px] text-ink transition-colors hover:border-accent hover:text-accent"
          >
            <SlidersHorizontal size={15} strokeWidth={1.8} />
            筛选
            {hasFilter ? <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" /> : null}
          </button>
          <button
            type="button"
            onClick={() => setListOpen(true)}
            aria-label="错题列表"
            title="错题列表"
            data-mobile-wrong-list-toggle
            className="focus-ring flex h-10 flex-1 items-center justify-center gap-1.5 rounded-ctrl border border-line bg-surface text-[13px] text-ink transition-colors hover:border-accent hover:text-accent"
          >
            <List size={15} strokeWidth={1.8} />
            错题列表
            <span className="tabular-nums text-muted">{cards.length}</span>
          </button>
        </div>
      ) : null}

      {/* 三栏（桌面）/ 详情（手机） */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {isDesktop ? (
          <>
            <aside className="h-[30vh] w-full shrink-0 overflow-auto border-b border-line bg-paper/70 md:h-auto md:w-[220px] md:border-b-0 md:border-r">
              <WrongFilters
                filter={filter}
                stats={stats}
                facets={facets}
                onChange={handleFilterChange}
                onReset={handleResetFilters}
              />
            </aside>

            <section className="flex h-[36vh] w-full shrink-0 flex-col border-b border-line bg-paper md:h-auto md:w-[380px] md:min-w-[320px] md:border-b-0 md:border-r">
              <WrongList
                cards={cards}
                stats={stats}
                selectedId={selectedId}
                selectedIds={selectedIds}
                hasFilter={hasFilter}
                busy={busy}
                onSelect={handleSelect}
                onToggleCheck={handleToggleCheck}
                onClearSelection={handleClearSelection}
                onBatchMastery={(mastery) => void handleBatchMastery(mastery)}
                onBatchDelete={() => setDeleteOpen(true)}
                onBatchGroup={openGroup}
                onClearFilters={handleResetFilters}
                onGoPaper={() => navigate('/paper')}
                onManualAdd={openManualAdd}
              />
            </section>
          </>
        ) : null}

        <section className="min-h-0 min-w-0 flex-1 overflow-auto">
          {selectedCard ? (
            <WrongDetail
              card={selectedCard}
              onChanged={handleChanged}
              onRemove={handleDetailRemove}
            />
          ) : (
            <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted">
              选择一道错题查看详情
            </div>
          )}
        </section>
      </div>

      {/* 手机端抽屉：筛选（底部，约 85% 高）与错题列表（选中后自动收起） */}
      {!isDesktop ? (
        <>
          <SideDrawer
            open={filterOpen}
            onClose={() => setFilterOpen(false)}
            title="筛选"
            ariaLabel="错题筛选"
            placement="bottom"
          >
            <WrongFilters
              filter={filter}
              stats={stats}
              facets={facets}
              onChange={handleFilterChange}
              onReset={handleResetFilters}
            />
          </SideDrawer>

          <SideDrawer
            open={listOpen}
            onClose={() => setListOpen(false)}
            title="错题列表"
            ariaLabel="错题列表"
            placement="bottom"
            contentClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <WrongList
              cards={cards}
              stats={stats}
              selectedId={selectedId}
              selectedIds={selectedIds}
              hasFilter={hasFilter}
              busy={busy}
              onSelect={handleSelect}
              onToggleCheck={handleToggleCheck}
              onClearSelection={handleClearSelection}
              onBatchMastery={(mastery) => void handleBatchMastery(mastery)}
              onBatchDelete={() => setDeleteOpen(true)}
              onBatchGroup={openGroup}
              onClearFilters={handleResetFilters}
              onGoPaper={() => navigate('/paper')}
              onManualAdd={openManualAdd}
            />
          </SideDrawer>
        </>
      ) : null}

      <WrongReviewMode
        open={reviewOpen}
        cards={cards}
        startId={selectedId}
        onClose={() => setReviewOpen(false)}
        onChanged={handleChanged}
      />

      <GroupPaperDialog
        open={groupOpen}
        count={selectedIds.size}
        subjects={groupSubjects}
        defaultSubject={defaultSubject}
        onClose={() => setGroupOpen(false)}
        onConfirm={handleGroupConfirm}
      />

      <ManualWrongDialog
        open={manualOpen}
        defaultSubject={manualDefaultSubject}
        onClose={() => setManualOpen(false)}
        onAdded={handleManualAdded}
      />

      <ConfirmDialog
        open={deleteOpen}
        title="删除选中的错题？"
        message={`将删除 ${selectedIds.size} 道错题，删除后不可恢复。`}
        danger
        confirmLabel="确认删除"
        onConfirm={() => void handleDeleteConfirm()}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  )
}

function StatChip({ label, stat, value }: { label: string; stat: string; value: number }) {
  return (
    <span
      data-wrong-stat-chip={stat}
      className={clsx(
        'flex items-center gap-1 rounded bg-paper px-1.5 py-0.5 text-[11px] text-muted ring-1 ring-inset ring-line',
      )}
    >
      <span>{label}</span>
      <span data-wrong-stat={stat} className="font-medium tabular-nums text-ink">
        {value}
      </span>
    </span>
  )
}
