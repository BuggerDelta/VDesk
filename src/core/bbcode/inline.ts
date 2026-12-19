// 行内 BBCode 富文本操作（D7 增强）：部分选中拆样式、再次应用取消、禁止同名标签嵌套。
//
// 支持样式：b / i / u / s（无属性）、color / bg / size / font（带属性）。
import { parseBBCode, type BBCodeNode } from './parser'
// 所有操作都在 BBCode 源码字符串上完成，返回新源码与新的选区，供代码模式与可编辑预览共用。

export type InlineKind = 'b' | 'i' | 'u' | 's' | 'color' | 'bg' | 'size' | 'font'

export interface InlineStyle {
  kind: InlineKind
  value?: string
}

export interface ApplyInlineResult {
  value: string
  start: number
  end: number
  /** 本次操作是取消已有样式（true）还是应用/替换样式（false） */
  removed: boolean
}

const UNVALUED = new Set<InlineKind>(['b', 'i', 'u', 's'])

export const INLINE_KINDS: InlineKind[] = ['b', 'i', 'u', 's', 'color', 'bg', 'size', 'font']

export function isInlineKind(tag: string): tag is InlineKind {
  return (INLINE_KINDS as string[]).includes(tag)
}

export function styleKey(style: InlineStyle): string {
  return UNVALUED.has(style.kind) ? style.kind : `${style.kind}=${style.value ?? ''}`
}

function sameStyle(a: { kind: InlineKind; value?: string | null }, b: InlineStyle): boolean {
  if (a.kind !== b.kind) return false
  if (UNVALUED.has(a.kind)) return true
  return (a.value ?? '').trim() === (b.value ?? '').trim()
}

function openTag(style: InlineStyle): string {
  if (UNVALUED.has(style.kind)) return `[${style.kind}]`
  return `[${style.kind}=${style.value ?? ''}]`
}

