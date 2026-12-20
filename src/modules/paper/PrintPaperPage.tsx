import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowLeft, FileQuestion, Loader2, Printer } from 'lucide-react'
import { BBCodeView } from '@/core/bbcode'
import { EmptyState } from '@/components/common/EmptyState'
import { paperService, type PaperItem } from '@/core/papers'
import type { Paper } from '@/core/types'
import { StemImageList } from '@/components/paper/StemImages'
import { readOnlyBlankNode, readOnlyBlankRenderer } from '@/components/paper/examBlanks'
import {
  DEFAULT_ESSAY_WORDS,
  blankMarkerIndexes,
  effectiveBlankCount,
  essayPrintLines,
  isGroupType,
  isMaterialType,
  isSubjectiveType,
  questionTypeLabel,
} from '@/core/utils/questions'

function formatScore(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/** 1mm = 96/25.4 CSS px */
const MM_TO_PX = 96 / 25.4
/** 每页正文可用高度（mm）：A4 297 - 上下页边距 22 - 页眉页脚约 18 - 安全余量 */
const PAGE_CONTENT_BUDGET_PX = 250 * MM_TO_PX

interface PrintBlockNode {
  key: string
  node: ReactNode
  keepWithNext?: boolean
}

interface PrintBlock extends PrintBlockNode {
  measureNode: ReactNode
}

interface PrintLayout {
  pages: number[][]
  heights: number[]
}

function samePages(a: number[][], b: number[][]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].length !== b[i].length) return false
    for (let j = 0; j < a[i].length; j += 1) if (a[i][j] !== b[i][j]) return false
  }
  return true
}

/**
 * 贪心分页：块按顺序放入当前页，放不下则换页；
 * keepWithNext 的块（标题 / 大题 / 材料）尽量与下一块同页；超高块单独占一页（打印时等比缩小）。
 */
function paginateBlocks(blocks: PrintBlockNode[], heights: number[], budget: number): number[][] {
  const pages: number[][] = []
  let current: number[] = []
  let used = 0
  const flush = () => {
    if (current.length > 0) {
      pages.push(current)
      current = []
      used = 0
    }
  }
  for (let i = 0; i < blocks.length; i += 1) {
    const height = heights[i] ?? 0
    if (height > budget) {
      flush()
      pages.push([i])
      continue
    }
    let needed = height
    if (blocks[i].keepWithNext && i + 1 < blocks.length) {
      const nextHeight = heights[i + 1] ?? 0
      if (nextHeight <= budget) needed += nextHeight
    }
    if (current.length > 0 && used + needed > budget) flush()
    current.push(i)
    used += height
    if (used > budget) flush()
  }
  flush()
  return pages.length > 0 ? pages : [[]]
}

interface PrintMeta {
  paper: Paper
  items: PaperItem[]
  questionCount: number
  totalScore: number
  kindLabel: string
  durationText: string
}

