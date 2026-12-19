// 手动添加错题：两步式（① 复用题目编辑器录题 → ② 填写学科 / 我的答案 / 错误原因 / 标签 / 掌握度）
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Loader2, Save } from 'lucide-react'
import clsx from 'clsx'
import type { WrongReason } from '@/core/types'
import type { QuestionDraft } from '@/core/papers'
import { MASTERY_LABELS, WRONG_REASONS, wrongbookService } from '@/core/wrongbook'
import { settingsRepo } from '@/core/db/repos'
import { questionTypeLabel, splitFillAnswer, stemPreview, typeBadgeClass } from '@/core/utils/questions'
import { Modal } from '@/components/common/Modal'
import { TagInput } from '@/components/common/TagInput'
import { QuestionEditor } from '@/components/paper/QuestionEditor'
import { toast } from '@/core/store/toast'
import { setReviewModeOpen } from './reviewModeStore'

const selectClass =
  'h-9 w-full rounded-ctrl border border-line bg-paper px-2.5 text-[13px] text-ink outline-none transition-colors focus:border-accent focus:bg-surface focus-ring'
const inputClass =
  'h-9 w-full rounded-ctrl border border-line bg-paper px-2.5 text-[13px] text-ink outline-none transition-colors placeholder:text-muted/60 focus:border-accent focus:bg-surface focus-ring'

