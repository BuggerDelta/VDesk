#!/usr/bin/env node
// 桌面端冒烟验收：启动打包后的 VDesk.exe，通过 CDP 连接检查界面、IndexedDB 持久化与路由
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const ROOT = process.cwd()
// electron-builder 的卸载程序在含中文的输出目录会挂起，本项目构建到纯 ASCII 目录；
// 另外 DSH 沙箱下从工作区路径启动 Electron 会静默失败，因此验收优先使用 ASCII 构建目录。
const EXE_CANDIDATES = [
  process.env.VDESK_EXE,
  path.join(os.tmpdir(), 'vdesk-release', 'win-unpacked', 'VDesk.exe'),
  'D:/vdesk-release/win-unpacked/VDesk.exe',
  path.join(ROOT, 'release', 'win-unpacked', 'VDesk.exe'),
].filter(Boolean)
const EXE = EXE_CANDIDATES.find(p => existsSync(p)) || EXE_CANDIDATES[1]
const PORT = Number(process.env.VDESK_CDP_PORT || 9333)
// 可选：把子进程的 TEMP/TMP 指到一个不存在的路径，验证「临时目录无效也能启动」（D26）
const BROKEN_TEMP = process.env.VDESK_BROKEN_TEMP || ''
const OUT_DIR = path.join(ROOT, 'artifacts')
const TEMP_REPORT = path.join(OUT_DIR, 'tmp', 'desktop-temp-report.txt')
const TMP_DIR = path.join(OUT_DIR, 'tmp', 'desktop-profile')
const REPORT = path.join(OUT_DIR, 'verify-report-desktop.json')

mkdirSync(TMP_DIR, { recursive: true })
mkdirSync(OUT_DIR, { recursive: true })

const startedAt = new Date().toISOString()
const t0 = Date.now()
const checks = []
const steps = []
const shots = []
let stepName = ''
const meta = { timings: {} }

function rel(p) { return path.relative(ROOT, p).split(path.sep).join('/') }
function log(msg) { console.log('[desktop] ' + msg) }
function check(name, ok, detail) {
  checks.push({ step: stepName, name, ok: !!ok, detail: detail === undefined ? '' : String(detail).slice(0, 500) })
  if (!ok) log('FAIL ' + name + (detail ? ' :: ' + detail : ''))
}
async function step(name, fn) {
  stepName = name
  const rec = { name, ok: true, checks: 0, error: '' }
  try { await fn() } catch (e) { rec.ok = false; rec.error = e.message; check('步骤未抛错', false, e.message) }
  rec.checks = checks.filter(c => c.step === name).length
  rec.ok = rec.ok && checks.filter(c => c.step === name).every(c => c.ok)
  steps.push(rec)
}
async function shot(page, name) {
  const file = path.join(OUT_DIR, 'desktop-' + name + '.png')
  await page.screenshot({ path: file, fullPage: false })
  shots.push(rel(file)); log('shot ' + rel(file))
}

let child = null
let browser = null
function killTree() {
  try { spawn('taskkill', ['/IM', 'VDesk.exe', '/T', '/F'], { stdio: 'ignore' }) } catch {}
  child = null
}

// 注意：DSH 环境设置了 ELECTRON_RUN_AS_NODE=1，必须清除，否则 Electron 会以 node 模式运行；
// 另外 Chromium 不能直接作为本进程的子进程启动（GUI 初始化会失败），改用 PowerShell Start-Process
// 通过 ShellExecute 在独立上下文启动，再由 CDP 连接。
function startApp() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  if (BROKEN_TEMP) env.VDESK_TEMP_REPORT = TEMP_REPORT
  const envPrefix = BROKEN_TEMP
    ? "$env:TEMP='" + BROKEN_TEMP.replace(/'/g, "''") + "'; $env:TMP='" + BROKEN_TEMP.replace(/'/g, "''") + "'; "
    : ''
  const cmd = envPrefix + "Start-Process -FilePath '" + EXE.replace(/'/g, "''") + "' -ArgumentList '--remote-debugging-port=" + PORT + "'"
  return new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-Command', cmd], { env, timeout: 30000 }, (err, stdout, stderr) => {
      if (err) reject(new Error('启动 Electron 失败：' + (stderr || err.message)))
      else resolve()
    })
  })
}

