import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  UIEvent as ReactUIEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { ChevronLeft, Eye, Loader2, NotebookPen, PanelLeft, Pencil, Pin, Plus, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { EmptyState } from '@/components/common/EmptyState'
import { SideDrawer } from '@/components/common/SideDrawer'
import { useIsDesktop } from '@/components/common/useIsDesktop'
import { TagInput } from '@/components/common/TagInput'
import { BBCodeEditor } from '@/components/note/BBCodeEditor'
import { BBCodePreview } from '@/components/note/BBCodePreview'
import { NoteList, type NoteListFilter } from '@/components/note/NoteList'
import { kvRepo } from '@/core/db/repos'
import { noteWordCount, notesService, type NoteFacets } from '@/core/notes'
import { toast } from '@/core/store/toast'
import { AddToPlanButton } from '@/modules/vdesk/study/AddToPlanButton'
import type { Note } from '@/core/types'

const EMPTY_FACETS: NoteFacets = { total: 0, pinned: 0, tags: [] }
const SEARCH_DEBOUNCE_MS = 200
const AUTOSAVE_DELAY_MS = 800

// 预览 / 代码左右分栏：比例持久化在 localStorage，拖动时按容器宽度换算像素最小宽
const SPLIT_STORAGE_KEY = 'vdesk.note.splitRatio'
const SPLIT_DEFAULT_RATIO = 0.44
const SPLIT_MIN_LEFT_PX = 280
const SPLIT_MIN_RIGHT_PX = 320

function readSplitRatio(): number {
  try {
    const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY)
    const value = raw === null ? Number.NaN : Number(raw)
    if (Number.isFinite(value) && value >= 0.2 && value <= 0.8) return value
  } catch {
    /* 隐私模式 / 禁用存储时用默认比例 */
  }
  return SPLIT_DEFAULT_RATIO
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'
type DraftPatch = Partial<Pick<Note, 'title' | 'content' | 'tags'>>
/** 移动端（<768px）编辑 / 预览二选一标签页 */
type MobileTab = 'editor' | 'preview'

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function displayTitle(title: string): string {
  const value = title.trim()
  return !value || value === '无标题笔记' ? '无标题笔记' : value
}

/** 笔记本（/note、/note/:id）：列表 + BBCode 编辑 + 实时预览，800ms 自动保存 */
export function NotePage() {
  const { id } = useParams<{ id?: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  // 桌面端（>=768px）：列表固定左栏；手机端：列表改为抽屉
  const isDesktop = useIsDesktop()

  /* --------------------------------- 列表状态 -------------------------------- */

  const [searchInput, setSearchInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [filter, setFilter] = useState<NoteListFilter>({ tag: null, pinnedOnly: false })

  // 搜索 200ms 防抖
  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(searchInput.trim()), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  /* ---------------------------------- 数据 ---------------------------------- */

  const notesQuery = useLiveQuery(async () => {
    try {
      return await notesService.listNotes({
        keyword,
        tag: filter.tag,
        pinnedOnly: filter.pinnedOnly,
      })
    } catch (err) {
      console.error('[NotePage] 读取笔记列表失败', err)
      return [] as Note[]
    }
  }, [keyword, filter.tag, filter.pinnedOnly])
  const notes = useMemo<Note[]>(() => notesQuery ?? [], [notesQuery])

  const facetsQuery = useLiveQuery(async () => {
    try {
      return await notesService.noteFacets()
    } catch {
      return EMPTY_FACETS
    }
  }, [])
  const facets = facetsQuery ?? EMPTY_FACETS

  const noteQuery = useLiveQuery(async () => {
    if (!id) return { id: null as string | null, note: null as Note | null }
    const note = await notesService.getNote(id)
    return { id, note: note ?? null }
  }, [id])
  const current = noteQuery && noteQuery.id === id ? noteQuery : undefined
  const note = current?.note ?? null
  const loading = !!id && current === undefined
  const notFound = !!id && current !== undefined && !note

  /* -------------------------------- 编辑草稿状态 ------------------------------- */

  const [titleDraft, setTitleDraft] = useState('')
  const [contentDraft, setContentDraft] = useState('')
  const [tagsDraft, setTagsDraft] = useState<string[]>([])
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [deleteOpen, setDeleteOpen] = useState(false)

  const saveTimerRef = useRef<number | null>(null)
  const pendingPatchRef = useRef<DraftPatch>({})
  const noteIdRef = useRef<string | null>(null)
  const loadedIdRef = useRef<string | null>(null)
  const recentRef = useRef<string | null>(null)

  // 双栏同步滚动：code textarea ↔ preview 滚动容器
  const codeRef = useRef<HTMLTextAreaElement | null>(null)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const scrollSyncRef = useRef<'code' | 'preview' | null>(null)
  const scrollRatioRef = useRef(0)

  // 左右分栏拖动：比例存 localStorage，拖动时限制两侧最小宽度
  const [splitRatio, setSplitRatio] = useState<number>(readSplitRatio)
  const [splitDragging, setSplitDragging] = useState(false)

  // 移动端（<768px）：列表改为抽屉；详情内编辑 / 预览二选一。桌面端忽略此状态
  const [mobileTab, setMobileTab] = useState<MobileTab>('editor')
  // 「返回列表」会跨路由 remount 本页：用 location.state 带上「打开列表抽屉」意图
  const [listOpen, setListOpen] = useState(() => Boolean((location.state as { openNoteList?: boolean } | null)?.openNoteList))
  const splitRef = useRef<HTMLDivElement | null>(null)
  const splitDragRef = useRef<{ rect: DOMRect; pointerId: number } | null>(null)

  const applySplitRatio = useCallback((ratio: number) => {
    const container = splitRef.current
    let next = Math.min(0.8, Math.max(0.2, ratio))
    if (container) {
      const width = container.clientWidth
      if (width > 0) {
        const minRatio = Math.min(0.8, SPLIT_MIN_LEFT_PX / width)
        const maxRatio = Math.max(0.2, 1 - SPLIT_MIN_RIGHT_PX / width)
        next = Math.min(maxRatio, Math.max(minRatio, next))
      }
    }
    setSplitRatio(next)
    try {
      window.localStorage.setItem(SPLIT_STORAGE_KEY, String(next))
    } catch {
      /* localStorage 不可用时只影响本次会话 */
    }
  }, [])

  const handleSplitterPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const container = splitRef.current
    if (!container) return
    event.preventDefault()
    splitDragRef.current = { rect: container.getBoundingClientRect(), pointerId: event.pointerId }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setSplitDragging(true)
  }, [])

  const handleSplitterPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = splitDragRef.current
      if (!drag || drag.rect.width <= 0) return
      applySplitRatio((event.clientX - drag.rect.left) / drag.rect.width)
    },
    [applySplitRatio],
  )

  const endSplitDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current) return
    splitDragRef.current = null
    setSplitDragging(false)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const handleSplitterKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        applySplitRatio(splitRatio + (event.key === 'ArrowLeft' ? -0.02 : 0.02))
      } else if (event.key === 'Home') {
        event.preventDefault()
        applySplitRatio(SPLIT_DEFAULT_RATIO)
      }
    },
    [applySplitRatio, splitRatio],
  )

  /* -------------------------------- 自动保存 -------------------------------- */

  /** 把某条笔记的数据同步为当前编辑草稿（切换/新建时先调用，避免导航后旧补丁写进新笔记） */
  const applyNoteDrafts = useCallback((next: Note) => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    pendingPatchRef.current = {}
    loadedIdRef.current = next.id
    noteIdRef.current = next.id
    scrollRatioRef.current = 0
    setTitleDraft(next.title === '无标题笔记' ? '' : next.title)
    setContentDraft(next.content)
    setTagsDraft(next.tags)
    setSaveState('idle')
  }, [])

  const flushSave = useCallback(async (): Promise<void> => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    const noteId = noteIdRef.current
    const patch = pendingPatchRef.current
    pendingPatchRef.current = {}
    if (!noteId || Object.keys(patch).length === 0) return
    setSaveState('saving')
    try {
      await notesService.updateNote(noteId, patch)
      setSaveState('saved')
    } catch (err) {
      if (noteIdRef.current === noteId) {
        pendingPatchRef.current = { ...patch, ...pendingPatchRef.current }
        setSaveState('error')
      } else {
        toast.error('笔记保存失败：' + errorMessage(err))
      }
    }
  }, [])

  const scheduleSave = useCallback(
    (patch: DraftPatch) => {
      pendingPatchRef.current = { ...pendingPatchRef.current, ...patch }
      setSaveState('saving')
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = window.setTimeout(() => {
        void flushSave()
      }, AUTOSAVE_DELAY_MS)
    },
    [flushSave],
  )

  // 切换笔记 / 卸载前 flush（cleanup 在 id 变化时先执行）
  useEffect(() => {
    return () => {
      void flushSave()
    }
  }, [id, flushSave])

  // 页面隐藏兜底（pagehide）
  useEffect(() => {
    const onPageHide = () => {
      void flushSave()
    }
    window.addEventListener('pagehide', onPageHide)
    return () => window.removeEventListener('pagehide', onPageHide)
  }, [flushSave])

  // 组件卸载时清理定时器
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current)
    }
  }, [])

  // 切换笔记时按服务端数据回填草稿（同一 id 的 live 更新不覆盖正在编辑的内容）
  useEffect(() => {
    if (!id) {
      loadedIdRef.current = null
      noteIdRef.current = null
      pendingPatchRef.current = {}
      setTitleDraft('')
      setContentDraft('')
      setTagsDraft([])
      setSaveState('idle')
      return
    }
    if (!note) return
    if (loadedIdRef.current === id) return
    applyNoteDrafts(note)
  }, [id, note, applyNoteDrafts])

  // 最近打开（每篇一次）
  useEffect(() => {
    if (!note) return
    if (recentRef.current === note.id) return
    recentRef.current = note.id
    void kvRepo
      .pushRecent({ type: 'note', id: note.id, title: note.title })
      .catch(() => {
        /* 最近打开失败不影响编辑 */
      })
  }, [note])

  /* --------------------------------- 编辑回调 -------------------------------- */

  const handleTitleChange = useCallback(
    (value: string) => {
      setTitleDraft(value)
      scheduleSave({ title: value })
    },
    [scheduleSave],
  )

  const handleContentChange = useCallback(
    (value: string) => {
      setContentDraft(value)
      scheduleSave({ content: value })
    },
    [scheduleSave],
  )

  const handleTagsChange = useCallback(
    (tags: string[]) => {
      setTagsDraft(tags)
      scheduleSave({ tags })
    },
    [scheduleSave],
  )

  const wordCount = useMemo(() => noteWordCount(contentDraft), [contentDraft])

  /* -------------------------------- 同步滚动 -------------------------------- */

  // 代码 textarea 滚动 → 预览按比例跟随
  const handleCodeScroll = useCallback((event: ReactUIEvent<HTMLTextAreaElement>) => {
    if (scrollSyncRef.current === 'preview') return
    const code = event.currentTarget
    const preview = previewRef.current
    if (!preview) return
    const codeMax = Math.max(0, code.scrollHeight - code.clientHeight)
    const previewMax = Math.max(0, preview.scrollHeight - preview.clientHeight)
    if (codeMax <= 0 || previewMax <= 0) return
    const ratio = code.scrollTop / codeMax
    scrollRatioRef.current = ratio
    const target = ratio * previewMax
    if (Math.abs(preview.scrollTop - target) < 2) return
    scrollSyncRef.current = 'code'
    preview.scrollTop = target
    requestAnimationFrame(() => {
      if (scrollSyncRef.current === 'code') scrollSyncRef.current = null
    })
  }, [])

  const syncNoteId = note?.id ?? null

  // 预览容器滚动 → 反向同步代码 textarea（scroll 不冒泡，直接给容器挂监听）
  useEffect(() => {
    const preview = previewRef.current
    if (!preview) return
    const onPreviewScroll = () => {
      if (scrollSyncRef.current === 'code') return
      const code = codeRef.current
      if (!code) return
      const codeMax = Math.max(0, code.scrollHeight - code.clientHeight)
      const previewMax = Math.max(0, preview.scrollHeight - preview.clientHeight)
      if (codeMax <= 0 || previewMax <= 0) return
      const ratio = preview.scrollTop / previewMax
      scrollRatioRef.current = ratio
      const target = ratio * codeMax
      if (Math.abs(code.scrollTop - target) < 2) return
      scrollSyncRef.current = 'preview'
      code.scrollTop = target
      requestAnimationFrame(() => {
        if (scrollSyncRef.current === 'preview') scrollSyncRef.current = null
      })
    }
    preview.addEventListener('scroll', onPreviewScroll, { passive: true })
    return () => preview.removeEventListener('scroll', onPreviewScroll)
  }, [syncNoteId])

  // 内容变化（编辑 / 切换笔记）后保持预览滚动比例，避免跳回顶部
  useEffect(() => {
    const preview = previewRef.current
    if (!preview) return
    const previewMax = Math.max(0, preview.scrollHeight - preview.clientHeight)
    if (previewMax <= 0) return
    const ratio = scrollRatioRef.current
    if (ratio <= 0) return
    const target = Math.min(previewMax, Math.max(0, ratio * previewMax))
    if (Math.abs(preview.scrollTop - target) < 2) return
    scrollSyncRef.current = 'code'
    preview.scrollTop = target
    requestAnimationFrame(() => {
      if (scrollSyncRef.current === 'code') scrollSyncRef.current = null
    })
  }, [contentDraft])

  /* --------------------------------- 页面操作 -------------------------------- */

  const handleCreate = useCallback(async () => {
    await flushSave()
    try {
      const created = await notesService.createNote()
      // 同步提交新笔记草稿再导航，避免导航后旧状态回填覆盖用户立刻输入的内容
      flushSync(() => applyNoteDrafts(created))
      navigate(`/note/${created.id}`)
    } catch (err) {
      toast.error('新建笔记失败：' + errorMessage(err))
    }
  }, [applyNoteDrafts, flushSave, navigate])

  /* ------------------------------ 全局新建笔记 ------------------------------ */

  // 全局快捷键 Ctrl+Alt+N 跳转 /note?new=1，由本页消费后立刻清掉参数（replace，避免回退反复触发）。
  // ref 防重复：React StrictMode 会重跑 effect，且 setSearchParams 生效前参数仍在，不能建两条。
  const [searchParams, setSearchParams] = useSearchParams()
  const newNoteQueryHandledRef = useRef(false)

  useEffect(() => {
    if (searchParams.get('new') !== '1') {
      newNoteQueryHandledRef.current = false
      return
    }
    setSearchParams({}, { replace: true })
    if (newNoteQueryHandledRef.current) return
    newNoteQueryHandledRef.current = true
    void handleCreate()
  }, [handleCreate, searchParams, setSearchParams])

  const handleSelect = useCallback(
    async (nextId: string) => {
      if (nextId === id) return
      await flushSave()
      try {
        const next = await notesService.getNote(nextId)
        if (next) flushSync(() => applyNoteDrafts(next))
      } catch {
        /* 读取失败时交给路由切换后的 effect 回填 */
      }
      navigate(`/note/${nextId}`)
    },
    [applyNoteDrafts, flushSave, id, navigate],
  )

  const handleTogglePin = useCallback(async () => {
    if (!id) return
    try {
      const pinned = await notesService.togglePinned(id)
      toast.success(pinned ? '已置顶笔记' : '已取消置顶')
    } catch (err) {
      toast.error('置顶失败：' + errorMessage(err))
    }
  }, [id])

  const handleDelete = useCallback(async () => {
    if (!id) return
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    pendingPatchRef.current = {}
    loadedIdRef.current = null
    noteIdRef.current = null
    try {
      await notesService.deleteNote(id)
      setDeleteOpen(false)
      toast.success('已删除笔记')
      navigate('/note')
    } catch (err) {
      toast.error('删除笔记失败：' + errorMessage(err))
    }
  }, [id, navigate])

  const handleFilterChange = useCallback((next: NoteListFilter) => setFilter(next), [])

  const handleClearFilters = useCallback(() => {
    setFilter({ tag: null, pinnedOnly: false })
    setSearchInput('')
  }, [])

  /* ----------------------------------- 渲染 --------------------------------- */

  const statusText = saveState === 'saving' ? '保存中…' : saveState === 'saved' ? '已保存 ✓' : '自动保存'

  // 列表栏在桌面端渲染为固定双栏，在手机端渲染进抽屉；选中 / 新建后自动收起抽屉
  const renderNoteList = (className?: string) => (
    <NoteList
      notes={notes}
      facets={facets}
      selectedId={id ?? null}
      keywordInput={searchInput}
      filter={filter}
      onKeywordChange={setSearchInput}
      onFilterChange={handleFilterChange}
      onSelect={(nextId) => {
        setListOpen(false)
        void handleSelect(nextId)
      }}
      onCreate={() => {
        setListOpen(false)
        void handleCreate()
      }}
      onClearFilters={handleClearFilters}
      className={className}
    />
  )

  return (
    <div data-note-page className="flex h-full min-h-0 flex-col bg-paper">
      <header className="flex h-[52px] shrink-0 items-center gap-3 border-b border-line bg-paper px-4 md:px-6">
        {/* 手机端：笔记列表抽屉入口（桌面端列表固定在左侧） */}
        <button
          type="button"
          onClick={() => setListOpen(true)}
          aria-label="笔记列表"
          title="笔记列表"
          data-mobile-note-list-toggle
          className="focus-ring flex h-10 w-10 shrink-0 items-center justify-center rounded-ctrl text-muted transition-colors hover:bg-desk/40 hover:text-ink md:hidden"
        >
          <PanelLeft size={18} strokeWidth={1.8} />
        </button>
        {id ? (
          <button
            type="button"
            onClick={() => navigate('/note', { state: { openNoteList: true } })}
            aria-label="返回列表"
            title="返回笔记列表"
            data-note-back
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-ctrl text-muted transition-colors hover:bg-desk/40 hover:text-ink focus-ring md:hidden"
          >
            <ChevronLeft size={20} />
          </button>
        ) : null}
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accentsoft text-accent">
          <NotebookPen size={16} strokeWidth={1.8} />
        </div>
        <h1 className="shrink-0 text-[15px] font-semibold leading-none serif">笔记本</h1>
        <span className="text-xs text-muted">
          共 {facets.total} 条 · 置顶 {facets.pinned}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => void handleCreate()}
          aria-label="新建笔记"
          title="新建笔记"
          className="flex h-10 items-center gap-1.5 rounded-ctrl bg-accent px-3 text-[13px] text-white transition hover:brightness-105 focus-ring md:h-8"
        >
          <Plus size={15} />
          <span className="hidden sm:inline">新建笔记</span>
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* 桌面端：列表固定左栏（md:contents 保持既有 flex 子项布局）；手机端列表在抽屉里，不占详情宽度 */}
        {isDesktop ? (
          <div data-note-list-wrap className="min-h-0 w-full flex-col md:contents">
            {renderNoteList()}
          </div>
        ) : null}

        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted" role="status">
            <Loader2 size={16} className="animate-spin" />
            加载中…
          </div>
        ) : notFound ? (
          <div className="flex flex-1 items-center justify-center px-6">
            <EmptyState
              icon={NotebookPen}
              title="笔记不存在或已被删除"
              description="它可能已经被删除，或链接已失效。"
              action={{
                label: '返回笔记列表',
                icon: NotebookPen,
                primary: true,
                onClick: () => navigate('/note'),
              }}
            />
          </div>
        ) : note ? (
          <>
            <section
              data-note-editor
              className="flex min-h-0 min-w-0 flex-1 flex-col bg-paper"
            >
              <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-2">
                <input
                  value={titleDraft}
                  onChange={(event) => handleTitleChange(event.target.value)}
                  aria-label="笔记标题"
                  placeholder="无标题笔记"
                  maxLength={80}
                  spellCheck={false}
                  className="min-w-0 flex-1 rounded border-0 bg-transparent px-1 py-0.5 text-lg font-semibold text-ink outline-none placeholder:text-muted/50 focus-ring"
                />
                <AddToPlanButton kind="note" sourceId={note.id} title={displayTitle(titleDraft)} className="h-7 text-[12px]" />
                <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted">
                  <span
                    data-note-status
                    className={clsx(
                      'tabular-nums',
                      saveState === 'saved' && 'text-success',
                      saveState === 'error' && 'text-danger',
                    )}
                  >
                    {saveState === 'error' ? (
                      <button
                        type="button"
                        onClick={() => void flushSave()}
                        aria-label="重试保存"
                        className="text-danger underline decoration-dotted underline-offset-2 transition hover:text-danger/80 focus-ring"
                      >
                        保存失败，重试
                      </button>
                    ) : (
                      statusText
                    )}
                  </span>
                  <span data-word-count className="tabular-nums">
                    {wordCount} 字
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleTogglePin()}
                    aria-label={note.pinned ? '取消置顶' : '置顶笔记'}
                    title={note.pinned ? '取消置顶' : '置顶笔记'}
                    className={clsx(
                      'flex h-7 w-7 items-center justify-center rounded transition-colors focus-ring',
                      note.pinned
                        ? 'bg-accentsoft text-accent hover:bg-accentsoft/70'
                        : 'text-muted hover:bg-paper hover:text-ink',
                    )}
                  >
                    <Pin size={14} className={note.pinned ? 'fill-accent' : undefined} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteOpen(true)}
                    aria-label="删除笔记"
                    title="删除笔记"
                    className="flex h-7 w-7 items-center justify-center rounded text-muted transition-colors hover:bg-danger/10 hover:text-danger focus-ring"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              <div className="shrink-0 border-b border-line px-4 py-2">
                <TagInput
                  value={tagsDraft}
                  onChange={handleTagsChange}
                  ariaLabel="添加笔记标签"
                  placeholder="添加标签…"
                  suggestions={facets.tags.map((item) => item.value)}
                  maxTags={20}
                />
              </div>

              {/* 移动端编辑 / 预览标签页（桌面端隐藏，双栏均可见） */}
              <div
                data-note-mobile-tabs
                role="tablist"
                aria-label="编辑与预览切换"
                className="flex shrink-0 border-b border-line bg-paper md:hidden"
              >
                {([
                  { key: 'editor', label: '编辑', Icon: Pencil },
                  { key: 'preview', label: '预览', Icon: Eye },
                ] as const).map((tab) => {
                  const active = mobileTab === tab.key
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-note-tab={tab.key}
                      onClick={() => setMobileTab(tab.key)}
                      className={clsx(
                        'flex h-11 flex-1 items-center justify-center gap-1.5 border-b-2 text-[13px] transition-colors focus-ring',
                        active
                          ? 'border-accent font-medium text-accent'
                          : 'border-transparent text-muted hover:text-ink',
                      )}
                    >
                      <tab.Icon size={15} />
                      {tab.label}
                    </button>
                  )
                })}
              </div>

              <div data-note-split ref={splitRef} className="flex min-h-0 flex-1">
                <section
                  data-note-preview-pane
                  style={{ width: 'calc(' + splitRatio * 100 + '% - 4px)' }}
                  className={clsx(
                    'min-h-0 min-w-0 shrink-0 flex-col bg-paper/60 max-md:!w-full lg:min-w-[280px]',
                    mobileTab === 'preview' ? 'flex' : 'hidden md:flex',
                  )}
                >
                  <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-4 text-[11px] text-muted">
                    预览（只读）
                  </div>
                  <BBCodePreview
                    source={contentDraft}
                    scrollRef={previewRef}
                    className="min-h-0 flex-1 overflow-auto p-4"
                    emptyHint="还没有内容，开始写点什么…"
                  />
                </section>

                <div
                  data-note-splitter
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖动调整预览与代码宽度"
                  aria-valuemin={20}
                  aria-valuemax={80}
                  aria-valuenow={Math.round(splitRatio * 100)}
                  tabIndex={0}
                  onPointerDown={handleSplitterPointerDown}
                  onPointerMove={handleSplitterPointerMove}
                  onPointerUp={endSplitDrag}
                  onPointerCancel={endSplitDrag}
                  onKeyDown={handleSplitterKeyDown}
                  onDoubleClick={() => applySplitRatio(SPLIT_DEFAULT_RATIO)}
                  title="拖动调整宽度，双击复位"
                  className={clsx(
                    'group relative z-10 flex w-2 shrink-0 cursor-col-resize items-center justify-center border-r border-line bg-paper/60 transition-colors hover:bg-accentsoft/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-md:hidden',
                    splitDragging && 'bg-accentsoft/70',
                  )}
                >
                  <span className="h-10 w-1 rounded-full bg-line/80 transition-colors group-hover:bg-accent/60" />
                </div>

                <section
                  data-note-code-pane
                  className={clsx(
                    'min-h-0 min-w-0 flex-1 flex-col bg-paper lg:min-w-[320px]',
                    mobileTab === 'editor' ? 'flex' : 'hidden md:flex',
                  )}
                >
                  <div className="flex h-9 shrink-0 items-center justify-between gap-3 border-b border-line px-4">
                    <span className="text-[11px] text-muted">BBCode 代码（可编辑）</span>
                    <span className="truncate text-[11px] text-muted/70">
                      预览只读 · 右侧编辑 BBCode，两侧滚动同步
                    </span>
                  </div>
                  <BBCodeEditor
                    value={contentDraft}
                    onChange={handleContentChange}
                    onSaveShortcut={() => void flushSave()}
                    textareaRef={codeRef}
                    onScroll={handleCodeScroll}
                    className="min-h-0 flex-1"
                    minHeight={360}
                  />
                </section>
              </div>
            </section>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center px-6">
            <EmptyState
              icon={NotebookPen}
              title="选择或新建一条笔记"
              description="左侧选择已有笔记，或新建一条开始记录；支持 BBCode 图文混排与公式。"
              action={{
                label: '新建笔记',
                icon: Plus,
                primary: true,
                onClick: () => void handleCreate(),
              }}
            />
          </div>
        )}
      </div>

      {!isDesktop ? (
        <SideDrawer
          open={listOpen}
          onClose={() => setListOpen(false)}
          title="笔记列表"
          ariaLabel="笔记列表"
          contentClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {renderNoteList('h-full w-full')}
        </SideDrawer>
      ) : null}

      <ConfirmDialog
        open={deleteOpen}
        title="删除这条笔记？"
        message={`「${displayTitle(titleDraft)}」删除后不可恢复。`}
        danger
        confirmLabel="确认删除"
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteOpen(false)}
      />
    </div>
  )
}
