// BBCode 渲染器（docs/03 第 5 节）：AST → React 元素。
// 白名单映射，未知标签原样降级为文本；不生成 HTML 字符串（KaTeX 除外，公式内容经 KaTeX 安全渲染）。
import { createContext, Fragment, useContext, useMemo, type ReactNode } from 'react'
import katex from 'katex'
// mhchem 扩展（D28）：给 KaTeX 注册 \ce{}，供 [chem] 化学式 / 化学方程式使用
import 'katex/contrib/mhchem'
import clsx from 'clsx'
import { useBlobUrl } from '@/core/hooks/useBlobUrl'
import { parseBBCode, type BBCodeNode } from './parser'

export interface BBCodeViewProps {
  source: string
  className?: string
  /**
   * 根元素标签：div（默认，块级位置：笔记预览 / 题干 / 解析等）；
   * span 用于 <label>、<p> 等只允许行内内容的位置（如选项内容）。
   */
  as?: 'div' | 'span'
  /** 不注入默认字号 / 文字颜色，改为继承父级（纸面页面用更紧凑字号排版时使用） */
  inherit?: boolean
  /**
   * 自定义文本节点渲染（可选）：用于把题干里的占位符（如填空 {{1}}）渲染成输入框 / 横线。
   * 入参是单个文本节点原文（可能含换行），返回的节点必须是行内内容；未提供时按默认文本渲染。
   */
  renderText?: (text: string) => ReactNode
}

/** BBCode 文本节点自定义渲染上下文（由 BBCodeView 的 renderText 属性注入） */
const BBCodeTextRendererContext = createContext<((text: string) => ReactNode) | null>(null)

const SIZE_MAP: Record<string, string> = {
  '1': '0.8em',
  '2': '0.9em',
  '3': '1em',
  '4': '1.1em',
  '5': '1.25em',
  '6': '1.5em',
  '7': '1.85em',
}

function safeColor(value: string | null): string | undefined {
  if (!value) return undefined
  const text = value.trim()
  if (/^#[0-9a-f]{3,8}$/i.test(text)) return text
  if (/^rgba?\([0-9.,\s%]+\)$/i.test(text)) return text
  return undefined
}

function safeUrl(value: string | null): string | undefined {
  if (!value) return undefined
  const url = value.trim()
  if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) return url
  return undefined
}

function textOf(nodes: BBCodeNode[]): string {
  return nodes
    .map((node) => (node.type === 'text' ? node.text : textOf(node.children)))
    .join('')
}

function innerText(node: Extract<BBCodeNode, { type: 'tag' }>): string {
  return textOf(node.children).replace(/\u00a0/g, ' ').trim()
}

function isBlankText(node: BBCodeNode): boolean {
  return node.type === 'text' && node.text.trim() === ''
}

/**
 * 去掉块级容器（引用 / 列表项 / 标题 / 对齐 / 表格单元 / 顶层）首尾的空白文本节点。
 * 源码换行会渲染为 <br>，不裁剪会让每个块开头、结尾多出空行。
 */
function trimBlockEdges(nodes: BBCodeNode[]): BBCodeNode[] {
  let start = 0
  let end = nodes.length
  while (start < end && isBlankText(nodes[start])) start += 1
  while (end > start && isBlankText(nodes[end - 1])) end -= 1
  if (start >= end) return []
  const out = nodes.slice(start, end)
  const first = out[0]
  if (first.type === 'text') out[0] = { ...first, text: first.text.replace(/^\s+/, '') }
  const last = out[out.length - 1]
  if (last.type === 'text') out[out.length - 1] = { ...last, text: last.text.replace(/\s+$/, '') }
  return out.filter((node) => node.type !== 'text' || node.text.length > 0)
}

