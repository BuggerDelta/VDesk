// BBCode 编辑器：纯代码模式（唯一可编辑区域）+ 富文本工具条。
// 行内样式（b/i/u/s/color/bg/size/font）统一走 core applyInlineStyle：
// 支持部分选中拆分、再次应用取消、禁止同名标签嵌套；块级标签用原插入实现。
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
  type UIEventHandler,
} from 'react'
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Braces,
  ChevronDown,
  Code,
  EyeOff,
  FlaskConical,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  Link,
  List as ListIcon,
  ListOrdered,
  Minus,
  Palette,
  Quote,
  Redo2,
  Sigma,
  SquareFunction,
  Strikethrough,
  Table,
  Underline,
  Undo2,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import clsx from 'clsx'
import { applyInlineStyle, type InlineStyle } from '@/core/bbcode'
import { vfs } from '@/core/fs'
import { toast } from '@/core/store/toast'

const TEXT_COLORS = [
  '#C2571F',
  '#3B6B8F',
  '#3F8F5B',
  '#BE3B2E',
  '#C08B2E',
  '#221F1A',
  '#7C746A',
  '#D8D1C4',
  // 常见灰度/黑白色（部分拆分、连续换色等场景可直接取用；含 3 位简写）
  '#aaaaaa',
  '#bbbbbb',
  '#111',
  '#222',
  '#333',
  '#111111',
  '#222222',
  '#333333',
]
const BG_COLORS = ['#F6E7DC', '#E8F0F6', '#EAF2EC', '#F6EDE0', '#F1EBF6', '#EFEAE0', '#221F1A', '#FFFFFF']
const FONT_OPTIONS = [
  { value: '', label: '字体' },
  { value: 'serif', label: '衬线' },
  { value: 'mono', label: '等宽' },
]
const SIZE_OPTIONS = ['1', '2', '3', '4', '5', '6', '7']
const TABLE_BBCODE =
  '[table][tr][td]表头1[/td][td]表头2[/td][/tr][tr][td][/td][td][/td][/tr][/table]'

const TOOL_BUTTON =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-paper hover:text-ink focus-ring'

const UNVALUED_INLINE: Array<InlineStyle['kind']> = ['b', 'i', 'u', 's']

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 行内样式开标签（bbcode） */
function inlineOpenTag(style: InlineStyle): string {
  return UNVALUED_INLINE.includes(style.kind)
    ? `[${style.kind}]`
    : `[${style.kind}=${style.value ?? ''}]`
}

/** 行内样式闭标签（bbcode） */
function inlineCloseTag(kind: InlineStyle['kind']): string {
  return `[/${kind}]`
}

function ToolButton({
  icon: Icon,
  label,
  action,
  onClick,
  disabled,
}: {
  icon: LucideIcon
  label: string
  action: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      data-bbcode-action={action}
      className={clsx(TOOL_BUTTON, disabled && 'cursor-not-allowed opacity-40')}
    >
      <Icon size={14} aria-hidden="true" />
    </button>
  )
}

function Separator() {
  return <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line" />
}

