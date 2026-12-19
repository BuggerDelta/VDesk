import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { Check, Palette } from 'lucide-react'
import { settingsRepo } from '@/core/db/repos'
import { toast } from '@/core/store/toast'
import { THEME_OPTIONS, changeTheme, type ThemeName } from '@/app/theme'

/** 外观与偏好：主题切换（D11 视觉打磨）。字体大小等偏好后续在此扩展。 */
export function AppearanceSection() {
  const [theme, setTheme] = useState<ThemeName>('paper')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const settings = await settingsRepo.get()
        if (!cancelled && settings?.ui?.theme) setTheme(settings.ui.theme)
      } catch {
        // 读取失败时保留当前主题，不阻塞设置页其它功能
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  async function choose(next: ThemeName) {
    if (next === theme || busy) return
    setBusy(true)
    try {
      await changeTheme(next)
      setTheme(next)
      toast.success('已切换为「' + (THEME_OPTIONS.find((item) => item.value === next)?.label ?? next) + '」')
    } catch (error) {
      toast.error('切换主题失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card-surface px-5 py-4" data-appearance-section>
      <div className="flex items-center gap-2">
        <Palette size={16} className="text-accent" />
        <h2 className="text-sm font-medium">外观与偏好</h2>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        三套主题均完整可用，切换立即生效并保存在本机，随整包备份一起迁移。
      </p>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {THEME_OPTIONS.map((option) => {
          const active = option.value === theme
          return (
            <button
              key={option.value}
              type="button"
              data-theme-option={option.value}
              aria-pressed={active}
              disabled={busy}
              onClick={() => void choose(option.value)}
              className={clsx(
                'rounded-card border p-3 text-left transition focus-ring disabled:opacity-70',
                active ? 'border-accent bg-accentsoft/60' : 'border-line bg-surface hover:border-accent/50',
              )}
            >
              <span className="flex items-center justify-between">
                <span className="text-sm font-medium text-ink">{option.label}</span>
                {active && <Check size={15} className="text-accent" />}
              </span>
              <span className="mt-2 flex gap-1.5">
                {option.swatches.map((color) => (
                  <span
                    key={color}
                    className="h-5 w-5 rounded-md border border-line"
                    style={{ backgroundColor: color }}
                  />
                ))}
              </span>
              <span className="mt-2 block text-[11px] leading-relaxed text-muted">{option.hint}</span>
            </button>
          )
        })}
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-muted">
        当前主题：{THEME_OPTIONS.find((item) => item.value === theme)?.label ?? theme}
      </p>
    </section>
  )
}
