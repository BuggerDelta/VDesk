// 在线作答页（D5）：沉浸式布局 / 题号导航 / 计时 / 500ms 自动保存 / 交卷
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Clock, FileQuestion, Flag, LayoutGrid, ListOrdered, Loader2 } from 'lucide-react'
import clsx from 'clsx'
import type { Attempt, AttemptAnswer, Paper } from '@/core/types'
import { attemptService } from '@/core/attempts'
import { paperService, type PaperItem } from '@/core/papers'
import { BBCodeView } from '@/core/bbcode'
import { isGroupType, isMaterialType } from '@/core/utils/questions'
import { toast } from '@/core/store/toast'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { EmptyState } from '@/components/common/EmptyState'
import { AnswerNav } from '@/components/paper/AnswerNav'
import { AnswerQuestion } from '@/components/paper/AnswerQuestion'
import { AnswerSheet } from '@/components/paper/AnswerSheet'
import { ExitDraftDialog } from '@/components/paper/ExitDraftDialog'
import { StemImageList } from '@/components/paper/StemImages'
import { AddToBankButton } from '@/components/bank/AddToBankButton'

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

interface PaperQueryResult {
  paper: Paper | null
  error: string | null
}

interface ItemsQueryResult {
  items: PaperItem[]
  error: string | null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAnsweredRaw(raw: string | undefined): boolean {
  return (raw ?? '').trim().length > 0
}

/** mm:ss；超过 1 小时显示 h:mm:ss */
function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`
}

const SAVE_DEBOUNCE_MS = 500

export function AnswerPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()

  /* ---------------------------------- 数据 ---------------------------------- */

  const paperQuery = useLiveQuery<PaperQueryResult>(async () => {
    if (!id) return { paper: null, error: '缺少试卷 ID' }
    try {
      const paper = await paperService.getPaper(id)
      return { paper: paper ?? null, error: paper ? null : '试卷不存在或已被删除' }
    } catch (error) {
      return { paper: null, error: errorMessage(error) }
    }
  }, [id])

  const itemsQuery = useLiveQuery<ItemsQueryResult>(async () => {
    if (!id) return { items: [], error: '缺少试卷 ID' }
    try {
      return { items: await paperService.getPaperItems(id), error: null }
    } catch (error) {
      return { items: [], error: errorMessage(error) }
    }
  }, [id])

  const loading = paperQuery === undefined || itemsQuery === undefined
  const paper = paperQuery?.paper ?? null
  const items = useMemo<PaperItem[]>(() => itemsQuery?.items ?? [], [itemsQuery])
  const questionItems = useMemo<PaperItem[]>(() => items.filter((item) => item.index !== null), [items])
  const totalQuestions = questionItems.length
  const hasQuestions = totalQuestions > 0

  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [attemptError, setAttemptError] = useState<string | null>(null)
  /** 复用同一份 startAttempt promise：StrictMode 双挂载 / 依赖抖动时不会重复创建作答记录 */
  const attemptStartRef = useRef<{ paperId: string; promise: Promise<Attempt> } | null>(null)
  const idRef = useRef<string | undefined>(id)
  idRef.current = id

  // 开始 / 续答（startAttempt 已有未交卷记录时直接返回它）
  useEffect(() => {
    if (!id || loading || !paper || !hasQuestions) return
    const cached = attemptStartRef.current
    const promise =
      cached && cached.paperId === id
        ? cached.promise
        : attemptService.startAttempt(id)
    if (!cached || cached.paperId !== id) {
      attemptStartRef.current = { paperId: id, promise }
    }
    let alive = true
    promise
      .then((next) => {
        if (alive && idRef.current === id) setAttempt(next)
      })
      .catch((error) => {
        if (alive && idRef.current === id) setAttemptError(errorMessage(error))
      })
    return () => {
      alive = false
    }
  }, [id, loading, paper, hasQuestions])

  /* --------------------------------- 作答状态 -------------------------------- */

  const [answers, setAnswers] = useState<Record<string, string>>({})
  /** 非选择题作答图片：questionId -> blobId[]（与 answers 一起进入 500ms 自动保存） */
  const [images, setImages] = useState<Record<string, string[]>>({})
  /** 作答视图模式：list=逐题模式 / sheet=答题卡模式（只影响渲染，共用同一份作答状态） */
  const [answerMode, setAnswerMode] = useState<'list' | 'sheet'>('list')
  /** 已标记的题目 id（立即写库，不走自动保存防抖） */
  const [flaggedIds, setFlaggedIds] = useState<Set<string>>(() => new Set<string>())
  const attemptId = attempt?.id ?? null

  // 回填（刷新 / 续答时从 attempt.answers 与 flaggedQuestionIds 恢复）
  useEffect(() => {
    if (!attempt) return
    const initial: Record<string, string> = {}
    const initialImages: Record<string, string[]> = {}
    for (const [questionId, answer] of Object.entries(attempt.answers ?? {})) {
      initial[questionId] = answer.raw ?? ''
      initialImages[questionId] = Array.isArray(answer.images) ? answer.images : []
    }
    setAnswers(initial)
    setImages(initialImages)
    setFlaggedIds(new Set(attempt.flaggedQuestionIds ?? []))
    // 只在切换 attempt（含首次载入）时回填，避免覆盖正在输入的内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attemptId])

  const answersRef = useRef<Record<string, string>>(answers)
  answersRef.current = answers
  const imagesRef = useRef<Record<string, string[]>>(images)
  imagesRef.current = images
  const attemptRef = useRef<Attempt | null>(attempt)
  attemptRef.current = attempt
  const questionItemsRef = useRef<PaperItem[]>(questionItems)
  questionItemsRef.current = questionItems

  /* -------------------------------- 自动保存 -------------------------------- */

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const pendingRef = useRef<Set<string>>(new Set())
  const saveTimerRef = useRef<number | null>(null)
  /** 「不保存并退出」正在丢弃草稿：跳过后续兜底保存，避免写回已删除的记录 */
  const discardingRef = useRef(false)

  const flushSave = useCallback(async (): Promise<boolean> => {
    // 已选择「不保存并退出」：卸载时的兜底保存不能再写回被删除的草稿
    if (discardingRef.current) return true
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    const current = attemptRef.current
    if (!current) return true
    const questionIds = Array.from(pendingRef.current)
    if (questionIds.length === 0) return true
    pendingRef.current.clear()
    const payload: Record<string, AttemptAnswer> = {}
    for (const questionId of questionIds) {
      payload[questionId] = {
        questionId,
        raw: answersRef.current[questionId] ?? '',
        images: imagesRef.current[questionId] ?? [],
      }
    }
    setSaveStatus('saving')
    try {
      await attemptService.saveAnswers(current.id, payload)
      setSaveStatus('saved')
      return true
    } catch (error) {
      for (const questionId of questionIds) pendingRef.current.add(questionId)
      setSaveStatus('error')
      console.error('[AnswerPage] 自动保存失败', error)
      return false
    }
  }, [])

  const queueSave = useCallback(
    (questionId: string) => {
      pendingRef.current.add(questionId)
      setSaveStatus('saving')
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = window.setTimeout(() => {
        void flushSave()
      }, SAVE_DEBOUNCE_MS)
    },
    [flushSave],
  )

  const handleChange = useCallback(
    (questionId: string, raw: string) => {
      setAnswers((prev) => (prev[questionId] === raw ? prev : { ...prev, [questionId]: raw }))
      queueSave(questionId)
    },
    [queueSave],
  )

  /** 图片上传 / 删除：与文字作答共用同一份 500ms 自动保存 */
  const handleImagesChange = useCallback(
    (questionId: string, blobIds: string[]) => {
      setImages((prev) => ({ ...prev, [questionId]: blobIds }))
      queueSave(questionId)
    },
    [queueSave],
  )

  /** 标记 / 取消标记：立即写库（不参与 500ms 自动保存防抖） */
  const handleToggleFlag = useCallback(async (questionId: string) => {
    const current = attemptRef.current
    if (!current) return
    try {
      const flagged = await attemptService.toggleFlag(current.id, questionId)
      setFlaggedIds((prev) => {
        const next = new Set(prev)
        if (flagged) next.add(questionId)
        else next.delete(questionId)
        return next
      })
    } catch (error) {
      toast.error(`标记失败：${errorMessage(error)}`)
    }
  }, [])

  // 页面卸载 / 刷新前兜底保存
  useEffect(() => {
    const onPageHide = () => {
      void flushSave()
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      void flushSave()
    }
  }, [flushSave])

  /* --------------------------------- 计时 ---------------------------------- */

  const [submitted, setSubmitted] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!attempt || submitted) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [attemptId, submitted])

  const elapsedSeconds = attempt
    ? Math.max(0, Math.floor(((submitted ? (attempt.submittedAt ?? now) : now) - attempt.startedAt) / 1000))
    : 0
  const timerText = formatDuration(elapsedSeconds)

  /* ------------------------------ 已答 / 进度 ------------------------------- */

  const answeredIds = useMemo(() => {
    const set = new Set<string>()
    for (const item of questionItems) {
      const questionId = item.question.id
      if (isAnsweredRaw(answers[questionId]) || (images[questionId]?.length ?? 0) > 0) set.add(questionId)
    }
    return set
  }, [answers, images, questionItems])
  const answeredCount = answeredIds.size

  /* ------------------------------ 当前题 / 滚动 ----------------------------- */

  const [activeId, setActiveId] = useState<string | null>(null)
  const activeIdRef = useRef<string | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const scrollRafRef = useRef<number | null>(null)

  const findCard = useCallback((questionId: string): HTMLElement | null => {
    const container = contentRef.current
    if (!container) return null
    return container.querySelector<HTMLElement>(`[data-answer-question-id="${questionId}"]`)
  }, [])

  const scrollToQuestion = useCallback(
    (questionId: string) => {
      // 切题前强制落盘兜底（pending 为空时是 no-op）
      void flushSave()
      activeIdRef.current = questionId
      setActiveId(questionId)
      findCard(questionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    },
    [findCard, flushSave],
  )

  // 初始定位到第一题
  useEffect(() => {
    if (activeIdRef.current || questionItems.length === 0) return
    const first = questionItems[0].question.id
    activeIdRef.current = first
    setActiveId(first)
  }, [questionItems])

  const handleContentScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null
      const container = contentRef.current
      if (!container) return
      const list = questionItemsRef.current
      if (list.length === 0) return
      const containerTop = container.getBoundingClientRect().top
      let next = list[0].question.id
      for (const item of list) {
        const element = findCard(item.question.id)
        if (!element) continue
        if (element.getBoundingClientRect().top - containerTop <= 28) next = item.question.id
        else break
      }
      if (activeIdRef.current === next) return
      activeIdRef.current = next
      setActiveId(next)
    })
  }, [findCard])

  const activePos = useMemo(() => {
    const found = questionItems.findIndex((item) => item.question.id === activeId)
    return found >= 0 ? found : 0
  }, [questionItems, activeId])

  const goPrev = useCallback(() => {
    if (activePos <= 0) return
    scrollToQuestion(questionItems[activePos - 1].question.id)
  }, [activePos, questionItems, scrollToQuestion])

  const goNext = useCallback(() => {
    if (activePos >= questionItems.length - 1) return
    scrollToQuestion(questionItems[activePos + 1].question.id)
  }, [activePos, questionItems, scrollToQuestion])

  // 切换视图模式（逐题 / 答题卡）后，尽量把当前题留在可视区
  useEffect(() => {
    const target = activeIdRef.current ?? questionItems[0]?.question.id
    if (!target) return
    const raf = window.requestAnimationFrame(() => {
      findCard(target)?.scrollIntoView({ block: 'start' })
    })
    return () => window.cancelAnimationFrame(raf)
  }, [answerMode, findCard, questionItems])

  /* --------------------------------- 交卷 ---------------------------------- */

  const [submitting, setSubmitting] = useState(false)
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false)
  const [unansweredCount, setUnansweredCount] = useState(0)
  const [exitOpen, setExitOpen] = useState(false)
  /** 退出弹窗内的保存 / 丢弃进行中，避免重复点击 */
  const [exitBusy, setExitBusy] = useState(false)

  /** 交卷前把当前所有作答强制落盘（兜底） */
  const persistAllAnswers = useCallback(async (): Promise<void> => {
    const current = attemptRef.current
    if (!current) return
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    pendingRef.current.clear()
    const payload: Record<string, AttemptAnswer> = {}
    for (const item of questionItemsRef.current) {
      payload[item.question.id] = {
        questionId: item.question.id,
        raw: answersRef.current[item.question.id] ?? '',
        images: imagesRef.current[item.question.id] ?? [],
      }
    }
    setSaveStatus('saving')
    await attemptService.saveAnswers(current.id, payload)
    setSaveStatus('saved')
  }, [])

  const submitNow = useCallback(async () => {
    const current = attemptRef.current
    if (!current || submitting || submitted) return
    setSubmitting(true)
    try {
      await persistAllAnswers()
      const result = await attemptService.submitAttempt(current.id)
      setSubmitted(true)
      toast.success('已交卷')
      if (id) navigate(`/paper/${id}/result/${result.id}`, { replace: true })
    } catch (error) {
      toast.error(`交卷失败：${errorMessage(error)}`)
      setSaveStatus('error')
      setSubmitting(false)
    }
  }, [id, navigate, persistAllAnswers, submitted, submitting])

  const requestSubmit = useCallback(() => {
    if (submitting || submitted) return
    const unanswered = questionItemsRef.current.filter(
      (item) => !isAnsweredRaw(answersRef.current[item.question.id]),
    ).length
    if (unanswered > 0) {
      setUnansweredCount(unanswered)
      setConfirmSubmitOpen(true)
      return
    }
    void submitNow()
  }, [submitNow, submitted, submitting])

  const exitToPaper = useCallback(() => {
    navigate(id ? `/paper/${id}` : '/paper')
  }, [id, navigate])

  /** 是否有可保存的草稿内容（文字或图片）；没有内容时退出不弹窗 */
  const hasDraftContent = useCallback((): boolean => {
    return questionItemsRef.current.some((item) => {
      const questionId = item.question.id
      return isAnsweredRaw(answersRef.current[questionId]) || (imagesRef.current[questionId]?.length ?? 0) > 0
    })
  }, [])

  const requestExit = useCallback(() => {
    if (submitting || exitBusy) return
    if (!hasDraftContent()) {
      // 没有任何作答内容：直接退出，不打扰用户
      void (async () => {
        try {
          await flushSave()
        } catch {
          /* 离开前尽力保存，失败不阻塞 */
        }
        exitToPaper()
      })()
      return
    }
    setExitOpen(true)
  }, [exitBusy, exitToPaper, flushSave, hasDraftContent, submitting])

  /** 保存草稿并退出：保持原行为，草稿保留可继续作答 */
  const handleExitSave = useCallback(async () => {
    setExitBusy(true)
    try {
      await flushSave()
    } catch {
      /* 离开前尽力保存，失败不阻塞 */
    }
    setExitBusy(false)
    setExitOpen(false)
    exitToPaper()
  }, [exitToPaper, flushSave])

  /** 不保存并退出：丢弃本次作答草稿（含独占图片 blob），下次进入为空白新作答 */
  const handleExitDiscard = useCallback(async () => {
    const current = attemptRef.current
    setExitBusy(true)
    discardingRef.current = true
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    pendingRef.current.clear()
    try {
      if (current) await attemptService.discardAttempt(current.id)
    } catch (error) {
      discardingRef.current = false
      setExitBusy(false)
      toast.error(`放弃草稿失败：${errorMessage(error)}`)
      return
    }
    setExitBusy(false)
    setExitOpen(false)
    exitToPaper()
  }, [exitToPaper])

  /* -------------------------------- 键盘 ←→ -------------------------------- */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (exitOpen || confirmSubmitOpen) return
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return
      }
      event.preventDefault()
      if (event.key === 'ArrowLeft') goPrev()
      else goNext()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goPrev, goNext, exitOpen, confirmSubmitOpen])

  /* --------------------------------- 渲染 ---------------------------------- */

  const backToPaper = () => navigate(id ? `/paper/${id}` : '/paper')

  if (loading) {
    return (
      <div data-answer-page className="fixed inset-0 z-40 flex items-center justify-center bg-paper" role="status" aria-live="polite">
        <span className="flex items-center gap-2 text-sm text-muted">
          <Loader2 size={18} className="animate-spin" />
          正在准备作答…
        </span>
      </div>
    )
  }

  if (paperQuery?.error || itemsQuery?.error) {
    const message = paperQuery?.error ?? itemsQuery?.error ?? '读取试卷失败'
    const paperMissing = !!paperQuery?.error && !paper
    return (
      <div data-answer-page className="fixed inset-0 z-40 flex flex-col bg-paper">
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={FileQuestion}
            title={paperMissing ? '试卷不存在或已被删除' : '无法开始作答'}
            description={paperMissing ? '请返回试卷袋重新选择一份试卷。' : message}
            action={{ label: paperMissing ? '返回试卷袋' : '返回试卷', icon: ArrowLeft, onClick: backToPaper }}
          />
        </div>
      </div>
    )
  }

  if (!paper) {
    return (
      <div data-answer-page className="fixed inset-0 z-40 flex flex-col bg-paper">
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={FileQuestion}
            title="试卷不存在或已被删除"
            description="请返回试卷袋重新选择一份试卷。"
            action={{ label: '返回试卷袋', icon: ArrowLeft, onClick: backToPaper }}
          />
        </div>
      </div>
    )
  }

  if (!hasQuestions) {
    return (
      <div data-answer-page className="fixed inset-0 z-40 flex flex-col bg-paper">
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={FileQuestion}
            title="试卷还没有可作答的题目"
            description="非题目内容不计入作答；请回到试卷编辑页添加题目。"
            action={{ label: '返回试卷', icon: ArrowLeft, onClick: backToPaper }}
          />
        </div>
      </div>
    )
  }

  if (attemptError) {
    return (
      <div data-answer-page className="fixed inset-0 z-40 flex flex-col bg-paper">
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={FileQuestion}
            title="无法开始作答"
            description={attemptError}
            action={{ label: '返回试卷', icon: ArrowLeft, onClick: backToPaper }}
          />
        </div>
      </div>
    )
  }

  if (!attempt) {
    return (
      <div data-answer-page className="fixed inset-0 z-40 flex items-center justify-center bg-paper" role="status" aria-live="polite">
        <span className="flex items-center gap-2 text-sm text-muted">
          <Loader2 size={18} className="animate-spin" />
          正在准备作答…
        </span>
      </div>
    )
  }

  return (
    <div data-answer-page data-answer-mode={answerMode} className="fixed inset-0 z-40 flex flex-col bg-paper">
      {/* 顶部：退出 / 标题 / 保存状态 / 计时 / 进度 / 交卷 */}
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-4 sm:gap-3">
        <button
          type="button"
          onClick={requestExit}
          disabled={submitting}
          aria-label="退出作答"
          title="退出作答"
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          <span className="hidden sm:inline">退出</span>
        </button>

        <div className="min-w-0 flex-1">
          <h1 data-answer-title className="truncate serif text-[15px] font-semibold text-ink" title={paper.title}>
            {paper.title}
          </h1>
          <p className="flex items-center gap-1.5 text-[11px] text-muted">
            <span>{paper.subject}</span>
            <span aria-hidden="true">·</span>
            <span>{paper.kind === 'exam' ? '试卷' : '作业'}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{totalQuestions} 题</span>
          </p>
        </div>

        {/* 答题卡 / 逐题模式切换：只切换视图，不丢失作答内容 */}
        <button
          type="button"
          onClick={() => setAnswerMode((current) => (current === 'list' ? 'sheet' : 'list'))}
          data-answer-mode-toggle
          aria-label={answerMode === 'list' ? '切换到答题卡模式' : '切换到逐题模式'}
          aria-pressed={answerMode === 'sheet'}
          title={answerMode === 'list' ? '答题卡模式：整卷紧凑作答' : '逐题模式：一题一屏'}
          className={clsx(
            'flex h-8 shrink-0 items-center gap-1 rounded-ctrl border px-2 text-[12px] transition-colors focus-ring',
            answerMode === 'sheet'
              ? 'border-accent bg-accentsoft font-medium text-accent'
              : 'border-line bg-surface text-ink hover:border-accent hover:text-accent',
          )}
        >
          {answerMode === 'sheet' ? (
            <ListOrdered size={13} aria-hidden="true" />
          ) : (
            <LayoutGrid size={13} aria-hidden="true" />
          )}
          <span className="hidden sm:inline">{answerMode === 'list' ? '答题卡模式' : '逐题模式'}</span>
        </button>

        <span
          data-save-status
          role="status"
          aria-live="polite"
          className={clsx(
            'hidden shrink-0 items-center gap-1 text-[11px] sm:flex',
            saveStatus === 'error' ? 'text-danger' : saveStatus === 'saved' ? 'text-success' : 'text-muted',
          )}
        >
          {saveStatus === 'saving' ? (
            <>
              <Loader2 size={11} className="animate-spin" aria-hidden="true" />
              保存中…
            </>
          ) : saveStatus === 'saved' ? (
            <>
              <Check size={11} aria-hidden="true" />
              已自动保存
            </>
          ) : saveStatus === 'error' ? (
            <>
              <span>保存失败</span>
              <button
                type="button"
                onClick={() => void flushSave()}
                aria-label="重试保存"
                className="underline underline-offset-2 transition hover:text-ink focus-ring"
              >
                重试
              </button>
            </>
          ) : (
            <span>草稿自动保存</span>
          )}
        </span>

        <span
          data-timer
          title="作答用时"
          className="flex shrink-0 items-center gap-1 rounded-ctrl border border-line bg-paper px-2 py-1 font-mono text-[12px] tabular-nums text-ink"
        >
          <Clock size={12} className="text-muted" aria-hidden="true" />
          {timerText}
        </span>

        <span
          data-answer-progress
          className="shrink-0 rounded-ctrl bg-accentsoft px-2 py-1 text-[12px] tabular-nums text-accent"
        >
          已答 {answeredCount} / {totalQuestions}
        </span>

        <span
          data-flag-count
          title="已标记题目数"
          className={clsx(
            'hidden shrink-0 items-center gap-1 rounded-ctrl px-2 py-1 text-[12px] tabular-nums sm:flex',
            flaggedIds.size > 0 ? 'bg-warnsoft text-warning' : 'text-muted',
          )}
        >
          <Flag size={12} aria-hidden="true" fill={flaggedIds.size > 0 ? 'currentColor' : 'none'} />
          已标记 {flaggedIds.size}
        </span>

        <button
          type="button"
          onClick={requestSubmit}
          disabled={submitting || submitted}
          aria-label="交卷"
          title="交卷"
          data-submit="header"
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-ctrl bg-accent px-3.5 text-[13px] text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
          交卷
        </button>
      </header>

      {/* 中部：左侧题号导航 + 作答内容 */}
      <div className="flex min-h-0 flex-1">
        <AnswerNav
          items={questionItems}
          activeId={activeId}
          answeredIds={answeredIds}
          flaggedIds={flaggedIds}
          onJump={scrollToQuestion}
        />

        <div
          ref={contentRef}
          data-answer-content
          onScroll={handleContentScroll}
          className="min-h-0 flex-1 overflow-y-auto scroll-smooth"
        >
          <div className="mx-auto w-full max-w-[860px] px-4 py-6 sm:px-6">
            {answerMode === 'sheet' ? (
              <AnswerSheet
                items={items}
                answers={answers}
                images={images}
                flaggedIds={flaggedIds}
                onAnswerChange={handleChange}
                onImagesChange={handleImagesChange}
                onToggleFlag={(questionId) => void handleToggleFlag(questionId)}
                onBlurSave={() => void flushSave()}
              />
            ) : (
            <div className="space-y-4">
              {items.map((item) => {
                const question = item.question
                // 大题标题项：不编号、不可作答，只展示大题题干 / 配图
                if (item.groupStart || isGroupType(question.type)) {
                  return (
                    <section
                      key={question.id}
                      data-answer-group
                      data-answer-group-id={question.id}
                      data-answer-group-number={item.groupNumber ?? undefined}
                      data-answer-group-child-count={item.groupChildCount ?? 0}
                      data-answer-question-id={question.id}
                      className="scroll-mt-4 rounded-card border border-accent/30 bg-accentsoft/50 px-5 py-4 shadow-sm"
                    >
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <span
                          data-group-title
                          className="flex h-7 min-w-[4.5rem] items-center justify-center rounded-ctrl bg-surface px-2 text-[13px] font-semibold text-accent"
                        >
                          第 {item.groupNumber ?? 1} 大题
                        </span>
                        <span data-group-child-count className="text-[12px] tabular-nums text-muted">
                          共 {item.groupChildCount ?? 0} 小题
                        </span>
                        <AddToBankButton question={question} size="sm" source="答题页入库" className="ml-auto" />
                      </div>
                      {question.stem ? (
                        <BBCodeView source={question.stem} className="break-words" />
                      ) : (
                        <p className="text-[14px] leading-relaxed text-muted">（大题题干为空）</p>
                      )}
                      <StemImageList
                        blobIds={question.stemImages}
                        size="sm"
                        dataAttribute="data-answer-stem-image"
                        className="mt-2"
                      />
                    </section>
                  )
                }
                if (isMaterialType(question.type)) {
                  return (
                    <section
                      key={question.id}
                      data-answer-question
                      data-answer-question-id={question.id}
                      data-answer-type="material"
                      className="scroll-mt-4 rounded-card border border-line bg-surface px-5 py-4 shadow-sm"
                    >
                      <span className="mb-2 inline-flex items-center rounded bg-accentsoft px-1.5 py-0.5 text-[11px] text-accent">
                        非题目内容
                      </span>
                      {question.stem ? (
                        <BBCodeView source={question.stem} className="break-words" />
                      ) : (
                        <p className="text-[14px] leading-relaxed text-muted">（空内容）</p>
                      )}
                      <StemImageList
                        blobIds={question.stemImages}
                        size="sm"
                        dataAttribute="data-answer-stem-image"
                        className="mt-2"
                      />
                    </section>
                  )
                }
                return (
                  <AnswerQuestion
                    key={question.id}
                    item={item}
                    answer={answers[question.id] ?? ''}
                    onChange={(raw) => handleChange(question.id, raw)}
                    onBlurSave={() => void flushSave()}
                    flagged={flaggedIds.has(question.id)}
                    onToggleFlag={() => void handleToggleFlag(question.id)}
                    images={images[question.id] ?? []}
                    onImagesChange={(blobIds) => handleImagesChange(question.id, blobIds)}
                  />
                )
              })}
            </div>
            )}
          </div>
        </div>
      </div>

      {/* 底部：上一题 / 下一题（最后一题显示交卷） */}
      <footer className="flex h-14 shrink-0 items-center gap-3 border-t border-line bg-surface px-4">
        <button
          type="button"
          onClick={goPrev}
          disabled={activePos <= 0}
          aria-label="上一题"
          title="上一题（←）"
          className="flex h-8 items-center gap-1 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft size={14} aria-hidden="true" />
          上一题
        </button>

        <span className="text-[12px] tabular-nums text-muted">
          第 {totalQuestions === 0 ? 0 : Math.min(activePos + 1, totalQuestions)} / {totalQuestions} 题
        </span>

        <div className="flex-1" />

        {activePos < totalQuestions - 1 ? (
          <button
            type="button"
            onClick={goNext}
            aria-label="下一题"
            title="下一题（→）"
            className="flex h-8 items-center gap-1 rounded-ctrl border border-line bg-surface px-3 text-[13px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring"
          >
            下一题
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            onClick={requestSubmit}
            disabled={submitting || submitted}
            aria-label="交卷（最后一题）"
            title="交卷"
            data-submit="footer"
            className="flex h-8 items-center gap-1.5 rounded-ctrl bg-accent px-3.5 text-[13px] text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
            交卷
          </button>
        )}
      </footer>

      {/* 中途退出三选一：保存草稿并退出 / 不保存并退出 / 取消（Esc=取消） */}
      <ExitDraftDialog
        open={exitOpen}
        answeredCount={answeredCount}
        busy={exitBusy}
        onSave={handleExitSave}
        onDiscard={handleExitDiscard}
        onCancel={() => setExitOpen(false)}
      />

      <ConfirmDialog
        open={confirmSubmitOpen}
        title="确认交卷？"
        message={`还有 ${unansweredCount} 题未作答，确定交卷吗？`}
        confirmLabel="确认交卷"
        cancelLabel="继续作答"
        danger
        onConfirm={() => {
          setConfirmSubmitOpen(false)
          void submitNow()
        }}
        onCancel={() => setConfirmSubmitOpen(false)}
      />
    </div>
  )
}
