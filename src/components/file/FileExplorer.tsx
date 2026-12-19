import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import {
  AlertTriangle, ArrowLeft, ArrowRight, ArrowUpDown, ClipboardPaste, Download, Eye, FilePlus2,
  FolderOpen, FolderPlus, LayoutGrid, List, Loader2, Pencil, RefreshCw, Search, SearchX, Trash2,
  Upload, UploadCloud, X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import clsx from 'clsx'
import { rootId, vfs } from '@/core/fs'
import { settingsRepo } from '@/core/db/repos'
import { toast } from '@/core/store/toast'
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu'
import { DropdownMenu, type DropdownMenuItem } from '@/components/common/DropdownMenu'
import { EmptyState } from '@/components/common/EmptyState'
import type { FileFilter, FileHit, FileSort, FileSortField, Scope, VNode } from '@/core/types'
import { Breadcrumb } from './Breadcrumb'
import { FileDragOverlay } from './FileDragOverlay'
import { FileGrid } from './FileGrid'
import { FileList } from './FileList'
import { FileSearchBar } from './FileSearchBar'
import { PreviewModal } from './PreviewModal'
import { TrashView } from './TrashView'
import { useMarqueeSelection } from './useMarqueeSelection'

export interface FileExplorerToolbarAction {
  label: string
  icon?: LucideIcon
  onClick: (context: { folderId: string | null; folderName: string }) => void | Promise<void>
}

/** 按业务关闭某些能力（如试卷袋不需要新建文本 / 上传 / 粘贴） */
export interface FileExplorerCapabilities {
  newText?: boolean
  upload?: boolean
  paste?: boolean
}

export interface FileExplorerProps {
  scope: Scope
  /** 首次进入定位到的目录；为空 / 根 / 已被删除时回落到根目录 */
  initialFolderId?: string | null
  /** 全局搜索定位：选中并滚动到该文件 / 文件夹（不改变当前目录） */
  focusNodeId?: string | null
  /** 返回 true 表示外部已处理（如试卷袋打开试卷），否则内部用预览弹层打开 */
  onOpenFile?: (node: VNode) => boolean | void
  /** 追加到工具栏的自定义动作（如「新建试卷」），会收到当前所在目录 */
  actions?: FileExplorerToolbarAction[]
  can?: FileExplorerCapabilities
  className?: string
}

type ViewMode = 'list' | 'grid'

interface MenuState {
  x: number
  y: number
  targetId: string | null
}

interface NavState {
  entries: (string | null)[]
  index: number
}

const SORT_FIELD_LABEL: Record<FileSortField, string> = {
  name: '名称',
  updatedAt: '修改时间',
  size: '大小',
  type: '类型',
}

const SEARCH_DEBOUNCE_MS = 150

function emptyFilter(): FileFilter {
  return { query: '', types: [], timeRange: 'all' }
}

function normalizeFolderId(scope: Scope, folderId?: string | null): string | null {
  if (!folderId || folderId === rootId(scope)) return null
  return folderId
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function hasFileDrag(event: ReactDragEvent): boolean {
  const types = event.dataTransfer?.types
  if (!types) return false
  return Array.from(types).some((type) => type.toLowerCase() === 'files')
}

function clipboardImages(event: ClipboardEvent): Blob[] {
  const data = event.clipboardData
  if (!data) return []
  const blobs: Blob[] = []
  for (const file of Array.from(data.files ?? [])) {
    if (file.type.startsWith('image/')) blobs.push(file)
  }
  if (blobs.length === 0) {
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
      const file = item.getAsFile()
      if (file) blobs.push(file)
    }
  }
  return blobs
}

/**
 * 资料夹 / 试卷袋共用的文件浏览器。
 * D2：列表 / 网格、面包屑、多选、右键、内联重命名、上传（按钮 / 拖拽 / 粘贴）、删除撤销、预览。
 * D3：搜索筛选、排序、回收站、前进后退、拖拽移动、框选多选。
 */
export function FileExplorer({
  scope,
  initialFolderId,
  focusNodeId,
  onOpenFile,
  actions,
  can,
  className,
}: FileExplorerProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)
  const cancelDragRef = useRef(false)
  const viewTouchedRef = useRef(false)
  const sortTouchedRef = useRef(false)
  const debounceRef = useRef<number | null>(null)
  const focusHandledRef = useRef<string | null>(null)

  const canNewText = can?.newText !== false
  const canUpload = can?.upload !== false
  const canPaste = can?.paste !== false

  /* --------------------------------- 导航状态 -------------------------------- */

  const [nav, setNav] = useState<NavState>(() => ({
    entries: [normalizeFolderId(scope, initialFolderId)],
    index: 0,
  }))
  const folderId = nav.entries[nav.index] ?? null
  const canBack = nav.index > 0
  const canForward = nav.index < nav.entries.length - 1

  /* --------------------------------- 视图偏好 -------------------------------- */

  const [viewMode, setViewMode] = useState<ViewMode>('grid')
  const [sort, setSort] = useState<FileSort>(() => ({ ...vfs.DEFAULT_FILE_SORT }))

  /* ------------------------------- 搜索 / 筛选状态 ------------------------------ */

  const [filterInput, setFilterInput] = useState<FileFilter>(emptyFilter)
  const [filter, setFilter] = useState<FileFilter>(emptyFilter)
  const filterKey = `${filter.query.trim().toLocaleLowerCase()}|${filter.types.join(',')}|${filter.timeRange}`
  const isFiltering = filter.query.trim() !== '' || filter.types.length > 0 || filter.timeRange !== 'all'
  const isFilterInputActive =
    filterInput.query.trim() !== '' || filterInput.types.length > 0 || filterInput.timeRange !== 'all'

  /* --------------------------------- 交互状态 -------------------------------- */

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set<string>())
  const [anchorId, setAnchorId] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [previewNode, setPreviewNode] = useState<VNode | null>(null)
  const [uploading, setUploading] = useState<number | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [showSkeleton, setShowSkeleton] = useState(false)
  const [showTrash, setShowTrash] = useState(false)
  const [dragNode, setDragNode] = useState<VNode | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragCancelled, setDragCancelled] = useState(false)

  /* ---------------------------------- 数据 ---------------------------------- */

  const dataKey = `${scope}|${folderId ?? 'root'}|${sort.field}|${sort.dir}|${isFiltering ? filterKey : ''}|${reloadKey}`

  // 查询结果随身携带 key：切换目录 / 筛选的瞬间 useLiveQuery 可能仍返回上一次的结果，
  // 用 key 判定「结果是否属于当前条件」，避免渲染旧内容或误判目录被删除。
  const dataQuery = useLiveQuery(async () => {
    const key = dataKey
    try {
      if (isFiltering) {
        const hits = await vfs.searchNodes(scope, filter, sort)
        return { key, nodes: null as VNode[] | null, hits, error: false }
      }
      const nodes = await vfs.listSorted(scope, folderId, sort)
      return { key, nodes, hits: null as FileHit[] | null, error: false }
    } catch (err) {
      console.error('[FileExplorer] 读取目录失败', err)
      return { key, nodes: null as VNode[] | null, hits: null as FileHit[] | null, error: true }
    }
  }, [dataKey, scope, folderId, sort.field, sort.dir, filterKey, isFiltering, reloadKey])

  const data = dataQuery && dataQuery.key === dataKey ? dataQuery : undefined

  const items = useMemo<VNode[]>(() => {
    if (!data) return []
    if (data.hits) return data.hits.map((hit) => hit.node)
    return data.nodes ?? []
  }, [data])

  const pathMap = useMemo<ReadonlyMap<string, VNode[]> | undefined>(() => {
    if (!data?.hits) return undefined
    return new Map(data.hits.map((hit) => [hit.node.id, hit.path]))
  }, [data])

  // 事件回调里读「最新值」，让传给列表 / 卡片的回调保持稳定引用（配合 React.memo）
  const itemsRef = useRef<VNode[]>(items)
  itemsRef.current = items
  const selectedIdsRef = useRef<Set<string>>(selectedIds)
  selectedIdsRef.current = selectedIds
  const anchorRef = useRef<string | null>(anchorId)
  anchorRef.current = anchorId

  const crumbsQuery = useLiveQuery(async () => {
    try {
      return { folderId, crumbs: await vfs.breadcrumb(scope, folderId) }
    } catch {
      return { folderId, crumbs: [] as VNode[] }
    }
  }, [scope, folderId, reloadKey])

  const crumbNodes = useMemo<VNode[]>(
    () => (crumbsQuery && crumbsQuery.folderId === folderId ? crumbsQuery.crumbs : []),
    [crumbsQuery, folderId],
  )

  const trashBadge = useLiveQuery(async () => {
    try {
      return await vfs.trashCount(scope)
    } catch {
      return 0
    }
  }, [scope])
  const trashCount = trashBadge ?? 0

  const rootLabel = scope === 'resource' ? '资料夹' : '试卷袋'
  const currentFolderName = crumbNodes.length > 1 ? crumbNodes[crumbNodes.length - 1].name : rootLabel
  const isLoading = data === undefined
  const loadFailed = data?.error === true

  /* --------------------------------- 副作用 --------------------------------- */

  // initialFolderId / scope 变化时重置导航
  useEffect(() => {
    setNav({ entries: [normalizeFolderId(scope, initialFolderId)], index: 0 })
  }, [scope, initialFolderId])

  // 切换目录 / 作用域时清空临时交互状态
  useEffect(() => {
    setSelectedIds(new Set<string>())
    setAnchorId(null)
    setRenamingId(null)
    setMenu(null)
  }, [scope, folderId])

  // 当前目录已被删除（面包屑结果里找不到它）时回落到根目录
  useEffect(() => {
    if (!crumbsQuery || crumbsQuery.folderId !== folderId) return
    if (folderId && !crumbsQuery.crumbs.some((node) => node.id === folderId)) {
      setNav((prev) => {
        if ((prev.entries[prev.index] ?? null) === null) return prev
        const entries = [...prev.entries]
        entries[prev.index] = null
        return { ...prev, entries }
      })
    }
  }, [crumbsQuery, folderId])

  // 视图 / 排序偏好（按 scope 持久化），异步读取
  useEffect(() => {
    let alive = true
    settingsRepo
      .get()
      .then((settings) => {
        if (!alive) return
        if (!viewTouchedRef.current) {
          setViewMode(settings.ui.viewMode[scope] === 'list' ? 'list' : 'grid')
        }
        if (!sortTouchedRef.current && settings.ui.fileSort) {
          setSort(settings.ui.fileSort)
        }
      })
      .catch(() => {
        /* 读取失败时保持默认 */
      })
    return () => {
      alive = false
    }
  }, [scope])

  // 搜索 / 筛选条件变化时清空选中与重命名
  useEffect(() => {
    setSelectedIds(new Set<string>())
    setAnchorId(null)
    setRenamingId(null)
  }, [filterKey])

  // 加载态：300ms 后才显示骨架，避免闪烁
  useEffect(() => {
    if (!isLoading) {
      setShowSkeleton(false)
      return
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 300)
    return () => window.clearTimeout(timer)
  }, [isLoading])

  // 新建 / 重命名节点出现后滚动到可视区
  useEffect(() => {
    if (!renamingId) return
    const el = rootRef.current?.querySelector(`[data-node-id="${renamingId}"]`)
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' })
  }, [renamingId, items])

  // 全局搜索定位：进入目标目录后选中并滚动到对应节点
  useEffect(() => {
    if (!focusNodeId || focusHandledRef.current === focusNodeId) return
    if (!items.some((node) => node.id === focusNodeId)) return
    focusHandledRef.current = focusNodeId
    setSelectedIds(new Set([focusNodeId]))
    setAnchorId(focusNodeId)
    const el = rootRef.current?.querySelector('[data-node-id="' + focusNodeId + '"]')
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' })
  }, [focusNodeId, items])

  // 卸载时清理防抖定时器
  useEffect(() => {
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current)
    }
  }, [])

  /* --------------------------------- 导航操作 -------------------------------- */

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set<string>())
    setAnchorId(null)
  }, [])

  const resetSearch = useCallback(() => {
    if (debounceRef.current) {
      window.clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    setFilterInput(emptyFilter())
    setFilter(emptyFilter())
  }, [])

  const navigateTo = useCallback(
    (nextFolderId: string | null) => {
      const normalized = normalizeFolderId(scope, nextFolderId)
      resetSearch()
      setNav((prev) => {
        const current = prev.entries[prev.index] ?? null
        if (normalized === current) return prev
        const entries = [...prev.entries.slice(0, prev.index + 1), normalized]
        return { entries, index: entries.length - 1 }
      })
      setMenu(null)
      setPreviewNode(null)
    },
    [scope, resetSearch],
  )

  const goBack = useCallback(() => {
    resetSearch()
    setMenu(null)
    setNav((prev) => (prev.index > 0 ? { ...prev, index: prev.index - 1 } : prev))
  }, [resetSearch])

  const goForward = useCallback(() => {
    resetSearch()
    setMenu(null)
    setNav((prev) => (prev.index < prev.entries.length - 1 ? { ...prev, index: prev.index + 1 } : prev))
  }, [resetSearch])

  const openTrash = useCallback(() => {
    setMenu(null)
    setPreviewNode(null)
    setSelectedIds(new Set<string>())
    setAnchorId(null)
    setRenamingId(null)
    setShowTrash(true)
  }, [])

  const exitTrash = useCallback(() => setShowTrash(false), [])

  /* -------------------------------- 选择 / 打开 ------------------------------- */

  const handleItemClick = useCallback(
    (node: VNode, event: ReactMouseEvent<HTMLElement>) => {
      event.stopPropagation()
      const allItems = itemsRef.current
      const anchor = anchorRef.current
      if (event.shiftKey && anchor) {
        const ids = allItems.map((item) => item.id)
        const from = ids.indexOf(anchor)
        const to = ids.indexOf(node.id)
        if (from >= 0 && to >= 0) {
          const [start, end] = from <= to ? [from, to] : [to, from]
          setSelectedIds(new Set(ids.slice(start, end + 1)))
          return
        }
      }
      if (event.metaKey || event.ctrlKey) {
        setSelectedIds((prev) => {
          const next = new Set(prev)
          if (next.has(node.id)) next.delete(node.id)
          else next.add(node.id)
          return next
        })
        setAnchorId(node.id)
        return
      }
      setSelectedIds(new Set([node.id]))
      setAnchorId(node.id)
    },
    [],
  )

  const handleOpen = useCallback(
    (node: VNode) => {
      if (node.kind === 'folder') {
        navigateTo(node.id)
        return
      }
      void vfs.markOpened(node).catch(() => {
        /* 最近打开记录失败不影响打开文件 */
      })
      if (onOpenFile && onOpenFile(node) === true) return
      setPreviewNode(node)
    },
    [navigateTo, onOpenFile],
  )

  const handleItemDoubleClick = useCallback(
    (node: VNode) => {
      handleOpen(node)
    },
    [handleOpen],
  )

  const handleMarqueeSelect = useCallback((ids: string[], append: boolean) => {
    if (!append) {
      setSelectedIds(new Set(ids))
      setAnchorId(ids[0] ?? null)
      return
    }
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) next.add(id)
      return next
    })
  }, [])

  const marquee = useMarqueeSelection({
    containerRef: contentRef,
    onSelect: handleMarqueeSelect,
    enabled: !showTrash && !dragging,
  })

  /* ---------------------------------- 重命名 --------------------------------- */

  const startRename = useCallback((id: string) => {
    const node = itemsRef.current.find((item) => item.id === id)
    if (!node || node.parentId === null) return
    setMenu(null)
    setSelectedIds(new Set([id]))
    setAnchorId(id)
    setRenamingId(id)
  }, [])

  const commitRename = useCallback(async (node: VNode, rawName: string) => {
    setRenamingId(null)
    const name = rawName.trim()
    if (!name || name === node.name) return
    try {
      const next = await vfs.rename(node.id, name)
      if (next.name !== name) toast.info(`已重命名为「${next.name}」（同名自动去重）`)
    } catch (err) {
      toast.error('重命名失败：' + errorMessage(err))
    }
  }, [])

  const cancelRename = useCallback(() => setRenamingId(null), [])

  const handleRenameCommit = useCallback(
    (node: VNode, name: string) => {
      void commitRename(node, name)
    },
    [commitRename],
  )

  /* -------------------------------- 新建 / 删除 ------------------------------ */

  const createFolder = useCallback(async () => {
    setMenu(null)
    resetSearch()
    try {
      const node = await vfs.mkdir(scope, folderId)
      setSelectedIds(new Set([node.id]))
      setAnchorId(node.id)
      setRenamingId(node.id)
    } catch (err) {
      toast.error('新建文件夹失败：' + errorMessage(err))
    }
  }, [scope, folderId, resetSearch])

  const createTextFile = useCallback(async () => {
    if (!canNewText) return
    setMenu(null)
    resetSearch()
    try {
      const node = await vfs.createText(scope, folderId)
      setSelectedIds(new Set([node.id]))
      setAnchorId(node.id)
      setRenamingId(node.id)
    } catch (err) {
      toast.error('新建文本失败：' + errorMessage(err))
    }
  }, [scope, folderId, resetSearch])

  const deleteSelected = useCallback(async () => {
    const selected = selectedIdsRef.current
    const ids = itemsRef.current.filter((node) => selected.has(node.id)).map((node) => node.id)
    if (ids.length === 0) return
    setMenu(null)
    try {
      const snapshots = await vfs.trash(ids)
      setSelectedIds(new Set<string>())
      setAnchorId(null)
      setRenamingId(null)
      const count = ids.length
      toast.success(`已删除 ${count} 项`, {
        action: {
          label: '撤销',
          onClick: async () => {
            try {
              await vfs.restore(snapshots.map((node) => node.id))
              toast.success('已撤销删除')
            } catch (err) {
              toast.error('撤销失败：' + errorMessage(err))
            }
          },
        },
      })
    } catch (err) {
      toast.error('删除失败：' + errorMessage(err))
    }
  }, [])

  const downloadFile = useCallback(async (node: VNode) => {
    if (node.kind !== 'file') return
    try {
      await vfs.download(node)
    } catch (err) {
      toast.error('下载失败：' + errorMessage(err))
    }
  }, [])

  /* ---------------------------------- 上传 ---------------------------------- */

  const openFilePicker = useCallback(() => {
    setMenu(null)
    fileInputRef.current?.click()
  }, [])

  const handleUpload = useCallback(
    async (files: File[] | FileList) => {
      const picked = Array.from(files)
      if (picked.length === 0) return
      setMenu(null)
      resetSearch()
      setUploading(picked.length)
      try {
        const result = await vfs.uploadFiles(scope, folderId, picked)
        const ok = result.created.length
        const failed = result.failed.length
        if (ok > 0 && failed === 0) {
          toast.success(`已上传 ${ok} 个文件`)
        } else if (ok > 0) {
          const names = result.failed.slice(0, 2).map((file) => file.name).join('、')
          toast.error(`已上传 ${ok} 个，${failed} 个失败：${names}${failed > 2 ? ' 等' : ''}`)
        } else {
          toast.error(`上传失败：${result.failed[0]?.error ?? '未知错误'}`)
        }
      } catch (err) {
        toast.error('上传失败：' + errorMessage(err))
      } finally {
        setUploading(null)
      }
    },
    [scope, folderId, resetSearch],
  )

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const picked = event.target.files
      const files = picked ? Array.from(picked) : []
      event.target.value = ''
      if (files.length > 0) void handleUpload(files)
    },
    [handleUpload],
  )

  const pasteImages = useCallback(
    async (blobs: Blob[]) => {
      if (blobs.length === 0) return
      resetSearch()
      setUploading(blobs.length)
      try {
        for (const blob of blobs) await vfs.pasteImage(scope, folderId, blob)
        toast.success(blobs.length === 1 ? '已粘贴图片' : `已粘贴 ${blobs.length} 张图片`)
      } catch (err) {
        toast.error('粘贴图片失败：' + errorMessage(err))
      } finally {
        setUploading(null)
      }
    },
    [scope, folderId, resetSearch],
  )

  // 剪贴板图片：document paste 监听（组件卸载时移除）
  useEffect(() => {
    if (!canPaste) return
    const onPaste = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target)) return
      const blobs = clipboardImages(event)
      if (blobs.length === 0) return
      event.preventDefault()
      void pasteImages(blobs)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [pasteImages, canPaste])

  // 右键「粘贴」：尝试读取剪贴板（图片优先，其次纯文本）
  const pasteFromClipboard = useCallback(async () => {
    if (!canPaste) return
    setMenu(null)
    resetSearch()
    if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
      toast.info('当前环境不支持读取剪贴板，请按 Ctrl+V 粘贴图片')
      return
    }
    try {
      const clipItems = await navigator.clipboard.read()
      let images = 0
      let texts = 0
      for (const item of clipItems) {
        const imageType = item.types.find((type) => type.startsWith('image/'))
        if (imageType) {
          const blob = await item.getType(imageType)
          await vfs.pasteImage(scope, folderId, blob)
          images += 1
          continue
        }
        if (item.types.includes('text/plain')) {
          const blob = await item.getType('text/plain')
          const text = await blob.text()
          if (text.trim()) {
            const firstLine = text.split('\n')[0].trim().replace(/[\\/:*?"<>|]/g, ' ').slice(0, 40)
            await vfs.createText(scope, folderId, firstLine || undefined, text)
            texts += 1
          }
        }
      }
      if (images > 0) toast.success(images === 1 ? '已粘贴图片' : `已粘贴 ${images} 张图片`)
      if (texts > 0) toast.success(texts === 1 ? '已粘贴文本' : `已粘贴 ${texts} 个文本`)
      if (images === 0 && texts === 0) toast.info('剪贴板里没有可粘贴的图片或文本')
    } catch {
      toast.info('无法读取剪贴板，请按 Ctrl+V 粘贴图片')
    }
  }, [scope, folderId, resetSearch])

  /* -------------------------------- 系统拖拽上传 ------------------------------ */

  const handleDragEnter = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!canUpload || !hasFileDrag(event)) return
      event.preventDefault()
      dragDepthRef.current += 1
      setDragActive(true)
    },
    [canUpload],
  )

  const handleDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!canUpload || !hasFileDrag(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      setDragActive(true)
    },
    [canUpload],
  )

  const handleDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasFileDrag(event)) return
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragActive(false)
  }, [])

  const handleDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!canUpload || !hasFileDrag(event)) return
      event.preventDefault()
      dragDepthRef.current = 0
      setDragActive(false)
      const dropped = event.dataTransfer?.files
      if (dropped && dropped.length > 0) void handleUpload(dropped)
    },
    [handleUpload, canUpload],
  )

  /* -------------------------------- 内部拖拽移动 ------------------------------ */

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }))

  const moveSelectionTo = useCallback(
    async (ids: string[], targetFolderId: string | null) => {
      if (ids.length === 0) return
      try {
        const count = await vfs.move(ids, targetFolderId ?? rootId(scope))
        if (count > 0) {
          toast.success(`已移动 ${count} 项`)
          setSelectedIds(new Set<string>())
          setAnchorId(null)
        }
      } catch (err) {
        toast.error('移动失败：' + errorMessage(err))
      }
    },
    [scope],
  )

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const id = String(event.active.id)
    const node = itemsRef.current.find((item) => item.id === id)
    if (!node) return
    cancelDragRef.current = false
    setDragCancelled(false)
    setDragging(true)
    setDragNode(node)
    setMenu(null)
    setSelectedIds((prev) => (prev.has(id) ? prev : new Set([id])))
    setAnchorId(id)
  }, [])

  const handleCancelDrop = useCallback(() => cancelDragRef.current, [])

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDragging(false)
      setDragNode(null)
      setDragCancelled(false)
      const { active, over } = event
      if (!over) return
      const overData = over.data.current as { dropFolderId?: string | null } | undefined
      if (!overData || !('dropFolderId' in overData)) return
      const targetFolderId = overData.dropFolderId ?? null
      if (targetFolderId === folderId) return
      const activeId = String(active.id)
      const selected = selectedIdsRef.current
      const currentItems = itemsRef.current
      const ids = (selected.has(activeId) ? Array.from(selected) : [activeId]).filter((id) =>
        currentItems.some((node) => node.id === id),
      )
      if (ids.length === 0) return
      // 目标本身就在被移动的集合里（拖到自身/选中项上）→ 静默忽略
      if (targetFolderId && ids.includes(targetFolderId)) return
      void moveSelectionTo(ids, targetFolderId)
    },
    [folderId, moveSelectionTo],
  )

  const handleDragCancel = useCallback(() => {
    cancelDragRef.current = false
    setDragging(false)
    setDragNode(null)
    setDragCancelled(false)
  }, [])

  const dragCount = dragNode ? (selectedIds.has(dragNode.id) ? selectedIds.size : 1) : 0

  /* --------------------------------- 右键菜单 -------------------------------- */

  const closeMenu = useCallback(() => setMenu(null), [])

  const handleItemContextMenu = useCallback(
    (node: VNode, event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault()
      event.stopPropagation()
      if (!selectedIdsRef.current.has(node.id)) {
        setSelectedIds(new Set([node.id]))
        setAnchorId(node.id)
      }
      setRenamingId(null)
      setMenu({ x: event.clientX, y: event.clientY, targetId: node.id })
    },
    [],
  )

  const handleBlankClick = useCallback(() => {
    if (marquee.consumeClick()) return
    setMenu(null)
    clearSelection()
  }, [clearSelection, marquee])

  const handleBlankContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault()
      clearSelection()
      setRenamingId(null)
      setMenu({ x: event.clientX, y: event.clientY, targetId: null })
    },
    [clearSelection],
  )

  /* --------------------------------- 键盘操作 -------------------------------- */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const root = rootRef.current
      if (!root) return
      // 焦点落在另一个文件浏览器里时不要越权处理
      const active = document.activeElement
      if (active && active !== document.body && active instanceof HTMLElement) {
        if (!root.contains(active) && active.closest('[data-file-explorer]')) return
      }
      if (previewNode) return
      if (showTrash) return

      // Ctrl/Cmd+F：聚焦搜索框（即使在重命名输入框里也允许）
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
        return
      }

      if (dragging) {
        if (event.key === 'Escape') {
          event.preventDefault()
          cancelDragRef.current = true
          setDragCancelled(true)
        }
        return
      }

      if (menu) {
        if (event.key === 'Escape') setMenu(null)
        return
      }

      if (isTypingTarget(event.target)) return

      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault()
        goBack()
        return
      }
      if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault()
        goForward()
        return
      }

      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'a') {
        if (items.length === 0) return
        event.preventDefault()
        setSelectedIds(new Set(items.map((node) => node.id)))
        setAnchorId(items[0]?.id ?? null)
        return
      }

      if (event.key === 'Escape') {
        if (isFiltering || isFilterInputActive) {
          event.preventDefault()
          resetSearch()
          return
        }
        if (selectedIds.size > 0) {
          event.preventDefault()
          clearSelection()
        }
        return
      }

      if (renamingId) return

      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedIds.size === 0) return
        event.preventDefault()
        void deleteSelected()
        return
      }
      if (event.key === 'F2') {
        if (selectedIds.size !== 1) return
        event.preventDefault()
        const [only] = Array.from(selectedIds)
        if (only) startRename(only)
        return
      }
      if (event.key === 'Enter') {
        if (selectedIds.size !== 1) return
        if (event.target instanceof HTMLElement && (event.target.tagName === 'BUTTON' || event.target.tagName === 'A')) {
          return
        }
        const node = items.find((item) => selectedIds.has(item.id))
        if (!node) return
        event.preventDefault()
        handleOpen(node)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [
    clearSelection,
    deleteSelected,
    dragging,
    goBack,
    goForward,
    handleOpen,
    isFilterInputActive,
    isFiltering,
    items,
    menu,
    previewNode,
    renamingId,
    resetSearch,
    selectedIds,
    showTrash,
    startRename,
  ])

  /* -------------------------------- 视图 / 排序 ------------------------------- */

  const changeView = useCallback(
    (next: ViewMode) => {
      viewTouchedRef.current = true
      setViewMode(next)
      void settingsRepo
        .get()
        .then((settings) =>
          settingsRepo.save({
            ui: { ...settings.ui, viewMode: { ...settings.ui.viewMode, [scope]: next } },
          }),
        )
        .catch(() => {
          /* 偏好保存失败不影响当前视图 */
        })
    },
    [scope],
  )

  const changeSort = useCallback((next: FileSort) => {
    sortTouchedRef.current = true
    setSort(next)
    void settingsRepo
      .get()
      .then((settings) => settingsRepo.save({ ui: { ...settings.ui, fileSort: next } }))
      .catch(() => {
        /* 偏好保存失败不影响当前排序 */
      })
  }, [])

  const sortButtonText = `${SORT_FIELD_LABEL[sort.field]} ${sort.dir === 'asc' ? '↑' : '↓'}`
  const sortActive = sort.field !== vfs.DEFAULT_FILE_SORT.field || sort.dir !== vfs.DEFAULT_FILE_SORT.dir

  const sortMenuItems = useMemo<DropdownMenuItem[]>(() => {
    const fields: FileSortField[] = ['name', 'updatedAt', 'size', 'type']
    return fields.flatMap<DropdownMenuItem>((field, index) => [
      {
        key: `${field}:asc`,
        label: `${SORT_FIELD_LABEL[field]}升序`,
        checked: sort.field === field && sort.dir === 'asc',
        separatorBefore: index > 0,
        hint: '↑',
        onSelect: () => changeSort({ field, dir: 'asc' }),
      },
      {
        key: `${field}:desc`,
        label: `${SORT_FIELD_LABEL[field]}降序`,
        checked: sort.field === field && sort.dir === 'desc',
        hint: '↓',
        onSelect: () => changeSort({ field, dir: 'desc' }),
      },
    ])
  }, [changeSort, sort])

  const handleFilterChange = useCallback((next: FileFilter) => {
    setFilterInput(next)
    if (debounceRef.current) window.clearTimeout(debounceRef.current)
    debounceRef.current = window.setTimeout(() => {
      setFilter(next)
      debounceRef.current = null
    }, SEARCH_DEBOUNCE_MS)
  }, [])

  /* ---------------------------------- 菜单 ---------------------------------- */

  const menuTarget = menu?.targetId ? items.find((node) => node.id === menu.targetId) ?? null : null

  function buildMenuItems(target: VNode | null): ContextMenuItem[] {
    if (!target) {
      const items: ContextMenuItem[] = [
        { label: '新建文件夹', icon: FolderPlus, onClick: () => void createFolder() },
      ]
      if (canNewText) {
        items.push({ label: '新建文本', icon: FilePlus2, onClick: () => void createTextFile() })
      }
      if (canUpload) {
        items.push({ label: '上传文件', icon: Upload, onClick: openFilePicker })
      }
      if (canPaste) {
        items.push({
          label: '粘贴',
          icon: ClipboardPaste,
          shortcut: 'Ctrl+V',
          separatorBefore: true,
          onClick: () => void pasteFromClipboard(),
        })
      }
      return items
    }
    const count = selectedIds.has(target.id) ? selectedIds.size : 1
    return [
      { label: '打开', icon: Eye, shortcut: 'Enter', onClick: () => handleOpen(target) },
      {
        label: '重命名',
        icon: Pencil,
        shortcut: 'F2',
        disabled: count !== 1,
        onClick: () => startRename(target.id),
      },
      {
        label: '下载',
        icon: Download,
        disabled: target.kind !== 'file',
        onClick: () => void downloadFile(target),
      },
      {
        label: count > 1 ? `删除 ${count} 项` : '删除',
        icon: Trash2,
        shortcut: 'Delete',
        danger: true,
        separatorBefore: true,
        onClick: () => void deleteSelected(),
      },
    ]
  }

  /* ----------------------------------- 渲染 ---------------------------------- */

  const content = isLoading ? (
    showSkeleton ? (
      <ExplorerSkeleton />
    ) : null
  ) : loadFailed ? (
    <ExplorerError onRetry={() => setReloadKey((key) => key + 1)} />
  ) : isFiltering && items.length === 0 ? (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        icon={SearchX}
        title="没有找到匹配的文件"
        description="试试更换关键词，或清除类型 / 时间筛选。"
        action={{ label: '清除筛选', icon: X, onClick: resetSearch }}
      />
    </div>
  ) : items.length === 0 ? (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        icon={FolderOpen}
        title="这个文件夹还是空的"
        description={
          canUpload
            ? '这里还没有文件——把文件拖到这里上传，或新建一个文件夹开始整理。'
            : '这里还没有内容——新建一个文件夹或使用上方按钮开始整理。'
        }
        action={
          canUpload
            ? { label: '上传文件', icon: Upload, primary: true, onClick: openFilePicker }
            : actions && actions.length > 0
              ? {
                  label: actions[0].label,
                  icon: actions[0].icon,
                  primary: true,
                  onClick: () =>
                    void actions[0].onClick({ folderId, folderName: currentFolderName }),
                }
              : undefined
        }
        secondaryAction={{
          label: '新建文件夹',
          icon: FolderPlus,
          onClick: () => void createFolder(),
        }}
      />
    </div>
  ) : viewMode === 'list' ? (
    <FileList
      nodes={items}
      selectedIds={selectedIds}
      renamingId={renamingId}
      paths={pathMap}
      scrollRef={contentRef}
      showLocation={isFiltering}
      onItemClick={handleItemClick}
      onItemDoubleClick={handleItemDoubleClick}
      onItemContextMenu={handleItemContextMenu}
      onRenameCommit={handleRenameCommit}
      onRenameCancel={cancelRename}
    />
  ) : (
    <FileGrid
      nodes={items}
      selectedIds={selectedIds}
      renamingId={renamingId}
      paths={pathMap}
      scrollRef={contentRef}
      onItemClick={handleItemClick}
      onItemDoubleClick={handleItemDoubleClick}
      onItemContextMenu={handleItemContextMenu}
      onRenameCommit={handleRenameCommit}
      onRenameCancel={cancelRename}
    />
  )

  return (
    <div
      ref={rootRef}
      data-file-explorer=""
      className={clsx('flex min-h-0 flex-1 flex-col bg-paper', className)}
    >
      {showTrash ? (
        <TrashView scope={scope} onBack={exitTrash} />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={pointerWithin}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
          cancelDrop={handleCancelDrop}
        >
          <div className="flex min-h-0 flex-1 flex-col">
            {/* 工具栏：历史 / 面包屑 / 搜索 / 排序 / 视图 / 新建 / 上传 / 回收站 */}
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-paper px-4 py-2">
              <div
                role="group"
                aria-label="导航历史"
                className="flex items-center gap-0.5 rounded-ctrl border border-line bg-surface p-0.5"
              >
                <HistoryButton icon={ArrowLeft} label="后退" disabled={!canBack} onClick={goBack} />
                <HistoryButton icon={ArrowRight} label="前进" disabled={!canForward} onClick={goForward} />
              </div>

              <Breadcrumb
                nodes={crumbNodes}
                rootLabel={rootLabel}
                onNavigate={navigateTo}
                droppable
              />
              <div className="flex-1" />

              {uploading !== null && (
                <span
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-1.5 rounded-ctrl bg-accentsoft px-2 py-1 text-[11px] text-accent"
                >
                  <Loader2 size={12} className="animate-spin" />
                  上传中 {uploading} 项…
                </span>
              )}

              <div data-search-bar className="w-full sm:w-auto sm:shrink-0">
                <FileSearchBar
                  value={filterInput}
                  onChange={handleFilterChange}
                  inputRef={searchInputRef}
                />
              </div>

              <div data-sort-menu className="shrink-0">
                <DropdownMenu
                  label="排序"
                  icon={ArrowUpDown}
                  variant="button"
                  buttonText={sortButtonText}
                  active={sortActive}
                  items={sortMenuItems}
                  width={200}
                />
              </div>

              <div
                role="group"
                aria-label="视图切换"
                className="flex items-center gap-0.5 rounded-ctrl border border-line bg-surface p-0.5"
              >
                <ViewToggleButton
                  active={viewMode === 'list'}
                  label="列表视图"
                  icon={List}
                  onClick={() => changeView('list')}
                />
                <ViewToggleButton
                  active={viewMode === 'grid'}
                  label="网格视图"
                  icon={LayoutGrid}
                  onClick={() => changeView('grid')}
                />
              </div>

              <ToolButton icon={FolderPlus} label="新建文件夹" onClick={() => void createFolder()} />
              {canNewText && (
                <ToolButton icon={FilePlus2} label="新建文本" onClick={() => void createTextFile()} />
              )}

              {(actions ?? []).map((action) => (
                <ToolButton
                  key={action.label}
                  icon={action.icon ?? FilePlus2}
                  label={action.label}
                  onClick={() => void action.onClick({ folderId, folderName: currentFolderName })}
                />
              ))}

              {canUpload && (
                <button
                  type="button"
                  onClick={openFilePicker}
                  title="上传文件（可多选 / 拖拽 / 粘贴）"
                  aria-label="上传"
                  className="flex h-8 items-center gap-1.5 rounded-ctrl bg-accent px-3 text-[13px] text-white transition hover:brightness-105 focus-ring"
                >
                  <Upload size={14} />
                  <span className="hidden sm:inline">上传</span>
                </button>
              )}

              <button
                type="button"
                onClick={openTrash}
                data-trash-entry
                title={trashCount > 0 ? `回收站（${trashCount} 项）` : '回收站'}
                aria-label="回收站"
                className="relative flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring"
              >
                <Trash2 size={14} />
                <span className="hidden md:inline">回收站</span>
                {trashCount > 0 && (
                  <span
                    data-trash-badge
                    className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-danger px-1 text-[10px] font-medium tabular-nums text-white"
                  >
                    {trashCount > 99 ? '99+' : trashCount}
                  </span>
                )}
              </button>
            </div>

            {/* 搜索结果状态条 */}
            {(isFilterInputActive || isFiltering) && (
              <div
                data-search-status
                role="status"
                className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-accentsoft/40 px-4 py-1.5 text-xs text-muted"
              >
                <Search size={13} className="shrink-0 text-accent" aria-hidden="true" />
                {isFiltering ? (
                  data ? (
                    <span>
                      找到 <span className="font-medium text-ink">{items.length}</span> 项
                    </span>
                  ) : (
                    <span>搜索中…</span>
                  )
                ) : (
                  <span>正在筛选…</span>
                )}
                {isFiltering && filter.query.trim() && (
                  <span className="max-w-[240px] truncate">关键词「{filter.query.trim()}」</span>
                )}
                <div className="flex-1" />
                <button
                  type="button"
                  data-search-clear
                  aria-label="清除搜索条件"
                  onClick={resetSearch}
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-paper hover:text-danger focus-ring"
                >
                  <X size={12} aria-hidden="true" />
                  清除
                </button>
              </div>
            )}

            {/* 内容区：背景点击清空选择、框选多选、支持系统拖拽上传 */}
            <div
              className="relative flex min-h-0 flex-1"
              onDragEnter={handleDragEnter}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            >
              <div
                ref={contentRef}
                data-marquee-container
                className="relative min-h-0 flex-1 overflow-auto bg-paper"
                aria-busy={isLoading}
                onClick={handleBlankClick}
                onContextMenu={handleBlankContextMenu}
                onPointerDown={marquee.onPointerDown}
              >
                {marquee.rect && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute z-10 rounded-[2px] border border-accent bg-accent/10"
                    style={{
                      left: marquee.rect.left,
                      top: marquee.rect.top,
                      width: marquee.rect.width,
                      height: marquee.rect.height,
                    }}
                  />
                )}
                {content}
              </div>

              {dragActive && <DropOverlay folderName={currentFolderName} />}
            </div>
          </div>

          <DragOverlay dropAnimation={null}>
            {dragNode && !dragCancelled ? <FileDragOverlay node={dragNode} count={dragCount} /> : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* 隐藏的上传输入 */}
      {canUpload && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={handleFileInputChange}
        />
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={buildMenuItems(menuTarget)}
          onClose={closeMenu}
        />
      )}

      {previewNode && <PreviewModal node={previewNode} onClose={() => setPreviewNode(null)} />}
    </div>
  )
}

