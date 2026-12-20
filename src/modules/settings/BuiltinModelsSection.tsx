// 内置本地小模型设置：模型卡片、按设备下载/缓存管理、设备与下载源偏好、硬件探测（0.3.9 内置小模型）。
// 权重不随应用打包：首次使用按需从 HF 镜像/官方下载到 IndexedDB；运行时见 core/local-models/runtime.ts。
import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle, CheckCircle2, Cpu, Download, HardDrive, Info, Loader2, Play, RefreshCw, Star, Trash2, X, XCircle,
} from 'lucide-react'
import clsx from 'clsx'
import {
  BUILTIN_MODELS,
  deviceLabel,
  formatBytes,
  loadLocalModelPrefs,
  quantForDevice,
  saveLocalModelPrefs,
  totalBytesForDevice,
  type BuiltinModelDef,
  type LocalDevice,
  type LocalDevicePref,
  type LocalModelPrefs,
  type LocalSourcePref,
} from '@/core/local-models/catalog'
import {
  cancelLocalModelDownload,
  deleteLocalModel,
  detectLocalHardware,
  downloadLocalModel,
  getLocalModelState,
  getLocalModelStorage,
  getModelCacheStatus,
  LocalModelError,
  pingLocalModel,
  resolveEffectiveDevice,
  subscribeLocalModelState,
  unloadLocalModel,
  type LocalHardwareInfo,
  type LocalModelStateSnapshot,
  type ModelCacheStatus,
} from '@/core/local-models/runtime'
import { createModelConfig, normalizeAiSettings } from '@/core/ai/models'
import { settingsRepo } from '@/core/db/repos'
import { toast } from '@/core/store/toast'

interface BuiltinActiveInfo {
  activeModelId: string
  activeBuiltinId?: string
  configByBuiltin: Record<string, string>
}

interface CardTestState {
  pending: boolean
  ok?: boolean
  message?: string
}

const SELECT_CLASS =
  'h-9 rounded-ctrl border border-line bg-paper px-2.5 text-xs text-ink outline-none transition focus:border-accent/60 focus-ring'

