// 错题题目只读展示（详情 / 复习模式共用）：题型、难度、分值、题干、选项、答案、解析
import clsx from 'clsx'
import { BBCodeView } from '@/core/bbcode'
import type { Question } from '@/core/types'
import { readOnlyBlankRenderer } from '@/components/paper/examBlanks'
import {
  answerPreview,
  difficultyLabel,
  isSubjectiveType,
  questionTypeLabel,
  splitFillAnswer,
  typeBadgeClass,
} from '@/core/utils/questions'

const CHOICE_TYPES = ['single', 'multiple', 'variant']

/** 「我的答案」展示格式：填空题用 ｜ 分隔、选择题字母用 、 连接 */
export function formatMyAnswer(raw: string | undefined, question: Question): string {
  const value = (raw ?? '').trim()
  if (!value) return '未作答'
  if (question.type === 'fill') {
    return splitFillAnswer(value).join(' ｜ ') || value
  }
  if (CHOICE_TYPES.includes(question.type)) {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .join('、')
  }
  return value
}

export interface WrongQuestionViewProps {
  question: Question
  /** 是否显示正确答案 / 解析；复习模式翻面前传 false */
  showAnswer?: boolean
  className?: string
}

export function WrongQuestionView({ question, showAnswer = false, className }: WrongQuestionViewProps) {
  const options = question.options ?? []
  const isJudge = question.type === 'judge'
  const isSubjective = isSubjectiveType(question.type)
  const fillBlanks = splitFillAnswer(question.answer)

  return (
    <div data-wrong-question-view className={clsx('space-y-3', className)}>
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
        <span className={clsx('rounded px-1.5 py-0.5 text-[11px]', typeBadgeClass(question.type))}>
          {questionTypeLabel(question.type)}
        </span>
        <span>难度：{difficultyLabel(question.difficulty)}</span>
        <span className="tabular-nums">{question.score} 分</span>
        {question.source && <span className="max-w-[240px] truncate">出处：{question.source}</span>}
      </div>

      {question.stem ? (
        <BBCodeView
          source={question.stem}
          className="break-words text-[13px]"
          renderText={question.type === 'fill' ? readOnlyBlankRenderer(question.stem, question.blankWidth) : undefined}
        />
      ) : (
        <p className="text-[13px] text-muted">（题干为空）</p>
      )}

      {options.length > 0 && (
        <ul className="space-y-1.5">
          {options.map((option) => (
            <li
              key={option.id}
              className="rounded-ctrl border border-line bg-paper px-2.5 py-1.5 text-[12.5px] leading-relaxed text-ink"
            >
              {isJudge ? (
                option.content ? (
                  <BBCodeView source={option.content} as="span" inherit />
                ) : (
                  <span>{option.id === 'T' ? '正确' : '错误'}</span>
                )
              ) : (
                <span>
                  <span className="font-medium">{option.id}.</span>{' '}
                  {option.content ? (
                    <BBCodeView source={option.content} as="span" inherit />
                  ) : (
                    '（未填写选项）'
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {showAnswer && (
        <div className="rounded-ctrl border border-line bg-accentsoft/40 px-3 py-2">
          <p className="mb-1 text-[11px] font-medium text-accent">{isSubjective ? '参考答案' : '正确答案'}</p>
          {question.type === 'fill' ? (
            fillBlanks.length > 0 ? (
              <ul className="space-y-1">
                {fillBlanks.map((blank, position) => (
                  <li key={position} className="text-[13px] leading-relaxed text-ink">
                    第 {position + 1} 空：{blank}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-muted">（未填写答案）</p>
            )
          ) : (
            isSubjective && question.answer ? (
              <BBCodeView source={question.answer} className="break-words text-[13px]" />
            ) : (
              <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
                {answerPreview(question)}
              </p>
            )
          )}

          {isSubjective && question.aiGrading && question.rubric && (
            <div className="mt-2 border-t border-line/70 pt-2">
              <p className="mb-1 text-[11px] font-medium text-muted">评分标准</p>
              <BBCodeView source={question.rubric} className="break-words text-[12px]" />
            </div>
          )}
        </div>
      )}

      {showAnswer && question.analysis && (
        <div className="rounded-ctrl border border-line bg-paper px-3 py-2">
          <p className="mb-1 text-[11px] font-medium text-muted">解析</p>
          <BBCodeView source={question.analysis} className="break-words text-[12.5px]" />
        </div>
      )}
    </div>
  )
}