/** 生成打印块（不含页眉 / 页脚页码）；measure=true 时省略所有 data-print-* 标记，避免被选择器重复统计 */
function buildBlockNodes(meta: PrintMeta, measure: boolean): PrintBlockNode[] {
  const { paper, items, questionCount, totalScore, kindLabel, durationText } = meta
  const blocks: PrintBlockNode[] = []
  const attr = (name: string, value?: string | number): Record<string, string | number> =>
    measure ? {} : { [name]: value ?? '' }
  const imgAttr = measure ? 'data-measure-stem-image' : 'data-print-stem-image'

  blocks.push({
    key: 'title',
    keepWithNext: true,
    node: (
      <header className="border-b-2 border-ink/70 pb-3 text-center">
        <h1 className="text-xl font-semibold text-ink serif">{paper.title}</h1>
        <p className="mt-1.5 text-xs text-muted">
          {paper.subject} · {kindLabel} · 共 {questionCount} 题 · 总分 {formatScore(totalScore)} 分
          {paper.durationMin ? ` · 建议用时 ${paper.durationMin} 分钟` : ''}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-x-8 gap-y-2 text-sm text-ink">
          <span>姓名：________________</span>
          <span>班级：________________</span>
          <span>学号：________________</span>
        </div>
        <p className="mt-3 text-xs text-muted">
          共 {questionCount} 题，总分 {formatScore(totalScore)} 分{durationText}。
        </p>
      </header>
    ),
  })

  for (const item of items) {
    const question = item.question
    // 大题标题项：不编号、不占分，打印题干与配图后接排小题
    if (item.groupStart || isGroupType(question.type)) {
      blocks.push({
        key: `group-${question.id}`,
        keepWithNext: true,
        node: (
          <section
            {...attr('data-print-group')}
            {...attr('data-print-group-id', question.id)}
            {...attr('data-print-group-number', item.groupNumber ?? undefined)}
            className="border-b border-line pb-1"
          >
            <div className="flex items-baseline justify-between gap-3">
              <span {...attr('data-group-title')} className="text-[14px] font-semibold text-ink">
                第 {item.groupNumber ?? 1} 大题
              </span>
              <span className="shrink-0 text-xs tabular-nums text-muted">
                共 {item.groupChildCount ?? 0} 小题
              </span>
            </div>
            {question.stem && (
              <BBCodeView source={question.stem} className="mt-1 break-words text-[13px]" />
            )}
            <StemImageList
              blobIds={question.stemImages}
              size="sm"
              dataAttribute={imgAttr}
              className="mt-1.5"
            />
          </section>
        ),
      })
      continue
    }
    if (isMaterialType(question.type)) {
      blocks.push({
        key: `material-${question.id}`,
        keepWithNext: true,
        node: (
          <section
            {...attr('data-print-material')}
            {...attr('data-print-material-id', question.id)}
            className="rounded-card border border-line bg-warning/5 p-3"
          >
            <BBCodeView source={question.stem} className="break-words text-[13px]" />
            <StemImageList
              blobIds={question.stemImages}
              size="sm"
              dataAttribute={imgAttr}
              className="mt-1.5"
            />
          </section>
        ),
      })
      continue
    }

    const options = question.options ?? []
    const isChoice = question.type === 'single' || question.type === 'multiple' || question.type === 'variant'
    const isFill = question.type === 'fill'
    const isJudge = question.type === 'judge'
    const isWritten = isSubjectiveType(question.type)
    const isEssay = question.type === 'essay'
    const essayWords = Math.max(50, Math.round(question.wordLimit ?? DEFAULT_ESSAY_WORDS))
    const writtenLines = isWritten ? (isEssay ? essayPrintLines(question.wordLimit) : 6) : 0
    const blankCount = effectiveBlankCount(question)
    const embeddedBlanks = isFill ? new Set(blankMarkerIndexes(question.stem)) : new Set<number>()
    const extraBlanks = Array.from({ length: blankCount }, (_, idx) => idx + 1).filter(
      (blankNo) => !embeddedBlanks.has(blankNo),
    )

    blocks.push({
      key: `question-${question.id}`,
      node: (
        <section
          {...attr('data-print-question')}
          {...attr('data-print-question-id', question.id)}
          {...attr('data-print-index', item.index ?? undefined)}
        >
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
              <span className="shrink-0 text-[14px] font-medium text-ink">{item.index}.</span>
              <BBCodeView
                source={question.stem}
                className="min-w-0 flex-1 break-words text-[13px]"
                renderText={isFill ? readOnlyBlankRenderer(question.stem, question) : undefined}
              />
            </div>
            <span className="shrink-0 text-xs tabular-nums text-muted">
              （{questionTypeLabel(question.type)}
              {isEssay ? ` · 不少于 ${essayWords} 字` : ''} · {formatScore(item.score)} 分）
            </span>
          </div>

          <StemImageList
            blobIds={question.stemImages}
            size="sm"
            dataAttribute={imgAttr}
            className="mt-1.5"
          />

          {isChoice && options.length > 0 && (
            <ul className="mt-1.5 space-y-0.5">
              {options.map((option) => (
                <li key={option.id} className="break-words text-[13px] leading-relaxed text-ink">
                  <span className="font-medium">{option.id}.</span>{' '}
                  <BBCodeView source={option.content} as="span" inherit />
                </li>
              ))}
            </ul>
          )}

          {isJudge && <p className="mt-2 text-[13px] text-ink">（　　）</p>}

          {isFill && extraBlanks.length > 0 && (
            <div className="mt-2 space-y-2">
              {extraBlanks.map((blankNo) => (
                <div key={blankNo} className="text-[13px] text-ink">
                  （{blankNo}）{readOnlyBlankNode(question)}
                </div>
              ))}
            </div>
          )}
        </section>
      ),
    })

    // 书写横线：每条横线独立成块，可跨页延续；首行块携带旧选择器属性（总行数）
    for (let line = 0; line < writtenLines; line += 1) {
      const first = line === 0
      blocks.push({
        key: `line-${question.id}-${line}`,
        node: (
          <div
            className="px-3"
            {...(first && !measure && !isEssay ? { 'data-print-written-lines': writtenLines } : {})}
            {...(first && !measure && isEssay ? { 'data-print-essay-lines': writtenLines } : {})}
          >
            <div
              {...attr('data-print-line')}
              className={`h-4 ${line === writtenLines - 1 ? 'border-b border-line/70' : 'border-b border-line/40'}`}
            />
          </div>
        ),
      })
    }
  }

  blocks.push({
    key: 'end',
    node: (
      <footer className="border-t border-line pt-3 text-center text-[11px] text-muted">
        试卷结束 · 共 {questionCount} 题 · 总分 {formatScore(totalScore)} 分
      </footer>
    ),
  })

  return blocks
}

