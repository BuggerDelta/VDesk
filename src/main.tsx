import React from 'react'
import ReactDOM from 'react-dom/client'
import { RouterProvider } from 'react-router-dom'
import { router } from '@/app/router'
import { ErrorBoundary } from '@/app/ErrorBoundary'
import { initTheme, syncThemeFromSettings } from '@/app/theme'
import { initApp } from '@/core/db/seed'
import '@/styles/index.css'
import 'katex/dist/katex.min.css'

performance.mark('vdesk:boot-start')

// 先按首屏缓存上色，再初始化数据，避免先白后暖的闪烁
initTheme()

/** 首屏挂载后淡出 index.html 里的启动页（比 JS/CSS 更早画出来） */
function hideBootSplash(): void {
  const splash = document.getElementById('boot-splash')
  if (!splash) return
  splash.style.opacity = '0'
  splash.style.pointerEvents = 'none'
  window.setTimeout(() => splash.remove(), 200)
}

function showBootError(): void {
  const hint = document.querySelector('#boot-splash .boot-hint')
  if (hint) hint.textContent = '启动失败，请关闭后重新打开'
  document.querySelector('#boot-splash .boot-bar')?.remove()
}

async function bootstrap() {
  try {
    await initApp()
  } catch (err) {
    console.error('初始化失败', err)
    showBootError()
  }
  performance.mark('vdesk:db-ready')

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ErrorBoundary>
        <RouterProvider router={router} />
      </ErrorBoundary>
    </React.StrictMode>,
  )
  performance.mark('vdesk:render')

  // 首帧画出来后再撤掉启动页，避免闪一下空白
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      hideBootSplash()
      performance.mark('vdesk:painted')
    })
  })

  // 主题校正不阻塞首屏：数据库是主题唯一真源，启动后再纠正缓存
  void syncThemeFromSettings().catch((err) => console.error('同步主题失败', err))
}

void bootstrap()
