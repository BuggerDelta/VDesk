#!/usr/bin/env node
/**
 * VDesk D25 验收脚本 —— 桌面实时钟面（指针钟）：
 *   1) 桌面时钟从数字文本改为 SVG 表盘：12 刻度 + 时 / 分 / 秒三针，界面不再显示数字时间
 *   2) 三针角度与当前时间一致（时 = 30°/时 + 分钟带动，分 = 6°，秒 = 6°），颜色取主题令牌
 *   3) 秒针每秒走动（transform 角度变化）
 *   4) 三套主题自动适配（暖色纸感 / 极简白 / 深色）：表盘、指针、秒针颜色跟随令牌
 *   5) 手机视口（390×844）钟面仍可见且不产生横向溢出
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d25.mjs
 * 产物：artifacts/verify-report-d25.json、artifacts/d25-*.png；失败诊断 artifacts/failures/
 * 退出码：0 = 全部通过且无意外控制台/页面错误；1 = 失败；2 = 浏览器启动失败。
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
const MOBILE = { width: 390, height: 844 }
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = DEFAULT_CHROME

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const meta = {}

let session = null
let page = null
let browserVersion = null
let launchError = null

class StepFailure extends Error {
  constructor(message) {
    super(message)
    this.name = 'StepFailure'
  }
}

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/')
const log = (msg) => console.error(msg)

function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  let text = ''
  if (detail !== undefined && detail !== null) text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  log('  ' + (ok ? 'OK ' : 'FAIL ') + label + (text ? '（' + text + '）' : ''))
  return entry
}

const slug = (text) => String(text).replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
const currentHash = () => page.evaluate(() => location.hash || '')

async function shot(name, note) {
  if (!page) return null
  try {
    await page.waitForTimeout(250)
    const abs = path.join(ARTIFACTS, name)
    await page.screenshot({ path: abs, fullPage: false })
    shots.push({ name, path: rel(abs), note: note || null, url: page.url(), hash: await currentHash(), at: new Date().toISOString() })
    log('  SHOT ' + rel(abs))
    return rel(abs)
  } catch (err) {
    log('  SHOT 失败（' + name + '）：' + err.message)
    return null
  }
}

async function shotElement(name, selector, note) {
  try {
    await page.waitForTimeout(150)
    const abs = path.join(ARTIFACTS, name)
    await page.locator(selector).first().screenshot({ path: abs })
    shots.push({ name, path: rel(abs), note: note || null, kind: 'element', selector, at: new Date().toISOString() })
    log('  SHOT ' + rel(abs))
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
    throw new StepFailure('等待可见超时 ' + timeout + 'ms：' + label + '（' + String(err.message).split(String.fromCharCode(10))[0] + '）')
  }
}

const countLocator = (selector) => page.locator(selector).count()
async function step(name, fn) {
  const entry = { name, ok: false, startedAt: new Date().toISOString() }
  steps.push(entry)
  log('')
  log('▶ ' + name)
  try {
    await fn()
    entry.ok = true
    entry.finishedAt = new Date().toISOString()
  } catch (err) {
    entry.error = String(err && err.message ? err.message : err)
    entry.finishedAt = new Date().toISOString()
    check(name, '步骤执行未抛错', false, entry.error)
    try {
      await page.screenshot({ path: path.join(FAILURES, 'd25-' + slug(name) + '.png') })
      writeFileSync(path.join(FAILURES, 'd25-' + slug(name) + '.json'), JSON.stringify({ step: name, error: entry.error, hash: await currentHash() }, null, 2))
    } catch {
      /* ignore */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

async function gotoDesktop() {
  await page.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' })
  await waitVisible(page.locator('[data-desk-welcome]'), 30000, '桌面欢迎语')
  await waitVisible(page.locator('[data-desk-clock]'), 10000, '桌面钟面')
  await page.waitForTimeout(600)
}

