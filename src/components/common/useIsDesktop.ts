import { useEffect, useState } from 'react'

const DESKTOP_QUERY = '(min-width: 768px)'

/**
 * 是否为桌面布局（>=768px，与 tailwind 的 md 断点一致）。
 * 用于「桌面固定侧栏 / 手机抽屉」二选一渲染：同一时刻 DOM 中只有一份侧栏内容，
 * 避免 d22 / d22b 等验收脚本按选择器命中隐藏实例。
 */
export function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window === 'undefined' ? true : window.matchMedia(DESKTOP_QUERY).matches,
  )

  useEffect(() => {
    const mql = window.matchMedia(DESKTOP_QUERY)
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches)
    setIsDesktop(mql.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  return isDesktop
}
