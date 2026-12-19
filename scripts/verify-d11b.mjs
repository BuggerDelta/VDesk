#!/usr/bin/env node
/**
 * VDesk D11b 验收脚本 —— 视觉打磨（主题 / 错误兜底 / 响应式 / 空态）：
 *   1) 默认纸感暖色主题生效（html[data-theme]、body 背景色 = 设计令牌）
 *   2) 设置页外观与偏好：三套主题可切换、立即生效、持久化（localStorage + IndexedDB 设置）
 *   3) 三套主题下各页面仍可正常渲染，无白屏（正文非空、无错误兜底页）
 *   4) 1024x768 窗口下主干页面无横向溢出
 *   5) 渲染异常时显示错误兜底页（非白屏），可「返回桌面」恢复
 *   6) 空态文案存在（AI 助手 / 错题本 / 笔记本）
 *   7) 验收结束把主题恢复为默认 paper
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 注意：/__error-test 是仅开发环境路由，故意抛错；该期间的 console/pageerror 记为 expected*。
 *
 * 用法：
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d11b.mjs
 *   VDESK_HEADED=1 node scripts/verify-d11b.mjs
 *
 * 产物：artifacts/verify-report-d11b.json、artifacts/d11b-*.png；失败诊断 artifacts/failures/
 * 退出码：0 = 全部通过且无意外控制台错误；1 = 失败；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const FAILURES = path.join(ARTIFACTS, 'failures')
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
for (const dir of [ARTIFACTS, FAILURES, TMP_DIR]) mkdirSync(dir, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const VIEWPORT = { width: 1440, height: 900 }
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = DEFAULT_CHROME

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const expectedConsoleErrors = []
const expectedPageErrors = []
const meta = {}

let session = null
let page = null
let browserVersion = null
let launchError = null
let crashMode = false

class StepFailure extends Error {
  constructor(message) {
    super(message)
    this.name = 'StepFailure'
  }
}

function rel(abs) {
  return path.relative(ROOT, abs).split(path.sep).join('/')
}

function log(msg) {
  console.error(msg)
}

function check(step, label, ok, detail) {
  const entry = { step, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  let text = ''
  if (detail !== undefined && detail !== null) text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  log('  ' + (ok ? 'OK ' : 'FAIL ') + label + (text ? '（' + text + '）' : ''))
  return entry
}

function slug(text) {
  return String(text)
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

async function currentHash() {
  return page.evaluate(() => location.hash || '')
}

async function shot(name, note) {
  if (!page) return null
  try {
    await page.waitForTimeout(250)
    const abs = path.join(ARTIFACTS, name)
    await page.screenshot({ path: abs, fullPage: false })
    shots.push({ name, path: rel(abs), note: note || null, url: page.url(), hash: await currentHash(), at: new Date().toISOString() })
    log('  SHOT ' + rel(abs) + '  [hash：' + (await currentHash()) + ']')
    return rel(abs)
  } catch (err) {
    log('  SHOT 失败（' + name + '）：' + err.message)
    return null
  }
}

async function waitVisible(locator, timeout, label) {
  const target = locator.first ? locator.first() : locator
  try {
    await target.waitFor({ state: 'visible', timeout })
    return target
  } catch (err) {
    throw new StepFailure('等待可见超时 ' + timeout + 'ms：' + label + '（' + String(err.message).split('\n')[0] + '）')
  }
}

async function countLocator(selector) {
  return page.locator(selector).count()
}

async function bodyText() {
  return page.evaluate(() => document.body.innerText || document.body.textContent || '')
}

async function textOf(selector) {
  const locator = page.locator(selector)
  if ((await locator.count()) === 0) return ''
  return (await locator.first().innerText().catch(() => '')) || ''
}

async function css(selector, prop) {
  return page.evaluate(
    ([sel, propName]) => {
      const el = document.querySelector(sel)
      return el ? getComputedStyle(el).getPropertyValue(propName) : ''
    },
    [selector, prop],
  )
}

async function step(name, fn) {
  const entry = { name, ok: false, startedAt: new Date().toISOString() }
  steps.push(entry)
  log('\n▶ ' + name)
  try {
    await fn()
    entry.ok = true
    entry.finishedAt = new Date().toISOString()
  } catch (err) {
    entry.error = String(err && err.message ? err.message : err)
    entry.finishedAt = new Date().toISOString()
    check(name, '步骤执行未抛错', false, entry.error)
    try {
      await page.screenshot({ path: path.join(FAILURES, 'd11b-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd11b-' + slug(name) + '.json'),
        JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), theme: await page.evaluate(() => document.documentElement.dataset.theme), body: (await bodyText()).slice(0, 4000) }, null, 2),
      )
    } catch {
      /* 失败诊断尽力而为 */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