/** 颜色 / 背景色预设色板 */
function ColorPalette({
  label,
  icon: Icon,
  action,
  colors,
  dataKind,
  swatchLabel,
  onPick,
}: {
  label: string
  icon: LucideIcon
  action: string
  colors: string[]
  dataKind: 'color' | 'bg'
  swatchLabel: string
  onPick: (hex: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
        aria-label={label}
        title={label}
        aria-haspopup="true"
        aria-expanded={open}
        data-bbcode-action={action}
        className="flex h-7 items-center gap-0.5 rounded-[7px] px-1.5 text-muted transition-colors hover:bg-paper hover:text-ink focus-ring"
      >
        <Icon size={14} aria-hidden="true" />
        <ChevronDown size={10} aria-hidden="true" />
      </button>
      {open && (
        <div
          role="group"
          aria-label={`${label}色板`}
          className="absolute left-0 top-8 z-20 grid w-[136px] grid-cols-8 gap-1 rounded-ctrl border border-line bg-surface p-1.5 shadow-lg"
        >
          {colors.map((hex) => (
            <button
              key={hex}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setOpen(false)
                onPick(hex)
              }}
              aria-label={`${swatchLabel} ${hex}`}
              title={hex}
              {...(dataKind === 'color' ? { 'data-color-hex': hex } : { 'data-bg-hex': hex })}
              className="h-3.5 w-3.5 rounded border border-line/70 focus-ring"
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export interface BBCodeEditorProps {
  value: string
  onChange: (next: string) => void
  onSaveShortcut?: () => void
  className?: string
  minHeight?: number
  /** 供父级（NotePage）同步滚动/读取选区的 textarea ref */
  textareaRef?: RefObject<HTMLTextAreaElement | null>
  /** textarea 滚动事件转发（父级用于预览联动） */
  onScroll?: UIEventHandler<HTMLTextAreaElement>
}

/** BBCode 代码编辑器：唯一可编辑区域，富文本工具条全部作用于 textarea */
export function BBCodeEditor({
  value,
  onChange,
  onSaveShortcut,
  className,
  minHeight = 320,
  textareaRef,
  onScroll,
}: BBCodeEditorProps) {
  const innerRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [uploading, setUploading] = useState(false)

  const setTextareaNode = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node
      const external = textareaRef as { current: HTMLTextAreaElement | null } | undefined
      if (external) external.current = node
    },
    [textareaRef],
  )

  /* --------------------------------- 代码插入 --------------------------------- */

  const applyCodeInsert = useCallback(
    (text: string, selectOffset: number, selectLength: number) => {
      const el = innerRef.current
      if (!el) return
      const start = el.selectionStart ?? value.length
      const end = el.selectionEnd ?? value.length
      el.focus()
      let applied = false
      try {
        applied = document.execCommand('insertText', false, text)
      } catch {
        applied = false
      }
      if (!applied) {
        const next = value.slice(0, start) + text + value.slice(end)
        onChange(next)
        window.setTimeout(() => {
          el.setSelectionRange(start + selectOffset, start + selectOffset + selectLength)
        }, 0)
        return
      }
      el.setSelectionRange(start + selectOffset, start + selectOffset + selectLength)
    },
    [onChange, value],
  )

  const insertPlain = useCallback(
    (text: string) => applyCodeInsert(text, text.length, 0),
    [applyCodeInsert],
  )

  /** 块级标签包裹（标题 / 对齐 / 引用 / 代码 / 折叠） */
  const wrapCode = useCallback(
    (tag: string, attrs?: string, placeholder?: string) => {
      const el = innerRef.current
      if (!el) return
      const start = el.selectionStart ?? 0
      const end = el.selectionEnd ?? 0
      const selected = value.slice(start, end)
      const inner = selected || placeholder || ''
      const open = `[${tag}${attrs ? `=${attrs}` : ''}]`
      const close = `[/${tag}]`
      applyCodeInsert(open + inner + close, open.length, inner.length)
    },
    [applyCodeInsert, value],
  )

  const insertList = useCallback(
    (ordered: boolean) => {
      const el = innerRef.current
      if (!el) return
      const start = el.selectionStart ?? 0
      const end = el.selectionEnd ?? 0
      const selected = value.slice(start, end)
      const items = selected
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      const openTag = ordered ? '[list=1]' : '[list]'
      const body = items.length > 0 ? items.map((item) => `[*]${item}`).join('') : '[*]'
      const text = `${openTag}${body}[/list]`
      const caret = items.length > 0 ? openTag.length + body.length : openTag.length + 3
      applyCodeInsert(text, caret, 0)
    },
    [applyCodeInsert, value],
  )

  const insertLink = useCallback(() => {
    const raw = window.prompt('请输入链接地址', 'https://')
    if (raw === null) return
    const url = raw.trim()
    if (!url) return
    const el = innerRef.current
    if (!el) return
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? 0
    const selected = value.slice(start, end)
    const label = selected || url
    const open = `[url=${url}]`
    const close = '[/url]'
    // 光标落在 [/url] 之后：插完链接可以直接回车换行，
    // 否则光标停在链接文字里，回车会插进标签内部导致预览不换行
    applyCodeInsert(open + label + close, open.length + label.length + close.length, 0)
  }, [applyCodeInsert, value])

  const insertMath = useCallback(
    (block: boolean) => {
      const raw = window.prompt(block ? '请输入块级公式（TeX）' : '请输入行内公式（TeX）', 'E=mc^2')
      if (raw === null) return
      const tex = raw.trim()
      if (!tex) return
      const open = block ? '[math=block]' : '[math]'
      const close = block ? '[/math=block]' : '[/math]'
      applyCodeInsert(open + tex + close, open.length, tex.length)
    },
    [applyCodeInsert],
  )

  const insertChem = useCallback(() => {
    const raw = window.prompt('请输入化学式或化学方程式（mhchem 语法，如 H2O / SO4^2- / 2H2 + O2 -> 2H2O）', 'H2O')
    if (raw === null) return
    const text = raw.trim()
    if (!text) return
    // 较长的方程式用块级，避免行内挤压
    const block = text.length > 24
    const open = block ? '[chem=block]' : '[chem]'
    const close = block ? '[/chem=block]' : '[/chem]'
    applyCodeInsert(open + text + close, open.length, text.length)
  }, [applyCodeInsert])

  const insertImages = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((file) => file.type.startsWith('image/'))
      if (imageFiles.length === 0) return
      setUploading(true)
      try {
        const parts: string[] = []
        for (const file of imageFiles) {
          try {
            const saved = await vfs.saveImage(file)
            parts.push(`[img]${saved.blobId}[/img]`)
          } catch (error) {
            toast.error(`图片上传失败：${errorMessage(error)}`)
          }
        }
        if (parts.length > 0) {
          const text = parts.join('\n')
          applyCodeInsert(text, text.length, 0)
        }
      } finally {
        setUploading(false)
      }
    },
    [applyCodeInsert],
  )

  const handleFileInput = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    void insertImages(files)
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData?.files ?? [])
    if (files.every((file) => !file.type.startsWith('image/'))) return
    event.preventDefault()
    void insertImages(files)
  }

  /* --------------------------------- 行内样式 --------------------------------- */

  /** 行内样式：applyInlineStyle 保证部分拆分 / 再次取消 / 不嵌套 */
  const applyCodeInline = useCallback(
    (style: InlineStyle) => {
      const el = innerRef.current
      if (!el) return
      const start = el.selectionStart ?? 0
      const end = el.selectionEnd ?? 0
      if (start === end) {
        // 零长度选区：引擎是 no-op，插入空标签并把光标放中间（兼容「点粗体后直接输入」）
        const open = inlineOpenTag(style)
        applyCodeInsert(open + inlineCloseTag(style.kind), open.length, 0)
        return
      }
      const result = applyInlineStyle(el.value, start, end, style)
      onChange(result.value)
      window.setTimeout(() => {
        el.focus()
        el.setSelectionRange(result.start, result.end)
      }, 0)
    },
    [applyCodeInsert, onChange],
  )

  const runHistory = (command: 'undo' | 'redo') => {
    const el = innerRef.current
    if (!el) return
    el.focus()
    try {
      document.execCommand(command)
    } catch {
      /* 某些环境不支持原生撤销，忽略 */
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = event.ctrlKey || event.metaKey
    if (!mod) {
      if (event.key === 'Tab') {
        event.preventDefault()
        applyCodeInsert('  ', 2, 0)
      }
      return
    }
    const key = event.key.toLowerCase()
    if (key === 'b') {
      event.preventDefault()
      applyCodeInline({ kind: 'b' })
      return
    }
    if (key === 'i') {
      event.preventDefault()
      applyCodeInline({ kind: 'i' })
      return
    }
    if (key === 'u') {
      event.preventDefault()
      applyCodeInline({ kind: 'u' })
      return
    }
    if (key === 's') {
      event.preventDefault()
      onSaveShortcut?.()
    }
  }

  return (
    <div
      className={clsx(
        'flex min-h-0 flex-col overflow-hidden rounded-card border border-line bg-surface',
        className,
      )}
    >
      {/* 工具栏（唯一作用于代码 textarea） */}
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-line bg-paper px-2 py-1.5">
        <ToolButton icon={Undo2} label="撤销" action="undo" onClick={() => runHistory('undo')} />
        <ToolButton icon={Redo2} label="重做" action="redo" onClick={() => runHistory('redo')} />
        <Separator />
        <ToolButton icon={Bold} label="粗体" action="bold" onClick={() => applyCodeInline({ kind: 'b' })} />
        <ToolButton icon={Italic} label="斜体" action="italic" onClick={() => applyCodeInline({ kind: 'i' })} />
        <ToolButton
          icon={Underline}
          label="下划线"
          action="underline"
          onClick={() => applyCodeInline({ kind: 'u' })}
        />
        <ToolButton
          icon={Strikethrough}
          label="删除线"
          action="strike"
          onClick={() => applyCodeInline({ kind: 's' })}
        />
        <Separator />
        <ColorPalette
          label="文字颜色"
          icon={Palette}
          action="color"
          colors={TEXT_COLORS}
          dataKind="color"
          swatchLabel="颜色"
          onPick={(hex) => applyCodeInline({ kind: 'color', value: hex })}
        />
        <ColorPalette
          label="背景色"
          icon={Highlighter}
          action="bg"
          colors={BG_COLORS}
          dataKind="bg"
          swatchLabel="背景色"
          onPick={(hex) => applyCodeInline({ kind: 'bg', value: hex })}
        />
        <select
          aria-label="字号"
          title="字号"
          data-bbcode-action="size"
          value=""
          onChange={(event) => {
            const size = event.target.value
            if (!size) return
            applyCodeInline({ kind: 'size', value: size })
          }}
          className="h-7 w-14 shrink-0 rounded-[7px] border border-line bg-surface px-1 text-[11px] text-ink outline-none focus-ring"
        >
          <option value="">字号</option>
          {SIZE_OPTIONS.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
        <select
          aria-label="字体"
          title="字体"
          data-bbcode-action="font"
          value=""
          onChange={(event) => {
            const font = event.target.value
            if (!font) return
            applyCodeInline({ kind: 'font', value: font })
          }}
          className="h-7 w-16 shrink-0 rounded-[7px] border border-line bg-surface px-1 text-[11px] text-ink outline-none focus-ring"
        >
          {FONT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <Separator />
        <ToolButton
          icon={AlignLeft}
          label="左对齐"
          action="align-left"
          onClick={() => wrapCode('left')}
        />
        <ToolButton
          icon={AlignCenter}
          label="居中对齐"
          action="align-center"
          onClick={() => wrapCode('center')}
        />
        <ToolButton
          icon={AlignRight}
          label="右对齐"
          action="align-right"
          onClick={() => wrapCode('right')}
        />
        <Separator />
        <ToolButton icon={Heading1} label="一级标题" action="h1" onClick={() => wrapCode('h1')} />
        <ToolButton icon={Heading2} label="二级标题" action="h2" onClick={() => wrapCode('h2')} />
        <ToolButton icon={Heading3} label="三级标题" action="h3" onClick={() => wrapCode('h3')} />
        <Separator />
        <ToolButton
          icon={ListIcon}
          label="无序列表"
          action="list-ul"
          onClick={() => insertList(false)}
        />
        <ToolButton
          icon={ListOrdered}
          label="有序列表"
          action="list-ol"
          onClick={() => insertList(true)}
        />
        <ToolButton icon={Quote} label="引用" action="quote" onClick={() => wrapCode('quote')} />
        <ToolButton icon={Code} label="代码" action="code" onClick={() => wrapCode('code')} />
        <ToolButton
          icon={Braces}
          label="行内代码"
          action="icode"
          onClick={() => wrapCode('icode', undefined, '')}
        />
        <ToolButton icon={Minus} label="分割线" action="hr" onClick={() => insertPlain('[hr]')} />
        <Separator />
        <ToolButton
          icon={ImagePlus}
          label="上传图片"
          action="image"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
        />
        <ToolButton icon={Link} label="链接" action="link" onClick={insertLink} />
        <ToolButton icon={Sigma} label="行内公式" action="math-inline" onClick={() => insertMath(false)} />
        <ToolButton
          icon={SquareFunction}
          label="块级公式"
          action="math-block"
          onClick={() => insertMath(true)}
        />
        <ToolButton icon={FlaskConical} label="化学式" action="chem" onClick={insertChem} />
        <ToolButton
          icon={Table}
          label="表格"
          action="table"
          onClick={() => insertPlain(TABLE_BBCODE)}
        />
        <ToolButton icon={EyeOff} label="折叠" action="spoiler" onClick={() => wrapCode('spoiler')} />

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          aria-label="选择图片文件"
          onChange={handleFileInput}
          className="hidden"
        />
      </div>

      {/* 代码正文（唯一可编辑区域） */}
      <textarea
        ref={setTextareaNode}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onScroll={onScroll}
        aria-label="笔记正文"
        spellCheck={false}
        placeholder="用 BBCode 记录笔记：支持标题、列表、引用、代码、公式、图片…"
        style={{ minHeight }}
        className="block w-full flex-1 resize-y border-0 bg-transparent px-4 py-3 font-mono text-[13px] leading-relaxed text-ink outline-none placeholder:text-muted/60"
      />

      {/* 快捷键提示 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-paper/60 px-3 py-1.5 text-[11px] text-muted">
        <span>Ctrl+B 粗体 · Ctrl+I 斜体 · Ctrl+U 下划线</span>
        <span>Ctrl+S 保存 · 支持粘贴图片</span>
      </div>
    </div>
  )
}
