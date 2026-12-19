#!/usr/bin/env node
/**
 * 通用截图脚本（VDesk D2 视觉验收）
 *
 * 用法：
 *   node scripts/screenshot.mjs
 *   node scripts/screenshot.mjs --url http://127.0.0.1:5173/#/resource --out artifacts/my.png
 *   node scripts/screenshot.mjs --url artifacts/fixtures/smoke.html --width 1280 --height 800
 *
 * 可选参数：
 *   --url      http(s) 地址 / file:// 地址 / 项目内相对文件路径（默认 http://127.0.0.1:5173/#/resource）
 *   --out      输出 PNG 路径（默认 artifacts/screenshot.png）
 *   --width    视口宽（默认 1280）
 *   --height   视口高（默认 800）
 *   --wait     截图前额外等待毫秒（默认 300）
 *   --timeout  导航超时毫秒（默认 30000）
 *   --fullPage 是否整页截图（默认 false）
 *
 * 使用 playwright-core + 本机 Chrome（无需下载浏览器）：
 *   C:/Program Files/Google/Chrome/Application/chrome.exe（可用环境变量 VDESK_CHROME 覆盖）
 *
 * 输出：stdout 打印 JSON（ok / 截图路径 / console errors / pageerror / 失败请求）。
 * 退出码：0 = 截图成功；1 = 导航或截图失败；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const CHROME = DEFAULT_CHROME

// 无头 Chrome 需要的临时目录放在项目内，避免系统临时目录的沙箱写权限问题
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
mkdirSync(TMP_DIR, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR
mkdirSync(ARTIFACTS, { recursive: true })

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) {
      args[key] = next
      i++
    } else {
      args[key] = true
    }
  }
  return args
}

/** 支持 http(s)/file:// 地址，也支持项目内相对文件路径 → file:// URL */
function resolveUrl(raw) {
  if (/^(https?:|file:|data:)/i.test(raw)) return raw
  return pathToFileURL(path.resolve(ROOT, raw)).href
}

function toRel(abs) {
  return path.relative(ROOT, abs).split(path.sep).join('/')
}

const started = Date.now()
const args = parseArgs(process.argv.slice(2))
const rawUrl = typeof args.url === 'string' ? args.url : 'http://127.0.0.1:5173/#/resource'
const url = resolveUrl(rawUrl)
const outPath = path.resolve(ROOT, typeof args.out === 'string' ? args.out : 'artifacts/screenshot.png')
const width = Number(args.width) || 1280
const height = Number(args.height) || 800
const extraWait = Number(args.wait) || 300
const timeout = Number(args.timeout) || 30000
const fullPage = args.fullPage === true

const consoleErrors = []
const pageErrors = []
const requestFailures = []

const report = {
  ok: false,
  url,
  out: toRel(outPath),
  viewport: { width, height },
  chrome: CHROME,
  startedAt: new Date(started).toISOString(),
  consoleErrors,
  pageErrors,
  requestFailures,
}

let session
let exitCode = 1
try {
  session = await launchBrowser({
    chromePath: CHROME,
    headless: true,
    viewport: { width, height },
    tmpDir: TMP_DIR,
  })
  const { browser, page } = session
  report.browserVersion = browser.version()
  report.launchMode = session.mode
  if (session.mode === 'cdp-spawn') report.viewportApplied = session.viewportApplied

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const loc = msg.location()
      consoleErrors.push({ text: msg.text(), url: loc?.url || null, line: loc?.lineNumber ?? null })
    }
  })
  page.on('pageerror', (err) => {
    pageErrors.push({ message: err?.message || String(err), stack: err?.stack || null })
  })
  page.on('requestfailed', (req) => {
    const failure = req.failure()
    requestFailures.push({ url: req.url(), method: req.method(), error: failure?.errorText || 'unknown' })
  })

  const response = await page.goto(url, { waitUntil: 'networkidle', timeout })
  await page.waitForTimeout(extraWait)

  const info = await page.evaluate(() => ({
    title: document.title,
    finalUrl: location.href,
    rootChildren: document.querySelector('#root')?.childElementCount ?? 0,
    bodyTextLength: (document.body?.innerText || '').trim().length,
    bodyTextPreview: (document.body?.innerText || '').trim().slice(0, 300),
  }))
  report.title = info.title
  report.finalUrl = info.finalUrl
  report.rootChildren = info.rootChildren
  report.bodyTextLength = info.bodyTextLength
  report.bodyTextPreview = info.bodyTextPreview
  report.navigationStatus = response?.status() ?? null

  if (response && response.status() >= 400) {
    throw new Error(`导航返回 HTTP ${response.status()}`)
  }

  mkdirSync(path.dirname(outPath), { recursive: true })
  await page.screenshot({ path: outPath, fullPage })
  report.ok = true
  report.screenshot = toRel(outPath)
  report.durationMs = Date.now() - started
  exitCode = 0
} catch (err) {
  report.error = { name: err?.name, message: err?.message || String(err), stack: err?.stack || null }
  report.durationMs = Date.now() - started
  if (
    /spawn|EPERM|ENOENT|Failed to launch|Chrome 进程提前退出|拒绝访问|mojo|platform_channel|DevTools/i.test(
      report.error.message,
    )
  ) {
    report.hint =
      'Chrome 启动失败（playwright launch 与手动 spawn+CDP 兜底均失败；沙箱禁止命名管道/子进程写权限）。请在更高权限下重试，或设置 VDESK_CHROME 指向可用的 Chrome。'
    exitCode = 2
  }
} finally {
  if (session) await session.close().catch(() => {})
}

report.durationMs = Date.now() - started
console.log(JSON.stringify(report, null, 2))
process.exitCode = exitCode