async function waitForCdp(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch('http://127.0.0.1:' + PORT + '/json/version')
      if (res.ok) return await res.json()
    } catch {}
    await delay(500)
  }
  throw new Error('CDP 端口在 ' + timeoutMs + 'ms 内未就绪（' + PORT + '）')
}

async function run() {
  log('EXE ' + EXE)
  if (!EXE || !existsSync(EXE)) throw new Error('未找到打包后的可执行文件：' + EXE)
  spawn('taskkill', ['/IM', 'VDesk.exe', '/F'], { stdio: 'ignore' })
  await delay(500)
  const tLaunch = Date.now()
  await startApp()
  const info = await waitForCdp()
  check('Electron 已启动并开放 CDP', !!info.Browser, info.Browser)
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + PORT)
  const context = browser.contexts()[0]
  let page = context.pages()[0]
  if (!page) page = await context.waitForEvent('page', { timeout: 20000 })

  const consoleErrors = []
  const pageErrors = []
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()) })
  page.on('pageerror', e => pageErrors.push(e.message))

  await page.waitForSelector('[data-desk-welcome]', { timeout: 30000 })
  const tWelcome = Date.now()
  check('通过 file:// 加载构建产物', page.url().startsWith('file://'), page.url())
  check('窗口标题为 V书桌 VDesk', (await page.title()) === 'V书桌 VDesk', await page.title())

  await step('启动体验（启动页与首屏耗时）', async () => {
    const distHtml = path.join(ROOT, 'dist', 'index.html')
    const html = existsSync(distHtml) ? readFileSync(distHtml, 'utf8') : ''
    check('dist/index.html 内联了启动页（窗口一出现即有画面）', html.includes('id="boot-splash"') && html.includes('正在启动'), html.length)
    let gone = true
    try {
      await page.waitForFunction(() => !document.getElementById('boot-splash'), { timeout: 8000 })
    } catch { gone = false }
    check('首屏渲染后启动页已自动移除', gone)
    check('启动页不拦截点击', (await page.locator('#boot-splash').count()) === 0)
    const marks = await page.evaluate(() => Object.fromEntries(performance.getEntriesByType('mark').map(m => [m.name, Math.round(m.startTime)])))
    check('记录到渲染时间点（db-ready / render / painted）',
      typeof marks['vdesk:db-ready'] === 'number' && typeof marks['vdesk:render'] === 'number' && typeof marks['vdesk:painted'] === 'number',
      JSON.stringify(marks))
    const launchToWelcomeMs = tWelcome - tLaunch
    meta.timings = { launchToWelcomeMs, bootStartToPaintedMs: marks['vdesk:painted'], dbReadyMs: marks['vdesk:db-ready'], renderMs: marks['vdesk:render'], marks }
    check('启动到首屏可见在 15 秒内', launchToWelcomeMs < 15000, launchToWelcomeMs + 'ms')
    log('启动耗时：进程启动 → 首屏 ' + launchToWelcomeMs + 'ms；页面内 boot→painted ' + marks['vdesk:painted'] + 'ms')
  })

  await step('启动与桌面', async () => {
    const welcome = (await page.locator('[data-desk-welcome]').innerText()).trim()
    check('桌面欢迎语正确', welcome === '现在学点啥？', welcome)
    const greeting = await page.locator('[data-desk-greeting]').innerText()
    check('时段问候存在', /(凌晨好|早上好|中午好|下午好|晚上好)，同学/.test(greeting), greeting)
    const clock = (await page.locator('[data-desk-clock-value]').innerText()).trim()
    check('实时时钟格式正确', /^\d{2}:\d{2}:\d{2}$/.test(clock), clock)
    const clockFace = await page.locator('[data-desk-clock-face]').count()
    const clockHands = await page.locator('[data-desk-clock-hand]').count()
    check('时钟为指针钟面（表盘 + 时/分/秒三针）', clockFace === 1 && clockHands === 3, { clockFace, clockHands })
    check('无错误兜底页', (await page.locator('[data-crash-fallback]').count()) === 0)
  if (BROKEN_TEMP) {
    meta.brokenTemp = BROKEN_TEMP
    check('系统 TEMP 无效（' + BROKEN_TEMP + '）时仍能启动并渲染首屏（临时目录兜底）', true)
    let chosen = ''
    try { chosen = readFileSync(TEMP_REPORT, 'utf8').trim() } catch {}
    const usable = !!chosen && chosen !== BROKEN_TEMP && existsSync(chosen)
    meta.tempDir = chosen
    check('应用自动改用可用临时目录', usable, chosen || '（未写入报告）')
  }
    const navCount = await page.locator('aside a, aside button').count()
    check('侧边导航完整', navCount >= 7, navCount)
    await shot(page, '01-desktop')
  })

  await step('今日计划（本地数据写入 + 持久化）', async () => {
    const title = '桌面端自检计划'
    const input = page.locator('[data-plan-add-input]')
    await input.fill(title)
    await input.press('Enter')
    await page.waitForSelector('li[data-plan-item]:has-text("' + title + '")', { timeout: 15000 })
    check('新增计划出现在列表', true)
    await page.reload()
    await page.waitForSelector('[data-desk-welcome]', { timeout: 30000 })
    await page.waitForSelector('li[data-plan-item]:has-text("' + title + '")', { timeout: 15000 })
    check('刷新后计划仍在（IndexedDB 持久化）', true)
    const item = page.locator('li[data-plan-item]').filter({ hasText: title }).first()
    await item.locator('[data-plan-delete]').click()
    await page.click('[data-confirm-ok]')
    await page.waitForFunction(t => !Array.from(document.querySelectorAll('[data-plan-title]')).some(e => (e.textContent || '').includes(t)), title, { timeout: 15000 })
    check('删除计划后列表恢复', true)
  })

  await step('路由与模块', async () => {
    await page.evaluate(() => { location.hash = '#/settings' })
    await page.waitForSelector('[data-backup-section]', { timeout: 20000 })
    check('设置页加载', true)
    await page.evaluate(() => { location.hash = '#/assistant' })
    await page.waitForSelector('[data-ai-composer]', { timeout: 20000 })
    check('AI 助手页加载', (await page.locator('[data-ai-empty-title]').count()) > 0)
    await shot(page, '02-assistant')
    await page.evaluate(() => { location.hash = '#/' })
    await page.waitForSelector('[data-desk-welcome]', { timeout: 20000 })
    check('返回桌面', true)
  })

  await step('控制台与收尾', async () => {
    check('无页面脚本错误', pageErrors.length === 0, pageErrors.join(' | '))
    check('无控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '))
  })

  await browser.close()
  browser = null
  killTree()
  await delay(1200)
}

try {
  await run()
} catch (e) {
  stepName = stepName || '运行'
  check('整体执行未抛错', false, e.message)
  process.exitCode = 1
} finally {
  try { if (browser) await browser.close() } catch {}
  killTree()
}

const failed = checks.filter(c => !c.ok)
if (failed.length > 0) process.exitCode = 1
const report = {
  tool: 'verify-desktop', ok: failed.length === 0, phase: failed.length === 0 ? 'done' : 'failed',
  scope: ['electron-shell', 'file-protocol', 'offline-persistence', 'routing'],
  exe: rel(EXE), startedAt, durationMs: Date.now() - t0, meta,
  summary: {
    steps: steps.length, passedSteps: steps.filter(s => s.ok).length, failedSteps: steps.filter(s => !s.ok).length,
    checks: checks.length, passedChecks: checks.length - failed.length, failedChecks: failed.length,
  },
  steps, checks, shots,
}
writeFileSync(REPORT, JSON.stringify(report, null, 2))
log('报告：' + rel(REPORT) + ' ok=' + report.ok + ' 步骤 ' + report.summary.passedSteps + '/' + steps.length + ' 检查 ' + report.summary.passedChecks + '/' + checks.length)
process.exit(process.exitCode || 0)
