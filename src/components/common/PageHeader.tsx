import type { ReactNode } from 'react'

/**
 * 统一页面顶栏：与资料夹 / 试卷袋 / 错题本 / 笔记本一致的 52px 简洁样式。
 * 左侧图标盒 + 标题 + 可选副标题，中间可放筛选项 / 状态，右侧放主要操作。
 */
export function PageHeader({
  icon,
  title,
  subtitle,
  actions,
  children,
  className = '',
}: {
  icon: ReactNode
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <header
      data-page-header
      className={`flex min-h-[52px] shrink-0 flex-wrap items-center gap-2 border-b border-line bg-paper px-4 py-2 md:flex-nowrap md:gap-3 md:px-6 md:py-0 ${className}`}
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accentsoft text-accent">
        {icon}
      </span>
      <div className="flex min-w-0 max-w-full items-baseline gap-2">
        <h1 className="shrink-0 text-[15px] font-semibold leading-none serif">{title}</h1>
        {subtitle && <span className="truncate text-xs text-muted">{subtitle}</span>}
      </div>
      {children}
      {actions && <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}