/** 读钟面状态：数字时间、三针角度、颜色、表盘尺寸、非读屏可见文本 */
async function clockState() {
  return page.evaluate(() => {
    const clock = document.querySelector('[data-desk-clock]')
    const face = document.querySelector('[data-desk-clock-face]')
    const value = document.querySelector('[data-desk-clock-value]')
    const handAngle = (name) => {
      const group = document.querySelector('[data-desk-clock-hand="' + name + '"]')
      const match = group ? /rotate\(([-\d.]+)/.exec(group.getAttribute('transform') || '') : null
      return match ? Number(match[1]) : null
    }
    const lineOf = (name) => document.querySelector('[data-desk-clock-hand="' + name + '"] line')
    const faceCircle = face ? face.querySelector('circle') : null
    const handRects = [...document.querySelectorAll('[data-desk-clock-hand]')].map((el) => {
      const box = el.getBoundingClientRect()
      return [Math.round(box.width), Math.round(box.height)]
    })
    // 钟面内除 sr-only 数字以外的文本节点（应为 0 个 → 界面只呈现钟面）
    let visibleText = ''
    if (clock) {
      const walker = document.createTreeWalker(clock, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        if (node.parentElement && node.parentElement.closest('.sr-only')) continue
        visibleText += node.textContent || ''
      }
    }
    const srBox = value ? value.getBoundingClientRect() : null
    const faceBox = face ? face.getBoundingClientRect() : null
    return {
      text: value ? (value.textContent || '').trim() : null,
      ariaLabel: clock ? clock.getAttribute('aria-label') : null,
      title: clock ? clock.getAttribute('title') : null,
      faceCount: document.querySelectorAll('[data-desk-clock-face]').length,
      faceSize: faceBox ? [Math.round(faceBox.width), Math.round(faceBox.height)] : null,
      viewBox: face ? face.getAttribute('viewBox') : null,
      handCount: document.querySelectorAll('[data-desk-clock-hand]').length,
      hands: { hour: handAngle('hour'), minute: handAngle('minute'), second: handAngle('second') },
      handRects,
      colors: {
        faceFill: faceCircle ? getComputedStyle(faceCircle).fill : null,
        faceStroke: faceCircle ? getComputedStyle(faceCircle).stroke : null,
        hourStroke: lineOf('hour') ? getComputedStyle(lineOf('hour')).stroke : null,
        minuteStroke: lineOf('minute') ? getComputedStyle(lineOf('minute')).stroke : null,
        secondStroke: lineOf('second') ? getComputedStyle(lineOf('second')).stroke : null,
      },
      visibleText: visibleText.trim(),
      srOnlyBox: srBox ? [Math.round(srBox.width), Math.round(srBox.height)] : null,
      tickCount: face ? face.querySelectorAll('line').length - 3 : null,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }
  })
}

const parseHms = (text) => {
  const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec((text || '').trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

const norm = (deg) => ((deg % 360) + 360) % 360
const diffAngle = (a, b) => {
  const d = Math.abs(norm(a) - norm(b)) % 360
  return d > 180 ? 360 - d : d
}

async function structureStep() {
  const stepName = '钟面结构（数字改为指针钟）'
  await step(stepName, async () => {
    await gotoDesktop()
    const state = await clockState()
    meta.clock = state.text
    check(stepName, '[data-desk-clock] 存在且可见', (await countLocator('[data-desk-clock]')) === 1)
    check(stepName, '时钟为 SVG 表盘（data-desk-clock-face）', state.faceCount === 1, state.faceCount)
    check(stepName, '表盘直径 40px（header 按钮同高）', !!state.faceSize && state.faceSize[0] === 40 && state.faceSize[1] === 40, state.faceSize)
    check(stepName, '表盘 viewBox 为 0 0 100 100', state.viewBox === '0 0 100 100', state.viewBox)
    check(stepName, '表盘有 12 个刻度', state.tickCount === 12, state.tickCount)
    check(stepName, '钟面有时 / 分 / 秒三根指针', state.handCount === 3 && [state.hands.hour, state.hands.minute, state.hands.second].every((v) => typeof v === 'number'), state.hands)
    check(stepName, '数字时间只保留给读屏（sr-only，界面不显示）', state.visibleText === '' && !!state.text && /^\d{2}:\d{2}:\d{2}$/.test(state.text), { visibleText: state.visibleText, text: state.text, srOnlyBox: state.srOnlyBox })
    check(stepName, '钟面带无障碍标签与悬浮提示', /当前时间 \d{2}:\d{2}:\d{2}/.test(state.ariaLabel || '') && /当前时间 \d{2}:\d{2}:\d{2}/.test(state.title || ''), { ariaLabel: state.ariaLabel, title: state.title })
    await shot('d25-01-desktop-clock.png', '桌面右上角改为指针钟面')
    await shotElement('d25-02-clock-face-light.png', '[data-desk-clock]', '暖色纸感主题下的钟面')
  })
}

async function accuracyStep() {
  const stepName = '指针角度与时间一致'
  await step(stepName, async () => {
    const state = await clockState()
    const hms = parseHms(state.text)
    if (!hms) throw new StepFailure('无法解析时钟数字文本：' + state.text)
    const [h, m, s] = hms
    const expected = {
      hour: (h % 12) * 30 + m * 0.5 + s * (0.5 / 60),
      minute: m * 6 + s * 0.1,
      second: s * 6,
    }
    meta.angles = { actual: state.hands, expected, text: state.text }
    for (const key of ['hour', 'minute', 'second']) {
      const delta = diffAngle(state.hands[key], expected[key])
      check(stepName, key + ' 针角度与时间一致（±2°）', delta <= 2, { actual: state.hands[key], expected: Number(expected[key].toFixed(2)), delta: Number(delta.toFixed(2)) })
    }
    check(stepName, '秒针使用强调色（--accent）', state.colors.secondStroke === 'rgb(194, 87, 31)', state.colors.secondStroke)
    check(stepName, '时 / 分针使用正文色（--ink）', state.colors.hourStroke === 'rgb(34, 31, 26)' && state.colors.minuteStroke === 'rgb(34, 31, 26)', { hour: state.colors.hourStroke, minute: state.colors.minuteStroke })
    check(stepName, '表盘底色 / 边框取主题令牌', state.colors.faceFill === 'rgb(255, 255, 255)' && state.colors.faceStroke === 'rgb(227, 220, 204)', { fill: state.colors.faceFill, stroke: state.colors.faceStroke })
  })
}

async function tickStep() {
  const stepName = '秒针走动'
  await step(stepName, async () => {
    const first = await clockState()
    await page.waitForTimeout(1400)
    const second = await clockState()
    const delta = norm(second.hands.second - first.hands.second)
    meta.tick = { first: first.hands.second, second: second.hands.second, delta }
    check(stepName, '秒针 transform 随时间变化', first.hands.second !== second.hands.second, meta.tick)
    check(stepName, '秒针前进角度约 6°–12°（1.4s）', delta >= 5 && delta <= 14, delta)
    check(stepName, '秒针仍在 0–360° 区间（角度归一化）', [first.hands.second, second.hands.second].every((v) => v >= 0 && v < 360), [first.hands.second, second.hands.second])
  })
}

async function themeStep() {
  const stepName = '三套主题自动适配'
  await step(stepName, async () => {
    const themes = [
      { id: 'dark', note: '深色主题', expect: { face: 'rgb(36, 34, 31)', line: 'rgb(58, 54, 47)', ink: 'rgb(237, 231, 220)', accent: 'rgb(224, 121, 60)' } },
      { id: 'plain', note: '极简白主题', expect: { face: 'rgb(255, 255, 255)', line: 'rgb(229, 231, 235)', ink: 'rgb(31, 41, 51)', accent: 'rgb(37, 99, 235)' } },
      { id: 'paper', note: '暖色纸感主题', expect: { face: 'rgb(255, 255, 255)', line: 'rgb(227, 220, 204)', ink: 'rgb(34, 31, 26)', accent: 'rgb(194, 87, 31)' } },
    ]
    for (const theme of themes) {
      await page.evaluate((id) => { document.documentElement.dataset.theme = id === 'paper' ? '' : id }, theme.id)
      await page.waitForTimeout(350)
      const state = await clockState()
      const ok = state.colors.faceFill === theme.expect.face && state.colors.faceStroke === theme.expect.line && state.colors.hourStroke === theme.expect.ink && state.colors.secondStroke === theme.expect.accent
      check(stepName, theme.note + '下表盘 / 指针颜色跟随令牌', ok, state.colors)
      if (theme.id === 'dark') await shotElement('d25-03-clock-face-dark.png', '[data-desk-clock]', '深色主题下的钟面')
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = '' })
    await page.waitForTimeout(300)
    await shot('d25-04-clock-back-paper.png', '恢复暖色纸感主题后的桌面')
  })
}

async function mobileStep() {
  const stepName = '手机视口'
  await step(stepName, async () => {
    await page.setViewportSize(MOBILE)
    await gotoDesktop()
    const state = await clockState()
    const box = await page.locator('[data-desk-clock]').boundingBox()
    meta.mobile = { clock: state.text, box, overflow: state.overflow, faceSize: state.faceSize }
    check(stepName, '手机端钟面可见且为 40px', !!box && box.width >= 40 && state.faceSize?.[0] === 40, { box, faceSize: state.faceSize })
    check(stepName, '手机端钟面在首屏内（顶部区域）', !!box && box.y < 320, box ? Math.round(box.y) : null)
    check(stepName, '手机端无横向溢出', state.overflow === false, state.overflow)
    await shot('d25-05-mobile-clock.png', '390×844 手机视口下的钟面')
    await page.setViewportSize(VIEWPORT)
    await page.waitForTimeout(300)
    await shot('d25-06-desktop-restored.png', '恢复桌面视口')
  })
}

async function main() {
  try {
    session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
  } catch (err) {
    launchError = String(err && err.message ? err.message : err)
    log('浏览器启动失败：' + launchError)
    writeFileSync(path.join(ARTIFACTS, 'verify-report-d25.json'), JSON.stringify({ ok: false, phase: 'launch', error: launchError }, null, 2))
    process.exit(2)
  }
  browserVersion = session.browser?.version?.() || null
  if (session.mode === 'launch') await session.context.addInitScript(() => {}).catch(() => {})
  page = session.page
  page.setDefaultTimeout(15000)
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err)))
  meta.browser = browserVersion
  meta.base = BASE

  try {
    await structureStep()
    await accuracyStep()
    await tickStep()
    await themeStep()
    await mobileStep()
  } catch (err) {
    log('中止：' + String(err && err.message ? err.message : err))
  } finally {
    try {
      await session.close()
    } catch {
      /* ignore */
    }
  }

  const failedChecks = checks.filter((c) => !c.ok)
  const ok = failedChecks.length === 0 && consoleErrors.length === 0 && pageErrors.length === 0 && steps.length > 0 && steps.every((s) => s.ok)
  const report = {
    ok,
    phase: ok ? 'done' : 'failed',
    scope: ['desk-clock'],
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    summary: {
      ok,
      steps: steps.length + '/' + steps.length,
      passedSteps: steps.filter((s) => s.ok).length + '/' + steps.length,
      checks: checks.filter((c) => c.ok).length + '/' + checks.length,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
    },
    steps,
    checks,
    shots,
    consoleErrors,
    pageErrors,
    meta,
    browser: browserVersion,
  }
  writeFileSync(path.join(ARTIFACTS, 'verify-report-d25.json'), JSON.stringify(report, null, 2))
  log('')
  log('结果：' + (ok ? 'PASS' : 'FAIL') + ' · 步骤 ' + report.summary.passedSteps + ' · 检查 ' + report.summary.checks + ' · console ' + consoleErrors.length + ' · pageerror ' + pageErrors.length)
  log('报告：artifacts/verify-report-d25.json')
  process.exit(ok ? 0 : 1)
}

main().catch((err) => {
  log('未捕获错误：' + err)
  process.exit(1)
})
