// 填空题内联空：把题干里的 {{1}}、{{2}}… 占位符渲染为作答输入框（作答）或下划线（打印 / 只读展示）
import { Fragment, type ReactNode } from 'react'
import {
  BLANK_MARKER_RE,
  blankMarkerIndexes,
  blankSizeOf,
  clampBlankLines,
  clampBlankWidth,
} from '@/core/utils/questions'

export interface BlankSegment {
  kind: 'text' | 'blank'
  value?: string
  index?: number
}

/** 按 {{n}} 占位符切分文本（n 为 1–100 的整数才视为空，其余原样保留） */
export function splitBlankMarkerText(text: string): BlankSegment[] {
  const parts: BlankSegment[] = []
  const re = new RegExp(BLANK_MARKER_RE.source, 'g')
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const index = Number(match[1])
    if (!Number.isInteger(index) || index < 1 || index > 100) continue
    if (match.index > last) parts.push({ kind: 'text', value: text.slice(last, match.index) })
    parts.push({ kind: 'blank', index })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ kind: 'text', value: text.slice(last) })
  return parts
}

/** 题干是否包含内联空占位符 */
export function hasInlineBlanks(stem: string | undefined | null): boolean {
  return blankMarkerIndexes(stem).length > 0
}

function renderLines(text: string): ReactNode {
  if (!text.includes('\n')) return text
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

/** 生成 BBCodeView 的 renderText 回调：文本里的占位符交给 renderBlank 渲染为输入框 / 横线 */
export function createBlankTextRenderer(renderBlank: (index: number) => ReactNode) {
  return (text: string): ReactNode => {
    const parts = splitBlankMarkerText(text)
    if (!parts.some((part) => part.kind === 'blank')) return renderLines(text)
    return (
      <>
        {parts.map((part, i) =>
          part.kind === 'blank' ? (
            <Fragment key={`b${i}`}>{renderBlank(part.index as number)}</Fragment>
          ) : (
            <Fragment key={`t${i}`}>{renderLines(part.value ?? '')}</Fragment>
          ),
        )}
      </>
    )
  }
}

/** 只读 / 打印用内联横线（宽度与答题输入框一致） */
export function BlankLine({ width }: { width?: number }) {
  return (
    <span
      data-fill-blank-line
      aria-hidden="true"
      className="mx-1 inline-block"
      style={{
        width: `${clampBlankWidth(width)}px`,
        maxWidth: '100%',
        height: '1.1em',
        verticalAlign: '-0.2em',
        borderBottom: '1px solid currentColor',
      }}
    />
  )
}

/** 只读 / 打印用多行空：n 行完整横线 */
export function BlankLines({ lines }: { lines?: number }) {
  const count = clampBlankLines(lines)
  return (
    <span data-fill-blank-lines className="my-1 inline-block w-full align-top">
      {Array.from({ length: count }, (_, index) => (
        <span
          key={index}
          data-fill-blank-line
          aria-hidden="true"
          className="my-1.5 block w-full border-b border-current"
        />
      ))}
    </span>
  )
}

export type BlankSizeSource = {
  blankShape?: unknown
  blankWidth?: unknown
  blankLines?: unknown
}

/** 按预设渲染只读空：多行预设渲染 n 行横线，其余渲染内联横线 */
export function readOnlyBlankNode(source: BlankSizeSource, key?: string | number) {
  const size = blankSizeOf(source)
  return size.block ? (
    <BlankLines key={key} lines={size.lines} />
  ) : (
    <BlankLine key={key} width={size.width} />
  )
}

/** 只读页面的 renderText 回调；题干没有占位符时返回 undefined（走默认文本渲染） */
export function readOnlyBlankRenderer(
  stem: string | undefined | null,
  source?: BlankSizeSource | number,
) {
  if (!hasInlineBlanks(stem)) return undefined
  const blank: BlankSizeSource =
    typeof source === 'number' ? { blankWidth: source } : source ?? {}
  const render = createBlankTextRenderer((index) => readOnlyBlankNode(blank, index))
  return render
}

/** 题干未嵌入（或全部）空的行内作答输入框宽度 */
export function inlineBlankWidth(width?: number): string {
  return `${clampBlankWidth(width)}px`
}
