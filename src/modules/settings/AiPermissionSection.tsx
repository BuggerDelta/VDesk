// 设置页「权限与工具包」：四档权限单选（仅读取 / 受限 / 默认 / 完全）+ 7 个工具包开关与工具清单。
import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import clsx from 'clsx'
import { settingsRepo } from '@/core/db/repos'
import {
  PERMISSION_MODES,
  TOOL_PACKS,
  normalizePermissionMode,
  permissionModeMeta,
  type PermissionModeMeta,
} from '@/core/ai/permission'
import { TOOL_PACK_TOOL_NAMES } from '@/core/ai/registry'
import { toast } from '@/core/store/toast'
import type { PermissionMode, ToolPackId } from '@/core/types'

/**
 * 权限与工具包：四档权限决定「能不能写 / 写之前要不要确认」，工具包决定「哪些工具下发给 AI」。
 * 两项都持久化到 settings.ai（permissionMode / disabledPacks），由 settingsRepo 自动维护旧字段镜像。
 */
export function AiPermissionSection() {
  const [mode, setMode] = useState<PermissionMode>('default')
  const [disabledPacks, setDisabledPacks] = useState<ToolPackId[]>([])
  const [loading, setLoading] = useState(true)
  const [savingMode, setSavingMode] = useState<PermissionMode | null>(null)
  const [savingPack, setSavingPack] = useState<ToolPackId | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const settings = await settingsRepo.get()
        if (!alive) return
        const ai = settings.ai
        setMode(normalizePermissionMode(ai.permissionMode, ai.confirmWrites))
        setDisabledPacks(ai.disabledPacks ?? [])
      } catch {
        // 读取失败时保持默认展示
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  const currentMeta: PermissionModeMeta = permissionModeMeta(mode)

  async function saveMode(next: PermissionMode) {
    if (savingMode) return
    const previous = mode
    setMode(next)
    setSavingMode(next)
    try {
      const settings = await settingsRepo.get()
      await settingsRepo.save({ ai: { ...settings.ai, permissionMode: next } })
    } catch {
      setMode(previous)
      toast.error('保存「权限模式」设置失败')
    } finally {
      setSavingMode(null)
    }
  }

  async function togglePack(id: ToolPackId) {
    if (savingPack) return
    const enabled = !disabledPacks.includes(id)
    // enabled = 当前开启：点击后应关闭，即加入 disabledPacks；关闭状态点击则从 disabledPacks 移除
    const nextDisabled = enabled
      ? [...disabledPacks, id]
      : disabledPacks.filter((item) => item !== id)
    const previous = disabledPacks
    setDisabledPacks(nextDisabled)
    setSavingPack(id)
    try {
      const settings = await settingsRepo.get()
      await settingsRepo.save({ ai: { ...settings.ai, disabledPacks: nextDisabled } })
    } catch {
      setDisabledPacks(previous)
      toast.error('保存「工具包」设置失败')
    } finally {
      setSavingPack(null)
    }
  }

  return (
    <section data-ai-permission className="card-surface mb-5 overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5 md:px-5">
        <ShieldCheck size={16} className="text-accent" />
        <h2 className="text-sm font-medium">权限与工具包</h2>
        <span
          data-ai-permission-current={mode}
          className="rounded-full bg-accentsoft px-2 py-0.5 text-[10px] text-accent"
        >
          {loading ? '读取中…' : currentMeta.label}
        </span>
        <span
          data-ai-permission-enabled-count={String(TOOL_PACKS.length - disabledPacks.length)}
          className="text-[11px] text-muted"
        >
          {TOOL_PACKS.length - disabledPacks.length}/{TOOL_PACKS.length} 个工具包可用
        </span>
      </div>

      <div className="space-y-4 px-4 py-4 md:px-5">
        <div>
          <p className="text-xs font-medium text-ink">权限模式</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
            决定 AI 能做什么，以及哪些修改需要你确认。切换后对下一轮对话立即生效。
          </p>
          <div role="radiogroup" aria-label="权限模式" className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {PERMISSION_MODES.map((meta) => {
              const active = meta.value === mode
              return (
                <button
                  key={meta.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={meta.label}
                  data-ai-permission-mode={meta.value}
                  data-ai-permission-active={active ? 'true' : 'false'}
                  disabled={loading || savingMode !== null}
                  onClick={() => void saveMode(meta.value)}
                  className={clsx(
                    'rounded-ctrl border px-2.5 py-2 text-left transition focus-ring disabled:opacity-60',
                    active
                      ? 'border-accent/60 bg-accentsoft'
                      : 'border-line bg-paper hover:border-accent/40 hover:bg-surface',
                  )}
                >
                  <span className={clsx('text-xs font-medium', active ? 'text-accent' : 'text-ink')}>
                    {meta.label}
                    {savingMode === meta.value ? '（保存中…）' : ''}
                  </span>
                  <span className="mt-0.5 block text-[10px] leading-relaxed text-muted">{meta.description}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="border-t border-line/70 pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-xs font-medium text-ink">工具包</p>
            <span className="text-[10px] text-muted">
              关闭后这些工具不再下发给 AI；已关闭的包内工具也不会出现在工具调用里。
            </span>
          </div>
          <ul data-ai-packs className="mt-2 space-y-1.5">
            {TOOL_PACKS.map((pack) => {
              const enabled = !disabledPacks.includes(pack.id)
              const names = TOOL_PACK_TOOL_NAMES[pack.id] ?? []
              return (
                <li
                  key={pack.id}
                  data-ai-pack-item
                  data-ai-pack-id={pack.id}
                  data-ai-pack-enabled={enabled ? 'true' : 'false'}
                  className="rounded-ctrl border border-line bg-paper px-2.5 py-2"
                >
                  <div className="flex items-start gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={'工具包：' + pack.label}
                      data-ai-pack-toggle
                      data-ai-pack-id={pack.id}
                      data-ai-pack-on={enabled ? 'true' : 'false'}
                      disabled={loading || savingPack !== null}
                      onClick={() => void togglePack(pack.id)}
                      title={enabled ? '点击关闭该工具包' : '点击启用该工具包'}
                      className={clsx(
                        'mt-0.5 flex h-4 w-8 shrink-0 items-center rounded-full px-0.5 transition focus-ring disabled:opacity-60',
                        enabled ? 'bg-accent' : 'bg-line',
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={clsx(
                          'inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform',
                          enabled ? 'translate-x-4' : 'translate-x-0',
                        )}
                      />
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span className={clsx('text-xs font-medium', enabled ? 'text-ink' : 'text-muted')}>
                          {pack.label}
                        </span>
                        <span className="text-[10px] text-muted">{names.length} 个工具</span>
                        {!enabled && (
                          <span className="rounded-full bg-paper px-1.5 py-0.5 text-[10px] text-muted">已关闭</span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[10px] leading-relaxed text-muted">{pack.description}</p>
                      <p
                        data-ai-pack-tools
                        className="mt-0.5 break-all font-mono text-[10px] leading-relaxed text-muted/80"
                      >
                        {names.join(' · ')}
                      </p>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </section>
  )
}