const MASTERY_ACTIVE_CLASS: Record<0 | 1 | 2, string> = {
  0: 'border-danger/50 bg-danger/10 font-medium text-danger',
  1: 'border-warning bg-warnsoft font-medium text-warning',
  2: 'border-success/50 bg-success/10 font-medium text-success',
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 正确答案摘要（第二步弹层里展示录入的题目） */
function summarizeAnswer(draft: QuestionDraft): string {
  if (draft.type === 'material') return '非题目内容'
  if (draft.type === 'single') return draft.answer || '未设置'
  if (draft.type === 'multiple' || draft.type === 'variant') {
    return (
      draft.answer
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .join('、') || '未设置'
    )
  }
  if (draft.type === 'judge') return draft.answer === 'T' ? '正确' : draft.answer === 'F' ? '错误' : '未设置'
  if (draft.type === 'fill') return splitFillAnswer(draft.answer).join(' ｜ ') || '未设置'
  return draft.answer?.trim() ? '已填写参考答案' : '未填写参考答案'
}

function myAnswerPlaceholder(type: QuestionDraft['type']): string {
  if (type === 'single') return '如 A'
  if (type === 'multiple' || type === 'variant') return '如 A,C（多个答案用英文逗号分隔）'
  if (type === 'judge') return 'T 或 F（也可填 正确 / 错误）'
  if (type === 'fill') return '多个空用 ||| 分隔，如：答案A|||答案B'
  if (type === 'material') return '可不填'
  return '填写当时的作答内容'
}

export interface ManualWrongDialogProps {
  open: boolean
  defaultSubject: string
  onClose: () => void
  onAdded?: (wrongItemId: string) => void
}

/** 手动添加错题（不经过做题流程）：录题 → 错题信息 → 保存 */
export function ManualWrongDialog({ open, defaultSubject, onClose, onAdded }: ManualWrongDialogProps) {
  const [step, setStep] = useState<1 | 2>(1)
  const [draft, setDraft] = useState<QuestionDraft | null>(null)
  const [subject, setSubject] = useState(defaultSubject)
  const [myAnswer, setMyAnswer] = useState('')
  const [reason, setReason] = useState<WrongReason | null>(null)
  const [tags, setTags] = useState<string[]>([])
  const [mastery, setMastery] = useState<0 | 1 | 2>(0)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const subjectOptions = useLiveQuery(async () => (await settingsRepo.get()).subjects, []) ?? []

  // 打开时同步重置到第一步（render 阶段调整状态，避免重开时闪一帧旧的第二步）
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) {
      setStep(1)
      setDraft(null)
      setSubject(defaultSubject)
      setMyAnswer('')
      setReason(null)
      setTags([])
      setMastery(0)
      setError(null)
      setSaving(false)
    }
  }

  // 弹窗（两步）打开期间，让被覆盖的错题详情临时隐藏：
  // 避免「错误原因」「添加错题标签」「设为未掌握…」等同名 aria-label 同时命中详情与弹窗
  useEffect(() => {
    if (!open) return
    setReviewModeOpen(true)
    return () => setReviewModeOpen(false)
  }, [open])

  function closeDialog() {
    if (saving) return
    onClose()
  }

  function handleDraftReady(nextDraft: QuestionDraft) {
    setDraft(nextDraft)
    setError(null)
    setStep(2)
  }

  async function handleSave() {
    if (!draft || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await wrongbookService.addManualWrong({
        draft: { ...draft, subject },
        myAnswer: myAnswer.trim() || undefined,
        reason,
        tags,
        mastery,
      })
      toast.success('已添加错题')
      onAdded?.(result.wrongItem.id)
      onClose()
    } catch (saveError) {
      setError(errorMessage(saveError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      {/* 第一步：录题（复用题目编辑器，保存只把草稿交给第二步，不落库） */}
      <QuestionEditor
        open={open && step === 1}
        initial={null}
        defaultSubject={defaultSubject}
        initialScoring={{ score: 5 }}
        saving={saving}
        titleOverride="录入错题题目"
        submitLabel="下一步：填写错题信息"
        onCancel={closeDialog}
        onSave={handleDraftReady}
      />

      {/* 第二步：填写错题信息 */}
      <Modal
        open={open && step === 2 && draft !== null}
        onClose={closeDialog}
        title="手动添加错题"
        description="填写学科与错题信息后保存"
        width={560}
        footer={
          <>
            <button
              type="button"
              onClick={closeDialog}
              disabled={saving}
              aria-label="取消添加错题"
              className="rounded-ctrl border border-line bg-surface px-3.5 py-1.5 text-sm text-ink transition hover:bg-paper focus-ring disabled:cursor-not-allowed disabled:opacity-40"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              aria-label="保存错题"
              className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-1.5 text-sm text-white transition hover:brightness-105 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              {saving ? '保存中…' : '保存错题'}
            </button>
          </>
        }
      >
        {draft && (
          <div data-manual-wrong className="space-y-4 px-5 py-4">
            {error && (
              <div
                role="alert"
                className="rounded-ctrl border border-danger/40 bg-danger/10 px-3 py-2 text-[13px] leading-relaxed text-danger"
              >
                {error}
              </div>
            )}

            {/* 题目摘要 */}
            <div className="rounded-ctrl border border-line bg-paper px-3 py-2.5">
              <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted">
                <span className={clsx('rounded px-1.5 py-0.5 text-[11px]', typeBadgeClass(draft.type))}>
                  {questionTypeLabel(draft.type)}
                </span>
                <span>正确答案：{summarizeAnswer(draft)}</span>
              </div>
              <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
                {stemPreview(draft.stem, 80) || '（题干为空）'}
              </p>
            </div>

            {/* 学科 */}
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-muted">学科</span>
              <select
                aria-label="学科"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                className={selectClass}
              >
                {(subjectOptions.length > 0 ? subjectOptions : [defaultSubject]).map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>

            {/* 我的答案 */}
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-muted">我的答案</span>
              <input
                value={myAnswer}
                onChange={(event) => setMyAnswer(event.target.value)}
                aria-label="我的答案"
                placeholder={myAnswerPlaceholder(draft.type)}
                className={inputClass}
              />
            </label>

            {/* 错误原因 */}
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium text-muted">错误原因</span>
              <select
                aria-label="错误原因"
                value={reason ?? ''}
                onChange={(event) => setReason(event.target.value ? (event.target.value as WrongReason) : null)}
                className={selectClass}
              >
                <option value="">未标注</option>
                {WRONG_REASONS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            {/* 知识点标签 */}
            <div>
              <span className="mb-1 block text-[11px] font-medium text-muted">知识点标签</span>
              <TagInput
                value={tags}
                onChange={setTags}
                ariaLabel="添加错题标签"
                placeholder="输入知识点后按 Enter"
                maxTags={20}
              />
            </div>

            {/* 掌握度 */}
            <div>
              <span className="mb-1 block text-[11px] font-medium text-muted">掌握度</span>
              <div className="flex gap-1.5" role="group" aria-label="掌握度">
                {([0, 1, 2] as const).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setMastery(level)}
                    aria-label={`设为${MASTERY_LABELS[level]}`}
                    aria-pressed={mastery === level}
                    className={clsx(
                      'h-9 flex-1 rounded-ctrl border text-[12px] transition-colors focus-ring',
                      mastery === level
                        ? MASTERY_ACTIVE_CLASS[level]
                        : 'border-line bg-surface text-muted hover:border-accent hover:text-accent',
                    )}
                  >
                    {MASTERY_LABELS[level]}
                  </button>
                ))}
              </div>
            </div>

            <p className="text-[11px] leading-relaxed text-muted">
              保存后会创建一道独立题目并加入错题本，可在后续组卷 / 复习中使用。
            </p>
          </div>
        )}
      </Modal>
    </>
  )
}
