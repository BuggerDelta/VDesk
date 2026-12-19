import { settingsRepo } from '@/core/db/repos'
import type { AppSettings } from '@/core/types'

/** 主题名：与 AppSettings.ui.theme 保持一致（docs/05 §1） */
export type ThemeName = AppSettings['ui']['theme']

export interface ThemeOption {
  value: ThemeName
  label: string
  hint: string
  /** 三枚预览色：桌面 / 纸面 / 主色 */
  swatches: [string, string, string]
}

export const THEME_OPTIONS: ThemeOption[] = [
  { value: 'paper', label: '纸感暖色', hint: '默认 · 米白纸面 + 陶土橙', swatches: ['#E7DED0', '#FAF8F3', '#C2571F'] },
  { value: 'plain', label: '极简白', hint: '纯白 + 蓝，专注阅读', swatches: ['#EEF1F5', '#FFFFFF', '#2563EB'] },
  { value: 'dark', label: '深色', hint: '夜间护眼，低亮度纸面', swatches: ['#121110', '#1B1A18', '#E0793C'] },
]

const STORAGE_KEY = 'vdesk.theme'
const THEME_NAMES: ThemeName[] = ['paper', 'plain', 'dark']

export function isThemeName(value: unknown): value is ThemeName {
  return typeof value === 'string' && (THEME_NAMES as string[]).includes(value)
}

/** 首屏缓存：DB 设置是唯一真源，localStorage 只用于避免刷新时主题闪烁 */
export function readStoredTheme(): ThemeName {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return isThemeName(raw) ? raw : 'paper'
  } catch {
    return 'paper'
  }
}

export function setStoredTheme(theme: ThemeName): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    // 隐私模式 / 存储禁用时忽略，主题本次会话仍然生效
  }
}

export function applyTheme(theme: ThemeName, options: { animate?: boolean } = {}): void {
  const root = document.documentElement
  if (options.animate) {
    root.classList.add('theme-switching')
    window.setTimeout(() => root.classList.remove('theme-switching'), 240)
  }
  root.dataset.theme = theme
  root.style.colorScheme = theme === 'dark' ? 'dark' : 'light'
}

/** 应用启动最先执行：先按缓存上色，避免浅色闪屏 */
export function initTheme(): ThemeName {
  const theme = readStoredTheme()
  applyTheme(theme)
  return theme
}

/** 设置页切换主题：立即生效 + 写缓存 + 写入设置（DB） */
export async function changeTheme(theme: ThemeName): Promise<void> {
  applyTheme(theme, { animate: true })
  setStoredTheme(theme)
  const current = await settingsRepo.get()
  await settingsRepo.save({ ...current, ui: { ...current.ui, theme } })
}

/** 启动时以 DB 设置校正缓存（用户可能在其它标签页改过主题） */
export async function syncThemeFromSettings(): Promise<ThemeName> {
  try {
    const settings = await settingsRepo.get()
    const theme = isThemeName(settings?.ui?.theme) ? settings.ui.theme : readStoredTheme()
    setStoredTheme(theme)
    applyTheme(theme)
    return theme
  } catch {
    return readStoredTheme()
  }
}
