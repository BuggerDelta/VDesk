// BBCode 解析器（docs/03 第 5 节）：源码 → AST，支持嵌套、容错、代码块原样、列表/表格/公式/图片/引用
// 容错约定：未知标签原样保留；未闭合标签按纯文本输出；嵌套深度上限 10 层。

export type BBCodeNode =
  | { type: 'text'; text: string }
  | { type: 'tag'; tag: string; attrs: string | null; children: BBCodeNode[] }

export const MAX_DEPTH = 10

/** 自闭合标签（无需匹配结束标签） */
const SELF_CLOSING = new Set(['hr', 'br', '*'])

/** 原样输出内部文本的标签（内部不再解析）：块级代码 / 行内代码 */
const RAW_TEXT_TAGS = new Set(['code', 'icode'])

// 标签名：常规字母开头标识符，或列表项标记 `*`（[list][*]项[/list]）
const TAG_RE = /\[(\/?)(\*|[a-zA-Z][a-zA-Z0-9*]*)(?:=([^[\]]*))?\]/g

interface Frame {
  tag: string
  attrs: string | null
  children: BBCodeNode[]
  parent: BBCodeNode[]
  start: number
}

function pushText(target: BBCodeNode[], text: string) {
  if (!text) return
  const last = target[target.length - 1]
  if (last && last.type === 'text') last.text += text
  else target.push({ type: 'text', text })
}

/**
 * 解析 BBCode 源码。
 * - 代码块 `[code]...[/code]` 内部一律作为纯文本，不解析标签；
 * - 未闭合的标签：从开启位置到文末整体回退为纯文本；
 * - 未知标签由渲染层负责原样输出（AST 中保留标签节点）。
 */
export function parseBBCode(source: string): BBCodeNode[] {
  const result: BBCodeNode[] = []
  const stack: Frame[] = []
  const currentTarget = (): BBCodeNode[] =>
    stack.length > 0 ? stack[stack.length - 1].children : result

  const emitText = (text: string) => pushText(currentTarget(), text)

  let index = 0
  while (index < source.length) {
    const open = source.indexOf('[', index)
    if (open === -1) {
      emitText(source.slice(index))
      break
    }
    if (open > index) emitText(source.slice(index, open))

    TAG_RE.lastIndex = open
    const match = TAG_RE.exec(source)
    if (!match || match.index !== open) {
      // 不是合法标签起始，按普通字符处理
      emitText('[')
      index = open + 1
      continue
    }

    const closing = match[1] === '/'
    const tag = match[2].toLowerCase()
    const attrs = match[3] ?? null
    const tokenEnd = TAG_RE.lastIndex

    if (closing) {
      // 从栈顶向下找匹配的开启标签
      let matchIndex = -1
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          matchIndex = i
          break
        }
      }
      if (matchIndex === -1) {
        // 多余的结束标签按文本保留
        emitText(match[0])
        index = tokenEnd
        continue
      }
      // 关闭匹配帧；其上层未闭合帧回退为纯文本
      while (stack.length - 1 > matchIndex) {
        const frame = stack.pop() as Frame
        pushText(frame.parent, source.slice(frame.start))
      }
      const frame = stack.pop() as Frame
      frame.parent.push({ type: 'tag', tag: frame.tag, attrs: frame.attrs, children: frame.children })
      index = tokenEnd
      continue
    }

    // 开启标签
    if (SELF_CLOSING.has(tag)) {
      if (tag === '*') {
        currentTarget().push({ type: 'tag', tag: '*', attrs: null, children: [] })
      } else {
        currentTarget().push({ type: 'tag', tag, attrs, children: [] })
      }
      index = tokenEnd
      continue
    }

    // 代码块：直接找到对应结束标签，内部保持原文
    if (RAW_TEXT_TAGS.has(tag)) {
      const closeToken = `[/${tag}]`
      const closeIndex = source.toLowerCase().indexOf(closeToken, tokenEnd)
      if (closeIndex === -1) {
        // 未闭合代码块 → 原文保留（含开启标签）
        emitText(source.slice(open))
        break
      }
      currentTarget().push({
        type: 'tag',
        tag,
        attrs,
        children: [{ type: 'text', text: source.slice(tokenEnd, closeIndex) }],
      })
      index = closeIndex + closeToken.length
      continue
    }

    if (stack.length >= MAX_DEPTH) {
      // 超过最大嵌套层数：将开启标签按文本处理
      emitText(match[0])
      index = tokenEnd
      continue
    }

    stack.push({
      tag,
      attrs,
      children: [],
      parent: currentTarget(),
      start: open,
    })
    index = tokenEnd
  }

  // 文末仍未闭合的标签：整段回退为纯文本
  while (stack.length > 0) {
    const frame = stack.pop() as Frame
    pushText(frame.parent, source.slice(frame.start))
  }

  return result
}

/** AST → 纯文本（用于字数统计 / 摘要） */
export function bbcodeToPlainText(source: string): string {
  const walk = (nodes: BBCodeNode[]): string =>
    nodes
      .map((node) => {
        if (node.type === 'text') return node.text
        if (node.tag === 'img' || node.tag === 'hr' || node.tag === 'br') return node.tag === 'br' ? '\n' : ' '
        if (node.tag === 'math' || node.tag === 'chem')
          return `[${node.tag}]${walk(node.children)}[/${node.tag}]`
        return walk(node.children)
      })
      .join('')
  return walk(parseBBCode(source))
}
