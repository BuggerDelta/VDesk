// 题目编辑器（D4 优化）：题型（含不定项 / 非题目内容）/ 题干 / 选项与答案 / 试卷级分值 / AI 判题 / 解析与属性
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Loader2, Save, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { BlankShape, Option, Question, QuestionType } from '@/core/types'
import {
  normalizeQuestionDraft,
  normalizeQuestionScoring,
  validateQuestionDraft,
  validateQuestionScoring,
  type QuestionDraft,
  type QuestionScoring,
} from '@/core/papers'
import {
  BLANK_SHAPE_OPTIONS,
  DEFAULT_BLANK_LINES,
  DEFAULT_ESSAY_WORDS,
  QUESTION_TYPES,
  blankMarkerIndexes,
  blankPresetWidth,
  blankShapeOf,
  clampBlankLines,
  defaultOptions,
  difficultyLabel,
  essayAnswerChars,
  isChoiceType,
  isGroupType,
  isMaterialType,
  isSubjectiveType,
  judgeOptions,
  normalizeAnswer,
  splitFillAnswer,
  type QuestionTypeMeta,
} from '@/core/utils/questions'
import { db } from '@/core/db/schema'
import { Modal } from '@/components/common/Modal'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { TagInput } from '@/components/common/TagInput'
import { AddToBankButton } from '@/components/bank/AddToBankButton'
import { StemImagesEditor } from './StemImages'

const MIN_OPTIONS = 2
const MAX_OPTIONS = 8
const DIFFICULTIES: Array<1 | 2 | 3 | 4 | 5> = [1, 2, 3, 4, 5]
const DEFAULT_SCORE = 5

/** 编辑器题型：大题（group）不在 QUESTION_TYPES 中，仅编辑器内追加 */
const EDITOR_TYPE_META: QuestionTypeMeta[] = [
  ...QUESTION_TYPES,
  { value: 'group', label: '大题', hint: '大题自身不计分、不占题号，可添加小题' },
]

const inputBase =
  'h-9 w-full rounded-ctrl border border-line bg-paper px-2.5 text-[13px] text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'
const textareaBase =
  'w-full resize-y rounded-ctrl border border-line bg-paper px-3 py-2 text-[13px] leading-relaxed text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'
const smallButton =
  'inline-flex h-8 items-center gap-1.5 rounded-ctrl border border-line bg-surface px-2.5 text-[12px] text-ink transition-colors hover:border-accent hover:text-accent focus-ring disabled:cursor-not-allowed disabled:opacity-40'

function isChoiceLike(type: QuestionType): boolean {
  return type === 'single' || type === 'multiple' || type === 'variant'
}

export interface QuestionEditorProps {
  open: boolean
  initial: Question | null
  defaultSubject: string
  /** 新增时的默认题型（如「新增大题」传 'group'）；编辑时忽略 */
  defaultType?: QuestionType
  /** 该题在当前试卷中的分值配置（新增时通常 { score: 5 }） */
  initialScoring?: QuestionScoring
  saving?: boolean
  /** 覆盖弹层标题（默认按「添加/编辑题目 / 非题目内容」推导） */
  titleOverride?: string
  /** 覆盖保存按钮文案（默认「保存题目」；aria-label 仍为「保存题目」） */
  submitLabel?: string
  onCancel: () => void
  onSave: (draft: QuestionDraft, scoring: QuestionScoring) => void | Promise<void>
}

