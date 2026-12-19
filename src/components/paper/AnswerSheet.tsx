// 答题卡模式：整卷快速作答视图（按题号列出全部题目，作答与逐题模式共用同一份 answers / images）
import { Flag } from 'lucide-react'
import clsx from 'clsx'
import { BBCodeView } from '@/core/bbcode'
import type { PaperItem } from '@/core/papers'
import {
  DEFAULT_ESSAY_WORDS,
  effectiveBlankCount,
  isGroupType,
  isMaterialType,
  questionTypeLabel,
  stripBBCode,
  typeBadgeClass,
} from '@/core/utils/questions'
import { AnswerImagesEditor } from './AnswerImages'
import { StemImageList } from './StemImages'

const CHOICE_TYPES = ['single', 'multiple', 'variant', 'judge']
/** 支持图片作答的非选择题（填空 / 解答 / 主观 / 作文；历史题型同样兜底支持） */
const IMAGE_TYPES = ['fill', 'answer', 'subjective', 'essay']

const SHEET_INPUT_CLASS =
  'h-8 w-full rounded-ctrl border border-line bg-paper px-2 text-[12px] text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'
const SHEET_TEXTAREA_CLASS =
  'w-full resize-y rounded-ctrl border border-line bg-paper px-2.5 py-1.5 text-[12px] leading-relaxed text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'

export interface AnswerSheetProps {
  items: PaperItem[]
  answers: Record<string, string>
  images: Record<string, string[]>
  flaggedIds: ReadonlySet<string>
  onAnswerChange: (questionId: string, raw: string) => void
  onImagesChange: (questionId: string, blobIds: string[]) => void
  onToggleFlag: (questionId: string) => void
  onBlurSave: () => void
}

