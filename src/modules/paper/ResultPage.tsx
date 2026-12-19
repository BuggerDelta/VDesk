import { useCallback, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowLeft, FileQuestion, Loader2, Printer, RotateCcw, Sparkles, Target } from 'lucide-react'
import clsx from 'clsx'
import { BBCodeView } from '@/core/bbcode'
import { EmptyState } from '@/components/common/EmptyState'
import { AnswerImageList } from '@/components/paper/AnswerImages'
import { StemImageList } from '@/components/paper/StemImages'
import { AddToBankButton } from '@/components/bank/AddToBankButton'
import { readOnlyBlankRenderer } from '@/components/paper/examBlanks'
import { toast } from '@/core/store/toast'
import type { AttemptResult, AttemptResultItem } from '@/core/attempts'
import { attemptService } from '@/core/attempts'
import type { Question } from '@/core/types'
import {
  DEFAULT_ESSAY_WORDS,
  answerPreview,
  isGroupType,
  isMaterialType,
  isSubjectiveType,
  questionTypeLabel,
  splitFillAnswer,
  typeBadgeClass,
} from '@/core/utils/questions'
import { gradeSubjectiveWithAI, isGradingError } from '@/core/ai/grading'

interface StatusInfo {
  key: 'correct' | 'partial' | 'wrong' | 'pending' | 'material'
  label: string
  badgeClass: string
  dataCorrect: 'true' | 'false' | 'pending' | undefined
}

const CIRCUMFERENCE = 2 * Math.PI * 54

function formatScore(value?: number): string {
  const score = value ?? 0
  return Number.isInteger(score) ? String(score) : score.toFixed(1)
}