function closeTag(kind: InlineKind): string {
  return `[/${kind}]`
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface TagPair {
  openStart: number
  openEnd: number
  contentStart: number
  contentEnd: number
  closeEnd: number
  value: string | null
  depth: number
}

/** 扫描指定样式的标签对（含嵌套，用于规范化） */
function findPairs(source: string, kind: InlineKind): TagPair[] {
  const re = new RegExp(`\\[(\\/?)(${escapeRegExp(kind)})(?:=([^[\\]]*))?\\]`, 'gi')
  const stack: { openStart: number; openEnd: number; value: string | null }[] = []
  const pairs: TagPair[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    if (match[1] === '/') {
      const open = stack.pop()
      if (!open) continue
      pairs.push({
        openStart: open.openStart,
        openEnd: open.openEnd,
        contentStart: open.openEnd,
        contentEnd: match.index,
        closeEnd: match.index + match[0].length,
        value: open.value,
        depth: stack.length,
      })
    } else {
      stack.push({ openStart: match.index, openEnd: match.index + match[0].length, value: match[3] ?? null })
    }
  }
  return pairs.sort((a, b) => a.openStart - b.openStart)
}

/** 移除空的样式标签（反复执行直到稳定） */
function dropEmptyTags(source: string, kind: InlineKind): string {
  let next = source
  for (let i = 0; i < 20; i++) {
    const re = new RegExp(`\\[${escapeRegExp(kind)}(?:=[^[\\]]*)?\\]\\s*\\[/${escapeRegExp(kind)}\\]`, 'g')
    const replaced = next.replace(re, '')
    if (replaced === next) break
    next = replaced
  }
  return next
}

/** 合并相邻的同名同样式标签：[color=a]x[/color][color=a]y[/color] → [color=a]xy[/color] */
function mergeAdjacent(source: string, kind: InlineKind): string {
  let next = source
  for (let i = 0; i < 20; i++) {
    const pairs = findPairs(next, kind)
    let changed = false
    for (let index = 0; index < pairs.length - 1; index++) {
      const left = pairs[index]
      const right = pairs[index + 1]
      if (!left || !right) continue
      if (left.closeEnd !== right.openStart) continue
      if (left.depth !== right.depth) continue
      if ((left.value ?? '') !== (right.value ?? '')) continue
      const leftOpen = next.slice(left.openStart, left.openEnd)
      const merged = `${next.slice(0, left.openStart)}${leftOpen}${next.slice(left.contentStart, left.contentEnd)}${next.slice(
        right.contentStart,
        right.contentEnd,
      )}${closeTag(kind)}${next.slice(right.closeEnd)}`
      next = merged
      changed = true
      break
    }
    if (!changed) break
  }
  return next
}

/** 同名标签嵌套时：同值/无属性直接去掉内层标签（不影响显示） */
function unwrapSameKind(source: string, kind: InlineKind): string {
  let next = source
  for (let round = 0; round < 20; round++) {
    const pairs = findPairs(next, kind)
    let changed = false
    for (let i = 0; i < pairs.length; i++) {
      const inner = pairs[i]
      for (let j = 0; j < pairs.length; j++) {
        if (i === j) continue
        const outer = pairs[j]
        if (inner.openStart <= outer.openStart || inner.closeEnd >= outer.closeEnd) continue
        if ((inner.value ?? '') !== (outer.value ?? '')) continue
        // 去掉内层的开/关标签（外层样式已覆盖）
        const withoutInner = next.slice(0, inner.openStart) + next.slice(inner.openEnd, inner.contentEnd) + next.slice(inner.closeEnd)
        next = withoutInner
        changed = true
        break
      }
      if (changed) break
    }
    if (!changed) break
  }
  return next
}

/** 规范化单个样式：去空标签、合并相邻、去掉重复的同名嵌套 */
function normalizeKind(source: string, kind: InlineKind | null): string {
  let next = source
  const kinds = kind ? [kind] : INLINE_KINDS
  for (let round = 0; round < 5; round++) {
    const before = next
    for (const item of kinds) {
      next = unwrapSameKind(next, item)
      next = mergeAdjacent(next, item)
      next = dropEmptyTags(next, item)
    }
    if (next === before) break
  }
  return next
}

/** 规范化全部行内标签（不处理块级标签） */
export function normalizeInlineMarkup(source: string): string {
  return normalizeKind(source, null)
}

interface TextSegment {
  start: number
  end: number
}

/** 按 AST 文本节点收集源码中的文本字符区间（标签字符不计入） */
function collectTextSegments(source: string): TextSegment[] {
  const texts: string[] = []
  const walk = (nodes: BBCodeNode[]) => {
    for (const node of nodes) {
      if (node.type === 'text') texts.push(node.text)
      else walk(node.children)
    }
  }
  walk(parseBBCode(source))

  const segments: TextSegment[] = []
  let cursor = 0
  for (const text of texts) {
    if (!text) continue
    const index = source.indexOf(text, cursor)
    const start = index === -1 ? cursor : index
    segments.push({ start, end: start + text.length })
    cursor = start + text.length
  }
  return segments
}

/** 计算选区在 target pair 内容中的覆盖长度 */
function overlapLength(start: number, end: number, from: number, to: number): number {
  return Math.max(0, Math.min(end, to) - Math.max(start, from))
}

/**
 * 应用/取消行内样式。
 *
 * - 选中区域完全处于同样式（颜色等需同值）中 → 取消选中部分的样式（前后保留原样式，自动拆分为多个标签）；
 * - 否则把样式应用到整个选区：先去掉选区内已有的同名标签（避免嵌套），再在选区两端包裹新标签；
 * - 部分选中已有颜色：原颜色在选区两侧保留，选区改为新颜色，即
 *   `[color=a]texttext[/color]` 选中后半段设 b 色 → `[color=a]text[/color][color=b]text[/color]`。
 */
export function applyInlineStyle(
  source: string,
  start: number,
  end: number,
  style: InlineStyle,
): ApplyInlineResult {
  const { kind } = style
  const clampedStart = Math.max(0, Math.min(source.length, Math.min(start, end)))
  const clampedEnd = Math.max(0, Math.min(source.length, Math.max(start, end)))
  if (clampedStart === clampedEnd) {
    return { value: source, start: clampedStart, end: clampedEnd, removed: false }
  }

  // 用两个私有字符标记选区边界，规范化/增删标签后仍能精确找回新选区
  const LEFT = '\uE000'
  const RIGHT = '\uE001'
  const marked = source.slice(0, clampedStart) + LEFT + source.slice(clampedStart, clampedEnd) + RIGHT + source.slice(clampedEnd)
  const normalized = normalizeKind(marked, kind)
  const leftIndex = normalized.indexOf(LEFT)
  const rightIndex = normalized.indexOf(RIGHT)
  if (leftIndex < 0 || rightIndex < 0) {
    return { value: source, start: clampedStart, end: clampedEnd, removed: false }
  }
  // 选区包含左右边界标记，保证标签对替换后标记落在「选中内容」内
  const selStart = leftIndex
  const selEnd = rightIndex + 1

  const pairs = findPairs(normalized, kind)

  // 只统计「文本字符」的覆盖情况：标签、选区标记都不算内容
  const textChars = collectTextSegments(normalized)
  let selectedTextLength = 0
  let covered = 0
  let sameValueAll = true
  for (const segment of textChars) {
    const from = Math.max(segment.start, leftIndex + 1)
    const to = Math.min(segment.end, rightIndex)
    if (from >= to) continue
    selectedTextLength += to - from
    let segmentCovered = 0
    for (const pair of pairs) {
      const inter = overlapLength(from, to, pair.contentStart, pair.contentEnd)
      if (inter <= 0) continue
      segmentCovered += inter
      if (!sameStyle({ kind, value: pair.value }, style)) sameValueAll = false
    }
    covered += Math.min(segmentCovered, to - from)
  }
  const toggleOff = selectedTextLength > 0 && covered >= selectedTextLength && sameValueAll

  interface Edit {
    from: number
    to: number
    text: string
  }
  const edits: Edit[] = []
  for (const pair of pairs) {
    const inter = overlapLength(selStart, selEnd, pair.contentStart, pair.contentEnd)
    if (inter <= 0) continue
    const beforeEnd = Math.min(Math.max(selStart, pair.contentStart), pair.contentEnd)
    const before = pair.contentStart < beforeEnd ? normalized.slice(pair.contentStart, beforeEnd) : ''
    const selectedFrom = Math.max(selStart, pair.contentStart)
    const selectedTo = Math.min(selEnd, pair.contentEnd)
    const selected = selectedFrom < selectedTo ? normalized.slice(selectedFrom, selectedTo) : ''
    const afterFrom = Math.max(selEnd, pair.contentStart)
    const after = afterFrom < pair.contentEnd ? normalized.slice(afterFrom, pair.contentEnd) : ''
    const open = normalized.slice(pair.openStart, pair.openEnd)
    const close = closeTag(kind)
    const pieces: string[] = []
    if (before) pieces.push(open + before + close)
    pieces.push(selected)
    if (after) pieces.push(open + after + close)
    edits.push({ from: pair.openStart, to: pair.closeEnd, text: pieces.join('') })
  }

  // 应用标签对替换（规范化后同名标签互不嵌套，编辑区间不重叠）
  edits.sort((a, b) => b.from - a.from)
  let result = normalized
  for (const edit of edits) {
    result = result.slice(0, edit.from) + edit.text + result.slice(edit.to)
  }
  if (!toggleOff) {
    const left = result.indexOf(LEFT)
    const right = result.indexOf(RIGHT)
    if (left < 0 || right < 0) return { value: source, start: clampedStart, end: clampedEnd, removed: false }
    const open = openTag(style)
    result = result.slice(0, left + 1) + open + result.slice(left + 1, right) + closeTag(kind) + result.slice(right)
  }

  const left = result.indexOf(LEFT)
  const right = result.indexOf(RIGHT)
  if (left < 0 || right < 0) return { value: source, start: clampedStart, end: clampedEnd, removed: false }

  // 记录选区边界的纯文本偏移；去掉标记后再规范化（标记会阻止相邻同名标签合并），
  // 最后按纯文本偏移把选区映射回规范化后的源码位置。
  const plainStartLength = textLengthBefore(result, left)
  // 右边界之前的纯文本计数会把左侧选区标记（\uE000，占 1 个字符）也算进去，
  // 而该标记随后会被移除；不扣除这 1 个字符会让恢复后的选区末尾向后多选 1 个字符。
  const plainEndLength = textLengthBefore(result, right) - 1
  const withoutMarkers = result.replace(LEFT, '').replace(RIGHT, '')
  const value = normalizeKind(withoutMarkers, kind)
  // 恢复后的选区只落在「文字内容」上：起点取第 plainStartLength 个纯文本字符，终点取最后一个
  // 字符之后，不能把选区两侧的 BBCode 标签选进来（跨标签选区中间的标签无法从 textarea 选区排除）。
  const nextStart = sourceOffsetForPlainChar(value, plainStartLength, 'start')
  const nextEnd = sourceOffsetForPlainChar(value, plainEndLength, 'end')
  return {
    value,
    start: Math.min(nextStart, value.length),
    end: Math.min(Math.max(nextEnd, nextStart), value.length),
    removed: toggleOff,
  }
}

/** 某个源码位置之前的纯文本字符数 */
function textLengthBefore(source: string, position: number): number {
  let total = 0
  for (const segment of collectTextSegments(source)) {
    if (position <= segment.start) break
    total += Math.min(position, segment.end) - segment.start
  }
  return total
}

/**
 * 纯文本偏移 → 源码中的「文字字符」边界（用于操作后恢复选区，不含任何标签）。
 *
 * - side='start'：第 plainOffset 个纯文本字符的起始位置；
 * - side='end'：第 plainOffset-1 个字符的末尾，即选区终点落在文字上而不是标签上。
 *
 * 这样应用/取消样式后，选中的源码恰好是原来的文字内容（跨标签的选区中间仍会带上标签，
 * 这是 textarea 单段选区无法避免的）。
 */
function sourceOffsetForPlainChar(source: string, plainOffset: number, side: 'start' | 'end'): number {
  const segments = collectTextSegments(source)
  if (segments.length === 0) return 0
  let consumed = 0
  let totalText = 0
  for (const segment of segments) {
    const length = segment.end - segment.start
    totalText += length
    if (side === 'start') {
      if (plainOffset < consumed + length) return segment.start + (plainOffset - consumed)
    } else if (plainOffset > consumed && plainOffset <= consumed + length) {
      return segment.start + (plainOffset - consumed)
    }
    consumed += length
  }
  // 终点贴在文末：落在最后一个文字字符之后，避免把尾部标签选进来
  if (plainOffset >= totalText) {
    const last = segments[segments.length - 1]
    if (last) return last.end
  }
  const first = segments[0]
  return first ? first.start : 0
}
