// 全局搜索面板（docs/01 V5 / docs/05 §7）：Ctrl+K 唤起，跨资料夹、试卷、题目、笔记检索。
// 文件 / 文件夹跳回资料夹并定位；试卷 / 笔记直接进详情；题目在面板内预览并可跳到所属试卷。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import {
  CornerDownLeft, FileQuestion, FileText, Folder, Loader2, NotebookPen, Search, X, type LucideIcon,
} from 'lucide-react'
import clsx from 'clsx'
import { Modal } from '@/components/common/Modal'
import { WrongQuestionView } from '@/components/wrongbook/WrongQuestionView'
import { kvRepo } from '@/core/db/repos'
import { buildSearchIndex, recentToHits, searchAll, type SearchHit, type SearchIndex, type SearchKind } from '@/core/search'

const SECTIONS: Array<{ key: string; label: string; kinds: SearchKind[] }> = [
  { key: 'resource', label: '资料夹', kinds: ['folder', 'file'] },
  { key: 'paper', label: '试卷', kinds: ['paper'] },
  { key: 'question', label: '题目', kinds: ['question'] },
  { key: 'note', label: '笔记', kinds: ['note'] },
]

const KIND_META: Record<SearchKind, { tone: string; icon: LucideIcon }> = {
  folder: { tone: 'bg-warnsoft text-warning', icon: Folder },
  file: { tone: 'bg-insoft text-blue', icon: FileText },
  paper: { tone: 'bg-accentsoft text-accent', icon: FileText },
  question: { tone: 'bg-successsoft text-success', icon: FileQuestion },
  note: { tone: 'bg-violetsoft text-violet', icon: NotebookPen },
}

function KindBadge({ kind }: { kind: SearchKind }) {
  const meta = KIND_META[kind]
  const Icon = meta.icon
  return (
    <span className={clsx('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', meta.tone)}>
      <Icon size={14} strokeWidth={1.9} />
    </span>
  )
}

export interface GlobalSearchProps {
  open: boolean
  onClose: () => void
}

