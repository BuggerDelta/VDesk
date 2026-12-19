// 文件预览弹窗：图片（缩放 / 平移 / 旋转）、文本（可直接编辑并保存）、PDF、其它类型
// 依赖 core 层已提供的 useBlobUrl / vfs.download / vfs.updateText / toast
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, Download, FileQuestion, Loader2, RefreshCw, X } from 'lucide-react'
import clsx from 'clsx'
import type { VNode } from '@/core/types'
import { db } from '@/core/db/schema'
import { vfs } from '@/core/fs'
import { toast } from '@/core/store/toast'
import { useBlobUrl } from '@/core/hooks/useBlobUrl'
import { formatSize, isImageNode, isPdfNode, isTextNode, typeLabel } from '@/core/utils/files'
import { EmptyState } from '@/components/common/EmptyState'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { FileIcon } from './FileIcon'
import { ImageZoom } from './ImageZoom'

/** 图片 / PDF 预览区不超过 76vh，同时给 90vh 内的弹窗头部留出空间 */
const PDF_HEIGHT = 'min(76vh, calc(90vh - 56px))'
/** 文本编辑区：头部 56 + 底部状态栏 36 */
const TEXT_HEIGHT = 'min(72vh, calc(90vh - 92px))'

const ICON_BUTTON =
  'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-ctrl text-muted transition hover:bg-paper hover:text-ink focus-ring disabled:cursor-not-allowed disabled:opacity-35'

export interface PreviewModalProps {
  node: VNode
  onClose: () => void
  /** 文本保存成功后的回调（父级可据此刷新列表 / 更新本地节点） */
  onSaved?: (node: VNode) => void
}

type ContentKind = 'image' | 'pdf' | 'text' | 'unsupported'

function contentKindOf(node: VNode): ContentKind {
  if (node.kind !== 'file') return 'unsupported'
  if (isTextNode(node) || node.text !== undefined) return 'text'
  if (isImageNode(node)) return 'image'
  if (isPdfNode(node)) return 'pdf'
  return 'unsupported'
}