/** 默认文本节点：源码换行渲染为 <br>（等价于每行自动换行，无需手写 [br]） */
function DefaultText({ text }: { text: string }) {
  if (!text.includes('\n')) return <>{text}</>
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return (
    <>
      {lines.map((line, index) => (
        <Fragment key={index}>
          {index > 0 ? <br /> : null}
          {line}
        </Fragment>
      ))}
    </>
  )
}

/** 文本节点：优先使用 BBCodeView 注入的自定义文本渲染（填空题内联空） */
function BBCodeText({ text }: { text: string }) {
  const renderer = useContext(BBCodeTextRendererContext)
  if (renderer) return <>{renderer(text)}</>
  return <DefaultText text={text} />
}

function renderText(text: string, key: string): ReactNode {
  return <BBCodeText key={key} text={text} />
}

/** 图片节点：按 blobId 从 IndexedDB 取图 */
function BBCodeImage({ blobId, width }: { blobId: string; width?: number }) {
  const url = useBlobUrl(blobId)
  if (!url) {
    return (
      <span className="my-1 inline-flex h-16 min-w-[120px] items-center justify-center rounded-ctrl bg-paper px-3 text-[11px] text-muted">
        图片加载中…
      </span>
    )
  }
  return (
    <img
      src={url}
      alt="笔记图片"
      loading="lazy"
      style={width ? { width: `${width}%` } : undefined}
      className={clsx('my-1 block rounded-ctrl border border-line object-contain', width ? undefined : 'max-w-full')}
    />
  )
}

/**
 * KaTeX 公式 / 化学式。
 * chem 为 true 时内容按 mhchem 语法包进 \ce{}：下标直接写数字（H2O）、电荷用 ^（SO4^2-）、
 * 箭头 -> / <=> 表示反应方向，渲染出的元素为正体并带正确的上下标。
 */
