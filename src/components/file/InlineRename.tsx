import { useLayoutEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { splitName } from '@/core/fs'

export interface InlineRenameProps {
  initialName: string
  /** 回车 / 失焦提交（已 trim 且与原名不同） */
  onCommit: (name: string) => void
  /** Esc / 空名 / 未改动 */
  onCancel: () => void
  className?: string
}

/**
 * 内联重命名输入框：挂载后自动聚焦，并选中「主名」（不含扩展名）。
 * Enter 提交、Esc 取消、失焦提交；提交/取消只生效一次。
 */
export function InlineRename({ initialName, onCommit, onCancel, className }: InlineRenameProps) {
  const [value, setValue] = useState(initialName)
  const inputRef = useRef<HTMLInputElement>(null)
  const settledRef = useRef(false)

  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    const { base, ext } = splitName(initialName)
    const end = ext ? Math.min(Math.max(base.length, 1), initialName.length) : initialName.length
    try {
      el.setSelectionRange(0, end)
    } catch {
      /* 某些浏览器在元素不可见时会抛错，忽略即可 */
    }
  }, [initialName])

  function commit() {
    if (settledRef.current) return
    settledRef.current = true
    const next = value.trim()
    if (!next || next === initialName) {
      onCancel()
      return
    }
    onCommit(next)
  }

  function cancel() {
    if (settledRef.current) return
    settledRef.current = true
    onCancel()
  }

  return (
    <input
      ref={inputRef}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancel()
        }
      }}
      onBlur={commit}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      aria-label="重命名"
      title="Enter 确认，Esc 取消"
      spellCheck={false}
      autoComplete="off"
      className={clsx(
        'w-full min-w-0 rounded-[6px] border border-accent bg-surface px-1.5 py-px leading-5 text-ink shadow-sm outline-none focus-ring',
        className,
      )}
    />
  )
}