export function PreviewModal({ node, onClose, onSaved }: PreviewModalProps) {
  const kind = contentKindOf(node)
  const isText = kind === 'text'
  const canDownload = node.kind === 'file'

  // —— 文本编辑状态 ——
  const [draft, setDraft] = useState(node.text ?? '')
  const [baseline, setBaseline] = useState(node.text ?? '')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [justSaved, setJustSaved] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [downloading, setDownloading] = useState(false)
  /** 重新挂载 blob 读取逻辑（错误态「重试」用） */
  const [blobKey, setBlobKey] = useState(0)

  const dirty = isText && draft !== baseline
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const draftRef = useRef(draft)
  draftRef.current = draft
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // 切换文件时重置编辑状态
  useEffect(() => {
    setDraft(node.text ?? '')
    setBaseline(node.text ?? '')
    setSaveError(null)
    setJustSaved(false)
  }, [node.id, node.text])

  // 弹窗打开期间锁定页面滚动
  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  const save = useCallback(async () => {
    if (!isText || saving || !dirtyRef.current) return
    setSaving(true)
    setSaveError(null)
    try {
      const saved = await vfs.updateText(node.id, draftRef.current)
      if (!mountedRef.current) return
      setBaseline(draftRef.current)
      setJustSaved(true)
      toast.success('已保存')
      onSaved?.(saved)
      window.setTimeout(() => {
        if (mountedRef.current) setJustSaved(false)
      }, 2000)
    } catch (error) {
      if (!mountedRef.current) return
      const message = error instanceof Error ? error.message : String(error)
      setSaveError(message)
      toast.error(`保存失败：${message}`)
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }, [isText, saving, node.id, onSaved])

  const requestClose = useCallback(() => {
    if (dirtyRef.current && !saving) {
      setConfirmOpen(true)
      return
    }
    onClose()
  }, [saving, onClose])

  // Esc 关闭（未保存时先确认；确认对话框打开时交给它处理）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || confirmOpen) return
      requestClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmOpen, requestClose])

  // Ctrl / Cmd + S 保存文本
  useEffect(() => {
    if (!isText) return
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      void save()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isText, save])

  const download = useCallback(async () => {
    if (downloading) return
    setDownloading(true)
    try {
      await vfs.download(node)
    } catch (error) {
      toast.error(error instanceof Error ? `下载失败：${error.message}` : '下载失败')
    } finally {
      if (mountedRef.current) setDownloading(false)
    }
  }, [downloading, node])

  const retryBlob = useCallback(() => setBlobKey((key) => key + 1), [])

  // 文本大小随编辑实时更新；其它类型直接用节点上缓存的 size
  const draftBytes = useMemo(() => (isText ? new Blob([draft]).size : undefined), [isText, draft])
  const sizeValue = isText ? draftBytes : node.size
  const metaSize = sizeValue !== undefined ? formatSize(sizeValue) : ''
  const lineCount = draft === '' ? 1 : draft.split('\n').length

  return createPortal(
    <>
      <div
        className={clsx(
          'fixed inset-0 flex items-center justify-center bg-ink/40 p-6 backdrop-blur-[1px]',
          confirmOpen ? 'z-[50]' : 'z-[70]',
        )}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) requestClose()
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`预览：${node.name}`}
          className="flex max-h-[90vh] w-full max-w-[1100px] flex-col overflow-hidden rounded-card border border-line bg-surface shadow-2xl animate-fade-up"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {/* 头部：图标 + 名称 + 类型 / 大小 + 保存状态 + 下载 + 关闭 */}
          <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-ctrl bg-paper">
              <FileIcon node={node} size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="truncate text-sm font-medium text-ink" title={node.name}>
                  {node.name}
                </h2>
                {isText && (
                  <span className="shrink-0">
                    {saving ? (
                      <span className="flex items-center gap-1 text-[11px] text-muted" role="status">
                        <Loader2 size={12} className="animate-spin" />
                        保存中…
                      </span>
                    ) : saveError ? (
                      <span className="flex items-center gap-1 text-[11px] text-danger" role="alert">
                        保存失败
                        <button
                          type="button"
                          onClick={() => void save()}
                          className="underline underline-offset-2 transition hover:text-ink focus-ring"
                        >
                          重试
                        </button>
                      </span>
                    ) : dirty ? (
                      <span
                        className="flex items-center gap-1 text-[11px] text-warning"
                        title="按 Ctrl / Cmd + S 保存"
                      >
                        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-warning" />
                        未保存
                      </span>
                    ) : justSaved ? (
                      <span className="flex items-center gap-1 text-[11px] text-success">
                        <Check size={12} />
                        已保存
                      </span>
                    ) : null}
                  </span>
                )}
              </div>
              <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted">
                <span className="shrink-0">{typeLabel(node)}</span>
                {metaSize && (
                  <>
                    <span aria-hidden="true" className="shrink-0">
                      ·
                    </span>
                    <span className="shrink-0">{metaSize}</span>
                  </>
                )}
              </p>
            </div>
            {isText && dirty && !saving && (
              <button
                type="button"
                onClick={() => void save()}
                className="hidden h-8 shrink-0 items-center rounded-ctrl bg-accent px-3 text-xs text-white transition hover:brightness-105 focus-ring sm:inline-flex"
              >
                保存
              </button>
            )}
            <button
              type="button"
              onClick={() => void download()}
              disabled={!canDownload || downloading}
              aria-label="下载"
              title="下载"
              className={ICON_BUTTON}
            >
              {downloading ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
            </button>
            <button
              type="button"
              onClick={requestClose}
              aria-label="关闭"
              title="关闭（Esc）"
              className={ICON_BUTTON}
            >
              <X size={16} />
            </button>
          </header>

          {/* 内容区 */}
          <div className="min-h-0 flex-1 overflow-hidden bg-paper">
            {kind === 'image' && (
              <BlobPreview key={blobKey} node={node} onRetry={retryBlob}>
                {(url, reportError) => (
                  <ImageZoom
                    url={url}
                    alt={node.name}
                    size={node.size}
                    onError={() => reportError('图片解码失败或文件已损坏')}
                  />
                )}
              </BlobPreview>
            )}

            {kind === 'pdf' && (
              <BlobPreview key={blobKey} node={node} onRetry={retryBlob}>
                {(url) => (
                  <iframe
                    src={url}
                    title={`PDF 预览：${node.name}`}
                    style={{ height: PDF_HEIGHT }}
                    className="block w-full border-0 bg-paper"
                  />
                )}
              </BlobPreview>
            )}

            {kind === 'text' && (
              <textarea
                autoFocus
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value)
                  setJustSaved(false)
                  if (saveError) setSaveError(null)
                }}
                spellCheck={false}
                aria-label={`编辑 ${node.name}`}
                placeholder="（空文件）"
                style={{ height: TEXT_HEIGHT }}
                className="block w-full resize-none border-0 bg-transparent p-6 font-mono text-[13px] leading-relaxed text-ink outline-none placeholder:text-muted/70"
              />
            )}

            {kind === 'unsupported' && (
              <div className="flex min-h-[42vh] items-center justify-center">
                <EmptyState
                  icon={FileQuestion}
                  title="该类型暂不支持预览"
                  description={`${typeLabel(node)}${metaSize ? ' · ' + metaSize : ''}，下载后可用本地应用打开`}
                  action={{
                    label: '下载文件',
                    icon: Download,
                    primary: true,
                    onClick: () => void download(),
                  }}
                />
              </div>
            )}
          </div>

          {/* 文本状态栏 */}
          {isText && (
            <footer className="flex h-9 shrink-0 items-center justify-between gap-3 border-t border-line bg-paper/60 px-4 text-[11px] text-muted">
              <span className="tabular-nums">
                {lineCount} 行 · {draft.length} 字符
              </span>
              <span>Ctrl / Cmd + S 保存 · Esc 关闭</span>
            </footer>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="放弃未保存的修改？"
        message="当前文本修改尚未保存，关闭预览后将丢失这些修改。"
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        danger
        onConfirm={() => {
          setConfirmOpen(false)
          onClose()
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>,
    document.body,
  )
}

/**
 * blob 读取 + 加载 / 错误 / 重试三态。
 * useBlobUrl 无法区分「加载中」与「记录不存在」，这里额外校验一次 blob 是否存在。
 * `key` 变化（重试）时会重新挂载并重新读取。
 */
function BlobPreview(props: {
  node: VNode
  onRetry: () => void
  children: (url: string, reportError: (message?: string) => void) => ReactNode
}) {
  const { node, onRetry, children } = props
  const url = useBlobUrl(node.blobId)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(node.blobId ? 'loading' : 'error')
  const [message, setMessage] = useState(node.blobId ? '' : '文件内容不存在或已被删除')

  const reportError = useCallback((next?: string) => {
    setMessage(next ?? '读取文件内容失败，请重试')
    setStatus('error')
  }, [])

  useEffect(() => {
    if (!node.blobId) {
      setMessage('文件内容不存在或已被删除')
      setStatus('error')
      return
    }
    let alive = true
    setStatus('loading')
    db.blobs
      .get(node.blobId)
      .then((row) => {
        if (!alive) return
        if (!row) {
          setMessage('文件内容不存在或已被删除')
          setStatus('error')
        }
      })
      .catch(() => {
        if (alive) {
          setMessage('读取文件内容失败，请重试')
          setStatus('error')
        }
      })
    return () => {
      alive = false
    }
  }, [node.blobId])

  useEffect(() => {
    if (url) setStatus('ready')
  }, [url])

  if (status === 'error') {
    return (
      <div className="flex min-h-[42vh] items-center justify-center">
        <EmptyState
          icon={FileQuestion}
          title="无法读取文件内容"
          description={message}
          action={{ label: '重试', icon: RefreshCw, primary: true, onClick: onRetry }}
        />
      </div>
    )
  }

  if (!url) return <BlobLoading />

  return <>{children(url, reportError)}</>
}

/** 加载态：延迟 200ms 出现，避免一闪而过 */
function BlobLoading() {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 200)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <div className="flex min-h-[42vh] items-center justify-center" role="status" aria-live="polite">
      {visible && (
        <span className="flex items-center gap-2 text-xs text-muted">
          <Loader2 size={15} className="animate-spin" />
          正在载入…
        </span>
      )}
    </div>
  )
}
