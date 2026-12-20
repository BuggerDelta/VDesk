// AI 模型设置（0.3.3 多模型）：模型列表管理 + 当前模型编辑表单。
// 兼容旧验收脚本选择器：input[aria-label="AI BaseURL"/"AI API Key"/"AI 模型名"/"AI 温度"]、
// input[aria-label="AI 演示模式"]、button[aria-label="保存 AI 设置"/"测试连接"]、
// [data-ai-test-status]、[data-ai-vision-toggle]。新增多模型操作用 data-ai-model-*。
import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle, Check, CheckCircle2, Cpu, Eye, EyeOff, Loader2, Pencil, Plug, Plus, Save, Star, Trash2, XCircle,
} from 'lucide-react'
import clsx from 'clsx'
import { configFromModel, testConnection, type TestConnectionResult } from '@/core/ai/client'
import {
  clampTemperature,
  createModelConfig,
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_TEMPERATURE,
  modelLabel,
  normalizeAiSettings,
} from '@/core/ai/models'
import { settingsRepo } from '@/core/db/repos'
import { getBuiltinModel } from '@/core/local-models/catalog'
import { toast } from '@/core/store/toast'
import type { AiModelConfig } from '@/core/types'

/** 通知同页其它区块（内置小模型列表）在模型配置变化后刷新 */
function notifyAiSettingsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('vdesk:ai-settings-changed'))
}

const INPUT_CLASS =
  'h-10 w-full rounded-ctrl border border-line bg-paper px-3 text-sm text-ink outline-none transition focus:border-accent/60 focus-ring'

/** 编辑表单：字段均为字符串，保存时统一规范化 */
interface ModelFormState {
  name: string
  baseUrl: string
  apiKey: string
  model: string
  temperature: string
  vision: boolean
  builtinId?: string
}

function formFromModel(model: AiModelConfig): ModelFormState {
  return {
    name: model.name,
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    model: model.model,
    temperature: String(model.temperature),
    vision: model.vision === true,
    ...(model.builtinId ? { builtinId: model.builtinId } : {}),
  }
}

/** 表单 -> 模型配置；createModelConfig 负责 trim / 温度钳制 / 默认值 */
function modelFromForm(id: string, form: ModelFormState): AiModelConfig {
  return createModelConfig({
    id,
    name: form.name,
    baseUrl: form.baseUrl,
    apiKey: form.apiKey,
    model: form.model,
    temperature: clampTemperature(form.temperature),
    vision: form.builtinId ? false : form.vision,
    ...(form.builtinId ? { builtinId: form.builtinId } : {}),
  })
}

/** 把正在编辑的表单草稿合并回列表，避免切换模型时丢失未保存的输入 */
function applyForm(models: AiModelConfig[], editingId: string, form: ModelFormState | null): AiModelConfig[] {
  if (!form || !editingId) return models
  return models.map((model) => (model.id === editingId ? modelFromForm(model.id, form) : model))
}

interface ModelTestState {
  pending: boolean
  result: TestConnectionResult | null
}

interface AiModelsSectionProps {
  onSaved?: () => void
}