async function gotoHash(hash) {
  await page.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(650)
}

async function themeName() {
  return page.evaluate(() => document.documentElement.dataset.theme || '')
}

// body 背景用 --desk（页面底色），纸面/卡片才是 --paper/--surface
const THEME_DESK_BG = { paper: 'rgb(231, 222, 208)', plain: 'rgb(238, 241, 245)', dark: 'rgb(18, 17, 16)' }

async function waitTheme(theme, timeout = 8000) {
  try {
    await page.waitForFunction((value) => document.documentElement.dataset.theme === value, theme, { timeout })
    // 颜色有 200ms 过渡，等计算样式稳定后再断言
    await page.waitForTimeout(420)
    return true
  } catch {
    return false
  }
}

async function chooseTheme(theme) {
  await gotoHash('/settings')
  await waitVisible(page.locator('[data-appearance-section]'), 20000, '外观与偏好区')
  await page.locator('[data-theme-option="' + theme + '"]').click()
  return waitTheme(theme)
}

/* ------------------------------ 1. 默认主题 ------------------------------ */

async function defaultTheme(stepName) {
  await step('默认纸感暖色主题与设置页外观区', async () => {
    await gotoHash('/')
    await waitVisible(page.locator('main'), 20000, '桌面')
    check(stepName, '默认主题为 paper', (await themeName()) === 'paper', await themeName())
    check(stepName, 'body 背景 = 设计令牌 --desk', (await css('body', 'background-color')) === THEME_DESK_BG.paper, await css('body', 'background-color'))
    check(stepName, 'body 文字 = 设计令牌 --ink', (await css('body', 'color')) === 'rgb(34, 31, 26)', await css('body', 'color'))
    check(stepName, '桌面正文非空（无白屏）', (await bodyText()).length > 20)
    check(stepName, '无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d11b-01-theme-paper.png', '默认纸感暖色桌面')

    await gotoHash('/settings')
    await waitVisible(page.locator('[data-appearance-section]'), 20000, '外观与偏好区')
    check(stepName, '设置页出现外观与偏好区', (await countLocator('[data-appearance-section]')) === 1)
    check(stepName, '提供三套主题', (await countLocator('[data-theme-option]')) === 3, await countLocator('[data-theme-option]'))
    check(stepName, '当前主题按钮 aria-pressed', (await page.locator('[data-theme-option="paper"]').getAttribute('aria-pressed')) === 'true')
    await shot('d11b-02-theme-settings-paper.png', '设置页外观与偏好（paper）')
  })
}

/* ------------------------------ 2. 主题切换与持久化 ------------------------------ */

async function themeSwitch(stepName) {
  await step('三套主题切换、即时生效与持久化', async () => {
    await gotoHash('/settings')
    await waitVisible(page.locator('[data-theme-option]'), 20000, '主题按钮')
    await page.locator('[data-theme-option="plain"]').click()
    check(stepName, '切到极简白后 data-theme=plain', await waitTheme('plain'), await themeName())
    check(stepName, '极简白 body 背景 = --desk 浅灰蓝', (await css('body', 'background-color')) === THEME_DESK_BG.plain, await css('body', 'background-color'))
    check(stepName, 'localStorage 记录 vdesk.theme=plain', (await page.evaluate(() => localStorage.getItem('vdesk.theme'))) === 'plain')
    check(stepName, 'plain 按钮 aria-pressed=true', (await page.locator('[data-theme-option="plain"]').getAttribute('aria-pressed')) === 'true')
    await shot('d11b-03-theme-plain-settings.png', '极简白主题（设置页）')

    // 主题写入 IndexedDB 设置：清掉 localStorage 缓存后刷新仍应为 plain（DB 为准）
    await page.evaluate(() => localStorage.setItem('vdesk.theme', 'paper'))
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitVisible(page.locator('[data-theme-option]'), 20000, '刷新后的主题按钮')
    check(stepName, '刷新后主题从 IndexedDB 设置恢复（DB 优先于缓存）', await waitTheme('plain'), await themeName())

    await page.locator('[data-theme-option="dark"]').click()
    check(stepName, '切到深色后 data-theme=dark', await waitTheme('dark'), await themeName())
    check(stepName, '深色 body 背景 = 深色桌面', (await css('body', 'background-color')) === THEME_DESK_BG.dark, await css('body', 'background-color'))
    check(stepName, '深色 body 文字为浅色', (await css('body', 'color')) === 'rgb(237, 231, 220)', await css('body', 'color'))
    check(stepName, '深色卡片改用 surface 令牌', (await css('[data-appearance-section]', 'background-color')) === 'rgb(36, 34, 31)', await css('[data-appearance-section]', 'background-color'))
    await shot('d11b-04-theme-dark-settings.png', '深色主题（设置页）')

    await page.locator('[data-theme-option="paper"]').click()
    check(stepName, '可切回纸感暖色', await waitTheme('paper'), await themeName())
  })
}

