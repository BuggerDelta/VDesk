// 浏览器启动封装（VDesk D2 视觉验收）
//
// 首选：playwright-core 的 chromium.launch（自带 user-data-dir 与 pipe 通道）。
// 兜底：某些受限沙箱禁止 Node 以管道 stdio spawn 子进程（spawn EPERM），
//       此时手动 spawn Chrome（stdio: 'ignore'）+ --remote-debugging-port，
//       再用 chromium.connectOverCDP 通过 TCP 连接，完全绕开命名管道。
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'

export const DEFAULT_CHROME =
  process.env.VDESK_CHROME ||
  process.env.CHROME_PATH ||
  'C:/Program Files/Google/Chrome/Application/chrome.exe'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function tailFile(filePath, maxChars = 2000) {
  try {
    const text = readFileSync(filePath, 'utf8')
    return text.slice(-maxChars)
  } catch {
    return ''
  }
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

async function launchViaCdp({ chromePath, headless, viewport, tmpDir, extraArgs }) {
  const port = await getFreePort()
  const profileDir = mkdtempSync(path.join(tmpDir, 'chrome-profile-'))
  const logPath = path.join(tmpDir, `chrome-stderr-${Date.now()}.log`)
  const logFd = openSync(logPath, 'w')
  const chromeArgs = [
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    `--window-size=${viewport.width},${viewport.height}`,
    headless ? '--headless=new' : '--new-window',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--disable-breakpad',
    '--metrics-recording-only',
    '--mute-audio',
    ...extraArgs,
    'about:blank',
  ]

  // stderr 写文件（不用管道，避免沙箱禁止命名管道）；stdio: 'ignore' → fd 重定向为文件句柄
  const child = spawn(chromePath, chromeArgs, { stdio: ['ignore', logFd, logFd], windowsHide: true })
  closeSync(logFd)
  let exited = false
  let exitCode = null
  let spawnError = null
  child.on('exit', (code) => {
    exited = true
    exitCode = code
  })
  child.on('error', (err) => {
    spawnError = err
  })
  await sleep(300)
  if (spawnError) throw new Error(`手动启动 Chrome 失败：${spawnError.message}`)

  // 进程提前退出（例如沙箱禁止命名管道导致 mojo FATAL）时立刻报错并带上 stderr 尾部
  const deadline = Date.now() + 15000
  let versionInfo = null
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(
        `Chrome 进程提前退出（exitCode=${exitCode}），无法连接 DevTools。Chrome stderr 尾部：\n${tailFile(logPath)}`,
      )
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (res.ok) {
        versionInfo = await res.json()
        break
      }
    } catch {
      /* keep waiting */
    }
    await sleep(250)
  }
  if (!versionInfo) {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
    throw new Error(`等待 Chrome DevTools 端点（127.0.0.1:${port}）超时。Chrome stderr 尾部：\n${tailFile(logPath)}`)
  }

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 30000 })
  const context = browser.contexts()[0]
  if (!context) throw new Error('CDP 连接成功但未找到浏览器上下文')
  const page = context.pages()[0] ?? (await context.newPage())
  let viewportApplied = false
  try {
    await page.setViewportSize(viewport)
    viewportApplied = true
  } catch {
    /* 由 --window-size 保证 */
  }
  await page.goto('about:blank').catch(() => {})

  return {
    browser,
    context,
    page,
    mode: 'cdp-spawn',
    viewportApplied,
    devtoolsPort: port,
    browserInfo: versionInfo,
    stderrLog: logPath,
    async close() {
      try {
        await browser.close()
      } catch {
        /* ignore */
      }
      try {
        if (!exited) child.kill()
      } catch {
        /* ignore */
      }
      for (let i = 0; i < 10; i++) {
        try {
          rmSync(profileDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 })
          break
        } catch {
          await sleep(200)
        }
      }
    },
  }
}

/**
 * 启动浏览器并返回 { browser, context, page, mode, close, ... }。
 * @param {{ chromePath?: string, headless?: boolean, viewport?: { width: number, height: number }, tmpDir: string, args?: string[] }} options
 */
export async function launchBrowser(options) {
  const {
    chromePath = DEFAULT_CHROME,
    headless = true,
    viewport = { width: 1280, height: 800 },
    tmpDir,
    args = [],
    contextOptions = {},
  } = options
  const extraArgs = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', ...args]

  try {
    const browser = await chromium.launch({ executablePath: chromePath, headless, args: extraArgs })
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      locale: 'zh-CN',
      ...contextOptions,
    })
    const page = await context.newPage()
    return {
      browser,
      context,
      page,
      mode: 'launch',
      async close() {
        await browser.close().catch(() => {})
      },
    }
  } catch (err) {
    const message = err?.message || String(err)
    // 仅在沙箱阻止 spawn（EPERM）时走 CDP 兜底；其它错误（路径不存在等）正常抛出
    if (!/EPERM|spawn EPERM|spawn EACCES/i.test(message)) throw err
    return launchViaCdp({ chromePath, headless, viewport, tmpDir, extraArgs })
  }
}
