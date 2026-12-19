// BBCode 只读预览：core BBCodeView + 空态 + 纸面卡片滚动容器（供 NotePage 做滚动同步）
import { useCallback, type RefObject } from 'react'
import clsx from 'clsx'
import { BBCodeView } from '@/core/bbcode'

export interface BBCodePreviewProps {
  source: string
  className?: string
  emptyHint?: string
  /** 内部可滚动容器 ref（父级用于与代码 textarea 双向同步滚动） */
  scrollRef?: RefObject<HTMLDivElement | null>
}

export function BBCodePreview({
  source,
  className,
  emptyHint = '还没有内容，开始写点什么…',
  scrollRef,
}: BBCodePreviewProps) {
  const setScrollNode = useCallback(
    (node: HTMLDivElement | null) => {
      const external = scrollRef as { current: HTMLDivElement | null } | undefined
      if (external) external.current = node
    },
    [scrollRef],
  )

  const hasContent = (source ?? '').trim().length > 0
  return (
    <div
      ref={setScrollNode}
      data-bbcode-preview
      className={clsx(
        'flex min-h-0 flex-col overflow-y-auto rounded-card border border-line bg-surface',
        className,
      )}
    >
      {hasContent ? (
        <div className="px-5 py-4">
          <BBCodeView source={source} />
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center px-6 py-16 text-center text-[13px] leading-relaxed text-muted">
          {emptyHint}
        </div>
      )}
    </div>
  )
}
