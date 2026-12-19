import { useMemo } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowLeft, FileQuestion, Loader2, Printer } from 'lucide-react'
import clsx from 'clsx'
import { BBCodeView } from '@/core/bbcode'
import { EmptyState } from '@/components/common/EmptyState'
import { paperService, type PaperItem } from '@/core/papers'
import type { Paper } from '@/core/types'
import { StemImageList } from '@/components/paper/StemImages'
import { BlankLine, readOnlyBlankRenderer } from '@/components/paper/examBlanks'
import {
  DEFAULT_ESSAY_WORDS,
  blankMarkerIndexes,
  effectiveBlankCount,
  essayPrintLines,
  isGroupType,
  isMaterialType,
  isSubjectiveType,
  questionTypeLabel,
  typeBadgeClass,
} from '@/core/utils/questions'

function formatScore(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/** 打印试卷页（/paper/:id/print）：可打印卷面（题目 + 材料 + 答题空白），不含答案 */
export function PrintPaperPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()

  const paperQuery = useLiveQuery(async () => {
    if (!id) return { id: null as string | null, paper: null as Paper | null }
    const paper = await paperService.getPaper(id)
    return { id, paper: paper ?? null }
  }, [id])
  const current = paperQuery && paperQuery.id === id ? paperQuery : undefined
  const loading = current === undefined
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

  if (loading) {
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

  const kindLabel = paper.kind === 'exam' ? '试卷' : '作业'
  const durationText = paper.durationMin ? `，建议用时 ${paper.durationMin} 分钟` : ''

  return (
    <div className="min-h-full bg-paper py-6 print:bg-white print:py-0">
      <div className="mx-auto w-full max-w-[820px] px-6 print:max-w-none print:px-0">
        <div data-no-print className="mb-4 flex items-center gap-2">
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

        <div
          data-print-page
          data-print-page-state="ready"
          className="print-sheet rounded-card border border-line bg-surface px-8 py-8 shadow-sm"
        >
          <header className="border-b-2 border-ink/70 pb-3 text-center">
            <h1 className="text-xl font-semibold text-ink serif">{paper.title}</h1>
            <p className="mt-1.5 text-xs text-muted">
              {paper.subject} · {kindLabel} · 共 {questions.length} 题 · 总分 {formatScore(totalScore)} 分
              {paper.durationMin ? ` · 建议用时 ${paper.durationMin} 分钟` : ''}
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-x-8 gap-y-2 text-sm text-ink">
              <span>姓名：________________</span>
              <span>班级：________________</span>
              <span>学号：________________</span>
            </div>
            <p className="mt-3 text-xs text-muted">
              共 {questions.length} 题，总分 {formatScore(totalScore)} 分{durationText}。
            </p>
          </header>

          <div className="mt-5 space-y-5">
            {items.map((item) => {
              const question = item.question
              // 大题标题项：不编号、不占分，打印题干与配图后接排小题
              if (item.groupStart || isGroupType(question.type)) {
                return (
                  <section
                    key={question.id}
                    data-print-group
                    data-print-group-id={question.id}
                    data-print-group-number={item.groupNumber ?? undefined}
                    className="border-b border-line pb-1"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span data-group-title className="text-[14px] font-semibold text-ink">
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
                      dataAttribute="data-print-stem-image"
                      className="mt-1.5"
                    />
                  </section>
                )
              }
              if (isMaterialType(question.type)) {
                return (
                  <section
                    key={question.id}
                    data-print-material
                    data-print-material-id={question.id}
                    className="rounded-card border border-line bg-warning/5 p-3"
                  >
                    <BBCodeView source={question.stem} className="break-words text-[13px]" />
                    <StemImageList
                      blobIds={question.stemImages}
                      size="sm"
                      dataAttribute="data-print-stem-image"
                      className="mt-1.5"
                    />
                  </section>
                )
              }
              return <PrintQuestion key={question.id} item={item} />
            })}
          </div>

          <footer className="mt-8 border-t border-line pt-3 text-center text-[11px] text-muted">
            试卷结束 · 共 {questions.length} 题 · 总分 {formatScore(totalScore)} 分
          </footer>
        </div>
      </div>
    </div>
  )
}

function PrintQuestion({ item }: { item: PaperItem }) {
  const { question, index, score } = item
  const options = question.options ?? []
  const isChoice = question.type === 'single' || question.type === 'multiple' || question.type === 'variant'
  const isFill = question.type === 'fill'
  const isJudge = question.type === 'judge'
  const isWritten = isSubjectiveType(question.type)
  const isEssay = question.type === 'essay'
  /** 作文题字数要求（未设置按默认 600） */
  const essayWords = Math.max(50, Math.round(question.wordLimit ?? DEFAULT_ESSAY_WORDS))
  /** 作文按「字数 + 200 字」估横线；解答 / 主观题固定 6 条 */
  const writtenLines = isEssay ? essayPrintLines(question.wordLimit) : 6
  const blankCount = effectiveBlankCount(question)
  /** 题干中用 {{n}} 嵌入的空已随题干渲染；未嵌入的空仍逐行列在下方 */
  const embeddedBlanks = isFill ? new Set(blankMarkerIndexes(question.stem)) : new Set<number>()
  const extraBlanks = Array.from({ length: blankCount }, (_, idx) => idx + 1).filter(
    (blankNo) => !embeddedBlanks.has(blankNo),
  )

  return (
    <section
      data-print-question
      data-print-question-id={question.id}
      data-print-index={index ?? undefined}
    >
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="shrink-0 text-[14px] font-medium text-ink">{index}.</span>
          <BBCodeView
            source={question.stem}
            className="min-w-0 flex-1 break-words text-[13px]"
            renderText={isFill ? readOnlyBlankRenderer(question.stem, question.blankWidth) : undefined}
          />
        </div>
        <span className="shrink-0 text-xs tabular-nums text-muted">
          （{questionTypeLabel(question.type)}
          {isEssay ? ` · 不少于 ${essayWords} 字` : ''} · {formatScore(score)} 分）
        </span>
      </div>

      <StemImageList
        blobIds={question.stemImages}
        size="sm"
        dataAttribute="data-print-stem-image"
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
            <p key={blankNo} className="text-[13px] text-ink">
              （{blankNo}）<BlankLine width={question.blankWidth} />
            </p>
          ))}
        </div>
      )}

      {isWritten && (
        <div
          className="mt-2 space-y-3 rounded-ctrl border border-dashed border-line p-3"
          data-print-written-lines={isEssay ? undefined : writtenLines}
          data-print-essay-lines={isEssay ? writtenLines : undefined}
        >
          {Array.from({ length: writtenLines }, (_, idx) => (
            <div key={idx} className="h-4 border-b border-line/70" data-print-line />
          ))}
        </div>
      )}
    </section>
  )
}