export function GlobalSearch({ open, onClose }: GlobalSearchProps) {
  const navigate = useNavigate()
  const [index, setIndex] = useState<SearchIndex | null>(null)
  const [recent, setRecent] = useState<SearchHit[]>([])
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<SearchHit | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // 打开时加载索引与最近打开；关闭时复位
  useEffect(() => {
    if (!open) return
    let alive = true
    setQuery('')
    setActive(0)
    setError(null)
    setLoading(true)
    setPreview(null)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30)
    void (async () => {
      try {
        const [built, recents] = await Promise.all([buildSearchIndex(), kvRepo.recent()])
        if (!alive) return
        setIndex(built)
        setRecent(recentToHits(built, recents))
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : '加载搜索索引失败')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [open])

  const results = useMemo<SearchHit[]>(() => {
    if (!index) return []
    if (!query.trim()) return recent
    return searchAll(index, query)
  }, [index, query, recent])

  const sections = useMemo(() => {
    const buckets = new Map<string, SearchHit[]>()
    for (const hit of results) {
      const section = SECTIONS.find((item) => item.kinds.includes(hit.kind))
      if (!section) continue
      const rows = buckets.get(section.key)
      if (rows) rows.push(hit)
      else buckets.set(section.key, [hit])
    }
    const list: Array<{ key: string; label: string; hits: SearchHit[] }> = []
    for (const section of SECTIONS) {
      const rows = buckets.get(section.key)
      if (rows && rows.length > 0) list.push({ key: section.key, label: section.label, hits: rows })
    }
    return list
  }, [results])

  const flat = useMemo(() => sections.flatMap((section) => section.hits), [sections])

  // 查询变化时回到第一条
  useEffect(() => {
    setActive(0)
  }, [query, index])

  // 结果变化时避免 active 越界
  useEffect(() => {
    if (active <= flat.length - 1) return
    setActive(flat.length > 0 ? flat.length - 1 : 0)
  }, [active, flat.length])

  // 键盘选中项跟随滚动
  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector('[data-search-item="' + active + '"]')
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  // Esc 关闭（题目预览打开时交给弹层自己处理）
  useEffect(() => {
    if (!open || preview) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, preview, onClose])

  const openHit = useCallback(
    (hit: SearchHit) => {
      if (hit.kind === 'question') {
        setPreview(hit)
        return
      }
      if (hit.kind === 'folder') {
        navigate('/resource?folder=' + encodeURIComponent(hit.id))
      } else if (hit.kind === 'file') {
        const params = new URLSearchParams({ focus: hit.id })
        const parentId = hit.node ? hit.node.parentId : null
        if (parentId && !parentId.startsWith('root:')) params.set('folder', parentId)
        navigate('/resource?' + params.toString())
      } else if (hit.kind === 'paper') {
        navigate('/paper/' + hit.id)
      } else if (hit.kind === 'note') {
        navigate('/note/' + hit.id)
      }
      onClose()
    },
    [navigate, onClose],
  )

  const openPaper = useCallback(() => {
    if (!preview || !preview.paperId) return
    const paperId = preview.paperId
    setPreview(null)
    onClose()
    navigate('/paper/' + paperId)
  }, [preview, navigate, onClose])

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (flat.length === 0) return
      setActive((prev) => (prev + 1) % flat.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (flat.length === 0) return
      setActive((prev) => (prev - 1 + flat.length) % flat.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const hit = flat[active]
      if (hit) openHit(hit)
    }
  }

  if (!open) return null

  const previewQuestion = preview ? preview.question : undefined

  return createPortal(
    <div
      data-global-search
      className="fixed inset-0 z-[60] flex items-start justify-center bg-ink/40 p-4 pt-[12vh] backdrop-blur-[1px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索"
        className="flex max-h-[72vh] w-full max-w-[680px] flex-col overflow-hidden rounded-card border border-line bg-surface shadow-2xl animate-fade-up"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
          <Search size={16} className="shrink-0 text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜索资料、试卷、题目、笔记…"
            aria-label="搜索关键词"
            className="h-6 min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-muted/70"
          />
          {loading && <Loader2 size={15} className="shrink-0 animate-spin text-muted" />}
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭搜索"
            className="shrink-0 rounded-lg p-1 text-muted transition hover:bg-paper hover:text-ink focus-ring"
          >
            <X size={15} />
          </button>
        </div>

        <div ref={listRef} className="min-h-[140px] flex-1 overflow-auto py-1">
          {error && <p className="px-4 py-3 text-xs text-danger">{error}</p>}
          {!error && loading && index === null && <p className="px-4 py-3 text-xs text-muted">正在加载搜索索引…</p>}
          {!error && index !== null && flat.length === 0 && (
            <div className="px-4 py-8 text-center text-xs leading-relaxed text-muted">
              {query.trim() ? '没有找到「' + query.trim() + '」相关的内容' : '输入关键词，搜索资料夹文件、试卷、题目与笔记。'}
            </div>
          )}
          {!error &&
            sections.map((section) => (
              <div key={section.key}>
                <p className="px-4 pb-1 pt-2 text-[11px] font-medium text-muted/80">{section.label}</p>
                {section.hits.map((hit) => {
                  const index = flat.indexOf(hit)
                  return (
                    <button
                      key={hit.kind + ':' + hit.id}
                      type="button"
                      data-search-item={index}
                      onMouseMove={() => setActive(index)}
                      onClick={() => openHit(hit)}
                      className={clsx(
                        'flex w-full items-center gap-3 px-4 py-2 text-left transition',
                        index === active ? 'bg-accentsoft/70' : 'hover:bg-paper',
                      )}
                    >
                      <KindBadge kind={hit.kind} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] leading-5 text-ink">{hit.title}</span>
                        <span className="block truncate text-[11px] leading-4 text-muted">{hit.subtitle}</span>
                      </span>
                      {index === active && <CornerDownLeft size={13} className="shrink-0 text-muted" />}
                    </button>
                  )
                })}
              </div>
            ))}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-line px-4 py-2 text-[11px] text-muted">
          <span>↑↓ 选择 · Enter 打开 · Esc 关闭</span>
          <span>{query.trim() ? '共 ' + flat.length + ' 条结果' : 'Ctrl+K 随时唤起'}</span>
        </div>
      </div>

      {previewQuestion && (
        <Modal
          open
          onClose={() => setPreview(null)}
          title="题目预览"
          description={preview ? preview.subtitle : undefined}
          width={620}
          footer={
            <>
              {preview && preview.paperId && (
                <button
                  type="button"
                  onClick={openPaper}
                  className="rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 focus-ring"
                >
                  打开所属试卷
                </button>
              )}
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm transition hover:bg-paper focus-ring"
              >
                关闭
              </button>
            </>
          }
        >
          <div className="px-5 py-4">
            <WrongQuestionView question={previewQuestion} showAnswer />
          </div>
        </Modal>
      )}
    </div>,
    document.body,
  )
}