/* ------------------------------ 3. 三主题页面渲染 ------------------------------ */

async function themesRender(stepName) {
  await step('三套主题下各页面正常渲染、无白屏', async () => {
    const pages = [
      ['', 'main'],
      ['/resource', '[data-file-explorer]'],
      ['/wrong', '[data-wrong-page]'],
      ['/note', '[data-note-page]'],
      ['/assistant', '[data-ai-page]'],
    ]
    for (const theme of ['paper', 'plain', 'dark']) {
      await chooseTheme(theme)
      for (const [hash, root] of pages) {
        await gotoHash(hash)
        await waitVisible(page.locator(root), 20000, theme + ' 主题下的 ' + (hash || '/') + ' 页')
        const text = (await bodyText()).trim()
        check(stepName, theme + ' · ' + (hash || '/') + ' 正文非空', text.length > 20, text.length)
        check(stepName, theme + ' · ' + (hash || '/') + ' 无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
      }
      await gotoHash('/')
      await shot('d11b-05-theme-' + theme + '-desktop.png', theme + ' 主题桌面')
    }
    await chooseTheme('paper')
  })
}

/* ------------------------------ 4. 1024 响应式 ------------------------------ */

async function responsive(stepName) {
  await step('1024x768 下主干页面无横向溢出', async () => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.waitForTimeout(300)
    const routes = ['', '/resource', '/paper', '/wrong', '/note', '/assistant', '/settings']
    for (const hash of routes) {
      await gotoHash(hash)
      await page.waitForTimeout(400)
      const metrics = await page.evaluate(() => {
        const doc = document.documentElement
        return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, innerWidth: window.innerWidth }
      })
      check(stepName, '1024 · ' + (hash || '/') + ' 无横向溢出', metrics.scrollWidth <= metrics.clientWidth + 1, metrics)
    }
    await gotoHash('')
    await shot('d11b-06-desktop-1024.png', '1024 宽桌面')
    await gotoHash('/note')
    await shot('d11b-07-note-1024.png', '1024 宽笔记本')
    await page.setViewportSize({ width: VIEWPORT.width, height: VIEWPORT.height })
    await page.waitForTimeout(300)
  })
}

/* ------------------------------ 5. 错误兜底页 ------------------------------ */

async function errorFallback(stepName) {
  await step('渲染异常时显示错误兜底页而非白屏', async () => {
    crashMode = true
    await page.goto(BASE + '/#/__error-test', { waitUntil: 'domcontentloaded' })
    const fallback = page.locator('[data-crash-fallback]')
    const shown = await fallback
      .first()
      .waitFor({ state: 'visible', timeout: 15000 })
      .then(() => true)
      .catch(() => false)
    check(stepName, '异常路由显示错误兜底页', shown)
    if (!shown) throw new StepFailure('错误兜底页没有出现')
    const detail = await textOf('[data-crash-detail]')
    check(stepName, '兜底页展示错误详情（开发环境）', detail.includes('故意触发'), detail.slice(0, 120))
    check(stepName, '兜底页提供「返回桌面」', (await page.getByRole('button', { name: '返回桌面' }).count()) === 1)
    check(stepName, '兜底页提供「重新加载」', (await page.getByRole('button', { name: '重新加载' }).count()) === 1)
    await shot('d11b-08-crash-fallback.png', 'E2E 故意触发异常后的兜底页')

    await page.getByRole('button', { name: '返回桌面' }).click()
    const recovered = await page
      .waitForFunction(() => !document.querySelector('[data-crash-fallback]') && (document.body.innerText || '').includes('今日计划'), null, { timeout: 15000 })
      .then(() => true)
      .catch(() => false)
    check(stepName, '「返回桌面」恢复到桌面', recovered, await currentHash())
    await page.waitForTimeout(400)
    crashMode = false
    await shot('d11b-09-crash-recovered.png', '返回桌面后的正常页面')
  })
}

/* ------------------------------ 6. 空态与收尾 ------------------------------ */