/** 一道题在答题卡里的紧凑行 */
function SheetRow({
  item,
  answer,
  images,
  flagged,
  onAnswerChange,
  onImagesChange,
  onToggleFlag,
  onBlurSave,
}: {
  item: PaperItem
  answer: string
  images: string[]
  flagged: boolean
  onAnswerChange: (raw: string) => void
  onImagesChange: (blobIds: string[]) => void
  onToggleFlag: () => void
  onBlurSave: () => void
}) {
  const question = item.question
  const index = item.index ?? 0
  const options = question.options ?? []
  const selectedIds = answer
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  const blankCount = Math.max(
    1,
    effectiveBlankCount({ blankCount: question.blankCount, stem: question.stem }),
    answer.split('|||').length,
  )
  const blanks = answer.split('|||')
  const essayWords = Math.max(50, Math.round(question.wordLimit ?? DEFAULT_ESSAY_WORDS))
  const supportsImages = IMAGE_TYPES.includes(question.type) || !CHOICE_TYPES.includes(question.type)

  function setBlank(position: number, value: string) {
    const next = blanks.slice()
    while (next.length < blankCount) next.push('')
    next[position] = value
    while (next.length > 0 && next[next.length - 1].trim() === '') next.pop()
    onAnswerChange(next.join('|||'))
  }

  function toggleOption(optionId: string) {
    if (question.type === 'single') {
      onAnswerChange(optionId)
      return
    }
    const next = new Set(selectedIds)
    if (next.has(optionId)) next.delete(optionId)
    else next.add(optionId)
    onAnswerChange(Array.from(next).sort().join(','))
  }

  return (
    <div
      data-answer-sheet-question
      data-answer-question-id={question.id}
      data-answer-index={index}
      data-answer-type={question.type}
      className="scroll-mt-3 rounded-card border border-line bg-surface px-3 py-2.5 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="flex h-6 min-w-[2.5rem] items-center justify-center rounded bg-accentsoft px-1.5 text-[12px] font-semibold tabular-nums text-accent">
          {index}
        </span>
        <span className={clsx('rounded px-1.5 py-0.5 text-[10px]', typeBadgeClass(question.type))}>
          {questionTypeLabel(question.type)}
        </span>
        <span className="text-[11px] tabular-nums text-muted">{item.score} 分</span>
        {item.partialScore !== undefined && (
          <span className="text-[10px] text-warning">漏选 {item.partialScore} 分</span>
        )}
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onToggleFlag()
          }}
          aria-label={flagged ? `取消标记第 ${index} 题` : `标记第 ${index} 题`}
          aria-pressed={flagged}
          title={flagged ? '取消标记' : '标记本题'}
          className={clsx(
            'ml-auto flex h-6 shrink-0 items-center rounded-ctrl border px-1.5 transition-colors focus-ring',
            flagged
              ? 'border-warning bg-warnsoft text-warning'
              : 'border-line bg-surface text-muted hover:border-warning hover:text-warning',
          )}
        >
          <Flag size={11} aria-hidden="true" fill={flagged ? 'currentColor' : 'none'} />
        </button>
      </div>

      {/* 答题卡只保留题号 / 题型 / 作答控件：按需求不在答题卡里展示题干，切到逐题模式可看题干 */}

      <div className="mt-2">
        {/* 选择 / 不定项：A/B/C/D 紧凑按钮 */}
        {(question.type === 'single' || question.type === 'multiple' || question.type === 'variant') && (
          <div className="flex flex-wrap gap-1.5">
            {options.length === 0 && <p className="text-[11px] text-muted">本题暂无选项。</p>}
            {options.map((option) => {
              const selected = question.type === 'single' ? answer === option.id : selectedIds.includes(option.id)
              return (
                <button
                  key={option.id}
                  type="button"
                  data-answer-sheet-option={option.id}
                  aria-pressed={selected}
                  aria-label={`第 ${index} 题 选项 ${option.id}`}
                  title={stripBBCode(option.content ?? '') || option.id}
                  onClick={() => toggleOption(option.id)}
                  className={clsx(
                    'flex h-7 min-w-[2.25rem] items-center justify-center rounded-ctrl border px-2 text-[12px] font-medium transition-colors focus-ring',
                    selected
                      ? 'border-accent bg-accent text-white'
                      : 'border-line bg-paper text-ink hover:border-accent hover:text-accent',
                  )}
                >
                  {option.id}
                </button>
              )
            })}
          </div>
        )}

        {/* 判断：正确 / 错误 */}
        {question.type === 'judge' && (
          <div className="flex gap-2" role="group" aria-label={`第 ${index} 题答案`}>
            {[
              { value: 'T', label: '正确' },
              { value: 'F', label: '错误' },
            ].map((choice) => (
              <button
                key={choice.value}
                type="button"
                onClick={() => onAnswerChange(choice.value)}
                aria-pressed={answer === choice.value}
                aria-label={`第 ${index} 题 答案 ${choice.label}`}
                className={clsx(
                  'h-8 min-w-[3.5rem] rounded-ctrl border px-3 text-[12px] transition-colors focus-ring',
                  answer === choice.value
                    ? 'border-accent bg-accentsoft font-medium text-accent'
                    : 'border-line bg-paper text-ink hover:border-accent hover:text-accent',
                )}
              >
                {choice.label}
              </button>
            ))}
          </div>
        )}

        {/* 填空 */}
        {question.type === 'fill' && (
          <div className="space-y-1.5">
            {Array.from({ length: blankCount }, (_, position) => (
              <label key={position} className="flex items-center gap-2">
                <span className="w-12 shrink-0 text-[11px] text-muted">第 {position + 1} 空</span>
                <input
                  value={blanks[position] ?? ''}
                  onChange={(event) => setBlank(position, event.target.value)}
                  onBlur={onBlurSave}
                  aria-label={`第 ${index} 题 第 ${position + 1} 空`}
                  placeholder={`第 ${position + 1} 空答案`}
                  className={SHEET_INPUT_CLASS}
                />
              </label>
            ))}
          </div>
        )}

        {/* 解答 / 主观 / 作文 / 历史题型：紧凑 textarea */}
        {(question.type === 'answer' || question.type === 'subjective') && (
          <textarea
            value={answer}
            onChange={(event) => onAnswerChange(event.target.value)}
            onBlur={onBlurSave}
            rows={2}
            aria-label={`第 ${index} 题 作答`}
            placeholder={question.type === 'answer' ? '写下解答要点…' : '写下主观题作答…'}
            data-answer-sheet-textarea={question.type}
            className={SHEET_TEXTAREA_CLASS}
          />
        )}
        {question.type === 'essay' && (
          <div>
            <textarea
              value={answer}
              onChange={(event) => onAnswerChange(event.target.value)}
              onBlur={onBlurSave}
              rows={3}
              aria-label={`第 ${index} 题 作答`}
              placeholder="写下作文…"
              data-answer-sheet-textarea="essay"
              className={SHEET_TEXTAREA_CLASS}
            />
            <p className="mt-1 text-[10px] text-muted">要求不少于 {essayWords} 字</p>
          </div>
        )}
        {!CHOICE_TYPES.includes(question.type) && !['fill', 'answer', 'subjective', 'essay'].includes(question.type) && (
          <textarea
            value={answer}
            onChange={(event) => onAnswerChange(event.target.value)}
            onBlur={onBlurSave}
            rows={2}
            aria-label={`第 ${index} 题 作答`}
            placeholder="在此作答…"
            data-answer-sheet-textarea="legacy"
            className={SHEET_TEXTAREA_CLASS}
          />
        )}

        {/* 非选择题：拍照 / 上传图片 */}
        {supportsImages && (
          <div className="mt-2 border-t border-dashed border-line pt-2">
            <AnswerImagesEditor images={images} onChange={onImagesChange} index={index} compact />
          </div>
        )}
      </div>
    </div>
  )
}

