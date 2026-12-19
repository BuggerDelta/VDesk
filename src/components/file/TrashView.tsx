// 回收站视图（D3）：恢复 / 彻底删除 / 清空，30 天后自动清理
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowLeft, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { FileHit, Scope } from '@/core/types'
import { vfs } from '@/core/fs'
import { toast } from '@/core/store/toast'
import { fmtTime, formatSize, typeLabel } from '@/core/utils/files'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { EmptyState } from '@/components/common/EmptyState'
import { FileIcon } from './FileIcon'

export interface TrashViewProps {
  scope: Scope
  onBack: () => void
  className?: string
}

interface TrashRow extends FileHit {
  deletedAt: number
  childCount: number
}

interface TrashQueryResult {
  rows: TrashRow[]
  error: string | null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 输入框（除 checkbox / radio）内的按键不触发全局快捷键 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (target.tagName === 'TEXTAREA') return true
  if (target.tagName === 'INPUT') {
    const type = (target as HTMLInputElement).type
    return type !== 'checkbox' && type !== 'radio'
  }
  return false
}

/** 回收站：列表 + 多选 + 恢复 / 彻底删除 / 清空 */
export function TrashView({ scope, onBack, className }: TrashViewProps) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set<string>())
  const [anchorId, setAnchorId] = useState<string | null>(null)
  const [pendingPurge, setPendingPurge] = useState<TrashRow[] | null>(null)
  const [pendingEmpty, setPendingEmpty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const allCheckboxRef = useRef<HTMLInputElement>(null)

  const data = useLiveQuery<TrashQueryResult>(async () => {
    try {
      const list = await vfs.trashList(scope)
      const rows = await Promise.all(
        list.map(async (hit) => ({ ...hit, childCount: await vfs.subtreeCount(hit.node.id) })),
      )
      return { rows, error: null }
    } catch (error) {
      console.error('[TrashView] 读取回收站失败', error)
      return { rows: [], error: errorMessage(error) }
    }
  }, [scope, reloadKey])

  const rows = useMemo<TrashRow[]>(() => data?.rows ?? [], [data])
  const loadError = data?.error ?? null
  const loading = data === undefined

  const allSelected = rows.length > 0 && selectedIds.size === rows.length
  const someSelected = selectedIds.size > 0 && !allSelected

  useEffect(() => {
    if (allCheckboxRef.current) allCheckboxRef.current.indeterminate = someSelected
  }, [someSelected])

  // 数据刷新后剔除已经不存在的选中项（恢复 / 删除后）
  useEffect(() => {
    if (data === undefined) return
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const valid = new Set(data.rows.map((row) => row.node.id))
      const next = new Set<string>()
      for (const id of prev) if (valid.has(id)) next.add(id)
      return next.size === prev.size ? prev : next
    })
  }, [data])

  const clearSelection = () => {
    setSelectedIds(new Set<string>())
    setAnchorId(null)
  }

  const selectAll = () => {
    setSelectedIds(new Set(rows.map((row) => row.node.id)))
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const onRowClick = (event: ReactMouseEvent<HTMLTableRowElement>, id: string) => {
    if (event.shiftKey && anchorId) {
      const start = rows.findIndex((row) => row.node.id === anchorId)
      const end = rows.findIndex((row) => row.node.id === id)
      if (start >= 0 && end >= 0) {
        const from = Math.min(start, end)
        const to = Math.max(start, end)
        setSelectedIds((prev) => {
          const next = new Set(prev)
          for (let index = from; index <= to; index += 1) next.add(rows[index].node.id)
          return next
        })
        return
      }
    }
    if (event.ctrlKey || event.metaKey) {
      toggleSelect(id)
      setAnchorId(id)
      return
    }
    setSelectedIds(new Set([id]))
    setAnchorId(id)
  }

  const selectedRows = useMemo(
    () => rows.filter((row) => selectedIds.has(row.node.id)),
    [rows, selectedIds],
  )

  const restoreRows = async (targets: TrashRow[]) => {
    if (busy || targets.length === 0) return
    setBusy(true)
    try {
      await vfs.restore(targets.map((row) => row.node.id))
      toast.success(`已恢复 ${targets.length} 项`)
      setSelectedIds(new Set<string>())
      setAnchorId(null)
    } catch (error) {
      toast.error(`恢复失败：${errorMessage(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const purgeRows = async () => {
    const targets = pendingPurge ?? []
    if (busy || targets.length === 0) return
    setBusy(true)
    try {
      await vfs.purge(targets.map((row) => row.node.id))
      toast.success(`已彻底删除 ${targets.length} 项`)
      setSelectedIds(new Set<string>())
      setAnchorId(null)
    } catch (error) {
      toast.error(`删除失败：${errorMessage(error)}`)
    } finally {
      setBusy(false)
      setPendingPurge(null)
    }
  }

  const emptyAll = async () => {
    if (busy) return
    setBusy(true)
    try {
      const count = await vfs.emptyTrash(scope)
      toast.success(count > 0 ? `已清空回收站（${count} 项）` : '回收站已经是空的')
      setSelectedIds(new Set<string>())
      setAnchorId(null)
    } catch (error) {
      toast.error(`清空失败：${errorMessage(error)}`)
    } finally {
      setBusy(false)
      setPendingEmpty(false)
    }
  }

  // Delete 彻底删除（带确认）、Ctrl+A 全选、Esc 清空选择
  // 用捕获阶段拦截，避免 FileExplorer 的全局 Delete / Ctrl+A 同时生效。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (pendingPurge || pendingEmpty) return
      if (isTypingTarget(event.target)) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        event.stopPropagation()
        selectAll()
        return
      }
      if (event.key === 'Delete') {
        event.preventDefault()
        event.stopPropagation()
        if (selectedIds.size > 0 && !busy) {
          setPendingPurge(rows.filter((row) => selectedIds.has(row.node.id)))
        }
        return
      }
      if (event.key === 'Escape' && selectedIds.size > 0) {
        event.preventDefault()
        event.stopPropagation()
        clearSelection()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, selectedIds, pendingPurge, pendingEmpty, busy])

  const purgePreview = useMemo(() => {
    if (!pendingPurge) return ''
    const names = pendingPurge.slice(0, 3).map((row) => `「${row.node.name}」`).join('、')
    return pendingPurge.length > 3 ? `${names} 等 ${pendingPurge.length} 项` : names
  }, [pendingPurge])

  const toolbar = (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-paper px-4 py-2">
      <button
        type="button"
        onClick={onBack}
        aria-label="返回资料夹"
        title="返回资料夹"
        className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        返回资料夹
      </button>

      <div className="ml-1 flex min-w-0 items-baseline gap-2">
        <h2 className="serif text-base font-semibold text-ink">回收站</h2>
        <span className="shrink-0 text-[12px] tabular-nums text-muted">
          {loading ? '载入中…' : `共 ${rows.length} 项`}
        </span>
        {selectedIds.size > 0 && (
          <span className="shrink-0 rounded bg-accentsoft px-1.5 py-0.5 text-[11px] text-accent">
            已选 {selectedIds.size} 项
          </span>
        )}
      </div>

      <div className="flex-1" />

      <span className="hidden shrink-0 text-[11px] text-muted xl:inline">删除的文件 30 天后自动清理</span>

      {busy && <Loader2 size={14} className="animate-spin text-muted" aria-label="处理中" />}

      {selectedIds.size > 0 && (
        <>
          <button
            type="button"
            onClick={() => void restoreRows(selectedRows)}
            disabled={busy}
            aria-label="恢复选中项"
            title="恢复选中项"
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[13px] text-accent transition-colors hover:border-accent hover:bg-accentsoft focus-ring disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw size={14} aria-hidden="true" />
            恢复选中
          </button>
          <button
            type="button"
            onClick={() => setPendingPurge(selectedRows)}
            disabled={busy}
            aria-label="彻底删除选中项"
            title="彻底删除选中项"
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-danger/40 bg-surface px-2.5 text-[13px] text-danger transition-colors hover:bg-danger/10 focus-ring disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 size={14} aria-hidden="true" />
            彻底删除选中
          </button>
        </>
      )}

      <button
        type="button"
        onClick={() => setPendingEmpty(true)}
        disabled={busy || rows.length === 0 || loading}
        aria-label="清空回收站"
        title="清空回收站"
        className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-danger/40 bg-surface px-2.5 text-[13px] text-danger transition-colors hover:bg-danger/10 focus-ring disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Trash2 size={14} aria-hidden="true" />
        清空回收站
      </button>
    </div>
  )

  return (
    <div
      data-trash-view=""
      aria-busy={loading || busy}
      className={clsx('flex min-h-0 flex-1 flex-col bg-paper', className)}
    >
      {toolbar}

      {loading ? (
        <div className="min-h-0 flex-1 overflow-hidden p-4" role="status" aria-live="polite">
          <span className="sr-only">回收站载入中…</span>
          <div aria-hidden="true" className="space-y-2">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="h-9 animate-pulse rounded-ctrl bg-line/50" />
            ))}
          </div>
        </div>
      ) : loadError ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="flex max-w-md flex-col items-center gap-3 rounded-card border border-danger/30 bg-surface px-6 py-5 text-center shadow-sm">
            <p className="text-sm font-medium text-danger">读取回收站失败</p>
            <p className="text-xs leading-relaxed text-muted">{loadError}</p>
            <button
              type="button"
              onClick={() => setReloadKey((key) => key + 1)}
              className="rounded-ctrl border border-line bg-surface px-3 py-1.5 text-xs text-ink transition hover:border-accent hover:text-accent focus-ring"
            >
              重试
            </button>
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyState
            icon={Trash2}
            title="回收站是空的"
            description="删除的文件会先放到这里，30 天后自动清理。"
            action={{ label: '返回资料夹', icon: ArrowLeft, onClick: onBack }}
          />
        </div>
      ) : (
        <div
          className="min-h-0 flex-1 overflow-auto bg-paper"
          onClick={(event) => {
            if (event.target === event.currentTarget) clearSelection()
          }}
        >
          <table className="w-full min-w-[840px] border-collapse text-left">
            <thead className="sticky top-0 z-10 bg-paper/95 backdrop-blur">
              <tr className="border-b border-line text-[11px] text-muted">
                <th scope="col" className="w-10 py-2 pl-4 pr-1 font-medium">
                  <input
                    ref={allCheckboxRef}
                    type="checkbox"
                    checked={allSelected}
                    onChange={() => (allSelected ? clearSelection() : selectAll())}
                    aria-label={allSelected ? '取消全选' : '全选'}
                    className="h-3.5 w-3.5 cursor-pointer accent-accent"
                  />
                </th>
                <th scope="col" className="py-2 pr-3 font-medium">
                  名称
                </th>
                <th scope="col" className="py-2 pr-3 font-medium">
                  原位置
                </th>
                <th scope="col" className="w-[132px] py-2 pr-3 font-medium">
                  类型 / 大小
                </th>
                <th scope="col" className="w-[140px] py-2 pr-3 font-medium">
                  删除时间
                </th>
                <th scope="col" className="w-[176px] py-2 pr-4 text-right font-medium">
                  操作
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const node = row.node
                const selected = selectedIds.has(node.id)
                const originalPath =
                  row.path.length > 1 ? row.path.slice(1).map((item) => item.name).join(' / ') : '根目录'
                const sizeText = node.kind === 'file' ? formatSize(node.size) : ''
                return (
                  <tr
                    key={node.id}
                    data-node-id={node.id}
                    aria-selected={selected}
                    onClick={(event) => onRowClick(event, node.id)}
                    className={clsx(
                      'cursor-default border-b border-line/70 transition-colors',
                      selected ? 'bg-accentsoft/70' : 'hover:bg-paper',
                    )}
                  >
                    <td
                      className={clsx(
                        'w-10 border-l-2 py-2 pl-4 pr-1',
                        selected ? 'border-accent' : 'border-transparent',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => toggleSelect(node.id)}
                        onClick={(event) => event.stopPropagation()}
                        aria-label={`选择 ${node.name}`}
                        className="h-3.5 w-3.5 cursor-pointer accent-accent"
                      />
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <FileIcon node={node} size={17} className={selected ? 'text-accent' : undefined} />
                        <span className="truncate text-[13px] text-ink" title={node.name}>
                          {node.name}
                        </span>
                        {node.kind === 'folder' && (
                          <span className="shrink-0 rounded bg-paper px-1 py-0.5 text-[10px] text-muted">
                            含 {row.childCount} 项
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="max-w-[240px] py-2 pr-3">
                      <span className="block truncate text-[12px] text-muted" title={originalPath}>
                        {originalPath}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-[12px] text-muted">
                      <span className="truncate">
                        {typeLabel(node)}
                        {sizeText && sizeText !== '-' ? ` · ${sizeText}` : ''}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-[12px] tabular-nums text-muted">{fmtTime(row.deletedAt)}</td>
                    <td className="py-2 pr-4">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            void restoreRows([row])
                          }}
                          disabled={busy}
                          aria-label={`恢复 ${node.name}`}
                          title="恢复"
                          className="flex h-7 items-center gap-1 rounded-ctrl px-2 text-[12px] text-accent transition-colors hover:bg-accentsoft focus-ring disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <RotateCcw size={13} aria-hidden="true" />
                          恢复
                        </button>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            setPendingPurge([row])
                          }}
                          disabled={busy}
                          aria-label={`彻底删除 ${node.name}`}
                          title="彻底删除"
                          className="flex h-7 items-center gap-1 rounded-ctrl px-2 text-[12px] text-muted transition-colors hover:bg-danger/10 hover:text-danger focus-ring disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          彻底删除
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!pendingPurge && pendingPurge.length > 0}
        title={pendingPurge && pendingPurge.length > 1 ? `彻底删除 ${pendingPurge.length} 项？` : '彻底删除这个项目？'}
        message={pendingPurge ? `${purgePreview} 将被永久删除，无法恢复。` : undefined}
        confirmLabel="彻底删除"
        cancelLabel="取消"
        danger
        onConfirm={() => void purgeRows()}
        onCancel={() => setPendingPurge(null)}
      />

      <ConfirmDialog
        open={pendingEmpty}
        title="清空回收站？"
        message={`回收站中的 ${rows.length} 项将被永久删除，无法恢复。`}
        confirmLabel="清空回收站"
        cancelLabel="取消"
        danger
        onConfirm={() => void emptyAll()}
        onCancel={() => setPendingEmpty(false)}
      />
    </div>
  )
}