async function emptyState(stepName) {
  await step('空态文案与主题恢复默认', async () => {
    await gotoHash('/assistant')
    await waitVisible(page.locator('[data-ai-page]'), 20000, 'AI 页面')
    const aiText = await bodyText()
    check(stepName, 'AI 助手空态有引导文案', /说点什么|新建|演示模式/.test(aiText), aiText.slice(0, 60))

    await gotoHash('/wrong')
    await waitVisible(page.locator('[data-wrong-page]'), 20000, '错题本')
    check(stepName, '错题本无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)

    await gotoHash('/note')
    await waitVisible(page.locator('[data-note-page]'), 20000, '笔记本')
    check(stepName, '笔记本无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)

    await chooseTheme('paper')
    check(stepName, '收尾恢复默认主题 paper', (await themeName()) === 'paper', await themeName())
    const stored = await page.evaluate(() => localStorage.getItem('vdesk.theme'))
    check(stepName, '收尾 localStorage 与主题一致', stored === 'paper', stored)
    await shot('d11b-10-final-paper.png', '收尾：恢复默认纸感暖色')
  })
}

/* ---------------------------------- 报告 ---------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d11b',
    mode: 'browser',
    ok,
    phase,
    scope: ['theme', 'error-boundary', 'responsive', 'empty-state'],
    base: BASE,
    url: page ? page.url() : null,
    viewport: VIEWPORT,
    chrome: CHROME,
    headed: HEADED,
    browserVersion,
    launchMode: session ? session.mode : null,
    startedAt: new Date(started).toISOString(),
    finishedAt,
    durationMs: Date.now() - started,
    error: error || null,
    meta,
    summary: {
      steps: steps.length,
      passedSteps: steps.filter((s) => s.ok).length,
      failedSteps: steps.filter((s) => !s.ok).length,
      checks: checks.length,
      passedChecks: checks.filter((c) => c.ok).length,
      failedChecks: checks.filter((c) => !c.ok).length,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      expectedConsoleErrors: expectedConsoleErrors.length,
      expectedPageErrors: expectedPageErrors.length,
    },
    steps,
    checks,
    shots,
    consoleErrorList: consoleErrors,
    pageErrorList: pageErrors,
    expectedConsoleErrorList: expectedConsoleErrors,
    expectedPageErrorList: expectedPageErrors,
  }
  const file = path.join(ARTIFACTS, 'verify-report-d11b.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('\n报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function shutdown(code) {
  try {
    if (session) await session.close()
  } catch {
    /* ignore */
  }
  process.exit(code)
}

async function main() {
  try {
    session = await launchBrowser({
      chromePath: CHROME,
      headless: !HEADED,
      viewport: VIEWPORT,
      tmpDir: path.join(TMP_DIR, 'd11b-profile'),
    })
    page = session.page
    browserVersion = session.browserInfo ? session.browserInfo.version : null
    meta.launchMode = session.mode
    if (session.viewportApplied === false) meta.viewportAdjusted = true
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      if (/Download the React DevTools|\[vite\]|favicon/i.test(text)) return
      const list = crashMode || /__error-test/.test(page.url()) || /E2E|故意触发/.test(text) ? expectedConsoleErrors : consoleErrors
      list.push({ text, at: new Date().toISOString(), url: page.url() })
    })
    page.on('pageerror', (err) => {
      const message = String(err && err.message ? err.message : err)
      const list = crashMode || /__error-test/.test(page.url()) || /E2E|故意触发/.test(message) ? expectedPageErrors : pageErrors
      list.push({ message, at: new Date().toISOString(), url: page.url() })
    })
  } catch (err) {
    launchError = String(err && err.message ? err.message : err)
    log('浏览器启动失败：' + launchError)
    await writeReport(false, 'launch', launchError)
    await shutdown(2)
  }

  try {
    await defaultTheme('默认主题')
    await themeSwitch('主题切换')
    await themesRender('三主题渲染')
    await responsive('1024 响应式')
    await errorFallback('错误兜底')
    await emptyState('空态与收尾')
  } catch (err) {
    const message = String(err && err.message ? err.message : err)
    await writeReport(false, 'run', message)
    await shutdown(1)
  }

  const ok = checks.every((c) => c.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  await writeReport(ok, ok ? 'done' : 'failed-checks', null)
  await shutdown(ok ? 0 : 1)
}

main().catch(async (err) => {
  log('未捕获异常：' + (err && err.stack ? err.stack : err))
  await writeReport(false, 'fatal', String(err && err.message ? err.message : err))
  await shutdown(1)
})