/** 题目编辑器：新增 / 编辑题目 / 非题目内容，保存前归一化 + 校验题目与试卷级分值 */
export function QuestionEditor({
  open,
  initial,
  defaultSubject,
  defaultType,
  initialScoring,
  saving = false,
  titleOverride,
  submitLabel,
  onCancel,
  onSave,
}: QuestionEditorProps) {
  const [type, setType] = useState<QuestionType>(initial?.type ?? 'single')
  const [stem, setStem] = useState('')
  const [options, setOptions] = useState<Option[]>(() => defaultOptions(4))
  const [answers, setAnswers] = useState<Partial<Record<QuestionType, string>>>({})
  const [blankCount, setBlankCount] = useState(1)
  /** 填空题空大小预设：短 / 默认 / 中 / 长 / 多行 */
  const [blankShape, setBlankShape] = useState<BlankShape>('default')
  /** 多行空的行数（1–10）；用文本状态避免输入过程被 clamp 打断 */
  const [blankLinesText, setBlankLinesText] = useState(String(DEFAULT_BLANK_LINES))
  const [analysis, setAnalysis] = useState('')
  const [score, setScore] = useState(initialScoring?.score ?? DEFAULT_SCORE)
  const [partialScoreText, setPartialScoreText] = useState(
    initialScoring?.partialScore !== undefined ? String(initialScoring.partialScore) : '',
  )
  const [difficulty, setDifficulty] = useState<1 | 2 | 3 | 4 | 5>(3)
  const [tags, setTags] = useState<string[]>([])
  const [source, setSource] = useState('')
  const [aiGrading, setAiGrading] = useState(false)
  const [rubric, setRubric] = useState('')
  /** 作文题字数要求（仅 essay 保存；编辑时用文本状态避免输入过程被 clamp 打断） */
  const [wordLimitText, setWordLimitText] = useState(String(DEFAULT_ESSAY_WORDS))
  /** 题干配图（所有题型均可添加 / 删除；大题、非题目内容同样支持） */
  const [stemImages, setStemImages] = useState<string[]>([])

  const [error, setError] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const errorRef = useRef<HTMLDivElement | null>(null)
  /** Modal 的 useEffect 依赖 onClose：requestClose 必须保持稳定，否则每次输入都会重新聚焦弹层、打断输入 */
  const dirtyRef = useRef(dirty)
  const busyRef = useRef(false)
  const discardRef = useRef<() => void>(() => onCancel())

  const subject = initial?.subject ?? defaultSubject
  const initialKey = `${open ? 'open' : 'closed'}:${initial?.id ?? 'new'}`
  const scoringScore = initialScoring?.score
  const scoringPartial = initialScoring?.partialScore

  // 打开时按 initial / initialScoring 回填；关闭再开重置
  useEffect(() => {
    if (!open) return
    const baseType: QuestionType = initial?.type ?? defaultType ?? 'single'
    setType(baseType)
    setStem(initial?.stem ?? '')
    setOptions(
      initial?.options && initial.options.length >= MIN_OPTIONS
        ? initial.options
        : baseType === 'judge'
          ? judgeOptions()
          : defaultOptions(4),
    )
    setAnswers(initial ? { [baseType]: initial.answer } : {})
    setBlankCount(initial?.blankCount ?? 1)
    setBlankShape(blankShapeOf(initial ?? {}))
    setBlankLinesText(String(clampBlankLines(initial?.blankLines)))
    setAnalysis(initial?.analysis ?? '')
    setScore(scoringScore ?? initial?.score ?? DEFAULT_SCORE)
    setPartialScoreText(scoringPartial !== undefined ? String(scoringPartial) : '')
    setDifficulty(initial?.difficulty ?? 3)
    setTags(initial?.tags ?? [])
    setSource(initial?.source ?? '')
    setAiGrading(initial?.aiGrading ?? false)
    setRubric(initial?.rubric ?? '')
    setWordLimitText(
      String(
        initial?.type === 'essay' && initial.wordLimit
          ? Math.round(Math.min(5000, Math.max(50, initial.wordLimit)))
          : DEFAULT_ESSAY_WORDS,
      ),
    )
    setStemImages(initial?.stemImages ?? [])
    setError(null)
    setDirty(false)
    setConfirmOpen(false)
    setSubmitting(false)
    // initial 的内容只由 id 变化驱动，避免父级 re-render 重置正在编辑的内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKey, scoringScore, scoringPartial])

  // 错误出现时滚动到可见位置
  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => errorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0)
    return () => window.clearTimeout(timer)
  }, [error])

  // 历史标签建议
  const historicalTags = useLiveQuery(async () => {
    const rows = await db.questions.toArray()
    const set = new Set<string>()
    for (const row of rows) {
      for (const tag of row.tags ?? []) {
        if (tag) set.add(tag)
      }
    }
    return Array.from(set).slice(0, 80)
  }, []) ?? []

  const material = isMaterialType(type)
  const isGroup = isGroupType(type)
  const subjective = isSubjectiveType(type)
  const partialCapable = isChoiceType(type)
  const hasOptions = isChoiceLike(type)
  const answer = answers[type] ?? ''
  /** 作文题字数要求（50–5000，非法输入回落默认 600） */
  const essayWords = (() => {
    const parsed = Number(wordLimitText.trim())
    return Number.isFinite(parsed) && parsed > 0
      ? Math.round(Math.min(5000, Math.max(50, parsed)))
      : DEFAULT_ESSAY_WORDS
  })()
  const busy = saving || submitting
  const currentTypeMeta = EDITOR_TYPE_META.find((item) => item.value === type)
  const selectedChoiceIds = useMemo(
    () =>
      type === 'multiple' || type === 'variant'
        ? answer.split(',').map((item) => item.trim()).filter(Boolean)
        : [],
    [type, answer],
  )
  const filledBlanks = useMemo(() => splitFillAnswer(answers.fill ?? '').length, [answers.fill])
  /** 题干占位符 {{n}} 引用的最大空序号（编辑器内有效空数至少覆盖它） */
  const stemBlankMax = useMemo(
    () => (type === 'fill' ? blankMarkerIndexes(stem).reduce((max, index) => Math.max(max, index), 0) : 0),
    [type, stem],
  )
  const effectiveBlankTotal = Math.max(1, blankCount, stemBlankMax)

  function touch() {
    if (!dirty) setDirty(true)
    if (error) setError(null)
  }

  function updateAnswer(value: string) {
    setAnswers((prev) => ({ ...prev, [type]: value }))
    touch()
  }

  function changeType(next: QuestionType) {
    if (next === type) return
    const previous = type
    setType(next)
    setError(null)
    setDirty(true)
    // 切到作文题时初始化默认字数要求 600（编辑已有题目由回填覆盖）
    if (next === 'essay') setWordLimitText(String(DEFAULT_ESSAY_WORDS))
    // 从「非题目内容 / 大题」切回计分题目时，0 分不是合法题目分值，回落到默认分
    const previousUnscored = isMaterialType(previous) || isGroupType(previous)
    if (previousUnscored && !isMaterialType(next) && !isGroupType(next) && !(score > 0)) {
      setScore(DEFAULT_SCORE)
    }

    if (isChoiceLike(next)) {
      if (!isChoiceLike(previous)) setOptions(defaultOptions(4))
      setAnswers((prev) => {
        const sourceValue =
          prev[previous] ?? prev.single ?? prev.multiple ?? prev.variant ?? ''
        if (next === 'single') {
          const first = sourceValue.split(',').map((item) => item.trim()).filter(Boolean)[0] ?? ''
          return { ...prev, single: first }
        }
        return { ...prev, [next]: normalizeAnswer(next, sourceValue) }
      })
      return
    }
    if (next === 'judge') {
      setOptions(judgeOptions())
      setAnswers((prev) => ({ ...prev, judge: prev.judge === 'T' || prev.judge === 'F' ? prev.judge : '' }))
      return
    }
    if (next === 'fill') {
      setBlankCount((value) => (Number.isFinite(value) && value >= 1 ? Math.min(10, Math.round(value)) : 1))
    }
  }

  function setOptionContent(id: string, content: string) {
    setOptions((prev) => prev.map((option) => (option.id === id ? { ...option, content } : option)))
    touch()
  }

  function addOption() {
    if (options.length >= MAX_OPTIONS) return
    setOptions((prev) => [...prev, { id: String.fromCharCode(65 + prev.length), content: '' }])
    touch()
  }

  function removeOption(id: string) {
    if (options.length <= MIN_OPTIONS) return
    const kept = options.filter((option) => option.id !== id)
    if (kept.length === options.length) return
    const remapped = kept.map((option, index) => ({ ...option, id: String.fromCharCode(65 + index) }))
    const idMap = new Map<string, string>()
    kept.forEach((option, index) => idMap.set(option.id, String.fromCharCode(65 + index)))
    setOptions(remapped)
    setAnswers((prev) => {
      const single = idMap.get(prev.single ?? '') ?? ''
      const multiple = (prev.multiple ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => idMap.get(item))
        .filter((item): item is string => !!item)
        .sort()
        .join(',')
      const variant = (prev.variant ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => idMap.get(item))
        .filter((item): item is string => !!item)
        .sort()
        .join(',')
      return { ...prev, single, multiple, variant }
    })
    touch()
  }

  function toggleChoice(id: string) {
    const selected = new Set(selectedChoiceIds)
    if (selected.has(id)) selected.delete(id)
    else selected.add(id)
    updateAnswer(Array.from(selected).sort().join(','))
  }

  function buildDraft(): QuestionDraft {
    const isMaterial = isMaterialType(type)
    const isGroupDraft = isGroupType(type)
    const isSubjective = isSubjectiveType(type)
    return {
      type,
      subject,
      stem,
      stemImages,
      options: hasOptions ? options : type === 'judge' ? judgeOptions() : undefined,
      blankCount: type === 'fill' ? effectiveBlankTotal : undefined,
      blankShape: type === 'fill' ? blankShape : undefined,
      blankLines:
        type === 'fill' && blankShape === 'lines'
          ? clampBlankLines(Number(blankLinesText.trim()) || DEFAULT_BLANK_LINES)
          : undefined,
      blankWidth: type === 'fill' ? blankPresetWidth(blankShape) : undefined,
      answer: isGroupDraft ? '' : answer,
      analysis: isMaterial ? undefined : analysis,
      score: isMaterial || isGroupDraft ? 0 : score,
      difficulty: isMaterial ? 3 : difficulty,
      tags: isMaterial ? [] : tags,
      source,
      aiGrading: isSubjective ? aiGrading : false,
      rubric: isSubjective && aiGrading ? rubric : undefined,
      wordLimit: type === 'essay' ? essayWords : undefined,
    }
  }

  function parsePartialScore(): number | undefined | 'invalid' {
    if (!partialCapable) return undefined
    const raw = partialScoreText.trim()
    if (raw === '') return undefined
    const value = Number(raw)
    return Number.isFinite(value) ? value : 'invalid'
  }

  async function submit() {
    if (busy) return
    const normalized = normalizeQuestionDraft(buildDraft())
    const problems: string[] = []
    const draftError = validateQuestionDraft(normalized)
    if (draftError) problems.push(draftError)

    const partial = parsePartialScore()
    const rawScoring: QuestionScoring = isMaterialType(type) || isGroupType(type)
      ? { score: 0 }
      : { score, partialScore: partial === 'invalid' ? undefined : partial }
    if (partial === 'invalid') {
      problems.push('漏选分值格式不正确')
    } else {
      const scoringError = validateQuestionScoring(normalized.type, rawScoring)
      if (scoringError) problems.push(scoringError)
    }
    if (problems.length > 0) {
      // 同时展示题目校验与分值校验的错误，便于一次改完
      setError(problems.join('；'))
      return
    }

    const scoring = normalizeQuestionScoring(normalized.type, rawScoring)
    setError(null)
    setSubmitting(true)
    try {
      await onSave(normalized, { score: scoring.score, partialScore: scoring.partialScore })
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setSubmitting(false)
    }
  }

  function discardDraft() {
    onCancel()
  }

  // 保持最新闭包供稳定的 requestClose 使用
  useEffect(() => {
    dirtyRef.current = dirty
    busyRef.current = busy
    discardRef.current = discardDraft
  })

  const requestClose = useCallback(() => {
    if (busyRef.current) return
    if (dirtyRef.current) {
      setConfirmOpen(true)
      return
    }
    discardRef.current()
  }, [])

  const modalTitle =
    titleOverride ??
    (material
      ? initial
        ? '编辑非题目内容'
        : '添加非题目内容'
      : isGroup
        ? initial
          ? '编辑大题'
          : '添加大题'
        : initial
          ? '编辑题目'
          : '添加题目')
  const saveLabel = submitLabel ?? '保存题目'
  const modalHint = material
    ? '非题目内容不计入题数与总分'
    : isGroup
      ? '大题自身不计分、不占题号，保存后可添加小题'
      : '支持 BBCode；公式与富文本在 D7 升级'
  /** 题干配图：所有题型（含大题 / 材料）统一入口 */
  const stemImagesSection = (
    <section data-stem-images-section>
      <SectionTitle hint={stemImages.length > 0 ? `已添加 ${stemImages.length} 张` : '可选'}>题干配图</SectionTitle>
      <StemImagesEditor
        images={stemImages}
        onChange={(next) => {
          setStemImages(next)
          touch()
        }}
      />
    </section>
  )

  return (
    <>
      <Modal
        open={open}
        onClose={requestClose}
        title={modalTitle}
        description={
          material
            ? `学科：${subject} · 不参与题号与计分`
            : isGroup
              ? `学科：${subject} · 大题不计分、不占题号`
              : `学科：${subject}`
        }
        width={920}
        footer={
          <>
            <span className="mr-auto text-[11px] text-muted">{modalHint}</span>
            {initial && (
              <AddToBankButton question={initial} size="md" source="题目编辑器入库" className="mr-2" />
            )}
            <button
              type="button"
              onClick={requestClose}
              disabled={busy}
              aria-label="取消"
              className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm text-ink transition hover:bg-paper focus-ring disabled:cursor-not-allowed disabled:opacity-40"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={busy}
              aria-label="保存题目"
              className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              {busy ? '保存中…' : saveLabel}
            </button>
          </>
        }
      >
        <div className="space-y-6 px-5 py-4" aria-busy={busy}>
          {error && (
            <div
              ref={errorRef}
              role="alert"
              className="rounded-ctrl border border-danger/40 bg-danger/10 px-3 py-2 text-[13px] leading-relaxed text-danger"
            >
              {error}
            </div>
          )}

          {/* 题型 */}
          <section>
            <SectionTitle hint={currentTypeMeta?.hint}>题型</SectionTitle>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="题型">
              {EDITOR_TYPE_META.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => changeType(item.value)}
                  aria-pressed={type === item.value}
                  aria-label={item.label}
                  className={clsx(
                    'h-8 rounded-ctrl border px-2.5 text-[13px] transition-colors focus-ring',
                    type === item.value
                      ? 'border-accent/50 bg-accentsoft font-medium text-accent'
                      : 'border-line bg-surface text-muted hover:border-accent hover:text-accent',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </section>

          {material ? (
            <>
              {/* 非题目内容：只保留正文与出处 */}
              <section>
                <SectionTitle hint={`${stem.length} 字`}>内容</SectionTitle>
                <textarea
                  aria-label="题干"
                  value={stem}
                  onChange={(event) => {
                    setStem(event.target.value)
                    touch()
                  }}
                  rows={6}
                  placeholder="已知……，据此解答第 6~8 题。"
                  className={textareaBase}
                />
              </section>

              {stemImagesSection}

              <section>
                <SectionTitle hint="可选">属性</SectionTitle>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">出处</span>
                  <input
                    value={source}
                    onChange={(event) => {
                      setSource(event.target.value)
                      touch()
                    }}
                    aria-label="出处"
                    placeholder="如：2024 期中 / 人教版必修一 P32"
                    className={inputBase}
                  />
                </label>
              </section>
            </>
          ) : isGroup ? (
            <>
              <section>
                <SectionTitle hint={`${stem.length} 字`}>大题题干</SectionTitle>
                <textarea
                  aria-label="题干"
                  value={stem}
                  onChange={(event) => {
                    setStem(event.target.value)
                    touch()
                  }}
                  rows={4}
                  placeholder="如：阅读下面材料，完成下列小题。"
                  className={textareaBase}
                />
              </section>

              {stemImagesSection}

              <section>
                <SectionTitle hint="可选">解析</SectionTitle>
                <textarea
                  aria-label="解析"
                  rows={3}
                  value={analysis}
                  onChange={(event) => {
                    setAnalysis(event.target.value)
                    touch()
                  }}
                  placeholder="大题共性思路 / 易错点（支持 BBCode）"
                  className={textareaBase}
                />
                <p className="mt-1 text-[11px] text-muted">
                  大题自身不计分、不占题号；保存后可在试卷中「添加小题」。
                </p>
              </section>
            </>
          ) : (
            <>
              {/* 题干 */}
              <section>
                <SectionTitle hint={`${stem.length} 字`}>题干</SectionTitle>
                <textarea
                  aria-label="题干"
                  value={stem}
                  onChange={(event) => {
                    setStem(event.target.value)
                    touch()
                  }}
                  rows={4}
                  placeholder="支持 BBCode，如 [b]加粗[/b]；公式与富文本将在 D7 升级"
                  className={textareaBase}
                />
                {type === 'fill' && (
                  <div className="mt-1.5 rounded-ctrl border border-dashed border-line bg-paper px-2.5 py-2 text-[11px] leading-relaxed text-muted">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        在题干中写 <code className="rounded bg-code-soft px-1">{'{{1}}'}</code>、
                        <code className="rounded bg-code-soft px-1">{'{{2}}'}</code> 可把空直接嵌入题干（序号即第几空）；
                        不写占位符则各空统一排在题干下方。
                      </span>
                      <button
                        type="button"
                        data-insert-blank-marker
                        onClick={() => {
                          setStem((prev) => `${prev.trimEnd()} {{${effectiveBlankTotal + 1}}}`.trimStart())
                          touch()
                        }}
                        className={smallButton}
                      >
                        插入空 {'{{' + (effectiveBlankTotal + 1) + '}}'}
                      </button>
                    </div>
                  </div>
                )}
              </section>

              {stemImagesSection}

              {/* 选项与答案 */}
              <section>
                <SectionTitle hint={hasOptions ? `${options.length} 个选项（2–${MAX_OPTIONS}）` : undefined}>
                  选项与答案
                </SectionTitle>

                {hasOptions && (
                  <>
                    <div className="space-y-2">
                      {options.map((option) => (
                        <div
                          key={option.id}
                          className="flex items-center gap-2 rounded-ctrl border border-line bg-paper px-2 py-1.5"
                        >
                          <input
                            type={type === 'single' ? 'radio' : 'checkbox'}
                            name={type === 'single' ? 'question-answer' : undefined}
                            checked={
                              type === 'single' ? answer === option.id : selectedChoiceIds.includes(option.id)
                            }
                            onChange={() => (type === 'single' ? updateAnswer(option.id) : toggleChoice(option.id))}
                            aria-label={`设为正确答案 ${option.id}`}
                            className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-accent"
                          />
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-surface text-[12px] font-medium text-ink">
                            {option.id}
                          </span>
                          <input
                            value={option.content}
                            onChange={(event) => setOptionContent(option.id, event.target.value)}
                            aria-label={`选项 ${option.id} 内容`}
                            placeholder={`选项 ${option.id}`}
                            className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-muted/60"
                          />
                          <button
                            type="button"
                            onClick={() => removeOption(option.id)}
                            disabled={options.length <= MIN_OPTIONS}
                            aria-label={`删除选项 ${option.id}`}
                            title="删除选项"
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-danger/10 hover:text-danger focus-ring disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={addOption}
                        disabled={options.length >= MAX_OPTIONS}
                        aria-label="添加选项"
                        className={smallButton}
                      >
                        + 添加选项
                      </button>
                      <span className="text-[11px] text-muted">
                        {type === 'single'
                          ? '单选：点选唯一正确答案'
                          : type === 'multiple'
                            ? '多选：至少勾选 2 个正确答案'
                            : '不定项：可勾选 1 个或多个正确答案'}
                      </span>
                    </div>
                  </>
                )}

                {type === 'judge' && (
                  <div className="flex gap-2">
                    {[
                      { value: 'T', label: '正确' },
                      { value: 'F', label: '错误' },
                    ].map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        onClick={() => updateAnswer(item.value)}
                        aria-pressed={answer === item.value}
                        aria-label={`答案 ${item.label}`}
                        className={clsx(
                          'h-11 flex-1 rounded-ctrl border text-[14px] transition-colors focus-ring',
                          answer === item.value
                            ? 'border-accent bg-accentsoft font-medium text-accent'
                            : 'border-line bg-surface text-ink hover:border-accent hover:text-accent',
                        )}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}

                {type === 'fill' && (
                  <>
                    <div className="grid gap-3 sm:grid-cols-[110px_150px_1fr]">
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-muted">填空数量</span>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          value={blankCount}
                          onChange={(event) => {
                            const next = Math.min(10, Math.max(1, Math.round(Number(event.target.value) || 1)))
                            setBlankCount(next)
                            touch()
                          }}
                          aria-label="填空数量"
                          className={inputBase}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-muted">
                          空的大小
                          {blankShape !== 'lines' && (
                            <span className="ml-1 text-muted/70">（约 {blankPresetWidth(blankShape)} px）</span>
                          )}
                        </span>
                        <select
                          value={blankShape}
                          onChange={(event) => {
                            setBlankShape(event.target.value as BlankShape)
                            touch()
                          }}
                          aria-label="空的大小"
                          data-blank-shape-select
                          className={inputBase}
                        >
                          {BLANK_SHAPE_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      {blankShape === 'lines' && (
                        <label className="block">
                          <span className="mb-1 block text-[11px] text-muted">多行行数</span>
                          <input
                            type="number"
                            min={1}
                            max={10}
                            value={blankLinesText}
                            onChange={(event) => {
                              setBlankLinesText(event.target.value)
                              touch()
                            }}
                            onBlur={() =>
                              setBlankLinesText(
                                String(clampBlankLines(Number(blankLinesText.trim()) || DEFAULT_BLANK_LINES)),
                              )
                            }
                            aria-label="多行行数"
                            data-blank-lines-input
                            className={inputBase}
                          />
                        </label>
                      )}
                      <label className={blankShape === 'lines' ? 'block sm:col-span-3' : 'block'}>
                        <span className="mb-1 block text-[11px] text-muted">填空题答案</span>
                        <textarea
                          aria-label="填空题答案"
                          rows={3}
                          value={answer}
                          onChange={(event) => updateAnswer(event.target.value)}
                          placeholder="多个空用 ||| 分隔，同一空多个答案用 / 分隔，如：3.14/π ||| x+1"
                          className={textareaBase}
                        />
                      </label>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className={filledBlanks === effectiveBlankTotal ? 'text-success' : 'text-warning'}>
                        已填写 {filledBlanks} 空 / 需要 {effectiveBlankTotal} 空
                      </span>
                      <span className="text-muted">多个空用 ||| 分隔，同一空多个答案用 / 分隔</span>
                    </div>
                  </>
                )}

                {subjective && (
                  <>
                    {type === 'essay' && (
                      <div className="mb-3 rounded-ctrl border border-line bg-paper px-3 py-2.5">
                        <div className="grid gap-2 sm:grid-cols-[180px_1fr] sm:items-end">
                          <label className="block">
                            <span className="mb-1 block text-[11px] text-muted">字数要求</span>
                            <input
                              type="number"
                              min={50}
                              max={5000}
                              step={50}
                              value={wordLimitText}
                              onChange={(event) => {
                                setWordLimitText(event.target.value)
                                touch()
                              }}
                              data-word-limit
                              aria-label="字数要求"
                              className={inputBase}
                            />
                          </label>
                          <p className="pb-2 text-[11px] leading-relaxed text-muted">
                            作答区按「字数 + 200 字」预留（当前 {essayWords} 字，约 {essayAnswerChars(essayWords)} 字空间）
                          </p>
                        </div>
                      </div>
                    )}
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-muted">
                        参考答案{type === 'essay' ? '（可留空）' : ''}
                      </span>
                      <textarea
                        aria-label="参考答案"
                        rows={4}
                        value={answer}
                        onChange={(event) => updateAnswer(event.target.value)}
                        placeholder={
                          type === 'essay'
                            ? '作文评分参考可留空……'
                            : type === 'subjective'
                              ? '参考要点……'
                              : '解：由题意可得……'
                        }
                        className={textareaBase}
                      />
                    </label>

                    <div className="mt-3 rounded-ctrl border border-line bg-paper px-3 py-2.5">
                      <label className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={aiGrading}
                          onChange={(event) => {
                            setAiGrading(event.target.checked)
                            touch()
                          }}
                          aria-label="启用 AI 判题"
                          className="h-3.5 w-3.5 cursor-pointer accent-accent"
                        />
                        <span className="text-[13px] font-medium text-ink">启用 AI 判题</span>
                        <span className="text-[11px] text-muted">（交卷后按评分标准判分）</span>
                      </label>
                      <div className="mt-2">
                        <span className="mb-1 block text-[11px] text-muted">评分标准 / 给分点</span>
                        <textarea
                          aria-label="评分标准"
                          rows={3}
                          value={rubric}
                          onChange={(event) => {
                            setRubric(event.target.value)
                            touch()
                          }}
                          placeholder="1. 写出公式 2 分；2. 代入计算 2 分；3. 结论 1 分"
                          className={textareaBase}
                        />
                        <p className="mt-1 text-[11px] leading-relaxed text-muted">
                          交卷后由 AI 按评分标准判分，可在结果页查看得分与评语。
                        </p>
                      </div>
                    </div>
                  </>
                )}
              </section>

              {/* 解析与属性 */}
              <section>
                <SectionTitle hint="可选">解析与属性</SectionTitle>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-muted">解析</span>
                  <textarea
                    aria-label="解析"
                    rows={3}
                    value={analysis}
                    onChange={(event) => {
                      setAnalysis(event.target.value)
                      touch()
                    }}
                    placeholder="解题思路 / 易错点（支持 BBCode）"
                    className={textareaBase}
                  />
                </label>

                <div className={clsx('mt-3 grid gap-3', partialCapable ? 'sm:grid-cols-2' : 'sm:grid-cols-1')}>
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-muted">本题分值</span>
                    <input
                      type="number"
                      min={0.5}
                      max={100}
                      step={0.5}
                      value={score}
                      onChange={(event) => {
                        const next = Number(event.target.value)
                        setScore(Number.isFinite(next) ? next : 0)
                        touch()
                      }}
                      aria-label="分值"
                      className={inputBase}
                    />
                    <span className="mt-1 block text-[11px] leading-relaxed text-muted">
                      本题分值只影响当前试卷
                    </span>
                  </label>

                  {partialCapable && (
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-muted">漏选分值（可选）</span>
                      <input
                        type="number"
                        min={0}
                        max={Math.max(0, score - 0.5)}
                        step={0.5}
                        value={partialScoreText}
                        onChange={(event) => {
                          setPartialScoreText(event.target.value)
                          touch()
                        }}
                        aria-label="漏选分值"
                        placeholder="留空表示不支持漏选"
                        className={inputBase}
                      />
                      <span className="mt-1 block text-[11px] leading-relaxed text-muted">
                        0 ≤ 漏选分 &lt; 正确分值；选对部分且无错选时得分
                      </span>
                    </label>
                  )}
                </div>

                <div className="mt-3">
                  <span className="mb-1 block text-[11px] text-muted">难度</span>
                  <div className="flex gap-1" role="group" aria-label="难度">
                    {DIFFICULTIES.map((value) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => {
                          setDifficulty(value)
                          touch()
                        }}
                        aria-pressed={difficulty === value}
                        aria-label={`难度 ${value}`}
                        title={difficultyLabel(value)}
                        className={clsx(
                          'h-9 flex-1 rounded-ctrl border text-[12px] transition-colors focus-ring',
                          difficulty === value
                            ? 'border-accent bg-accentsoft font-medium text-accent'
                            : 'border-line bg-surface text-muted hover:border-accent hover:text-accent',
                        )}
                      >
                        {difficultyLabel(value)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-3">
                  <span className="mb-1 block text-[11px] text-muted">知识点标签</span>
                  <TagInput
                    value={tags}
                    onChange={(next) => {
                      setTags(next)
                      touch()
                    }}
                    suggestions={historicalTags}
                    ariaLabel="添加标签"
                    placeholder="输入知识点后按 Enter，如：二次函数"
                    maxTags={20}
                  />
                </div>

                <label className="mt-3 block">
                  <span className="mb-1 block text-[11px] text-muted">出处</span>
                  <input
                    value={source}
                    onChange={(event) => {
                      setSource(event.target.value)
                      touch()
                    }}
                    aria-label="出处"
                    placeholder="如：2024 期中 / 人教版必修一 P32"
                    className={inputBase}
                  />
                </label>
              </section>
            </>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmOpen}
        title="放弃当前编辑？"
        message="表单内容尚未保存，关闭后将丢失本次修改。"
        confirmLabel="放弃"
        cancelLabel="继续编辑"
        danger
        onConfirm={() => {
          setConfirmOpen(false)
          discardDraft()
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </>
  )
}

function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-3">
      <h3 className="text-[13px] font-semibold text-ink">{children}</h3>
      {hint && <span className="shrink-0 text-[11px] text-muted">{hint}</span>}
    </div>
  )
}
