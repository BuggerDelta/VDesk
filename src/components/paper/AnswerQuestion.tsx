// 单题作答卡：题干 + 各题型作答控件（单选 / 多选 / 不定项 / 判断 / 填空 / 解答 / 作文）
import { Flag } from 'lucide-react'
import clsx from 'clsx'
import { BBCodeView } from '@/core/bbcode'
import type { PaperItem } from '@/core/papers'
import {
  DEFAULT_ESSAY_WORDS,
  blankMarkerIndexes,
  blankSizeOf,
  effectiveBlankCount,
  essayAnswerRows,
  questionTypeLabel,
  typeBadgeClass,
} from '@/core/utils/questions'
import { AddToBankButton } from '@/components/bank/AddToBankButton'
import { AnswerImagesEditor } from './AnswerImages'
import { StemImageList } from './StemImages'
import { createBlankTextRenderer, inlineBlankWidth } from './examBlanks'

const CHOICE_INPUT_CLASS = 'h-4 w-4 shrink-0 cursor-pointer accent-accent'
const FILL_INPUT_CLASS =
  'h-9 w-full rounded-ctrl border border-line bg-paper px-2.5 text-[13px] text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'
const INLINE_FILL_INPUT_CLASS =
  'mx-1 inline-block h-8 rounded-ctrl border border-line bg-paper px-2 text-[13px] text-ink align-middle outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'
const MULTILINE_FILL_INPUT_CLASS =
  'my-1 block w-full resize-y rounded-ctrl border border-line bg-paper px-2.5 py-1.5 text-[13px] leading-relaxed text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'
const SUBJECTIVE_TEXTAREA_CLASS =
  'w-full resize-y rounded-ctrl border border-line bg-paper px-3 py-2.5 text-[13px] leading-relaxed text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'

export interface AnswerQuestionProps {
  item: PaperItem
  answer: string
  onChange: (raw: string) => void
  /** 文本输入失焦时触发强制保存兜底 */
  onBlurSave?: () => void
  /** 是否已标记 */
  flagged: boolean
  onToggleFlag: () => void
  /** 非选择题已上传的作答图片 blobId 列表（旧数据可能为空） */
  images?: string[]
  /** 非选择题上传 / 删除图片后回调（传入新的 blobId 列表） */
  onImagesChange?: (blobIds: string[]) => void
}

