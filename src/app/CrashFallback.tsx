import { RefreshCw, RotateCcw, TriangleAlert } from 'lucide-react'
import { useRouteError } from 'react-router-dom'

export interface CrashFallbackProps {
  error?: unknown
  title?: string
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.stack || error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error, null, 2)
  } catch {
    return String(error)
  }
}

/** 白屏兜底：应用级渲染错误与路由错误共用（D11 视觉打磨） */
export function CrashFallback({ error, title = '页面出了点问题' }: CrashFallbackProps) {
  return (
    <div
      data-crash-fallback
      className="flex min-h-full items-center justify-center bg-desk px-6 py-12 text-ink"
      style={{ minHeight: '100vh' }}
    >
      <div className="w-full max-w-lg rounded-card border border-line bg-surface p-6 shadow-sm">
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-danger/10 text-danger">
          <TriangleAlert size={22} strokeWidth={1.6} />
        </div>
        <h1 className="serif text-lg font-medium">{title}</h1>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">
          数据都保存在本机浏览器里，不会因此丢失。可以先刷新重试，或回到桌面继续使用其它模块。
        </p>
        <pre
          data-crash-detail
          className="mt-3 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-ctrl border border-line bg-paper px-3 py-2 text-[11px] leading-relaxed text-muted"
        >
          {messageOf(error)}
        </pre>
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="flex items-center gap-1.5 rounded-ctrl bg-accent px-3.5 py-2 text-sm text-white transition hover:brightness-105 focus-ring"
          >
            <RefreshCw size={15} />
            重新加载
          </button>
          <button
            type="button"
            onClick={() => {
              window.location.hash = '#/'
              window.location.reload()
            }}
            className="flex items-center gap-1.5 rounded-ctrl border border-line bg-surface px-3.5 py-2 text-sm text-ink transition hover:border-accent hover:text-accent focus-ring"
          >
            <RotateCcw size={15} />
            返回桌面
          </button>
        </div>
      </div>
    </div>
  )
}

/** 路由级错误元素（react-router errorElement） */
export function RouteErrorPage() {
  const error = useRouteError()
  return <CrashFallback error={error} />
}