/** 答题卡模式主体：所有题目按题号顺序紧凑排列 */
export function AnswerSheet(props: AnswerSheetProps) {
  const { items, answers, images, flaggedIds, onAnswerChange, onImagesChange, onToggleFlag, onBlurSave } = props

  return (
    <div data-answer-sheet className="space-y-2">
      <p className="px-1 text-[11px] text-muted">
        答题卡模式：全部题目紧凑排列，点击题号导航可快速定位；切回逐题模式不会丢失作答。
      </p>
      {items.map((item) => {
        const question = item.question
        const questionId = question.id
        // 大题标题项：不编号、不可作答，仅展示大题题干 / 配图
        if (item.groupStart || isGroupType(question.type)) {
          return (
            <div
              key={questionId}
              data-answer-sheet-group
              data-answer-sheet-group-id={questionId}
              data-answer-question-id={questionId}
              className="rounded-card border border-accent/30 bg-accentsoft/50 px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span data-group-title className="rounded bg-surface px-1.5 py-0.5 text-[12px] font-semibold text-accent">
                  第 {item.groupNumber ?? 1} 大题
                </span>
                <span data-group-child-count className="text-[11px] tabular-nums text-muted">
                  共 {item.groupChildCount ?? 0} 小题
                </span>
              </div>
              {question.stem && (
                <BBCodeView source={question.stem} className="mt-1 break-words text-[12px]" />
              )}
              <StemImageList
                blobIds={question.stemImages}
                size="sm"
                dataAttribute="data-answer-sheet-stem-image"
                className="mt-1.5"
              />
            </div>
          )
        }
        // 非题目内容：同样是不可作答的信息块
        if (isMaterialType(question.type)) {
          return (
            <div
              key={questionId}
              data-answer-sheet-material
              data-answer-sheet-material-id={questionId}
              data-answer-question-id={questionId}
              className="rounded-card border border-line bg-warning/5 px-3 py-2"
            >
              <span className={clsx('rounded px-1.5 py-0.5 text-[10px]', typeBadgeClass(question.type))}>
                非题目内容
              </span>
              {question.stem && (
                <BBCodeView source={question.stem} className="mt-1 break-words text-[12px]" />
              )}
              <StemImageList
                blobIds={question.stemImages}
                size="sm"
                dataAttribute="data-answer-sheet-stem-image"
                className="mt-1.5"
              />
            </div>
          )
        }
        return (
          <SheetRow
            key={questionId}
            item={item}
            answer={answers[questionId] ?? ''}
            images={images[questionId] ?? []}
            flagged={flaggedIds.has(questionId)}
            onAnswerChange={(raw) => onAnswerChange(questionId, raw)}
            onImagesChange={(blobIds) => onImagesChange(questionId, blobIds)}
            onToggleFlag={() => onToggleFlag(questionId)}
            onBlurSave={onBlurSave}
          />
        )
      })}
    </div>
  )
}
