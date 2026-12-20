import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  LayoutDashboard, CalendarRange, Target, FolderOpen, FileText, BookX, Menu, NotebookPen, MessageSquare, Search, Settings, Library, type LucideIcon,
} from 'lucide-react'
import clsx from 'clsx'
import { SideDrawer } from '@/components/common/SideDrawer'
import { ToastHost } from '@/components/common/ToastHost'
import { GlobalSearch } from '@/components/search/GlobalSearch'
import { subscribeAssistant } from '@/core/ai'

type MobileTab = 'desktop' | 'plan' | 'goals' | 'resource' | 'paper' | 'bank' | 'wrong' | 'note' | 'assistant'

interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  end?: boolean
  nav?: string
  /** 移动端底部 tab 的稳定选择器值（data-mobile-tab） */
  tab: MobileTab
}

const NAV: NavItem[] = [
  { to: '/', label: '桌面', icon: LayoutDashboard, end: true, tab: 'desktop' },
  { to: '/plan', label: '计划', icon: CalendarRange, tab: 'plan' },
  { to: '/goals', label: '目标', icon: Target, tab: 'goals' },
  { to: '/resource', label: '资料夹', icon: FolderOpen, tab: 'resource' },
  { to: '/paper', label: '试卷袋', icon: FileText, tab: 'paper' },
  { to: '/bank', label: '题库', icon: Library, tab: 'bank' },
  { to: '/wrong', label: '错题本', icon: BookX, tab: 'wrong' },
  { to: '/note', label: '笔记本', icon: NotebookPen, tab: 'note' },
  { to: '/assistant', label: 'AI 助手', icon: MessageSquare, nav: 'assistant', tab: 'assistant' },
]

/** 顶部栏当前页标题：按路由前缀匹配（含 /note/:id 这类子路由） */
const ROUTE_TITLES: Array<[string, string]> = [
  ['/plan', '计划'],
  ['/goals', '目标'],
  ['/note', '笔记本'],
  ['/resource', '资料夹'],
  ['/paper', '试卷袋'],
  ['/bank', '题库'],
  ['/wrong', '错题本'],
  ['/assistant', 'AI 助手'],
  ['/settings', '设置'],
]

function pageTitle(pathname: string): string {
  const hit = ROUTE_TITLES.find(([prefix]) => pathname === prefix || pathname.startsWith(prefix + '/'))
  return hit ? hit[1] : '桌面'
}

/** 移动端顶部栏：品牌 V + 当前页标题 + 搜索 + 设置（<768px 显示，桌面端不占布局） */
function MobileTopBar({ title, onSearch, onMenu }: { title: string; onSearch: () => void; onMenu: () => void }) {
  return (
    <header
      data-mobile-topbar
      className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-paper px-3 md:hidden"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      {/* 手机端：主导航抽屉入口（桌面端为左侧固定 64px 侧栏，md 以上隐藏此按钮） */}
      <button
        type="button"
        onClick={onMenu}
        aria-label="菜单"
        title="菜单"
        data-mobile-nav-toggle
        className="focus-ring flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted transition hover:bg-desk/40 hover:text-ink"
      >
        <Menu size={20} strokeWidth={1.8} />
      </button>
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent text-lg font-bold text-white serif">
        V
      </div>
      <h1 data-mobile-title className="min-w-0 flex-1 truncate text-[15px] font-semibold leading-none">
        {title}
      </h1>
      <button
        type="button"
        onClick={onSearch}
        aria-label="全局搜索"
        title="全局搜索 (Ctrl+K)"
        data-mobile-search
        className="focus-ring flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted transition hover:bg-desk/40 hover:text-ink"
      >
        <Search size={20} strokeWidth={1.8} />
      </button>
      <NavLink
        to="/settings"
        aria-label="设置"
        title="设置"
        data-mobile-settings
        className={({ isActive }) =>
          clsx(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition',
            isActive ? 'bg-accentsoft text-accent' : 'text-muted hover:bg-desk/40 hover:text-ink',
          )
        }
      >
        <Settings size={20} strokeWidth={1.8} />
      </NavLink>
    </header>
  )
}

