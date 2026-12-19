// 标签输入：chip 展示 + Enter / 逗号添加 + 历史标签建议（D4 题目知识点）
import { useId, useMemo, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { X } from 'lucide-react'
import clsx from 'clsx'

export interface TagInputProps {
  value: string[]
  onChange: (tags: string[]) => void
  placeholder?: string
  suggestions?: string[]
  ariaLabel?: string
  className?: string
  maxTags?: number
}

const DEFAULT_MAX_TAGS = 20

/** 标签输入：已选标签以 chip 展示，支持 Enter / 逗号添加、Backspace 删除、历史标签建议 */
export function TagInput({
  value,
  onChange,
  placeholder = '输入后按 Enter 添加',
  suggestions = [],
  ariaLabel = '添加标签',
  className,
  maxTags = DEFAULT_MAX_TAGS,
}: TagInputProps) {
  const [draft, setDraft] = useState('')
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const suggestionsId = useId()

  const reachedMax = value.length >= maxTags

  const filteredSuggestions = useMemo(() => {
    const keyword = draft.trim().toLocaleLowerCase()
    const taken = new Set(value.map((tag) => tag.toLocaleLowerCase()))
    return suggestions
      .filter((tag) => !!tag && !taken.has(tag.toLocaleLowerCase()))
      .filter((tag) => (keyword ? tag.toLocaleLowerCase().includes(keyword) : true))
      .slice(0, 8)
  }, [draft, suggestions, value])

  const showSuggestions = open && filteredSuggestions.length > 0

  function addTag(raw: string) {
    const tag = raw.trim().replace(/\s+/g, ' ')
    if (!tag || value.length >= maxTags) return
    if (value.some((item) => item.toLocaleLowerCase() === tag.toLocaleLowerCase())) {
      setDraft('')
      setOpen(false)
      return
    }
    onChange([...value, tag.slice(0, 24)])
    setDraft('')
    setActiveIndex(-1)
    setOpen(false)
    inputRef.current?.focus()
  }

  function removeTag(tag: string) {
    onChange(value.filter((item) => item !== tag))
    inputRef.current?.focus()
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      if (!showSuggestions) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setActiveIndex(-1)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (showSuggestions && activeIndex >= 0) addTag(filteredSuggestions[activeIndex])
      else addTag(draft)
      return
    }
    if (event.key === ',' || event.key === '，') {
      event.preventDefault()
      addTag(draft)
      return
    }
    if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      event.preventDefault()
      removeTag(value[value.length - 1])
      return
    }
    if (event.key === 'ArrowDown' && showSuggestions) {
      event.preventDefault()
      setActiveIndex((index) => Math.min(filteredSuggestions.length - 1, index + 1))
      return
    }
    if (event.key === 'ArrowUp' && showSuggestions) {
      event.preventDefault()
      setActiveIndex((index) => Math.max(0, index - 1))
    }
  }

  function handleBlur(event: ReactFocusEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setOpen(false)
    setActiveIndex(-1)
  }

  return (
    <div className={clsx('relative', className)} onBlur={handleBlur}>
      <div
        className={clsx(
          'flex flex-wrap items-center gap-1.5 rounded-ctrl border border-line bg-paper px-2 py-1.5 transition-colors focus-within:border-accent focus-within:bg-surface',
          reachedMax && 'bg-paper/80',
        )}
      >
        {value.map((tag) => (
          <span
            key={tag}
            className="inline-flex max-w-full items-center gap-1 rounded-full bg-accentsoft px-2 py-0.5 text-[12px] text-accent"
          >
            <span className="truncate">{tag}</span>
            <button
              type="button"
              onClick={() => removeTag(tag)}
              aria-label={`删除标签 ${tag}`}
              title={`删除标签 ${tag}`}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-accent/70 transition hover:bg-accent/15 hover:text-accent focus-ring"
            >
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            setOpen(true)
            setActiveIndex(-1)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder={reachedMax ? `最多 ${maxTags} 个标签` : placeholder}
          aria-label={ariaLabel}
          role="combobox"
          aria-expanded={showSuggestions}
          aria-autocomplete="list"
          aria-controls={showSuggestions ? suggestionsId : undefined}
          disabled={reachedMax}
          className="min-w-[90px] flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-muted/60 disabled:cursor-not-allowed"
        />
      </div>

      {showSuggestions && (
        <div
          id={suggestionsId}
          role="listbox"
          aria-label="标签建议"
          className="mt-1 max-h-44 overflow-y-auto rounded-ctrl border border-line bg-surface p-1 shadow-sm"
        >
          {filteredSuggestions.map((tag, index) => (
            <button
              key={tag}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => addTag(tag)}
              onMouseEnter={() => setActiveIndex(index)}
              className={clsx(
                'flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors focus-ring',
                index === activeIndex ? 'bg-paper text-ink' : 'text-muted hover:bg-paper hover:text-ink',
              )}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