/* --------------------------------- 子组件 --------------------------------- */

function HistoryButton(props: {
  icon: LucideIcon
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  const Icon = props.icon
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      data-history={props.label === '后退' ? 'back' : 'forward'}
      onClick={props.onClick}
      className="flex h-7 w-7 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-paper hover:text-ink focus-ring disabled:cursor-not-allowed disabled:text-muted/30 disabled:hover:bg-transparent"
    >
      <Icon size={15} />
    </button>
  )
}

function ViewToggleButton(props: {
  active: boolean
  label: string
  icon: LucideIcon
  onClick: () => void
}) {
  const Icon = props.icon
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.active}
      onClick={props.onClick}
      className={clsx(
        'flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors focus-ring',
        props.active ? 'bg-accentsoft text-accent' : 'text-muted hover:bg-paper hover:text-ink',
      )}
    >
      <Icon size={15} />
    </button>
  )
}

function ToolButton(props: { icon: LucideIcon; label: string; onClick: () => void }) {
  const Icon = props.icon
  return (
    <button
      type="button"
      onClick={props.onClick}
      title={props.label}
      aria-label={props.label}
      className="flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring"
    >
      <Icon size={14} />
      <span className="hidden md:inline">{props.label}</span>
    </button>
  )
}

function DropOverlay({ folderName }: { folderName: string }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-accentsoft/80 backdrop-blur-[1px]">
      <div className="flex flex-col items-center gap-1.5 rounded-card border-2 border-dashed border-accent bg-surface/95 px-8 py-6 text-center shadow-sm">
        <UploadCloud size={26} strokeWidth={1.6} className="text-accent" />
        <p className="text-sm font-medium text-ink">松开即可上传</p>
        <p className="text-xs text-muted">文件将保存到「{folderName}」</p>
      </div>
    </div>
  )
}

function ExplorerSkeleton() {
  const widths = ['w-2/5', 'w-1/3', 'w-1/2', 'w-1/4', 'w-2/5', 'w-1/3']
  return (
    <div role="status" className="space-y-2 p-4">
      <span className="sr-only">加载中…</span>
      <div aria-hidden="true" className="space-y-2">
        {widths.map((width, index) => (
          <div
            key={index}
            className="flex items-center gap-3 rounded-ctrl border border-line/60 bg-surface/70 px-3 py-2.5"
          >
            <div className="h-5 w-5 shrink-0 animate-pulse rounded bg-line/70" />
            <div className={clsx('h-3.5 animate-pulse rounded bg-line/70', width)} />
          </div>
        ))}
      </div>
    </div>
  )
}

function ExplorerError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-danger/10 text-danger">
        <AlertTriangle size={22} />
      </div>
      <p className="text-sm text-ink">读取文件夹时出错了</p>
      <p className="text-xs text-muted">数据可能暂时不可用，请稍后重试。</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-1 flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 py-1.5 text-[13px] text-ink transition hover:border-accent hover:text-accent focus-ring"
      >
        <RefreshCw size={14} />
        重试
      </button>
    </div>
  )
}