function formatDuration(sec?: number): string {
  const total = Math.max(0, Math.round(sec ?? 0))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function formatTime(ts?: number): string {
  if (!ts) return '—'
  const date = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatRawAnswer(question: Question, raw?: string): string {
  const text = (raw ?? '').trim()
  if (!text) return '（未作答）'
  switch (question.type) {
    case 'multiple':
    case 'variant':
      return text.split(',').filter(Boolean).join('、')
    case 'judge':
      return text === 'T' ? '正确' : text === 'F' ? '错误' : text
    case 'fill':
      return splitFillAnswer(text).join(' ｜ ')
    default:
      return text
  }
}

function statusOf(item: AttemptResultItem): StatusInfo {
  const { question, answer } = item
  if (isGroupType(question.type)) {
    return {
      key: 'material',
      label: '大题',
      badgeClass: typeBadgeClass(question.type),
      dataCorrect: undefined,
    }
  }
  if (isMaterialType(question.type)) {
    return {
      key: 'material',
      label: '非题目内容',
      badgeClass: typeBadgeClass(question.type),
      dataCorrect: undefined,
    }
  }
  if (isSubjectiveType(question.type)) {
    const score = answer?.score
    if (score === undefined) {
      return { key: 'pending', label: '待判分', badgeClass: 'bg-paper text-muted ring-1 ring-inset ring-line', dataCorrect: 'pending' }
    }
    if (score >= item.score) {
      return { key: 'correct', label: '正确', badgeClass: 'bg-success/10 text-success', dataCorrect: 'true' }
    }
    if (score > 0) {
      return { key: 'partial', label: '部分正确', badgeClass: 'bg-warning/10 text-warning', dataCorrect: 'false' }
    }
    return { key: 'wrong', label: '错误', badgeClass: 'bg-danger/10 text-danger', dataCorrect: 'false' }
  }
  if (answer?.correct === true) {
    return { key: 'correct', label: '正确', badgeClass: 'bg-success/10 text-success', dataCorrect: 'true' }
  }
  if (answer?.partial === true) {
    return { key: 'partial', label: '部分正确', badgeClass: 'bg-warning/10 text-warning', dataCorrect: 'false' }
  }
  return { key: 'wrong', label: '错误', badgeClass: 'bg-danger/10 text-danger', dataCorrect: 'false' }
}

/** 作答结果页（/paper/:id/result/:attemptId）：成绩概览 + 逐题对错 + 错题入库 + 打印 */
export function ResultPage() {
  const { id, attemptId } = useParams<{ id: string; attemptId: string }>()
  const navigate = useNavigate()

  const resultQuery = useLiveQuery(async () => {
    if (!attemptId) return { attemptId: null, result: null as AttemptResult | null }
    try {
      return { attemptId, result: await attemptService.getAttemptResult(attemptId) }
    } catch {
      return { attemptId, result: null as AttemptResult | null }
    }
  }, [attemptId])

  const current = resultQuery && resultQuery.attemptId === attemptId ? resultQuery : undefined
  const loading = current === undefined
  const result = current?.result ?? null

  const [addingWrong, setAddingWrong] = useState(false)
  const [wrongAdded, setWrongAdded] = useState(false)
  const [grading, setGrading] = useState(false)
  const [gradeProgress, setGradeProgress] = useState({ done: 0, total: 0 })

  const backToPaper = useCallback(() => navigate(`/paper/${id ?? result?.paper.id ?? ''}`), [id, navigate, result?.paper.id])
  const answerAgain = useCallback(() => navigate(`/paper/${id ?? result?.paper.id ?? ''}/answer`), [id, navigate, result?.paper.id])

  const handleAddWrong = useCallback(async () => {
    if (!attemptId || addingWrong || wrongAdded) return
    setAddingWrong(true)
    try {
      const { added } = await attemptService.addWrongItemsFromAttempt(attemptId)
      if (added > 0) {
        toast.success(`已加入 ${added} 道错题`)
      } else {
        toast.info('没有新的错题')
      }
      setWrongAdded(true)
    } catch (err) {
      toast.error('加入错题本失败：' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setAddingWrong(false)
    }
  }, [addingWrong, attemptId, wrongAdded])

  const overview = useMemo(() => {
    if (!result) return null
    const { attempt, items } = result
    const pendingSubjective = items.filter(
      (item) =>
        !isMaterialType(item.question.type) &&
        isSubjectiveType(item.question.type) &&
        item.answer?.score === undefined,
    ).length
    const totalScore = attempt.totalScore ?? 0
    const maxScore = attempt.maxScore ?? 0
    return {
      totalScore,
      maxScore,
      objectiveScore: attempt.objectiveScore ?? 0,
      objectiveMaxScore: attempt.objectiveMaxScore ?? 0,
      objectiveCorrect: attempt.objectiveCorrect ?? 0,
      objectiveTotal: attempt.objectiveTotal ?? 0,
      partialCount: attempt.partialCount ?? 0,
      durationSec: attempt.durationSec,
      pendingSubjective,
      percent: maxScore > 0 ? Math.min(1, Math.max(0, totalScore / maxScore)) : 0,
      submittedAt: attempt.submittedAt,
    }
  }, [result])

  /** 大题标题项没有题号，按结果列表中的顺序推导「第 N 大题」（hook 必须在早退分支之前调用，避免 hooks 顺序变化） */
  const groupNumbers = useMemo(() => {
    const map = new Map<string, number>()
    let ordinal = 0
    for (const item of result?.items ?? []) {
      if (isGroupType(item.question.type)) {
        ordinal += 1
        map.set(item.question.id, ordinal)
      }
    }
    return map
  }, [result])

  const handleAiGrade = useCallback(async () => {
    if (!attemptId || grading || !overview || overview.pendingSubjective <= 0) return
    setGrading(true)
    setGradeProgress({ done: 0, total: overview.pendingSubjective })
    try {
      const graded = await gradeSubjectiveWithAI(attemptId, {
        onProgress: (progress) => setGradeProgress({ done: progress.done, total: progress.total }),
      })
      toast.success(`已判分 ${graded.graded} 道题`)
    } catch (err) {
      if (isGradingError(err) && err.code === 'NO_API_KEY') {
        toast.error('AI 判题需要配置模型 API Key，请到「设置 → AI 模型」填写 Key 后再试')
      } else {
        toast.error('AI 判题失败：' + (err instanceof Error ? err.message : String(err)))
      }
    } finally {
      setGrading(false)
      setGradeProgress({ done: 0, total: 0 })
    }
  }, [attemptId, grading, overview])

  /* ----------------------------------- 渲染 --------------------------------- */

  if (loading) {
    return (
      <div data-result-page className="flex h-full items-center justify-center gap-2 text-sm text-muted">
        <Loader2 size={16} className="animate-spin" />
        加载中…
      </div>
    )
  }

  if (!result || !overview) {
    return (
      <div data-result-page className="print-sheet flex h-full items-center justify-center bg-paper px-6">
        <EmptyState
          icon={FileQuestion}
          title="作答记录不存在或已被删除"
          description="它可能已经被删除，或链接已失效。"
          action={{ label: '返回试卷', icon: ArrowLeft, primary: true, onClick: backToPaper }}
        />
      </div>
    )
  }

  const { paper, items, attempt } = result
  const kindLabel = paper.kind === 'exam' ? '试卷' : '作业'

  return (
    <div data-result-page className="print-sheet min-h-full bg-paper print:bg-white">
      <div className="mx-auto w-full max-w-[900px] px-4 py-5 sm:px-6">
        {/* 操作区（打印时隐藏） */}
        <div data-no-print className="mb-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={backToPaper}
            aria-label="返回试卷"
            className="flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition hover:border-accent hover:text-accent focus-ring"
          >
            <ArrowLeft size={14} />
            返回试卷
          </button>
          <div className="flex-1" />
          {overview.pendingSubjective > 0 && (
            <button
              type="button"
              data-ai-grade
              onClick={() => void handleAiGrade()}
              disabled={grading}
              aria-label="AI 判题"
              className={clsx(
                'flex h-8 items-center gap-1.5 rounded-ctrl px-3 text-[13px] transition focus-ring',
                grading
                  ? 'cursor-wait bg-accent/70 text-white'
                  : 'bg-accent text-white hover:brightness-105 disabled:opacity-60',
              )}
            >
              {grading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              {grading
                ? `判分中 ${Math.min(gradeProgress.done + 1, gradeProgress.total || overview.pendingSubjective)}/${gradeProgress.total || overview.pendingSubjective}`
                : `AI 判题（${overview.pendingSubjective} 道）`}
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            aria-label="打印成绩"
            className="flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition hover:border-accent hover:text-accent focus-ring"
          >
            <Printer size={14} />
            打印成绩
          </button>
          <button
            type="button"
            onClick={answerAgain}
            aria-label="再答一次"
            className="flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition hover:border-accent hover:text-accent focus-ring"
          >
            <RotateCcw size={14} />
            再答一次
          </button>
          <button
            type="button"
            onClick={() => void handleAddWrong()}
            disabled={addingWrong || wrongAdded}
            aria-label={wrongAdded ? '已加入错题本' : '加入错题本'}
            className={clsx(
              'flex h-8 items-center gap-1.5 rounded-ctrl px-3 text-[13px] transition focus-ring',
              wrongAdded
                ? 'cursor-not-allowed border border-success/40 bg-success/10 text-success'
                : 'bg-accent text-white hover:brightness-105 disabled:opacity-60',
            )}
          >
            <Target size={14} />
            {wrongAdded ? '已加入错题本' : addingWrong ? '加入中…' : '加入错题本'}
          </button>
        </div>

        {/* 试卷信息 */}
        <header className="mb-4 border-b border-line pb-3">
          <h1 className="text-xl font-semibold text-ink serif">{paper.title}</h1>
          <p className="mt-1 text-xs text-muted">
            {paper.subject} · {kindLabel} · 共 {items.filter((item) => item.index !== null).length} 题 ·
            交卷时间 {formatTime(overview.submittedAt)} · 状态 {attempt.status === 'graded' ? '已批改' : '已交卷'}
          </p>
        </header>

        {/* 成绩概览 */}
        <section className="mb-5 flex flex-wrap items-center gap-5 rounded-card border border-line bg-surface p-4 shadow-sm">
          <div className="relative h-[140px] w-[140px] shrink-0">
            <svg viewBox="0 0 132 132" className="h-full w-full -rotate-90" aria-hidden="true">
              <circle cx="66" cy="66" r="54" fill="none" stroke="var(--line)" strokeWidth="10" />
              <circle
                cx="66"
                cy="66"
                r="54"
                fill="none"
                stroke="var(--accent)"
                strokeWidth="10"
                strokeLinecap="round"
                strokeDasharray={CIRCUMFERENCE}
                strokeDashoffset={CIRCUMFERENCE * (1 - overview.percent)}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <div data-result-score className="text-lg font-semibold tabular-nums text-ink">
                {formatScore(overview.totalScore)} / {formatScore(overview.maxScore)}
              </div>
              <span className="text-[11px] text-muted">得分</span>
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs text-muted sm:grid-cols-4">
              <div>
                <dt>客观题得分</dt>
                <dd data-result-objective className="mt-0.5 text-sm font-medium tabular-nums text-ink">
                  {formatScore(overview.objectiveScore)} / {formatScore(overview.objectiveMaxScore)}
                </dd>
              </div>
              <div>
                <dt>正确率</dt>
                <dd data-result-correct className="mt-0.5 text-sm font-medium tabular-nums text-ink">
                  {overview.objectiveCorrect} / {overview.objectiveTotal}
                </dd>
              </div>
              <div>
                <dt>部分正确</dt>
                <dd data-result-partial-count className="mt-0.5 text-sm font-medium tabular-nums text-ink">
                  {overview.partialCount}
                </dd>
              </div>
              <div>
                <dt>用时</dt>
                <dd data-result-duration className="mt-0.5 text-sm font-medium tabular-nums text-ink">
                  {formatDuration(overview.durationSec)}
                </dd>
              </div>
            </dl>
            {overview.pendingSubjective > 0 && (
              <p data-result-pending className="mt-2 text-xs leading-relaxed text-warning">
                有 {overview.pendingSubjective} 道主观题待 AI 判分，当前总分为客观题得分。
              </p>
            )}
          </div>
        </section>

        {/* 逐题结果 */}
        <div data-result-list className="space-y-2.5">
          {items.map((item) => (
            <ResultItem key={item.question.id} item={item} groupNumber={groupNumbers.get(item.question.id)} />
          ))}
        </div>
      </div>
    </div>
  )
}

function ResultItem({ item, groupNumber }: { item: AttemptResultItem; groupNumber?: number }) {
  const { question, index, score, partialScore, answer } = item
  const status = statusOf(item)
  const material = isMaterialType(question.type)
  const childCount = question.children?.length ?? 0

  // 大题标题项：不编号、不计分，仅展示大题题干 / 配图
  if (isGroupType(question.type)) {
    return (
      <div
        data-result-group
        data-result-group-id={question.id}
        data-result-group-number={groupNumber ?? undefined}
        className="rounded-card border border-accent/30 bg-accentsoft/50 p-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span data-group-title className="rounded bg-surface px-1.5 py-0.5 text-[12px] font-semibold text-accent">
            第 {groupNumber ?? 1} 大题
          </span>
          <span data-group-child-count className="text-[11px] tabular-nums text-muted">
            共 {childCount} 小题
          </span>
          <AddToBankButton question={question} size="sm" source="结果页入库" className="ml-auto" />
        </div>
        {question.stem ? (
          <BBCodeView source={question.stem} className="mt-1.5 break-words text-[13px]" />
        ) : (
          <p className="mt-1.5 text-[13px] text-muted">（大题题干为空）</p>
        )}
        <StemImageList
          blobIds={question.stemImages}
          size="sm"
          dataAttribute="data-result-stem-image"
          className="mt-1.5"
        />
      </div>
    )
  }

  if (material) {
    return (
      <div
        data-result-material
        data-result-material-id={question.id}
        className="rounded-card border border-line bg-warning/5 p-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className={clsx('rounded px-1.5 py-0.5 text-[11px] font-medium', typeBadgeClass(question.type))}>
            非题目内容
          </span>
        </div>
        <BBCodeView source={question.stem} inherit className="mt-1.5 break-words text-[13px] text-muted" />
        <StemImageList
          blobIds={question.stemImages}
          size="sm"
          dataAttribute="data-result-stem-image"
          className="mt-1.5"
        />
      </div>
    )
  }

  const earned = answer?.score ?? 0
  const pending = status.key === 'pending'
  const choice = question.options ?? []
  const essayWords = question.wordLimit && question.wordLimit > 0 ? question.wordLimit : DEFAULT_ESSAY_WORDS
  const essayChars = (answer?.raw ?? '').replace(/\s+/g, '').length

  return (
    <article
      data-result-question
      data-result-question-id={question.id}
      data-correct={status.dataCorrect}
      data-result-partial={answer?.partial ? 'true' : undefined}
      data-result-index={index ?? undefined}
      className="rounded-card border border-line bg-surface p-3 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[13px] font-medium tabular-nums text-ink">第 {index} 题</span>
        <span className={clsx('rounded px-1.5 py-0.5 text-[11px] font-medium', typeBadgeClass(question.type))}>
          {questionTypeLabel(question.type)}
        </span>
        <span className="text-[12px] tabular-nums text-muted">
          {pending ? `满分 ${formatScore(score)} 分 · 待判分` : `得分 ${formatScore(earned)} / ${formatScore(score)} 分`}
        </span>
        {answer?.partial && partialScore !== undefined && (
          <span className="text-[11px] text-warning">漏选分 {formatScore(partialScore)}</span>
        )}
        <span className={clsx('rounded px-1.5 py-0.5 text-[11px] font-medium', status.badgeClass)}>
          {status.label}
        </span>
        <AddToBankButton question={question} size="sm" source="结果页入库" />
      </div>

      <BBCodeView
        source={question.stem}
        className="mt-1.5 break-words text-[13px]"
        renderText={question.type === 'fill' ? readOnlyBlankRenderer(question.stem, question.blankWidth) : undefined}
      />
      <StemImageList
        blobIds={question.stemImages}
        size="sm"
        dataAttribute="data-result-stem-image"
        className="mt-1.5"
      />

      {question.type === 'essay' && (
        <p data-result-word-count className="mt-1 text-[12px] tabular-nums text-muted">
          字数 {essayChars} / 要求 {essayWords}
        </p>
      )}

      {choice.length > 0 && (
        <ul className="mt-2 space-y-1">
          {choice.map((option) => (
            <li key={option.id} className="break-words text-[13px] leading-relaxed text-ink/90">
              <span className="font-medium">{option.id}.</span>{' '}
              <BBCodeView source={option.content} as="span" inherit />
            </li>
          ))}
        </ul>
      )}

      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <div className="rounded-ctrl border border-line bg-paper px-2.5 py-2">
          <p className="text-[11px] text-muted">你的作答</p>
          <p data-result-your-answer className="mt-0.5 whitespace-pre-wrap text-[13px] leading-relaxed text-ink">
            {answer?.images && answer.images.length > 0 && !(answer.raw ?? '').trim()
              ? '（图片作答）'
              : formatRawAnswer(question, answer?.raw)}
          </p>
          {answer?.images && answer.images.length > 0 && (
            <AnswerImageList
              blobIds={answer.images}
              dataAttribute="data-result-answer-image"
              size="sm"
              className="mt-1.5"
            />
          )}
        </div>
        <div className="rounded-ctrl border border-line bg-paper px-2.5 py-2">
          <p className="text-[11px] text-muted">
            {isSubjectiveType(question.type) ? '参考答案' : '正确答案'}
          </p>
          <p data-result-correct-answer className="mt-0.5 whitespace-pre-wrap text-[13px] leading-relaxed text-ink">
            {isSubjectiveType(question.type) ? (
              question.answer ? (
                <BBCodeView source={question.answer} as="span" inherit />
              ) : (
                '（无标准答案）'
              )
            ) : (
              answerPreview(question) || '（无标准答案）'
            )}
          </p>
        </div>
      </div>

      {answer?.aiFeedback && (
        <div data-result-feedback className="mt-2 rounded-ctrl border border-success/30 bg-success/5 px-2.5 py-2">
          <p className="text-[11px] text-muted">AI 评语</p>
          <p className="mt-0.5 whitespace-pre-wrap text-[13px] leading-relaxed text-ink">{answer.aiFeedback}</p>
        </div>
      )}

      {isSubjectiveType(question.type) && question.rubric && (
        <div data-result-rubric className="mt-2 rounded-ctrl border border-line bg-paper px-2.5 py-2">
          <p className="text-[11px] text-muted">评分标准</p>
          <BBCodeView source={question.rubric} className="mt-0.5 break-words text-[13px]" />
        </div>
      )}

      {question.analysis && (
        <div className="mt-2 rounded-ctrl border border-line bg-paper px-2.5 py-2">
          <p className="text-[11px] text-muted">解析</p>
          <BBCodeView source={question.analysis} className="mt-0.5 break-words text-[13px]" />
        </div>
      )}
    </article>
  )
}