export function App() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchOpen, setSearchOpen] = useState(false)
  // 手机端主导航抽屉（<768px）；桌面端仍为左侧固定窄侧栏
  const [navOpen, setNavOpen] = useState(false)

  // 全局快捷键：Ctrl+K / Cmd+K 打开全局搜索；Ctrl+J / Cmd+J 打开 AI 助手页面；
  // Ctrl+Alt+N / Cmd+Alt+N 在任意页面新建笔记（跳到 /note?new=1，由笔记页消费）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      // 带 Alt 的组合：只认 Ctrl+Alt+N；其余 Alt 变体（含 Ctrl+K/J 按着 Alt）保持原样不响应
      if (event.altKey) {
        if (key === 'n') {
          event.preventDefault()
          navigate('/note?new=1')
        }
        return
      }
      if (key === 'k') {
        event.preventDefault()
        setSearchOpen((prev) => !prev)
      } else if (key === 'j') {
        event.preventDefault()
        navigate('/assistant')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [navigate])

  // 桌面输入条等位置通过 core/ai/bus 请求 AI 助手：统一跳到独立页面，由页面消费并发送
  useEffect(() => subscribeAssistant(() => {
    navigate('/assistant')
  }), [navigate])

  return (
    <div data-app-shell className="flex h-full bg-desk print:block print:h-auto print:overflow-visible">
      <aside className="hidden w-16 shrink-0 flex-col items-center gap-1 border-r border-line bg-paper py-3 md:flex">
        <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-lg font-bold text-white serif">
          V
        </div>
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            title={item.label}
            aria-label={item.label}
            data-nav={item.nav}
            className={({ isActive }) =>
              clsx(
                'group relative flex h-11 w-11 flex-col items-center justify-center rounded-xl transition',
                isActive ? 'bg-accentsoft text-accent' : 'text-muted hover:bg-paper hover:text-ink',
              )
            }
          >
            <item.icon size={20} strokeWidth={1.8} />
            <span className="mt-0.5 text-[10px] leading-none">{item.label}</span>
          </NavLink>
        ))}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          title="全局搜索 (Ctrl+K)"
          aria-label="全局搜索"
          data-search-trigger
          className="flex h-11 w-11 flex-col items-center justify-center rounded-xl text-muted transition hover:bg-paper hover:text-ink focus-ring"
        >
          <Search size={20} strokeWidth={1.8} />
          <span className="mt-0.5 text-[10px] leading-none">搜索</span>
        </button>
        <NavLink
          to="/settings"
          title="设置"
          className={({ isActive }) =>
            clsx(
              'flex h-11 w-11 flex-col items-center justify-center rounded-xl transition',
              isActive ? 'bg-accentsoft text-accent' : 'text-muted hover:bg-paper hover:text-ink',
            )
          }
        >
          <Settings size={20} strokeWidth={1.8} />
          <span className="mt-0.5 text-[10px] leading-none">设置</span>
        </NavLink>
      </aside>

      <main data-app-main className="flex min-h-0 min-w-0 flex-1 flex-col print:block print:h-auto print:overflow-visible">
        <MobileTopBar
          title={pageTitle(location.pathname)}
          onSearch={() => setSearchOpen(true)}
          onMenu={() => setNavOpen(true)}
        />
        {/* key 让每次路由切换重放一次 180ms 淡入位移（prefers-reduced-motion 下自动关闭） */}
        <div
          key={location.pathname}
          data-app-scroll
          className="min-h-0 flex-1 animate-fade-up overflow-auto print:block print:h-auto print:overflow-visible"
        >
          <Outlet />
        </div>
      </main>

      {/* 手机端主导航抽屉：完整导航项（图标 + 文字），点条目跳转后自动收起 */}
      <SideDrawer
        open={navOpen}
        onClose={() => setNavOpen(false)}
        title="导航"
        ariaLabel="主导航"
        contentClassName="flex flex-col gap-1 overflow-y-auto p-2"
      >
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            onClick={() => setNavOpen(false)}
            data-mobile-nav-item={item.tab}
            className={({ isActive }) =>
              clsx(
                'flex h-11 items-center gap-3 rounded-ctrl px-3 text-sm transition-colors focus-ring',
                isActive ? 'bg-accentsoft font-medium text-accent' : 'text-ink hover:bg-paper',
              )
            }
          >
            <item.icon size={18} strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
          </NavLink>
        ))}
        <div className="my-1 border-t border-line" />
        <NavLink
          to="/settings"
          onClick={() => setNavOpen(false)}
          data-mobile-nav-item="settings"
          className={({ isActive }) =>
            clsx(
              'flex h-11 items-center gap-3 rounded-ctrl px-3 text-sm transition-colors focus-ring',
              isActive ? 'bg-accentsoft font-medium text-accent' : 'text-ink hover:bg-paper',
            )
          }
        >
          <Settings size={18} strokeWidth={1.8} />
          <span className="min-w-0 flex-1 truncate">设置</span>
        </NavLink>
      </SideDrawer>

      <ToastHost />
      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  )
}
