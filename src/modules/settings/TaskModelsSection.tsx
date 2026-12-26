// 出题 / 判题模型的单独配置（0.5.0）：未指定时跟随当前对话模型。
import { useCallback, useEffect, useState } from 'react'
import { settingsRepo } from '@/core/db/repos'
import { modelLabel, normalizeAiSettings } from '@/core/ai/models'
import { toast } from '@/core/store/toast'
import type { AiModelConfig } from '@/core/types'

const SELECT_CLASS =
  'h-10 w-full rounded-ctrl border border-line bg-paper px-3 text-sm text-ink outline-none transition focus:border-accent/60 focus-ring'

interface TaskModelsSectionProps {
  onSaved?: () => void
}

export function TaskModelsSection({ onSaved }: TaskModelsSectionProps) {
  const [models, setModels] = useState<AiModelConfig[]>([])
  const [question, setQuestion] = useState('')
  const [grading, setGrading] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      const settings = await settingsRepo.get()
      const ai = normalizeAiSettings(settings.ai)
      const list = ai.models ?? []
      const ids = new Set(list.map((model) => model.id))
      setModels(list)
      setQuestion(ai.taskModels?.question && ids.has(ai.taskModels.question) ? ai.taskModels.question : '')
      setGrading(ai.taskModels?.grading && ids.has(ai.taskModels.grading) ? ai.taskModels.grading : '')
    } catch (error) {
      toast.error('读取出题 / 判题模型设置失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }, [])

  useEffect(() => {
    void load()
    const handler = () => void load()
    window.addEventListener('vdesk:ai-settings-changed', handler)
    return () => window.removeEventListener('vdesk:ai-settings-changed', handler)
  }, [load])

  const save = useCallback(async (nextQuestion: string, nextGrading: string) => {
    setSaving(true)
    try {
      const current = await settingsRepo.get()
      const taskModels = {
        ...(nextQuestion ? { question: nextQuestion } : {}),
        ...(nextGrading ? { grading: nextGrading } : {}),
      }
      await settingsRepo.save({ ai: { ...current.ai, taskModels } })
      setQuestion(nextQuestion)
      setGrading(nextGrading)
      window.dispatchEvent(new CustomEvent('vdesk:ai-settings-changed'))
      onSaved?.()
    } catch (error) {
      toast.error('保存出题 / 判题模型失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setSaving(false)
    }
  }, [onSaved])

  const options = models.map((model) => (
    <option key={model.id} value={model.id}>
      {modelLabel(model)}{model.builtinId ? '（本地）' : ''}
    </option>
  ))

  return (
    <section data-task-models-section className="mb-4 rounded-card border border-line bg-surface p-4 shadow-sm">
      <div className="mb-3">
        <h2 className="text-[15px] font-medium">出题与判题模型</h2>
        <p className="mt-1 text-xs text-muted">出题（AI 命题）和判题（AI 阅卷）可以各自指定使用的模型；选择「跟随当前模型」时与上方当前模型保持一致。</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs text-muted">出题模型</span>
          <select
            data-task-model="question"
            aria-label="出题模型"
            className={SELECT_CLASS}
            value={question}
            disabled={saving}
            onChange={(event) => void save(event.target.value, grading)}
          >
            <option value="">跟随当前模型</option>
            {options}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-muted">判题模型</span>
          <select
            data-task-model="grading"
            aria-label="判题模型"
            className={SELECT_CLASS}
            value={grading}
            disabled={saving}
            onChange={(event) => void save(question, event.target.value)}
          >
            <option value="">跟随当前模型</option>
            {options}
          </select>
        </label>
      </div>
      {question && question === grading ? (
        <p className="mt-2 text-xs text-muted">出题与判题都使用 {modelLabel(models.find((m) => m.id === question) ?? models[0] ?? { name: '模型' } as AiModelConfig)}。</p>
      ) : null}
    </section>
  )
}