export function AiModelsSection({ onSaved }: AiModelsSectionProps) {
  const [loading, setLoading] = useState(true)
  const [models, setModels] = useState<AiModelConfig[]>([])
  const [activeModelId, setActiveModelId] = useState('')
  const [editingId, setEditingId] = useState('')
  const [form, setForm] = useState<ModelFormState | null>(null)
  const [demoMode, setDemoMode] = useState(true)
  const [showKey, setShowKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(null)
  const [modelTests, setModelTests] = useState<Record<string, ModelTestState>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const settings = await settingsRepo.get()
        const ai = normalizeAiSettings(settings.ai)
        const list = ai.models ?? []
        if (cancelled || list.length === 0) return
        const activeId = ai.activeModelId ?? list[0]!.id
        const active = list.find((model) => model.id === activeId) ?? list[0]!
        setModels(list)
        setActiveModelId(active.id)
        setEditingId(active.id)
        setForm(formFromModel(active))
        setDemoMode(settings.ai.demoMode !== false)
      } catch (error) {
        toast.error('读取模型设置失败：' + (error instanceof Error ? error.message : String(error)))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const editingLabel = form ? form.name.trim() || form.model.trim() || '未命名模型' : ''

  /** 保存模型列表 / 当前模型并同步 state（settingsRepo 会深合并 ai 并镜像旧字段） */
  const persist = useCallback(async (nextModels: AiModelConfig[], nextActiveId: string) => {
    const current = await settingsRepo.get()
    const saved = await settingsRepo.save({ ai: { ...current.ai, models: nextModels, activeModelId: nextActiveId } })
    const ai = normalizeAiSettings(saved.ai)
    setModels(ai.models ?? [])
    setActiveModelId(ai.activeModelId ?? '')
    notifyAiSettingsChanged()
  }, [])

  // 内置小模型卡片改变当前模型后，刷新这里的列表与当前标记（保留正在编辑的表单草稿）
  useEffect(() => {
    const handler = () => {
      void settingsRepo.get().then((settings) => {
        const ai = normalizeAiSettings(settings.ai)
        const list = ai.models ?? []
        if (list.length === 0) return
        setModels(list)
        setActiveModelId(ai.activeModelId ?? list[0]!.id)
      }).catch(() => {})
    }
    window.addEventListener('vdesk:ai-settings-changed', handler)
    return () => window.removeEventListener('vdesk:ai-settings-changed', handler)
  }, [])

  function update<K extends keyof ModelFormState>(key: K, value: ModelFormState[K]) {
    setForm((current) => (current ? { ...current, [key]: value } : current))
    setTestResult(null)
  }

  async function handleActivate(id: string) {
    if (id === activeModelId || busy || saving) return
    const target = models.find((model) => model.id === id)
    setBusy(true)
    try {
      await persist(applyForm(models, editingId, form), id)
      toast.success('已设为当前模型：' + (target ? modelLabel(target) : id))
    } catch (error) {
      toast.error('切换当前模型失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setBusy(false)
    }
  }

  function handleEdit(id: string) {
    if (id === editingId) return
    const base = applyForm(models, editingId, form)
    const target = base.find((model) => model.id === id)
    if (!target) return
    setModels(base)
    setEditingId(id)
    setForm(formFromModel(target))
    setTestResult(null)
  }

  async function handleAdd() {
    if (busy || saving) return
    setBusy(true)
    try {
      const base = applyForm(models, editingId, form)
      const created = createModelConfig({
        name: '新模型',
        baseUrl: DEFAULT_AI_BASE_URL,
        model: DEFAULT_AI_MODEL,
        temperature: DEFAULT_AI_TEMPERATURE,
      })
      const next = [...base, created]
      await persist(next, activeModelId || created.id)
      setEditingId(created.id)
      setForm(formFromModel(created))
      setTestResult(null)
      toast.success('已添加模型，填写信息后点「保存」')
    } catch (error) {
      toast.error('添加模型失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setBusy(false)
    }
  }

  async function handleRemove(id: string) {
    if (busy || saving) return
    if (models.length <= 1) {
      toast.info('至少需要保留 1 个模型')
      return
    }
    const target = models.find((model) => model.id === id)
    setBusy(true)
    try {
      const base = applyForm(models, editingId, form)
      const next = base.filter((model) => model.id !== id)
      const nextActive = activeModelId === id ? next[0]!.id : activeModelId
      await persist(next, nextActive)
      if (editingId === id) {
        const fallback = next.find((model) => model.id === nextActive) ?? next[0]!
        setEditingId(fallback.id)
        setForm(formFromModel(fallback))
        setTestResult(null)
      }
      setModelTests((current) => {
        const copy = { ...current }
        delete copy[id]
        return copy
      })
      toast.success('已删除模型：' + (target ? modelLabel(target) : id))
    } catch (error) {
      toast.error('删除模型失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setBusy(false)
    }
  }

  /** 卡片上的「测试连接」：直接测试该模型已保存的配置 */
  async function handleModelTest(model: AiModelConfig) {
    if (modelTests[model.id]?.pending) return
    setModelTests((current) => ({ ...current, [model.id]: { pending: true, result: null } }))
    try {
      const result = await testConnection(configFromModel(model))
      setModelTests((current) => ({ ...current, [model.id]: { pending: false, result } }))
      if (result.ok) toast.success(modelLabel(model) + ' 连接成功 · ' + (result.latencyMs ?? 0) + 'ms')
      else toast.error(modelLabel(model) + ' 连接失败：' + (result.message || '未知错误'))
    } catch (error) {
      const result: TestConnectionResult = { ok: false, message: error instanceof Error ? error.message : String(error) }
      setModelTests((current) => ({ ...current, [model.id]: { pending: false, result } }))
      toast.error(modelLabel(model) + ' 连接失败：' + (result.message || '未知错误'))
    }
  }

  /** 顶部「测试连接」：测试当前编辑表单里的配置（旧脚本也走这里） */
  async function handleTestForm() {
    if (!form || editingId === '') return
    setTesting(true)
    setTestResult(null)
    try {
      const result = await testConnection(configFromModel(modelFromForm(editingId, form)))
      setTestResult(result)
      if (result.ok) toast.success('连接成功，用时 ' + (result.latencyMs ?? 0) + 'ms')
      else toast.error('连接失败：' + (result.message || '未知错误'))
    } finally {
      setTesting(false)
    }
  }

  async function handleSave() {
    if (!form || editingId === '' || saving) return
    setSaving(true)
    try {
      const updated = modelFromForm(editingId, form)
      const nextModels = models.map((model) => (model.id === editingId ? updated : model))
      const current = await settingsRepo.get()
      const saved = await settingsRepo.save({
        ai: { ...current.ai, models: nextModels, activeModelId, demoMode },
      })
      const ai = normalizeAiSettings(saved.ai)
      const list = ai.models ?? []
      const savedActiveId = ai.activeModelId ?? updated.id
      const savedEditing = list.find((model) => model.id === editingId) ?? updated
      setModels(list)
      setActiveModelId(savedActiveId)
      setDemoMode(saved.ai.demoMode !== false)
      setForm(formFromModel(savedEditing))
      notifyAiSettingsChanged()
      toast.success('设置已保存')
      onSaved?.()
    } catch (error) {
      toast.error('保存失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setSaving(false)
    }
  }

  const statusText = testing
    ? '正在连接…'
    : testResult === null
      ? '尚未测试'
      : testResult.ok
        ? '连接成功 · ' + (testResult.latencyMs ?? 0) + 'ms · ' + (testResult.model || form?.model || '')
        : '连接失败 · ' + (testResult.message || '未知错误')
  const statusKind = testing ? 'testing' : testResult === null ? 'idle' : testResult.ok ? 'ok' : 'error'

  return (
    <section className="card-surface mb-5 overflow-hidden" data-ai-models>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3.5 md:px-5">
        <Cpu size={16} className="text-accent" />
        <h2 className="text-sm font-medium">AI 模型</h2>
        <span className="text-[11px] text-muted" data-ai-model-count={String(models.length)}>
          {models.length} 个模型
        </span>
        <button
          type="button"
          onClick={() => void handleAdd()}
          disabled={loading || busy || saving}
          aria-label="添加模型"
          data-ai-model-add
          className="ml-auto flex items-center gap-1 rounded-ctrl border border-accent/40 bg-accentsoft px-2.5 py-1.5 text-xs text-accent transition hover:brightness-105 disabled:opacity-50 focus-ring"
        >
          <Plus size={13} />
          添加模型
        </button>
      </div>

      <div className="space-y-4 px-4 py-4 md:px-5">
        {loading ? (
          <p className="text-xs text-muted">正在读取模型配置…</p>
        ) : (
          <>
            <ul className="grid grid-cols-1 gap-3" data-ai-model-list>
              {models.map((model) => {
                const active = model.id === activeModelId
                const editing = model.id === editingId
                const label = modelLabel(model)
                const test = modelTests[model.id]
                const builtinDef = model.builtinId ? getBuiltinModel(model.builtinId) : undefined
                return (
                  <li
                    key={model.id}
                    data-ai-model-item
                    data-ai-model-id={model.id}
                    data-ai-model-active={active ? 'true' : 'false'}
                    data-ai-model-editing={editing ? 'true' : 'false'}
                    className={clsx(
                      'rounded-card border p-3 transition',
                      active ? 'border-accent bg-accentsoft/50' : 'border-line bg-paper',
                    )}
                  >
                    <div className="flex flex-wrap items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink">
                          <span className="truncate" data-ai-model-name={label}>{label}</span>
                          {active && (
                            <span
                              data-ai-model-current="true"
                              className="flex shrink-0 items-center gap-0.5 rounded bg-accent px-1.5 py-0.5 text-[10px] text-white"
                            >
                              <Check size={10} />
                              当前
                            </span>
                          )}
                          {builtinDef && (
                            <span
                              data-ai-model-local="true"
                              className="shrink-0 rounded bg-paper px-1.5 py-0.5 text-[10px] text-muted"
                            >
                              本地推理
                            </span>
                          )}
                          {editing && (
                            <span className="shrink-0 rounded bg-paper px-1.5 py-0.5 text-[10px] text-muted">编辑中</span>
                          )}
                        </p>
                        <p className="mt-0.5 break-all text-[11px] leading-relaxed text-muted">
                          {builtinDef
                            ? builtinDef.name + ' · ' + builtinDef.params + ' · 本地推理 · 无需 API Key'
                            : model.model + ' · ' + model.baseUrl}
                          {model.vision ? ' · 图片输入' : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!active && (
                          <button
                            type="button"
                            onClick={() => void handleActivate(model.id)}
                            disabled={busy || saving}
                            aria-label={'设为当前模型：' + label}
                            data-ai-model-activate
                            className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent disabled:opacity-40 focus-ring"
                          >
                            <Star size={11} />
                            设为当前
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleEdit(model.id)}
                          disabled={busy || saving}
                          aria-label={'编辑模型：' + label}
                          data-ai-model-edit
                          className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent disabled:opacity-40 focus-ring"
                        >
                          <Pencil size={11} />
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleModelTest(model)}
                          disabled={test?.pending}
                          aria-label={'测试连接：' + label}
                          data-ai-model-test
                          className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-ink transition hover:border-accent hover:text-accent disabled:opacity-40 focus-ring"
                        >
                          {test?.pending ? <Loader2 size={11} className="animate-spin" /> : <Plug size={11} />}
                          {test?.pending ? '测试中…' : '测试连接'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemove(model.id)}
                          disabled={busy || saving || models.length <= 1}
                          aria-label={'删除模型：' + label}
                          data-ai-model-remove
                          title={models.length <= 1 ? '至少保留 1 个模型' : '删除该模型'}
                          className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2 py-1 text-[11px] text-muted transition hover:border-[color:var(--danger)] hover:text-[color:var(--danger)] disabled:opacity-40 focus-ring"
                        >
                          <Trash2 size={11} />
                          删除
                        </button>
                      </div>
                    </div>
                    {test?.result && (
                      <p
                        data-ai-model-test-status={test.result.ok ? 'ok' : 'error'}
                        className={clsx(
                          'mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed',
                          test.result.ok ? 'text-[color:var(--success)]' : 'text-[color:var(--danger)]',
                        )}
                      >
                        {test.result.ok ? <CheckCircle2 size={12} className="mt-0.5 shrink-0" /> : <XCircle size={12} className="mt-0.5 shrink-0" />}
                        {test.result.ok
                          ? '连接成功 · ' + (test.result.latencyMs ?? 0) + 'ms' + (test.result.model ? ' · ' + test.result.model : '')
                          : '连接失败 · ' + (test.result.message || '未知错误')}
                      </p>
                    )}
                  </li>
                )
              })}
            </ul>

            {form && (
              <div
                className="rounded-card border border-line bg-surface p-3 md:p-4"
                data-ai-model-form={editingId}
              >
                <p className="mb-3 text-xs text-muted">
                  正在编辑：
                  <span className="font-medium text-ink">{editingLabel}</span>
                  {editingId === activeModelId ? '（当前模型，保存后立即生效）' : '（非当前模型，可先「设为当前」）'}
                </p>

                {form.builtinId && getBuiltinModel(form.builtinId) ? (
                  <div
                    data-ai-model-local-note
                    className="mb-3 rounded-ctrl border border-line bg-paper px-3 py-2 text-xs leading-relaxed text-muted"
                  >
                    内置本地小模型：由本机推理运行，无需 API Key，也不支持图片输入与工具调用。
                    模型文件、运行设备（WebGPU / WASM 兼容）与下载进度请在下方「内置小模型」区管理。
                  </div>
                ) : null}

                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <label className="block">
                      <span className="mb-1.5 block text-xs text-muted">名称</span>
                      <input
                        aria-label="AI 模型名称"
                        data-ai-model-field="name"
                        value={form.name}
                        onChange={(event) => update('name', event.target.value)}
                        placeholder="例如：DeepSeek Chat"
                        spellCheck={false}
                        className={INPUT_CLASS}
                      />
                    </label>
                    {!form.builtinId && (
                    <label className="block">
                      <span className="mb-1.5 block text-xs text-muted">模型名</span>
                      <input
                        aria-label="AI 模型名"
                        data-ai-model-field="model"
                        value={form.model}
                        onChange={(event) => update('model', event.target.value)}
                        placeholder="deepseek-chat"
                        spellCheck={false}
                        className={INPUT_CLASS}
                      />
                    </label>
                    )}
                  </div>

                  {!form.builtinId && (
                  <> 
                  <label className="block">
                    <span className="mb-1.5 block text-xs text-muted">BaseURL</span>
                    <input
                      aria-label="AI BaseURL"
                      data-ai-model-field="baseUrl"
                      value={form.baseUrl}
                      onChange={(event) => update('baseUrl', event.target.value)}
                      placeholder="https://api.deepseek.com/v1"
                      spellCheck={false}
                      className={INPUT_CLASS}
                    />
                  </label>

                  <label className="block">
                    <span className="mb-1.5 block text-xs text-muted">API Key</span>
                    <div className="relative">
                      <input
                        aria-label="AI API Key"
                        data-ai-model-field="apiKey"
                        type={showKey ? 'text' : 'password'}
                        value={form.apiKey}
                        onChange={(event) => update('apiKey', event.target.value)}
                        placeholder="sk-..."
                        spellCheck={false}
                        autoComplete="off"
                        className={INPUT_CLASS + ' pr-10'}
                      />
                      <button
                        type="button"
                        onClick={() => setShowKey((value) => !value)}
                        aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                        className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-lg text-muted transition hover:bg-surface hover:text-ink focus-ring"
                      >
                        {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>
                  </>
                  )}

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div>
                      <label className="block">
                        <span className="mb-1.5 block text-xs text-muted">温度（0-2）</span>
                        <input
                          aria-label="AI 温度"
                          data-ai-model-field="temperature"
                          type="number"
                          min={0}
                          max={2}
                          step={0.1}
                          value={form.temperature}
                          onChange={(event) => update('temperature', event.target.value)}
                          className={INPUT_CLASS}
                        />
                      </label>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-muted" data-ai-model-temperature-hint>
                        温度：控制回答的随机性，0 更稳定严谨，1 更发散有创意；学习场景建议 0.2–0.5。
                      </p>
                    </div>
                    {!form.builtinId && (
                    <div className="flex items-start justify-between gap-3 rounded-ctrl border border-line bg-paper px-3 py-2">
                      <span className="text-xs leading-relaxed text-muted">
                        <span className="font-medium text-ink">图片输入（视觉模型）</span>
                        ：标记该模型支持图片输入（如 gpt-4o / qwen-vl / glm-4v）。AI 读取图片时所有模型都会先尝试附带图片内容；若接口不支持图片或内容超限，会自动降级为只返回文件信息并提示用户，无需在这里预先关闭。
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={form.vision}
                        aria-label="图片输入（视觉模型）"
                        data-ai-model-vision={form.vision ? 'true' : 'false'}
                        data-ai-vision-toggle={form.vision ? 'true' : 'false'}
                        data-ai-vision-on={form.vision ? 'true' : 'false'}
                        title={form.vision ? '已标记为支持图片输入，点此取消' : '标记该模型支持图片输入（不标记也会尝试，接口报错时自动降级）'}
                        onClick={() => update('vision', !form.vision)}
                        className="mt-0.5 flex h-6 shrink-0 items-center rounded-full px-0.5 transition focus-ring"
                      >
                        <span
                          aria-hidden="true"
                          className={clsx(
                            'relative inline-flex h-5 w-9 items-center rounded-full transition',
                            form.vision ? 'bg-accent' : 'bg-line',
                          )}
                        >
                          <span
                            className={clsx(
                              'inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform',
                              form.vision ? 'translate-x-4' : 'translate-x-0.5',
                            )}
                          />
                        </span>
                      </button>
                    </div>
                    )}
                  </div>
                </div>

                {!form.builtinId && (
                <label className="mt-3 flex items-start gap-2 rounded-ctrl border border-line bg-paper px-3 py-2">
                  <input
                    type="checkbox"
                    checked={demoMode}
                    onChange={(event) => setDemoMode(event.target.checked)}
                    aria-label="AI 演示模式"
                    data-ai-demo-mode={demoMode ? 'on' : 'off'}
                    className="mt-0.5 h-4 w-4 accent-[color:var(--accent)]"
                  />
                  <span className="text-xs leading-relaxed text-muted">
                    <span className="font-medium text-ink">演示模式</span>
                    ：用本地规则引擎模拟模型回复（无需 API Key），工具调用会真实执行；填入 Key 并关闭后使用真实模型。
                  </span>
                </label>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleTestForm()}
                    disabled={testing || loading || saving}
                    aria-label="测试连接"
                    className="flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3.5 py-2 text-sm text-ink transition hover:border-accent hover:text-accent disabled:opacity-50 focus-ring"
                  >
                    {testing ? <Loader2 size={15} className="animate-spin" /> : <Plug size={15} />}
                    测试连接
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={saving || loading}
                    aria-label="保存 AI 设置"
                    className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-2 text-sm text-white transition hover:brightness-105 disabled:opacity-50 focus-ring"
                  >
                    {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                    保存
                  </button>
                  <span
                    data-ai-test-status={statusKind}
                    className={clsx(
                      'ml-1 flex items-center gap-1.5 text-xs',
                      statusKind === 'ok' && 'text-[color:var(--success)]',
                      statusKind === 'error' && 'text-[color:var(--danger)]',
                      (statusKind === 'idle' || statusKind === 'testing') && 'text-muted',
                    )}
                  >
                    {statusKind === 'ok' && <CheckCircle2 size={14} />}
                    {statusKind === 'error' && <XCircle size={14} />}
                    {statusKind === 'testing' && <Loader2 size={14} className="animate-spin" />}
                    {statusKind === 'idle' && <AlertCircle size={14} />}
                    {statusText}
                  </span>
                </div>
              </div>
            )}

            <p className="rounded-ctrl border border-line bg-paper px-3 py-2 text-[11px] leading-relaxed text-muted">
              支持任意 OpenAI 兼容网关（DeepSeek / OpenAI / 通义兼容模式等）。每个模型可单独配置并在对话页切换；
              API Key 只保存在本机浏览器，请求由浏览器直连模型服务，不会上传到其它服务器。
            </p>
          </>
        )}
      </div>
    </section>
  )
}
