// 非选择题作答图片：拍照 / 上传（压缩后存 IndexedDB blob）+ 缩略图预览 / 删除
// 图片引用以 blobId 形式保存在 AttemptAnswer.images（string[]），题目内保持原顺序
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Camera, ImagePlus, Loader2, X } from 'lucide-react'
import clsx from 'clsx'
import { nodesRepo } from '@/core/db/repos/nodes'
import { useBlobUrl } from '@/core/hooks/useBlobUrl'
import { compressImage } from '@/core/utils/files'
import { toast } from '@/core/store/toast'

/** 单题最多保留的作答图片数 */
export const MAX_ANSWER_IMAGES = 6

type ThumbSize = 'sm' | 'md'

const THUMB_CLASS: Record<ThumbSize, string> = {
  sm: 'h-14 w-14',
  md: 'h-16 w-16',
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface BlobThumbProps {
  blobId: string
  /** 缩略图容器的 data-* 标记（作答区 data-answer-image / 结果页 data-result-answer-image） */
  dataAttribute: string
  index: number
  size: ThumbSize
  onPreview: (url: string) => void
  onRemove?: () => void
}

function BlobThumb({ blobId, dataAttribute, index, size, onPreview, onRemove }: BlobThumbProps) {
  const url = useBlobUrl(blobId)
  const thumbAttrs: Record<string, string> = { [dataAttribute]: '' }

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        {...thumbAttrs}
        aria-label={`预览第 ${index + 1} 张作答图片`}
        title="点击预览"
        onClick={() => {
          if (url) onPreview(url)
        }}
        className={clsx(
          'overflow-hidden rounded-ctrl border border-line bg-paper transition focus-ring',
          THUMB_CLASS[size],
        )}
      >
        {url ? (
          <img src={url} alt={`作答图片 ${index + 1}`} loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-[10px] text-muted">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          </span>
        )}
      </button>
      {onRemove && (
        <button
          type="button"
          data-answer-image-remove
          aria-label={`删除第 ${index + 1} 张作答图片`}
          title="删除图片"
          onClick={onRemove}
          className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-surface text-muted shadow-sm transition hover:border-danger hover:text-danger focus-ring"
        >
          <X size={11} aria-hidden="true" />
        </button>
      )}
    </span>
  )
}

/** 图片预览浮层（点缩略图打开，Esc / 点空白关闭） */
function PreviewOverlay({ url, onClose }: { url: string | null; onClose: () => void }) {
  useEffect(() => {
    if (!url) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [url, onClose])

  if (!url) return null
  return createPortal(
    <div
      data-answer-image-preview
      role="presentation"
      className="fixed inset-0 z-[80] flex items-center justify-center bg-ink/80 p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <img
        src={url}
        alt="作答图片预览"
        className="max-h-full max-w-full rounded-card bg-white object-contain shadow-2xl"
      />
      <button
        type="button"
        aria-label="关闭图片预览"
        onClick={onClose}
        className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full bg-surface/90 text-ink shadow focus-ring"
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>,
    document.body,
  )
}

export interface AnswerImageListProps {
  /** 作答图片的 blobId 列表 */
  blobIds: string[]
  /** 每张缩略图容器的 data-* 标记，默认结果页用 data-result-answer-image */
  dataAttribute?: string
  size?: ThumbSize
  className?: string
}

/** 只读图片缩略图列表（结果页「你的作答」展示）；无图片时不渲染任何内容 */
export function AnswerImageList({
  blobIds,
  dataAttribute = 'data-result-answer-image',
  size = 'md',
  className,
}: AnswerImageListProps) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  if (blobIds.length === 0) return null

  return (
    <div data-result-answer-images className={clsx('flex flex-wrap gap-2', className)}>
      {blobIds.map((blobId, index) => (
        <BlobThumb
          key={blobId}
          blobId={blobId}
          dataAttribute={dataAttribute}
          index={index}
          size={size}
          onPreview={setPreviewUrl}
        />
      ))}
      <PreviewOverlay url={previewUrl} onClose={() => setPreviewUrl(null)} />
    </div>
  )
}

