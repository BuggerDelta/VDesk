// 可编辑 BBCode ↔ HTML 双向转换（D7 增强：默认预览面板可直接编辑）
//
// 设计：预览面板使用 contentEditable 渲染一份带 data-bbcode 标记的 HTML；
// 每次输入后用 serializeEditableHtml() 把 DOM 序列化回 BBCode 源码。
// 图片与公式以 data 属性保存原始信息，避免依赖运行时 DOM 结构。
import katex from 'katex'
// D28：化学式 [chem] 走 mhchem 的 \ce{}
import 'katex/contrib/mhchem'
import { parseBBCode, type BBCodeNode } from './parser'
/* ------------------------------- BBCode → HTML ------------------------------ */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/'/g, '&#39;')
}

const SIZE_PX: Record<string, string> = {
  '1': '12px',
  '2': '13px',
  '3': '14px',
  '4': '16px',
  '5': '18px',
  '6': '22px',
  '7': '28px',
}

const FONT_FAMILY: Record<string, string> = {
  serif: 'Georgia, "Songti SC", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
}

function safeColor(value: string | null): string {
  const text = (value ?? '').trim()
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text
  if (/^rgba?\([0-9.,\s%]+\)$/i.test(text)) return text
  return 'inherit'
}

function safeHref(value: string | null): string {
  const text = (value ?? '').trim()
  if (/^https?:\/\//i.test(text) || /^mailto:/i.test(text)) return text
  return '#'
}

function splitListItems(node: Extract<BBCodeNode, { type: 'tag' }>): BBCodeNode[][] {
  const items: BBCodeNode[][] = []
  let current: BBCodeNode[] | null = null
  for (const child of node.children) {
    if (child.type === 'tag' && child.tag === '*') {
      if (current) items.push(current)
      current = []
      continue
    }
    if (!current) current = []
    current.push(child)
  }
  if (current) items.push(current)
  return items.length > 0 ? items : [node.children]
}

function renderNodes(nodes: BBCodeNode[]): string {
  return nodes.map(renderNode).join('')
}

function renderNode(node: BBCodeNode): string {
  if (node.type === 'text') return escapeHtml(node.text)
  const { tag, attrs, children } = node
  const inner = renderNodes(children)
  switch (tag) {
    case 'b':
      return `<strong data-bbcode="b">${inner}</strong>`
    case 'i':
      return `<em data-bbcode="i">${inner}</em>`
    case 'u':
      return `<u data-bbcode="u">${inner}</u>`
    case 's':
      return `<s data-bbcode="s">${inner}</s>`
    case 'color':
      return `<span data-bbcode="color" data-value="${escapeAttr(attrs ?? '')}" style="color:${safeColor(attrs)}">${inner}</span>`
    case 'bg':
      return `<span data-bbcode="bg" data-value="${escapeAttr(attrs ?? '')}" style="background-color:${safeColor(attrs)}">${inner}</span>`
    case 'size':
      return `<span data-bbcode="size" data-value="${escapeAttr(attrs ?? '')}" style="font-size:${SIZE_PX[(attrs ?? '').trim()] ?? '14px'}">${inner}</span>`
    case 'font':
      return `<span data-bbcode="font" data-value="${escapeAttr(attrs ?? '')}" style="font-family:${FONT_FAMILY[(attrs ?? '').trim()] ?? 'inherit'}">${inner}</span>`
    case 'left':
    case 'center':
    case 'right':
      return `<div data-bbcode="align" data-value="${tag}" style="text-align:${tag}">${inner}</div>`
    case 'h1':
    case 'h2':
    case 'h3':
      return `<${tag} data-bbcode="${tag}">${inner}</${tag}>`
    case 'list': {
      const ordered = (attrs ?? '').trim() === '1'
      const items = splitListItems(node)
      const listTag = ordered ? 'ol' : 'ul'
      const listHtml = items
        .map((item) => `<li data-bbcode="li">${renderNodes(item)}</li>`)
        .join('')
      return `<${listTag} data-bbcode="list" data-ordered="${ordered ? 'true' : 'false'}">${listHtml}</${listTag}>`
    }
    case 'quote':
      return `<blockquote data-bbcode="quote">${inner}</blockquote>`
    case 'code':
      return `<pre data-bbcode="code"><code>${escapeHtml(plainText(children))}</code></pre>`
    case 'hr':
      return '<hr data-bbcode="hr">'
    case 'br':
      return '<br>'
    case 'img': {
      const width = (attrs ?? '').trim()
      return `<img data-bbcode="img" data-blob-id="${escapeAttr(plainText(children).trim())}"${
        width ? ` data-width="${escapeAttr(width)}"` : ''
      } alt="笔记图片">`
    }
    case 'url':
      return `<a data-bbcode="url" href="${escapeAttr(safeHref(attrs))}" target="_blank" rel="noopener noreferrer">${inner}</a>`
    case 'math': {
      const tex = plainText(children)
      const block = (attrs ?? '').trim() === 'block'
      let mathHtml = ''
      try {
        mathHtml = katex.renderToString(tex || '', {
          throwOnError: false,
          displayMode: block,
          output: 'html',
          strict: 'ignore',
        })
      } catch {
        mathHtml = escapeHtml(tex)
      }
      return `<span data-bbcode="math" data-tex="${escapeAttr(tex)}" data-block="${block ? 'true' : 'false'}" contenteditable="false" class="${
        block ? 'block my-2 text-center' : 'inline-block align-middle'
      }">${mathHtml}</span>`
    }
    case 'chem': {
      const tex = plainText(children)
      const block = (attrs ?? '').trim() === 'block'
      let chemHtml = ''
      try {
        chemHtml = katex.renderToString('\\ce{' + (tex || '') + '}', {
          throwOnError: false,
          displayMode: block,
          output: 'html',
          strict: 'ignore',
        })
      } catch {
        chemHtml = escapeHtml(tex)
      }
      return `<span data-bbcode="chem" data-tex="${escapeAttr(tex)}" data-block="${block ? 'true' : 'false'}" contenteditable="false" class="${
        block ? 'block my-2 text-center' : 'inline-block align-middle'
      }">${chemHtml}</span>`
    }
    case 'table': {
      const rows = children.filter(
        (child): child is Extract<BBCodeNode, { type: 'tag' }> => child.type === 'tag' && child.tag === 'tr',
      )
      const rowsHtml = rows
        .map((row, rowIndex) => {
          const cells = row.children.filter(
            (child): child is Extract<BBCodeNode, { type: 'tag' }> => child.type === 'tag' && child.tag === 'td',
          )
          return `<tr data-bbcode="tr">${cells
            .map((cell) => {
              const cellTag = rowIndex === 0 ? 'th' : 'td'
              return `<${cellTag} data-bbcode="td">${renderNodes(cell.children)}</${cellTag}>`
            })
            .join('')}</tr>`
        })
        .join('')
      return `<table data-bbcode="table"><tbody>${rowsHtml}</tbody></table>`
    }
    case 'spoiler':
      return `<details data-bbcode="spoiler"><summary>展开</summary><div>${inner}</div></details>`
    case 'ref': {
      const raw = (attrs ?? '').trim()
      const [type, id] = raw.split(':')
      const base: Record<string, string> = { note: 'note', paper: 'paper', file: 'resource', wrong: 'wrong' }
      const route = base[type]
      if (!route || !id) return `<span data-bbcode="raw">${escapeHtml(`[ref=${raw}]`)}${inner}${escapeHtml('[/ref]')}</span>`
      return `<a data-bbcode="ref" data-type="${escapeAttr(type)}" data-id="${escapeAttr(id)}" href="#/${route}/${id}">${inner}</a>`
    }
    case '*':
      return '*'
    default:
      return `<span data-bbcode="raw">${escapeHtml(
        `[${tag}${attrs ? `=${attrs}` : ''}]`,
      )}${inner}${escapeHtml(`[/${tag}]`)}</span>`
  }
}

function plainText(nodes: BBCodeNode[]): string {
  return nodes
    .map((node) => (node.type === 'text' ? node.text : plainText(node.children)))
    .join('')
}

/** BBCode 源码 → 可编辑 HTML（contentEditable 内容） */
export function renderEditableHtml(source: string): string {
  return renderNodes(parseBBCode(source ?? ''))
}

/** 给 contentEditable 内的图片补上 blob URL（异步，渲染后调用） */
export async function hydrateEditableImages(
  root: HTMLElement,
  resolve: (blobId: string) => Promise<string | null>,
): Promise<(() => void)[]> {
  const cleanups: (() => void)[] = []
  const images = Array.from(root.querySelectorAll<HTMLImageElement>('img[data-blob-id]'))
  for (const img of images) {
    const blobId = img.getAttribute('data-blob-id')
    if (!blobId) continue
    const url = await resolve(blobId)
    if (url) {
      img.src = url
      cleanups.push(() => {
        URL.revokeObjectURL(url)
      })
    }
  }
  return cleanups
}

/* ------------------------------- HTML → BBCode ------------------------------ */

const BLOCK_TAGS = new Set([
  'DIV',
  'P',
  'H1',
  'H2',
  'H3',
  'UL',
  'OL',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'TABLE',
  'TR',
  'TD',
  'TH',
  'DETAILS',
  'HR',
  'FIGURE',
  'SECTION',
])

function serializeChildren(node: Node): string {
  let out = ''
  const children = Array.from(node.childNodes)
  for (let index = 0; index < children.length; index++) {
    const child = children[index]
    out += serializeNode(child)
    if (child.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((child as Element).tagName)) {
      const next = children[index + 1]
      if (next && !(next.nodeType === Node.TEXT_NODE && (next.nodeValue ?? '').trim() === '')) {
        if (!out.endsWith('\n')) out += '\n'
      }
    }
  }
  return out
}

function tagNameOf(el: Element): string {
  return el.getAttribute('data-bbcode') ?? el.tagName.toLowerCase()
}

function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? '').replace(/\u00a0/g, ' ')
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return ''
  const el = node as HTMLElement
  const bb = el.getAttribute('data-bbcode')
  const inner = serializeChildren(el)
  const attr = (name: string) => el.getAttribute(name) ?? ''

  if (bb) {
    switch (bb) {
      case 'b':
        return `[b]${inner}[/b]`
      case 'i':
        return `[i]${inner}[/i]`
      case 'u':
        return `[u]${inner}[/u]`
      case 's':
        return `[s]${inner}[/s]`
      case 'color': {
        const value = attr('data-value') || cssColor(el.style.color)
        return value ? `[color=${value}]${inner}[/color]` : inner
      }
      case 'bg': {
        const value = attr('data-value') || cssColor(el.style.backgroundColor)
        return value ? `[bg=${value}]${inner}[/bg]` : inner
      }
      case 'size': {
        const value = attr('data-value') || sizeFromPx(el.style.fontSize)
        return value ? `[size=${value}]${inner}[/size]` : inner
      }
      case 'font': {
        const value = attr('data-value') || fontFromFamily(el.style.fontFamily)
        return value ? `[font=${value}]${inner}[/font]` : inner
      }
      case 'align': {
        const value = attr('data-value') || (el.style.textAlign || 'left').toLowerCase()
        const tag = value === 'center' || value === 'right' ? value : 'left'
        return `[${tag}]${inner}[/${tag}]`
      }
      case 'h1':
      case 'h2':
      case 'h3':
        return `[${bb}]${inner}[/${bb}]`
      case 'list': {
        const ordered = attr('data-ordered') === 'true' || el.tagName === 'OL'
        const tag = ordered ? 'list=1' : 'list'
        const items = Array.from(el.children).filter((child) => child.tagName === 'LI')
        const body = items
          .map((item) => `[*]${serializeChildren(item).replace(/\n+$/g, '')}`)
          .join('')
        return `[${tag}]${body}[/list]`
      }
      case 'li':
        return inner
      case 'quote':
        return `[quote]${inner}[/quote]`
      case 'code':
        return `[code]${el.textContent ?? ''}[/code]`
      case 'hr':
        return '[hr]'
      case 'img': {
        const blobId = attr('data-blob-id')
        const width = attr('data-width')
        if (!blobId) return ''
        return width ? `[img=${width}]${blobId}[/img]` : `[img]${blobId}[/img]`
      }
      case 'url': {
        const href = el.getAttribute('href') ?? ''
        return href ? `[url=${href}]${inner}[/url]` : inner
      }
      case 'math':
      case 'chem': {
        const tex = attr('data-tex') || el.textContent || ''
        const block = attr('data-block') === 'true'
        return block ? `[${bb}=block]${tex}[/${bb}=block]` : `[${bb}]${tex}[/${bb}]`
      }
      case 'table': {
        const rows = Array.from(el.querySelectorAll('tr'))
        const body = rows
          .map((row) => {
            const cells = Array.from(row.children).filter((cell) => cell.tagName === 'TD' || cell.tagName === 'TH')
            return `[tr]${cells.map((cell) => `[td]${serializeChildren(cell)}[/td]`).join('')}[/tr]`
          })
          .join('')
        return `[table]${body}[/table]`
      }
      case 'tr':
      case 'td':
        return inner
      case 'spoiler':
        return `[spoiler]${inner}[/spoiler]`
      case 'ref': {
        const type = attr('data-type')
        const id = attr('data-id')
        return type && id ? `[ref=${type}:${id}]${inner}[/ref]` : inner
      }
      case 'raw':
        return el.textContent ?? ''
      default:
        return inner
    }
  }

  // 浏览器 contentEditable / execCommand 产生的原生标签
  switch (el.tagName) {
    case 'BR':
      return '\n'
    case 'HR':
      return '[hr]'
    case 'STRONG':
    case 'B':
      return `[b]${inner}[/b]`
    case 'EM':
    case 'I':
      return `[i]${inner}[/i]`
    case 'U':
      return `[u]${inner}[/u]`
    case 'S':
    case 'STRIKE':
    case 'DEL':
      return `[s]${inner}[/s]`
    case 'FONT': {
      const color = el.getAttribute('color')
      return color ? `[color=${color}]${inner}[/color]` : inner
    }
    case 'SPAN': {
      const color = cssColor(el.style.color)
      const bg = cssColor(el.style.backgroundColor)
      const size = sizeFromPx(el.style.fontSize)
      const font = fontFromFamily(el.style.fontFamily)
      let text = inner
      if (size) text = `[size=${size}]${text}[/size]`
      if (font) text = `[font=${font}]${text}[/font]`
      if (color) text = `[color=${color}]${text}[/color]`
      if (bg) text = `[bg=${bg}]${text}[/bg]`
      return text
    }
    case 'H1':
    case 'H2':
    case 'H3':
      return `[${el.tagName.toLowerCase()}]${inner}[/${el.tagName.toLowerCase()}]`
    case 'UL':
    case 'OL': {
      const tag = el.tagName === 'OL' ? 'list=1' : 'list'
      const items = Array.from(el.children).filter((child) => child.tagName === 'LI')
      const body = items.map((item) => `[*]${serializeChildren(item).replace(/\n+$/g, '')}`).join('')
      return `[${tag}]${body}[/list]`
    }
    case 'LI':
      return inner
    case 'BLOCKQUOTE':
      return `[quote]${inner}[/quote]`
    case 'PRE':
      return `[code]${el.textContent ?? ''}[/code]`
    case 'CODE':
      return `[code]${el.textContent ?? ''}[/code]`
    case 'A': {
      const href = el.getAttribute('href') ?? ''
      return href && /^https?:/i.test(href) ? `[url=${href}]${inner}[/url]` : inner
    }
    case 'IMG': {
      const blobId = el.getAttribute('data-blob-id')
      const width = el.getAttribute('data-width')
      if (blobId) return width ? `[img=${width}]${blobId}[/img]` : `[img]${blobId}[/img]`
      return ''
    }
    case 'TABLE': {
      const rows = Array.from(el.querySelectorAll('tr'))
      const body = rows
        .map((row) => {
          const cells = Array.from(row.children).filter((cell) => cell.tagName === 'TD' || cell.tagName === 'TH')
          return `[tr]${cells.map((cell) => `[td]${serializeChildren(cell)}[/td]`).join('')}[/tr]`
        })
        .join('')
      return `[table]${body}[/table]`
    }
    case 'TR':
    case 'TD':
    case 'TH':
      return inner
    case 'DETAILS':
      return `[spoiler]${inner}[/spoiler]`
    case 'DIV':
    case 'P':
    case 'SECTION': {
      const text = inner.replace(/\n+$/g, '')
      const align = (el.style.textAlign || '').toLowerCase()
      if (align === 'center' || align === 'right') {
        return `[${align}]${text}[/${align}]\n`
      }
      return text + '\n'
    }
    default:
      return inner
  }
}