/** 打印试卷页（/paper/:id/print）：A4 固定分页卷面，页眉「VDesk试卷」+ 页脚页码，不含答案 */
export function PrintPaperPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()

  const paperQuery = useLiveQuery(async () => {
    if (!id) return { id: null as string | null, paper: null as Paper | null }
    const paper = await paperService.getPaper(id)
    return { id, paper: paper ?? null }
  }, [id])
  const current = paperQuery && paperQuery.id === id ? paperQuery : undefined
  const paper = current?.paper ?? null

  const itemsQuery = useLiveQuery(async () => {
    if (!id) return [] as PaperItem[]
    try {
      return await paperService.getPaperItems(id)
    } catch {
      return [] as PaperItem[]
    }
  }, [id])
  const items = useMemo<PaperItem[]>(() => itemsQuery ?? [], [itemsQuery])

  /** 只统计真正占题号的题目（大题标题项 / 非题目内容 index 为 null，不计分不编号） */
  const questions = useMemo(() => items.filter((item) => item.index !== null), [items])
  const totalScore = useMemo(
    () => Math.round(questions.reduce((sum, item) => sum + item.score, 0) * 10) / 10,
    [questions],
  )

  const meta = useMemo<PrintMeta | null>(() => {
    if (!paper) return null
    return {
      paper,
      items,
      questionCount: questions.length,
      totalScore,
      kindLabel: paper.kind === 'exam' ? '试卷' : '作业',
      durationText: paper.durationMin ? `，建议用时 ${paper.durationMin} 分钟` : '',
    }
  }, [paper, items, questions.length, totalScore])

  const pageNodes = useMemo<PrintBlockNode[]>(() => (meta ? buildBlockNodes(meta, false) : []), [meta])
  const measureNodes = useMemo<PrintBlockNode[]>(() => (meta ? buildBlockNodes(meta, true) : []), [meta])
  const blocks = useMemo<PrintBlock[]>(
    () =>
      pageNodes.map((block, index) => ({
        ...block,
        measureNode: measureNodes[index]?.node ?? null,
      })),
    [pageNodes, measureNodes],
  )

  const measureRef = useRef<HTMLDivElement | null>(null)
  const [layout, setLayout] = useState<PrintLayout | null>(null)

  useLayoutEffect(() => {
    if (!meta || measureNodes.length === 0) {
      setLayout(null)
      return
    }
    const container = measureRef.current
    if (!container) return
    let cancelled = false
    let frame = 0

    const recompute = () => {
      if (cancelled) return
      const el = measureRef.current
      if (!el) return
      // 打印媒体下测量容器被隐藏（display:none），此时子块高度全为 0；
      // 若继续重算会把所有题目挤到一页并写回布局，导致打印 / 导出 PDF 只剩 1 页。
      if (el.getClientRects().length === 0) return
      const heights = Array.from(el.children).map((child) =>
        Math.max(0, (child as HTMLElement).getBoundingClientRect().height),
      )
      const pages = paginateBlocks(measureNodes, heights, PAGE_CONTENT_BUDGET_PX)
      setLayout((prev) => {
        if (
          prev &&
          samePages(prev.pages, pages) &&
          prev.heights.length === heights.length &&
          prev.heights.every((h, i) => Math.abs(h - (heights[i] ?? 0)) < 0.5)
        ) {
          return prev
        }
        return { pages, heights }
      })
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(recompute)
    }

    const observer = new ResizeObserver(schedule)
    observer.observe(container)
    Array.from(container.children).forEach((child) => observer.observe(child))
    container.addEventListener('load', schedule, true)
    window.addEventListener('load', schedule)
    schedule()
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(schedule).catch(() => undefined)
    }
    const timers = [120, 450, 1000].map((delay) => window.setTimeout(schedule, delay))

    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      container.removeEventListener('load', schedule, true)
      window.removeEventListener('load', schedule)
      timers.forEach((timer) => window.clearTimeout(timer))
    }
  }, [meta, measureNodes])

  if (current === undefined || (paper && itemsQuery === undefined)) {
    return (
      <div data-print-loading data-print-page-state="loading" className="flex min-h-full items-center justify-center gap-2 text-sm text-muted">
        <Loader2 size={16} className="animate-spin" />
        加载中…
      </div>
    )
  }

  if (!paper) {
    return (
      <div data-print-error data-print-page-state="error" className="flex min-h-full items-center justify-center bg-paper px-6">
        <EmptyState
          icon={FileQuestion}
          title="试卷不存在或已被删除"
          description="它可能已经被删除，或链接已失效。"
          action={{ label: '返回试卷袋', icon: ArrowLeft, primary: true, onClick: () => navigate('/paper') }}
        />
      </div>
    )
  }

  const pages = layout?.pages ?? []
  const ready = pages.length > 0

  return (
    <div className="min-h-full bg-paper py-6 print:bg-white print:py-0">
      <div data-no-print className="mx-auto mb-4 flex w-full max-w-[820px] items-center gap-2 px-6 print:hidden">
        <button
          type="button"
          onClick={() => navigate(`/paper/${paper.id}`)}
          aria-label="返回试卷"
          className="flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition hover:border-accent hover:text-accent focus-ring"
        >
          <ArrowLeft size={14} />
          返回试卷
        </button>
        <div className="flex-1" />
        <span className="text-xs text-muted">
          {ready ? `共 ${pages.length} 页 · A4` : '正在排版…'}
        </span>
        <button
          type="button"
          onClick={() => window.print()}
          aria-label="打印试卷"
          className="flex h-8 items-center gap-1.5 rounded-ctrl bg-accent px-3 text-[13px] text-white transition hover:brightness-105 focus-ring"
        >
          <Printer size={14} />
          打印试卷
        </button>
      </div>

      <div data-print-page data-print-page-state={ready ? 'ready' : 'loading'} className="print-pages">
        {!ready && (
          <div className="mx-auto flex w-full max-w-[820px] items-center justify-center gap-2 py-16 text-sm text-muted">
            <Loader2 size={16} className="animate-spin" />
            正在排版…
          </div>
        )}
        {ready && (
          <div className="print-pages-scroll overflow-x-auto px-4 pb-2 print:overflow-visible print:p-0">
            <div className="print-pages-stack mx-auto flex w-[210mm] flex-col gap-5 print:block print:w-auto print:gap-0">
              {pages.map((pageBlocks, pageIndex) => (
                <article
                  key={pageIndex}
                  data-print-sheet-page={pageIndex + 1}
                  className="print-page"
                >
                  <div className="print-page-header">
                    <span className="print-page-brand">VDesk试卷</span>
                    <span className="print-page-title">{paper.title}</span>
                  </div>
                  <div className="print-page-content">
                    {pageBlocks.map((blockIndex) => {
                      const block = blocks[blockIndex]
                      if (!block) return null
                      const height = layout?.heights[blockIndex] ?? 0
                      const scale = height > PAGE_CONTENT_BUDGET_PX ? PAGE_CONTENT_BUDGET_PX / height : 1
                      return (
                        <div
                          key={block.key}
                          className="print-block"
                          style={scale < 1 ? { zoom: scale } : undefined}
                        >
                          {block.node}
                        </div>
                      )
                    })}
                  </div>
                  <div className="print-page-footer">
                    <span>第 {pageIndex + 1} 页 / 共 {pages.length} 页</span>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}
      </div>

      <div ref={measureRef} data-print-measure aria-hidden="true" className="print-measure">
        {measureNodes.map((block) => (
          <div key={block.key} className="print-block">
            {block.node}
          </div>
        ))}
      </div>
    </div>
  )
}