export interface AnswerImagesEditorProps {
  /** 当前题已上传图片的 blobId 列表 */
  images: string[]
  onChange: (blobIds: string[]) => void
  /** 题目序号，用于提示文案 */
  index?: number
  /** 答题卡模式下的紧凑样式 */
  compact?: boolean
  max?: number
}

/**
 * 非选择题「拍照 / 上传图片」组件：
 * - 拍照走 <input capture="environment">，上传走普通图片选择器
 * - 选图后压缩（compressImage）并写入 db.blobs（nodesRepo.saveBlob），只把 blobId 交给调用方持久化
 * - 缩略图 data-answer-image，删除按钮 data-answer-image-remove，点击缩略图预览
 */
export function AnswerImagesEditor({
  images,
  onChange,
  index,
  compact = false,
  max = MAX_ANSWER_IMAGES,
}: AnswerImagesEditorProps) {
  const cameraInputRef = useRef<HTMLInputElement | null>(null)
  const uploadInputRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const remaining = Math.max(0, max - images.length)

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    if (remaining === 0) {
      toast.error(`每题最多上传 ${max} 张图片`)
      return
    }
    const usable = Array.from(files)
      .filter((file) => file.type.startsWith('image/'))
      .slice(0, remaining)
    if (usable.length === 0) {
      toast.error('请选择图片文件')
      return
    }
    setBusy(true)
    const added: string[] = []
    try {
      for (const file of usable) {
        const blob = await compressImage(file, 1600, 0.82)
        const mime = blob.type && blob.type.startsWith('image/') ? blob.type : file.type || 'image/jpeg'
        added.push(await nodesRepo.saveBlob(blob, mime))
      }
    } catch (error) {
      toast.error(`图片上传失败：${errorMessage(error)}`)
    } finally {
      if (added.length > 0) onChange([...images, ...added])
      setBusy(false)
      if (cameraInputRef.current) cameraInputRef.current.value = ''
      if (uploadInputRef.current) uploadInputRef.current.value = ''
    }
  }

  const buttonClass = compact
    ? 'flex h-7 items-center gap-1 rounded-ctrl border border-line bg-paper px-2 text-[11px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-50'
    : 'flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-paper px-2.5 text-[12px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-50'

  return (
    <div data-answer-images className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-answer-image-camera
          onClick={() => cameraInputRef.current?.click()}
          disabled={busy || remaining === 0}
          title="拍照上传（调用设备相机）"
          className={buttonClass}
        >
          <Camera size={compact ? 12 : 13} aria-hidden="true" />
          拍照
        </button>
        <button
          type="button"
          data-answer-image-upload
          onClick={() => uploadInputRef.current?.click()}
          disabled={busy || remaining === 0}
          title="从本地选择图片"
          className={buttonClass}
        >
          <ImagePlus size={compact ? 12 : 13} aria-hidden="true" />
          上传图片
        </button>
        {busy && (
          <span className="flex items-center gap-1 text-[11px] text-muted">
            <Loader2 size={11} className="animate-spin" aria-hidden="true" />
            图片处理中…
          </span>
        )}
        {images.length > 0 && (
          <span data-answer-image-count className="text-[11px] tabular-nums text-muted">
            已上传 {images.length} 张
          </span>
        )}
        {remaining === 0 && <span className="text-[11px] text-muted">已达上限 {max} 张</span>}
      </div>

      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        data-answer-image-input="camera"
        aria-label={index ? `第 ${index} 题 拍照上传` : '拍照上传'}
        onChange={(event) => void handleFiles(event.target.files)}
      />
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        data-answer-image-input="upload"
        aria-label={index ? `第 ${index} 题 上传图片` : '上传图片'}
        onChange={(event) => void handleFiles(event.target.files)}
      />

      {images.length > 0 && (
        <div data-answer-image-list className="flex flex-wrap gap-2">
          {images.map((blobId, position) => (
            <BlobThumb
              key={blobId}
              blobId={blobId}
              dataAttribute="data-answer-image"
              index={position}
              size={compact ? 'sm' : 'md'}
              onPreview={setPreviewUrl}
              onRemove={() => onChange(images.filter((_, current) => current !== position))}
            />
          ))}
        </div>
      )}

      <PreviewOverlay url={previewUrl} onClose={() => setPreviewUrl(null)} />
    </div>
  )
}