const FIT_LABEL: Record<BuiltinModelDef['fit'], string> = {
  recommended: '推荐',
  ok: '可用',
  advanced: '进阶',
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function baseName(path: string): string {
  const index = path.lastIndexOf('/')
  return index >= 0 ? path.slice(index + 1) : path
}

export function BuiltinModelsSection() {
  const [prefs, setPrefs] = useState<LocalModelPrefs>(() => loadLocalModelPrefs())
  const [effective, setEffective] = useState<LocalDevice>('wasm')
  const [hardware, setHardware] = useState<LocalHardwareInfo | null>(null)
  const [statuses, setStatuses] = useState<Record<string, ModelCacheStatus>>({})
  const [storage, setStorage] = useState<{ repoBytes: Record<string, number>; usage?: number; quota?: number }>({ repoBytes: {} })
  const [snap, setSnap] = useState<LocalModelStateSnapshot>(() => getLocalModelState())
  const [activeInfo, setActiveInfo] = useState<BuiltinActiveInfo>({ activeModelId: '', configByBuiltin: {} })
  const [busyId, setBusyId] = useState('')
  const [tests, setTests] = useState<Record<string, CardTestState>>({})
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const next: Record<string, ModelCacheStatus> = {}
      await Promise.all(
        BUILTIN_MODELS.map(async (def) => {
          try {
            next[def.id] = await getModelCacheStatus(def.id)
          } catch {
            next[def.id] = { modelId: def.id, installed: { webgpu: false, wasm: false }, bytes: 0 }
          }
        }),
      )
      setStatuses(next)
      try {
        setStorage(await getLocalModelStorage())
      } catch {
        // 存储估算不可用时只展示卡片状态
      }
      try {
        const settings = await settingsRepo.get()
        const ai = normalizeAiSettings(settings.ai)
        const list = ai.models ?? []
        const active = list.find((model) => model.id === ai.activeModelId) ?? list[0]
        const configByBuiltin: Record<string, string> = {}
        for (const model of list) {
          if (model.builtinId && !configByBuiltin[model.builtinId]) configByBuiltin[model.builtinId] = model.id
        }
        setActiveInfo({ activeModelId: ai.activeModelId ?? '', activeBuiltinId: active?.builtinId, configByBuiltin })
      } catch {
        // 设置读取失败不影响缓存管理
      }
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    const unsubscribe = subscribeLocalModelState((next) => setSnap(next))
    return unsubscribe
  }, [])

  useEffect(() => {
    const initial = loadLocalModelPrefs()
    setPrefs(initial)
    void resolveEffectiveDevice(initial.device).then(setEffective)
    void detectLocalHardware().then(setHardware).catch(() => {})
    void refresh()
    const onChanged = () => void refresh()
    window.addEventListener('vdesk:ai-settings-changed', onChanged)
    return () => window.removeEventListener('vdesk:ai-settings-changed', onChanged)
  }, [refresh])

  function updatePrefs(patch: Partial<LocalModelPrefs>) {
    const next: LocalModelPrefs = { ...prefs, ...patch }
    setPrefs(next)
    saveLocalModelPrefs(next)
    if (patch.device !== undefined) void resolveEffectiveDevice(next.device).then(setEffective)
  }

  async function handleDownload(def: BuiltinModelDef) {
    const device = effective
    try {
      await downloadLocalModel(def.id, device, { source: prefs.source })
      toast.success('已下载「' + def.name + '」（' + deviceLabel(device) + '），可在上方 AI 模型卡片中设为当前模型')
    } catch (error) {
      if (error instanceof LocalModelError && error.code === 'ABORTED') {
        toast.info('已取消下载：' + def.name)
      } else {
        toast.error(errorMessage(error))
      }
    } finally {
      await refresh()
    }
  }

  function handleCancel(def: BuiltinModelDef) {
    const cancelled = cancelLocalModelDownload(def.id)
    if (cancelled) toast.info('正在取消下载：' + def.name)
  }

  async function handleActivate(def: BuiltinModelDef) {
    if (busyId) return
    setBusyId(def.id)
    try {
      const current = await settingsRepo.get()
      const ai = normalizeAiSettings(current.ai)
      const list = [...(ai.models ?? [])]
      let target = list.find((model) => model.builtinId === def.id)
      if (!target) {
        target = createModelConfig({
          name: def.name,
          baseUrl: 'local://' + def.id,
          apiKey: 'local',
          model: def.name,
          temperature: 0.6,
          builtinId: def.id,
        })
        list.push(target)
      }
      await settingsRepo.save({ ai: { ...current.ai, models: list, activeModelId: target.id } })
      window.dispatchEvent(new CustomEvent('vdesk:ai-settings-changed'))
      await refresh()
      toast.success('已切换到本地模型：' + def.name)
    } catch (error) {
      toast.error('切换本地模型失败：' + errorMessage(error))
    } finally {
      setBusyId('')
    }
  }

  async function handleTest(def: BuiltinModelDef) {
    if (tests[def.id]?.pending) return
    setTests((current) => ({ ...current, [def.id]: { pending: true } }))
    try {
      const result = await pingLocalModel(def.id)
      setTests((current) => ({
        ...current,
        [def.id]: {
          pending: false,
          ok: result.ok,
          message: result.ok
            ? '运行正常 · ' + (result.latencyMs ?? 0) + 'ms · 回复：' + (result.message || '')
            : result.message || '运行失败',
        },
      }))
      if (result.ok) toast.success(def.name + ' 运行正常 · ' + (result.latencyMs ?? 0) + 'ms')
      else toast.error(def.name + ' 测试失败：' + (result.message || '未知错误'))
    } catch (error) {
      const message = errorMessage(error)
      setTests((current) => ({ ...current, [def.id]: { pending: false, ok: false, message } }))
      toast.error(def.name + ' 测试失败：' + message)
    } finally {
      await refresh()
    }
  }

  async function handleUnload(def: BuiltinModelDef) {
    if (busyId) return
    setBusyId(def.id)
    try {
      await unloadLocalModel()
      await refresh()
      toast.success('已卸载「' + def.name + '」，回答时按需重新加载')
    } catch (error) {
      toast.error('卸载失败：' + errorMessage(error))
    } finally {
      setBusyId('')
    }
  }

  async function handleDelete(def: BuiltinModelDef) {
    if (busyId) return
    const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm('删除「' + def.name + '」的全部本机缓存文件？删除后需要重新下载才能使用。')
      : true
    if (!ok) return
    setBusyId(def.id)
    try {
      const deleted = await deleteLocalModel(def.id)
      await refresh()
      toast.success('已删除「' + def.name + '」的 ' + deleted + ' 个缓存文件')
    } catch (error) {
      toast.error('删除失败：' + errorMessage(error))
    } finally {
      setBusyId('')
    }
  }

  const builtinStorageBytes = BUILTIN_MODELS.reduce((sum, def) => sum + (storage.repoBytes[def.repo] ?? 0), 0)
  const webgpuFallback = prefs.device === 'webgpu' && hardware !== null && !hardware.webgpu

  return (
    <section className="card-surface mb-5 overflow-hidden" data-builtin-models>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3.5 md:px-5">
        <HardDrive size={16} className="text-accent" />
        <h2 className="text-sm font-medium">内置小模型</h2>
        <span className="text-[11px] text-muted">本地推理 · 无需 API Key · 权重按需下载</span>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          aria-label="刷新内置模型状态"
          data-builtin-refresh
          className="ml-auto flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1.5 text-xs text-ink transition hover:border-accent hover:text-accent disabled:opacity-50 focus-ring"
        >
          <RefreshCw size={12} className={refreshing ? 'animate-spin' : undefined} />
          刷新
        </button>
      </div>

      <div className="space-y-4 px-4 py-4 md:px-5">
        <p className="rounded-ctrl border border-line bg-paper px-3 py-2 text-[11px] leading-relaxed text-muted">
          面向 8GB 内存 / 1GB 显存级别的设备：小模型回答更轻量，适合短问答与文本润色；它们不能调用 AI 助手工具（读写资料夹、生成试卷等）。
          模型文件不随安装包分发，首次使用时从 Hugging Face 镜像或官方站点下载并保存在本机浏览器中，可随时删除。
        </p>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-builtin-prefs>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted">运行设备</span>
            <select
              aria-label="内置模型运行设备"
              data-builtin-device-select
              value={prefs.device}
              onChange={(event) => updatePrefs({ device: event.target.value as LocalDevicePref })}
              className={SELECT_CLASS}
            >
              <option value="auto">自动（有 WebGPU 用 WebGPU，否则 WASM）</option>
              <option value="webgpu">WebGPU（q4f16，更省显存；不可用时回退 WASM）</option>
              <option value="wasm">WASM 兼容模式（q4，纯 CPU，不占显存）</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted">下载源</span>
            <select
              aria-label="内置模型下载源"
              data-builtin-source-select
              value={prefs.source}
              onChange={(event) => updatePrefs({ source: event.target.value as LocalSourcePref })}
              className={SELECT_CLASS}
            >
              <option value="mirror">HF 镜像（hf-mirror.com，国内访问更稳）</option>
              <option value="hf">Hugging Face 官方（huggingface.co）</option>
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted md:col-span-2">
            <span data-builtin-effective-device={effective}>
              当前设备：<span className="font-medium text-ink">{deviceLabel(effective)}</span>（{quantForDevice(effective)}）
            </span>
            {hardware && (
              <span data-builtin-hardware>
                内存约 {hardware.memoryGb !== undefined ? hardware.memoryGb + ' GB' : '未知'} · 逻辑核心 {hardware.cores ?? '未知'} · WebGPU {hardware.webgpu ? '可用' : '不可用'}
              </span>
            )}
            <span data-builtin-storage>
              模型缓存 {formatBytes(builtinStorageBytes)}
              {storage.usage !== undefined && storage.quota !== undefined
                ? ' · 浏览器已用 ' + formatBytes(storage.usage) + ' / 配额 ' + formatBytes(storage.quota, 2)
                : ''}
            </span>
          </div>
          {webgpuFallback && (
            <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[color:var(--danger)] md:col-span-2" data-builtin-webgpu-fallback>
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              未检测到可用的 WebGPU 适配器，已自动回退到 WASM 兼容模式（将下载 q4 版本）。
            </p>
          )}
        </div>

        <ul className="grid grid-cols-1 gap-3" data-builtin-model-list>
          {BUILTIN_MODELS.map((def) => {
            const status = statuses[def.id]
            const installed = status?.installed[effective] === true
            const bytes = status?.bytes ?? 0
            const active = activeInfo.activeBuiltinId === def.id
            const hasConfig = !!activeInfo.configByBuiltin[def.id]
            const progress = snap.downloads[def.id]
            const downloading = !!progress
            const loaded = snap.loadedModelId === def.id
            const loading = snap.loadingModelId === def.id
            const test = tests[def.id]
            const sizeFor = (device: LocalDevice) => totalBytesForDevice(def, device)
            const busy = busyId === def.id
            return (
              <li
                key={def.id}
                data-builtin-model={def.id}
                data-builtin-active={active ? 'true' : 'false'}
                data-builtin-installed={installed ? 'true' : 'false'}
                className={clsx(
                  'rounded-card border p-3 transition md:p-4',
                  active ? 'border-accent bg-accentsoft/50' : 'border-line bg-paper',
                )}
              >
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink">
                      <span className="truncate" data-builtin-model-name>{def.name}</span>
                      <span className="shrink-0 rounded bg-paper px-1.5 py-0.5 text-[10px] text-muted">{def.params}</span>
                      <span
                        data-builtin-fit={def.fit}
                        className={clsx(
                          'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                          def.fit === 'recommended' && 'bg-accentsoft text-accent',
                          def.fit === 'ok' && 'bg-paper text-ink',
                          def.fit === 'advanced' && 'bg-paper text-muted',
                        )}
                      >
                        {FIT_LABEL[def.fit]}
                      </span>
                      {active && (
                        <span
                          data-builtin-current="true"
                          className="flex shrink-0 items-center gap-0.5 rounded bg-accent px-1.5 py-0.5 text-[10px] text-white"
                        >
                          <CheckCircle2 size={10} />
                          当前使用中
                        </span>
                      )}
                    </p>
                    <p className="mt-1 text-xs text-ink">{def.tagline}</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted">{def.description}</p>
                    <p className="mt-1 flex items-start gap-1 text-[11px] leading-relaxed text-muted">
                      <Info size={11} className="mt-0.5 shrink-0" />
                      <span>{def.fitNote}</span>
                    </p>
                  </div>
                </div>

                <p className="mt-2 text-[11px] leading-relaxed text-muted" data-builtin-sizes>
                  体积：WebGPU 约 {formatBytes(sizeFor('webgpu'))} · WASM 约 {formatBytes(sizeFor('wasm'))} · 上下文 {def.contextTokens} tokens
                  {bytes > 0 ? ' · 已缓存 ' + formatBytes(bytes) : ''}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]" data-builtin-model-status={installed ? 'installed' : 'missing'}>
                  <span className={clsx('rounded px-1.5 py-0.5', status?.installed.webgpu ? 'bg-accentsoft text-accent' : 'bg-paper text-muted')}>
                    WebGPU {status?.installed.webgpu ? '已下载' : '未下载'}
                  </span>
                  <span className={clsx('rounded px-1.5 py-0.5', status?.installed.wasm ? 'bg-accentsoft text-accent' : 'bg-paper text-muted')}>
                    WASM {status?.installed.wasm ? '已下载' : '未下载'}
                  </span>
                  {loaded && (
                    <span className="rounded bg-paper px-1.5 py-0.5 text-muted" data-builtin-loaded>
                      已加载到{snap.loadedDevice ? deviceLabel(snap.loadedDevice) : '内存'}
                    </span>
                  )}
                  {loading && (
                    <span className="flex items-center gap-1 text-muted">
                      <Loader2 size={11} className="animate-spin" />
                      正在加载…
                    </span>
                  )}
                </p>

                {progress && (
                  <div className="mt-2" data-builtin-progress data-percent={String(progress.percent)}>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                      <span className="truncate">
                        正在下载 {baseName(progress.file)}（{progress.fileIndex + 1}/{progress.fileCount}）· {deviceLabel(progress.device)}
                      </span>
                      <span className="shrink-0 tabular-nums text-ink">{progress.percent.toFixed(1)}%</span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-line">
                      <div className="h-full rounded-full bg-accent transition-all" style={{ width: Math.max(1, Math.min(100, progress.percent)) + '%' }} />
                    </div>
                    <p className="mt-1 text-[11px] text-muted">
                      {formatBytes(progress.loadedBytes)} / {formatBytes(progress.totalBytes)}
                    </p>
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {downloading ? (
                    <button
                      type="button"
                      onClick={() => handleCancel(def)}
                      data-builtin-cancel
                      className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1.5 text-xs text-muted transition hover:border-[color:var(--danger)] hover:text-[color:var(--danger)] focus-ring"
                    >
                      <X size={12} />
                      取消下载
                    </button>
                  ) : installed ? (
                    <span className="flex items-center gap-1 rounded-ctrl bg-accentsoft px-2.5 py-1.5 text-xs text-accent" data-builtin-installed-label>
                      <CheckCircle2 size={12} />
                      {deviceLabel(effective)} 版本已就绪
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleDownload(def)}
                      data-builtin-download
                      className="flex items-center gap-1 rounded-ctrl bg-accent px-2.5 py-1.5 text-xs text-white transition hover:brightness-105 focus-ring"
                    >
                      <Download size={12} />
                      下载 {deviceLabel(effective)} 版（约 {formatBytes(sizeFor(effective))}）
                    </button>
                  )}
                  {!active && (
                    <button
                      type="button"
                      onClick={() => void handleActivate(def)}
                      disabled={busy || downloading}
                      aria-label={'设为当前模型：' + def.name}
                      data-builtin-activate
                      className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1.5 text-xs text-ink transition hover:border-accent hover:text-accent disabled:opacity-40 focus-ring"
                    >
                      {busy ? <Loader2 size={12} className="animate-spin" /> : <Star size={12} />}
                      {hasConfig ? '设为当前模型' : '创建配置并设为当前'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleTest(def)}
                    disabled={!installed || test?.pending || downloading || loading}
                    aria-label={'测试运行：' + def.name}
                    data-builtin-test
                    title={!installed ? '请先下载当前设备版本' : '加载并生成一条短回复'}
                    className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1.5 text-xs text-ink transition hover:border-accent hover:text-accent disabled:opacity-40 focus-ring"
                  >
                    {test?.pending ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                    {test?.pending ? '测试中…' : '测试运行'}
                  </button>
                  {loaded && (
                    <button
                      type="button"
                      onClick={() => void handleUnload(def)}
                      disabled={busy || test?.pending}
                      data-builtin-unload
                      className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1.5 text-xs text-muted transition hover:border-accent hover:text-accent disabled:opacity-40 focus-ring"
                    >
                      卸载
                    </button>
                  )}
                  {bytes > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(def)}
                      disabled={busy || downloading || loading || test?.pending}
                      aria-label={'删除缓存：' + def.name}
                      data-builtin-delete
                      className="flex items-center gap-1 rounded-ctrl border border-line bg-surface px-2.5 py-1.5 text-xs text-muted transition hover:border-[color:var(--danger)] hover:text-[color:var(--danger)] disabled:opacity-40 focus-ring"
                    >
                      <Trash2 size={12} />
                      删除缓存
                    </button>
                  )}
                </div>

                {active && !installed && !downloading && (
                  <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-[color:var(--danger)]" data-builtin-active-missing>
                    <AlertCircle size={12} className="mt-0.5 shrink-0" />
                    当前设备（{deviceLabel(effective)}）尚未下载该模型：请点击上方下载按钮，或在「AI 模型」卡片中切换到其它模型。
                  </p>
                )}
                {active && snap.loadedModelId && !loaded && (
                  <p className="mt-2 text-[11px] leading-relaxed text-muted">
                    已加载的模型：{snap.loadedModelId === def.id ? def.name : '其它内置模型'}；对话时会自动切换并按需加载。
                  </p>
                )}

                {test && !test.pending && test.message && (
                  <p
                    data-builtin-test-status={test.ok ? 'ok' : 'error'}
                    className={clsx(
                      'mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed',
                      test.ok ? 'text-[color:var(--success)]' : 'text-[color:var(--danger)]',
                    )}
                  >
                    {test.ok ? <CheckCircle2 size={12} className="mt-0.5 shrink-0" /> : <XCircle size={12} className="mt-0.5 shrink-0" />}
                    <span>{test.message}</span>
                  </p>
                )}
              </li>
            )
          })}
        </ul>

        <p className="text-[11px] leading-relaxed text-muted">
          <Cpu size={11} className="mr-1 inline-block align-[-1px]" />
          同一时间只会加载一个内置模型；切换模型时会释放上一个模型的内存/显存。生成期间请勿卸载或删除正在使用的模型。
        </p>
      </div>
    </section>
  )
}