/** 一道题的作答卡（不含 material；material 由 AnswerPage 单独渲染） */
export function AnswerQuestion({
  item,
  answer,
  onChange,
  onBlurSave,
  flagged,
  onToggleFlag,
  images,
  onImagesChange,
}: AnswerQuestionProps) {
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
  /** 题干中以 {{n}} 嵌入的空序号（这些空直接渲染在题干里，不再在下方重复列出） */
  const embeddedBlanks = new Set(blankMarkerIndexes(question.stem))
  const extraBlanks = Array.from({ length: blankCount }, (_, position) => position).filter(
    (position) => !embeddedBlanks.has(position + 1),
  )
  const blankSize = blankSizeOf(question)
  const blankWidthStyle = inlineBlankWidth(blankSize.width)
  /** 作文题字数要求与作答区行数（rows / minHeight 明显大于解答与主观题） */
  const essayWords = Math.max(50, Math.round(question.wordLimit ?? DEFAULT_ESSAY_WORDS))
  const essayRows = essayAnswerRows(question.wordLimit)
  /** 非选择题（填空 / 解答 / 主观 / 作文，含历史题型）支持拍照 / 上传图片作答 */
  const supportsImages = !['single', 'multiple', 'variant', 'judge'].includes(question.type)

  function setBlank(position: number, value: string) {
    const next = blanks.slice()
    while (next.length < blankCount) next.push('')
    next[position] = value
    // 去掉末尾空值，避免保存尾部分隔符影响回填
    while (next.length > 0 && next[next.length - 1].trim() === '') next.pop()
    onChange(next.join('|||'))
  }

  function toggleChoice(optionId: string) {
    const next = new Set(selectedIds)
    if (next.has(optionId)) next.delete(optionId)
    else next.add(optionId)
    onChange(Array.from(next).sort().join(','))
  }

  const scoreText = `${item.score} 分`

  return (
    <div
      data-answer-question
      data-answer-question-id={question.id}
      data-answer-index={index}
      data-answer-type={question.type}
      className="scroll-mt-4 rounded-card border border-line bg-surface px-5 py-4 shadow-sm"
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="flex h-7 min-w-[3rem] items-center justify-center rounded-ctrl bg-accentsoft px-2 text-[13px] font-semibold text-accent">
          第 {index} 题
        </span>
        <span className={clsx('rounded px-1.5 py-0.5 text-[11px]', typeBadgeClass(question.type))}>
          {questionTypeLabel(question.type)}
        </span>
        <span className="text-[12px] tabular-nums text-muted">{scoreText}</span>
        {item.partialScore !== undefined && (
          <span className="text-[11px] text-warning">漏选 {item.partialScore} 分</span>
        )}
        <AddToBankButton question={question} size="sm" source="答题页入库" />
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onToggleFlag()
          }}
          aria-label={flagged ? `取消标记第 ${index} 题` : `标记第 ${index} 题`}
          aria-pressed={flagged}
          data-flag-button
          title={flagged ? '取消标记' : '标记本题'}
          className={clsx(
            'ml-auto flex h-7 shrink-0 items-center gap-1 rounded-ctrl border px-2 text-[12px] transition-colors focus-ring',
            flagged
              ? 'border-warning bg-warnsoft font-medium text-warning'
              : 'border-line bg-surface text-muted hover:border-warning hover:text-warning',
          )}
        >
          <Flag size={13} aria-hidden="true" fill={flagged ? 'currentColor' : 'none'} />
          <span className="hidden sm:inline">{flagged ? '已标记' : '标记'}</span>
        </button>
      </div>

      {question.stem ? (
        question.type === 'fill' && embeddedBlanks.size > 0 ? (
          <BBCodeView
            source={question.stem}
            className="break-words"
            renderText={createBlankTextRenderer((blankIndex) =>
              blankSize.block ? (
                <textarea
                  key={`inline-blank-${blankIndex}`}
                  value={blanks[blankIndex - 1] ?? ''}
                  onChange={(event) => setBlank(blankIndex - 1, event.target.value)}
                  onBlur={onBlurSave}
                  data-inline-fill-blank={blankIndex}
                  aria-label={`第 ${index} 题 第 ${blankIndex} 空`}
                  placeholder={`第 ${blankIndex} 空答案`}
                  rows={blankSize.lines}
                  className={MULTILINE_FILL_INPUT_CLASS}
                />
              ) : (
                <input
                  key={`inline-blank-${blankIndex}`}
                  value={blanks[blankIndex - 1] ?? ''}
                  onChange={(event) => setBlank(blankIndex - 1, event.target.value)}
                  onBlur={onBlurSave}
                  data-inline-fill-blank={blankIndex}
                  aria-label={`第 ${index} 题 第 ${blankIndex} 空`}
                  placeholder={`空${blankIndex}`}
                  style={{ width: blankWidthStyle }}
                  className={INLINE_FILL_INPUT_CLASS}
                />
              ),
            )}
          />
        ) : (
          <BBCodeView source={question.stem} className="break-words" />
        )
      ) : (
        <p className="text-[14px] leading-relaxed text-muted">（题干为空）</p>
      )}

      {/* 题干配图（拍照 / 上传，选填） */}
      <StemImageList blobIds={question.stemImages} size="sm" dataAttribute="data-answer-stem-image" className="mt-2" />

      <div className="mt-4">
        {/* 单选 */}
        {question.type === 'single' && (
          <div className="space-y-2" role="radiogroup" aria-label={`第 ${index} 题选项`}>
            {options.length === 0 && <p className="text-[12px] text-muted">本题暂无选项。</p>}
            {options.map((option) => (
              <label
                key={option.id}
                className={clsx(
                  'flex cursor-pointer items-center gap-2.5 rounded-ctrl border px-3 py-2.5 transition-colors',
                  answer === option.id
                    ? 'border-accent bg-accentsoft/60'
                    : 'border-line bg-paper hover:border-accent/60',
                )}
              >
                <input
                  type="radio"
                  name={`answer-${question.id}`}
                  checked={answer === option.id}
                  onChange={() => onChange(option.id)}
                  aria-label={`第 ${index} 题 选项 ${option.id}`}
                  className={CHOICE_INPUT_CLASS}
                />
                <span className="min-w-0 break-words text-[13px] text-ink">
                  <span className="font-medium">{option.id}.</span>{' '}
                  {option.content ? (
                    <BBCodeView source={option.content} as="span" inherit />
                  ) : (
                    '（未填写选项）'
                  )}
                </span>
              </label>
            ))}
          </div>
        )}

        {/* 多选 / 不定项 */}
        {(question.type === 'multiple' || question.type === 'variant') && (
          <div className="space-y-2">
            <div role="group" aria-label={`第 ${index} 题选项`}>
              {options.length === 0 && <p className="text-[12px] text-muted">本题暂无选项。</p>}
              {options.map((option) => {
                const checked = selectedIds.includes(option.id)
                return (
                  <label
                    key={option.id}
                    className={clsx(
                      'mb-2 flex cursor-pointer items-center gap-2.5 rounded-ctrl border px-3 py-2.5 transition-colors last:mb-0',
                      checked ? 'border-accent bg-accentsoft/60' : 'border-line bg-paper hover:border-accent/60',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleChoice(option.id)}
                      aria-label={`第 ${index} 题 选项 ${option.id}`}
                      className={CHOICE_INPUT_CLASS}
                    />
                    <span className="min-w-0 break-words text-[13px] text-ink">
                      <span className="font-medium">{option.id}.</span>{' '}
                      {option.content ? (
                        <BBCodeView source={option.content} as="span" inherit />
                      ) : (
                        '（未填写选项）'
                      )}
                    </span>
                  </label>
                )
              })}
            </div>
            <p className="text-[11px] text-muted">
              {question.type === 'multiple'
                ? '多选：全部选对得满分，漏选可能得部分分，错选不得分。'
                : '不定项：可有一个或多个正确答案，全部选对得满分。'}
            </p>
          </div>
        )}

        {/* 判断 */}
        {question.type === 'judge' && (
          <div className="flex gap-2" role="group" aria-label={`第 ${index} 题答案`}>
            {[
              { value: 'T', label: '正确' },
              { value: 'F', label: '错误' },
            ].map((choice) => (
              <button
                key={choice.value}
                type="button"
                onClick={() => onChange(choice.value)}
                aria-pressed={answer === choice.value}
                aria-label={`第 ${index} 题 答案 ${choice.label}`}
                className={clsx(
                  'h-11 flex-1 rounded-ctrl border text-[14px] transition-colors focus-ring',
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
          <div className={clsx('space-y-2', extraBlanks.length === 0 && 'hidden')}>
            {extraBlanks.map((position) => (
              <label
                key={position}
                className={blankSize.block ? 'block' : 'flex items-center gap-2'}
              >
                <span
                  className={
                    blankSize.block
                      ? 'block text-[12px] text-muted'
                      : 'w-14 shrink-0 text-[12px] text-muted'
                  }
                >
                  第 {position + 1} 空
                </span>
                {blankSize.block ? (
                  <textarea
                    value={blanks[position] ?? ''}
                    onChange={(event) => setBlank(position, event.target.value)}
                    onBlur={onBlurSave}
                    rows={blankSize.lines}
                    aria-label={`第 ${index} 题 第 ${position + 1} 空`}
                    placeholder={`第 ${position + 1} 空答案`}
                    className={MULTILINE_FILL_INPUT_CLASS}
                  />
                ) : (
                  <input
                    value={blanks[position] ?? ''}
                    onChange={(event) => setBlank(position, event.target.value)}
                    onBlur={onBlurSave}
                    aria-label={`第 ${index} 题 第 ${position + 1} 空`}
                    placeholder={`第 ${position + 1} 空答案`}
                    className={FILL_INPUT_CLASS}
                  />
                )}
              </label>
            ))}
          </div>
        )}

        {/* 解答题 */}
        {question.type === 'answer' && (
          <div data-answer-subjective="answer">
            <textarea
              value={answer}
              onChange={(event) => onChange(event.target.value)}
              onBlur={onBlurSave}
              rows={6}
              aria-label={`第 ${index} 题 作答`}
              placeholder="在此写下你的解答过程…"
              className={SUBJECTIVE_TEXTAREA_CLASS}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
              本题为主观题，{question.aiGrading ? '交卷后由 AI 按评分标准判分。' : '交卷后等待人工判分。'}
            </p>
          </div>
        )}

        {/* 主观题（简答 / 论述） */}
        {question.type === 'subjective' && (
          <div data-answer-subjective="subjective">
            <textarea
              value={answer}
              onChange={(event) => onChange(event.target.value)}
              onBlur={onBlurSave}
              rows={7}
              aria-label={`第 ${index} 题 作答`}
              placeholder="在此写下你的主观题作答…"
              className={SUBJECTIVE_TEXTAREA_CLASS}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
              本题为主观题，{question.aiGrading ? '交卷后由 AI 按评分标准判分。' : '交卷后等待人工判分。'}
            </p>
          </div>
        )}

        {/* 作文题：作答区按「字数 + 200 字」预留，明显大于其他主观题 */}
        {question.type === 'essay' && (
          <div data-answer-subjective="essay">
            <textarea
              value={answer}
              onChange={(event) => onChange(event.target.value)}
              onBlur={onBlurSave}
              rows={essayRows}
              style={{ minHeight: Math.max(360, essayRows * 24) }}
              aria-label={`第 ${index} 题 作答`}
              placeholder="在此写下你的作文…"
              className={SUBJECTIVE_TEXTAREA_CLASS}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted" data-essay-hint>
              要求不少于 {essayWords} 字（作答区按 {essayWords}+200 字预留）。
              {question.aiGrading ? '交卷后由 AI 按评分标准判分。' : '交卷后等待人工判分。'}
            </p>
          </div>
        )}

        {/* 历史数据兜底：已下线的题型（如旧版「图片题干」）按主观题作答，避免空白卡片 */}
        {!['single', 'multiple', 'variant', 'judge', 'fill', 'answer', 'subjective', 'essay'].includes(question.type) && (
          <div>
            <textarea
              value={answer}
              onChange={(event) => onChange(event.target.value)}
              onBlur={onBlurSave}
              rows={5}
              aria-label={`第 ${index} 题 作答`}
              placeholder="在此作答…"
              className={SUBJECTIVE_TEXTAREA_CLASS}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
              该题为历史题型，暂按主观题作答，交卷后人工判分。
            </p>
          </div>
        )}
      </div>

      {/* 非选择题：拍照 / 上传图片（选填，刷新后从 attempt.answers.images 回填） */}
      {supportsImages && onImagesChange && (
        <div data-answer-image-section className="mt-3 border-t border-dashed border-line pt-3">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
            <span>图片作答</span>
            <span className="text-[10px] text-muted/80">可拍照或上传解题过程图片（选填）</span>
          </div>
          <AnswerImagesEditor images={images ?? []} onChange={onImagesChange} index={index} />
        </div>
      )}
    </div>
  )
}