function MathNode({ tex, block, chem = false }: { tex: string; block: boolean; chem?: boolean }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(chem ? `\\ce{${tex || ''}}` : tex || '', {
        throwOnError: false,
        displayMode: block,
        output: 'html',
        strict: 'ignore',
      })
    } catch {
      return ''
    }
  }, [tex, block, chem])

  const tag = chem ? 'chem' : 'math'
  const attr = block ? '=block' : ''
  if (!html) {
    return (
      <code className="rounded bg-paper px-1 text-[12px] text-danger">
        [{tag}
        {attr}]{tex}[/{tag}
        {attr}]
      </code>
    )
  }
  return (
    <span
      data-bbcode-math={tag}
      className={clsx(
        chem ? 'bbcode-chem' : 'bbcode-math',
        block ? 'my-2 block overflow-x-auto text-center' : 'inline-block align-middle',
      )}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

function renderNodes(nodes: BBCodeNode[], keyPrefix = ''): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}${index}`
    if (node.type === 'text') return renderText(node.text, key)
    return (
      <Fragment key={key}>
        <TagNode node={node} nodeKey={key} />
      </Fragment>
    )
  })
}

/** 列表：按 [*] 分隔条目 */
function ListBlock({ node, ordered }: { node: Extract<BBCodeNode, { type: 'tag' }>; ordered: boolean }) {
  const items: { children: BBCodeNode[] }[] = []
  let current: BBCodeNode[] | null = null
  const pushItem = (children: BBCodeNode[]) => {
    // [list] 后紧跟换行时会先产生一个只有空白的“当前项”，必须丢弃，
    // 否则列表会多出一个空的第一项
    const content = trimBlockEdges(children)
    if (content.length > 0) items.push({ children: content })
  }
  for (const child of node.children) {
    if (child.type === 'tag' && child.tag === '*') {
      if (current) pushItem(current)
      current = []
      continue
    }
    if (!current) current = []
    current.push(child)
  }
  if (current) pushItem(current)
  // 没有 [*] 标记时把整段内容当作单条（兼容手写 [list]文字[/list]）；
  // 存在 [*] 但条目为空（如工具条刚插入的 [list][*][/list]）则不渲染空项
  const hasMarker = node.children.some((child) => child.type === 'tag' && child.tag === '*')
  if (items.length === 0 && !hasMarker) pushItem(node.children)
  if (items.length === 0) return null
  const ListTag = ordered ? 'ol' : 'ul'
  return (
    <ListTag className={clsx('my-1 space-y-0.5 pl-5', ordered ? 'list-decimal' : 'list-disc')}>
      {items.map((item, index) => (
        <li key={index} className="leading-relaxed">
          {renderNodes(item.children, `li${index}-`)}
        </li>
      ))}
    </ListTag>
  )
}

function TableBlock({ node }: { node: Extract<BBCodeNode, { type: 'tag' }> }) {
  const rows = node.children.filter(
    (child): child is Extract<BBCodeNode, { type: 'tag' }> => child.type === 'tag' && child.tag === 'tr',
  )
  return (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-[13px]">
        <tbody>
          {rows.map((row, rowIndex) => {
            const cells = row.children.filter(
              (child): child is Extract<BBCodeNode, { type: 'tag' }> => child.type === 'tag' && child.tag === 'td',
            )
            return (
              <tr key={rowIndex}>
                {cells.map((cell, cellIndex) => {
                  const CellTag = rowIndex === 0 ? 'th' : 'td'
                  return (
                    <CellTag
                      key={cellIndex}
                      className={clsx(
                        'border border-line px-2 py-1 text-left align-top',
                        rowIndex === 0 ? 'bg-paper font-medium' : 'bg-surface',
                      )}
                    >
                      {renderNodes(trimBlockEdges(cell.children), `t${rowIndex}-${cellIndex}-`)}
                    </CellTag>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function TagNode({ node, nodeKey }: { node: Extract<BBCodeNode, { type: 'tag' }>; nodeKey: string }) {
  const { tag, attrs } = node
  switch (tag) {
    case 'b':
      return <strong className="font-semibold">{renderNodes(node.children, nodeKey)}</strong>
    case 'i':
      return <em>{renderNodes(node.children, nodeKey)}</em>
    case 'u':
      return <u>{renderNodes(node.children, nodeKey)}</u>
    case 's':
      return <s>{renderNodes(node.children, nodeKey)}</s>
    case 'color':
      return (
        <span style={{ color: safeColor(attrs) }}>{renderNodes(node.children, nodeKey)}</span>
      )
    case 'bg':
      return (
        <span style={{ backgroundColor: safeColor(attrs) }} className="rounded px-0.5">
          {renderNodes(node.children, nodeKey)}
        </span>
      )
    case 'size':
      return (
        <span style={{ fontSize: SIZE_MAP[(attrs ?? '').trim()] }}>{renderNodes(node.children, nodeKey)}</span>
      )
    case 'font': {
      const font = (attrs ?? '').trim().toLowerCase()
      return (
        <span className={font === 'serif' ? 'font-serif' : font === 'mono' ? 'font-mono' : undefined}>
          {renderNodes(node.children, nodeKey)}
        </span>
      )
    }
    case 'left':
    case 'center':
    case 'right':
      return <div style={{ textAlign: tag }}>{renderNodes(trimBlockEdges(node.children), nodeKey)}</div>
    case 'h1':
      return (
        <h1 className="mb-1 mt-3 text-xl font-semibold serif">
          {renderNodes(trimBlockEdges(node.children), nodeKey)}
        </h1>
      )
    case 'h2':
      return (
        <h2 className="mb-1 mt-2.5 text-lg font-semibold serif">
          {renderNodes(trimBlockEdges(node.children), nodeKey)}
        </h2>
      )
    case 'h3':
      return (
        <h3 className="mb-1 mt-2 text-base font-semibold serif">
          {renderNodes(trimBlockEdges(node.children), nodeKey)}
        </h3>
      )
    case 'list':
      return <ListBlock node={node} ordered={(attrs ?? '').trim() === '1'} />
    case 'quote':
      return (
        <blockquote className="my-2 whitespace-pre-wrap border-l-[3px] border-accent/40 bg-paper/70 py-1.5 pl-3 text-[13px] leading-relaxed text-muted">
          {renderNodes(trimBlockEdges(node.children), nodeKey)}
        </blockquote>
      )
    case 'code':
      return (
        <pre className="my-2 overflow-x-auto rounded-ctrl border border-line bg-codesoft p-3 font-mono text-[12px] leading-relaxed text-ink">
          <code>{textOf(node.children)}</code>
        </pre>
      )
    case 'icode':
      return (
        <code className="rounded bg-paper px-1 py-0.5 font-mono text-[0.92em] text-ink">
          {textOf(node.children)}
        </code>
      )
    case 'hr':
      return <hr className="my-3 border-line" />
    case 'br':
      return <br />
    case 'img': {
      const widthValue = Number.parseInt((attrs ?? '').trim(), 10)
      const width = Number.isFinite(widthValue) && widthValue > 0 && widthValue <= 100 ? widthValue : undefined
      return <BBCodeImage blobId={innerText(node)} width={width} />
    }
    case 'url': {
      const href = safeUrl(attrs)
      if (!href) return <span>{renderNodes(node.children, nodeKey)}</span>
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue underline underline-offset-2 hover:text-accent"
        >
          {renderNodes(node.children, nodeKey)}
        </a>
      )
    }
    case 'math':
      return <MathNode tex={textOf(node.children)} block={(attrs ?? '').trim() === 'block'} />
    case 'chem':
      return <MathNode tex={textOf(node.children)} block={(attrs ?? '').trim() === 'block'} chem />
    case 'table':
      return <TableBlock node={node} />
    case 'spoiler':
      return (
        <details className="my-2 rounded-ctrl border border-line bg-paper px-3 py-1.5">
          <summary className="cursor-pointer select-none text-[13px] text-muted">点击展开</summary>
          <div className="pt-1.5">{renderNodes(trimBlockEdges(node.children), nodeKey)}</div>
        </details>
      )
    case 'ref': {
      const raw = (attrs ?? '').trim()
      const [type, id] = raw.split(':')
      const routeMap: Record<string, string> = {
        note: 'note',
        paper: 'paper',
        file: 'resource',
        wrong: 'wrong',
      }
      const base = routeMap[type]
      if (!base || !id) return <span>{renderNodes(node.children, nodeKey)}</span>
      return (
        <a
          href={`#/${base}/${id}`}
          className="text-blue underline underline-offset-2 hover:text-accent"
        >
          {renderNodes(node.children, nodeKey)}
        </a>
      )
    }
    case '*':
      return <span>{'*'}</span>
    default:
      // 未知标签：原样保留（含属性）
      return (
        <span>
          [{tag}
          {attrs ? `=${attrs}` : ''}]
          {renderNodes(node.children, nodeKey)}
          [/{tag}]
        </span>
      )
  }
}

/** BBCode 只读渲染组件（笔记预览 / 题干 / 选项 / 解析等复用） */
export function BBCodeView({ source, className, as = 'div', inherit = false, renderText: customRenderText }: BBCodeViewProps) {
  const nodes = useMemo(() => parseBBCode(source ?? ''), [source])
  const classes = clsx(
    'bbcode-view whitespace-pre-wrap leading-relaxed',
    inherit ? undefined : 'text-[14px] text-ink',
    className,
  )
  const content = renderNodes(trimBlockEdges(nodes))
  const body = as === 'span' ? (
      <span data-bbcode-view data-bbcode-inline className={classes}>
        {content}
      </span>
  ) : (
    <div data-bbcode-view className={classes}>
      {content}
    </div>
  )
  if (customRenderText) {
    return <BBCodeTextRendererContext.Provider value={customRenderText}>{body}</BBCodeTextRendererContext.Provider>
  }
  return body
}