function cssColor(value: string): string {
  const text = (value ?? '').trim()
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text
  if (/^rgba?\([0-9.,\s%]+\)$/i.test(text)) return text
  const rgb = text.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/i)
  if (rgb) {
    const toHex = (n: string) => Number(n).toString(16).padStart(2, '0')
    return `#${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`.toUpperCase()
  }
  return ''
}

const SIZE_BY_PX: [number, string][] = [
  [13, '2'],
  [14, '3'],
  [16, '4'],
  [18, '5'],
  [22, '6'],
  [28, '7'],
]

function sizeFromPx(value: string): string {
  const px = Number.parseFloat(value ?? '')
  if (!Number.isFinite(px)) return ''
  if (px <= 12) return '1'
  let best = '3'
  let diff = Infinity
  for (const [target, size] of SIZE_BY_PX) {
    const d = Math.abs(target - px)
    if (d < diff) {
      diff = d
      best = size
    }
  }
  return best
}

function fontFromFamily(value: string): string {
  const text = (value ?? '').toLowerCase()
  if (text.includes('mono') || text.includes('courier')) return 'mono'
  if (text.includes('serif') || text.includes('georgia') || text.includes('songti')) return 'serif'
  return ''
}

/** contentEditable 根节点 → BBCode 源码 */
export function serializeEditableHtml(root: HTMLElement): string {
  return serializeChildren(root)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/* --------------------------- 代码模式颜色标签替换 --------------------------- */

export interface ColorApplyResult {
  value: string
  start: number
  end: number
  replaced: boolean
}

interface ColorPair {
  openStart: number
  openEnd: number
  closeStart: number
  closeEnd: number
  attr: string | null
  valueStart: number
  valueEnd: number
}

/** 找到包含选区的最内层 [tag=...] 标签对 */
function findEnclosingPair(
  source: string,
  selectionStart: number,
  selectionEnd: number,
  tag: 'color' | 'bg',
): ColorPair | null {
  const re = new RegExp(`\\[(\\/?)${tag}(?:=([^[\\]]*))?\\]`, 'gi')
  const stack: { openStart: number; openEnd: number; attr: string | null; valueStart: number; valueEnd: number }[] = []
  const pairs: ColorPair[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    const closing = match[1] === '/'
    if (!closing) {
      const whole = match[0]
      const attrText = match[2] ?? null
      const tokenStart = match.index
      if (attrText !== null) {
        const valueStart = tokenStart + 1 + tag.length + 1
        stack.push({
          openStart: tokenStart,
          openEnd: tokenStart + whole.length,
          attr: attrText,
          valueStart,
          valueEnd: valueStart + attrText.length,
        })
      } else {
        stack.push({ openStart: tokenStart, openEnd: tokenStart + whole.length, attr: null, valueStart: -1, valueEnd: -1 })
      }
    } else if (stack.length > 0) {
      const open = stack.pop() as (typeof stack)[number]
      pairs.push({
        openStart: open.openStart,
        openEnd: open.openEnd,
        closeStart: match.index,
        closeEnd: match.index + match[0].length,
        attr: open.attr,
        valueStart: open.valueStart,
        valueEnd: open.valueEnd,
      })
    }
  }
  const containing = pairs.filter((pair) => pair.openStart < selectionStart && pair.closeEnd >= selectionEnd)
  if (containing.length === 0) return null
  containing.sort((a, b) => b.openStart - a.openStart)
  return containing[0]
}

/**
 * 应用颜色 / 背景色：
 * - 若选区已处于同名标签内，直接修改该标签的属性，避免 `[color=a][color=b]…[/color][/color]` 嵌套；
 * - 否则用新标签包裹选区。
 */
export function applyColorTag(
  source: string,
  selectionStart: number,
  selectionEnd: number,
  tag: 'color' | 'bg',
  value: string,
): ColorApplyResult {
  const pair = findEnclosingPair(source, selectionStart, selectionEnd, tag)
  if (pair) {
    let next: string
    if (pair.attr === null) {
      next = source.slice(0, pair.openStart) + `[${tag}=${value}]` + source.slice(pair.openEnd)
    } else {
      next = source.slice(0, pair.valueStart) + value + source.slice(pair.valueEnd)
    }
    const delta = next.length - source.length
    const shift = selectionStart > pair.openStart ? 0 : delta
    return {
      value: next,
      start: Math.max(0, selectionStart + shift),
      end: Math.max(0, selectionEnd + shift),
      replaced: true,
    }
  }
  const open = `[${tag}=${value}]`
  const close = `[/${tag}]`
  const next =
    source.slice(0, selectionStart) + open + source.slice(selectionStart, selectionEnd) + close + source.slice(selectionEnd)
  return {
    value: next,
    start: selectionStart + open.length,
    end: selectionEnd + open.length,
    replaced: false,
  }
}

/* ---------------------- 可编辑预览选区 ↔ BBCode 源码偏移 ---------------------- */

interface TextSegment {
  start: number
  end: number
  text: string
}

/** 按 AST 收集源码中的文本片段（含 [code] 内部文本），并映射回源码位置 */
function sourceTextSegments(source: string): TextSegment[] {
  const nodes = parseBBCode(source)
  const texts: string[] = []
  const walk = (list: BBCodeNode[]) => {
    for (const node of list) {
      if (node.type === 'text') texts.push(node.text)
      else walk(node.children)
    }
  }
  walk(nodes)

  const segments: TextSegment[] = []
  let cursor = 0
  for (const text of texts) {
    if (text.length === 0) {
      segments.push({ start: cursor, end: cursor, text })
      continue
    }
    const index = source.indexOf(text, cursor)
    const start = index === -1 ? cursor : index
    segments.push({ start, end: start + text.length, text })
    cursor = start + text.length
  }
  return segments
}

/** 纯文本偏移 → BBCode 源码偏移 */
export function plainOffsetToSource(source: string, plainOffset: number): number {
  const segments = sourceTextSegments(source)
  let consumed = 0
  for (const segment of segments) {
    const length = segment.text.length
    if (plainOffset <= consumed + length) {
      return segment.start + Math.max(0, plainOffset - consumed)
    }
    consumed += length
  }
  return source.length
}

/** BBCode 源码偏移 → 纯文本偏移 */
export function sourceOffsetToPlain(source: string, sourceOffset: number): number {
  const segments = sourceTextSegments(source)
  let consumed = 0
  for (const segment of segments) {
    if (sourceOffset >= segment.start && sourceOffset <= segment.end) {
      return consumed + Math.max(0, sourceOffset - segment.start)
    }
    consumed += segment.text.length
  }
  return consumed
}

function rangeTextLength(range: Range): number {
  return range.toString().length
}

/** 可编辑区域里的 DOM Range → BBCode 源码 [start, end) 偏移 */
export function domSelectionToSource(
  root: HTMLElement,
  range: Range,
  source: string,
): { start: number; end: number } | null {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const startRange = document.createRange()
  startRange.selectNodeContents(root)
  startRange.setEnd(range.startContainer, range.startOffset)
  const endRange = document.createRange()
  endRange.selectNodeContents(root)
  endRange.setEnd(range.endContainer, range.endOffset)
  const plainStart = rangeTextLength(startRange)
  const plainEnd = rangeTextLength(endRange)
  return {
    start: plainOffsetToSource(source, plainStart),
    end: plainOffsetToSource(source, plainEnd),
  }
}

/** BBCode 源码偏移 → 可编辑区域里的 DOM Range（用于操作后恢复选区） */
export function sourceSelectionToDomRange(
  root: HTMLElement,
  source: string,
  start: number,
  end: number,
): Range | null {
  const plainStart = sourceOffsetToPlain(source, start)
  const plainEnd = sourceOffsetToPlain(source, end)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let consumed = 0
  let startNode: Text | null = null
  let startOffset = 0
  let endNode: Text | null = null
  let endOffset = 0
  let node = walker.nextNode() as Text | null
  while (node) {
    const length = node.nodeValue?.length ?? 0
    if (!startNode && plainStart <= consumed + length) {
      startNode = node
      startOffset = Math.max(0, plainStart - consumed)
    }
    if (!endNode && plainEnd <= consumed + length) {
      endNode = node
      endOffset = Math.max(0, plainEnd - consumed)
      break
    }
    consumed += length
    node = walker.nextNode() as Text | null
  }
  if (!startNode || !endNode) return null
  const range = document.createRange()
  range.setStart(startNode, Math.min(startOffset, startNode.nodeValue?.length ?? 0))
  range.setEnd(endNode, Math.min(endOffset, endNode.nodeValue?.length ?? 0))
  return range
}

