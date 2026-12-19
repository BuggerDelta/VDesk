#!/usr/bin/env node
/**
 * VDesk D13 验收脚本 —— 大数据量虚拟列表与滚动性能：
 *   1) 小目录不启用虚拟滚动（DOM 完整、data-virtualized="false"）
 *   2) 1000 个文件时网格视图启用虚拟滚动：只渲染视口附近的行（< 120 个节点）
 *   3) 网格滚到底部仍能看到第 1000 个文件（虚拟滚动内容正确）
 *   4) 网格滚动流畅：连续滚动 700ms，长帧（> 32ms）不超过 2 帧
 *   5) 列表视图同样虚拟化：只渲染视口行，滚到底部可见第 1000 条
 *   6) 列表滚动流畅：长帧不超过 2 帧
 *   7) 虚拟行交互不回归：点击行可选中（aria-selected）
 *   8) 清理测试数据后回到小目录非虚拟路径，零控制台错误
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 测试数据直接写入 IndexedDB（nodes 表，id 前缀 seed-d13-），结束务必清理。
 *
 * 用法：
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d13.mjs
 *   VDESK_HEADED=1 node scripts/verify-d13.mjs
 *
 * 产物：artifacts/verify-report-d13.json、artifacts/d13-*.png；失败诊断 artifacts/failures/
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
const SEED_COUNT = 1000
const SEED_PREFIX = 'seed-d13-'
const VIRTUAL_THRESHOLD = 120
const MAX_LONG_FRAMES = 2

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
      await page.screenshot({ path: path.join(FAILURES, 'd13-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd13-' + slug(name) + '.json'),
        JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), body: (await bodyText()).slice(0, 4000) }, null, 2),
      )
    } catch {
      /* 失败诊断尽力而为 */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

/* --------------------------- 页面与数据工具 --------------------------- */

async function gotoResource() {
  await page.goto(BASE + '/#/resource', { waitUntil: 'domcontentloaded' })
  await waitVisible(page.locator('[data-file-explorer]'), 20000, '资料夹页面')
  await page.waitForTimeout(700)
}

async function seedFiles(count) {
  return page.evaluate(
    async ([prefix, total]) => {
      const { db } = await import('/src/core/db/schema.ts')
      const now = Date.now()
      const rows = Array.from({ length: total }, (_, i) => ({
        id: prefix + i,
        scope: 'resource',
        parentId: 'root:resource',
        kind: 'file',
        name: '批量文件 ' + String(i + 1).padStart(4, '0') + '.txt',
        mime: 'text/plain',
        size: 1024 + i,
        text: 'D13 批量测试文件 ' + (i + 1),
        createdAt: now - i * 1000,
        updatedAt: now - i * 1000,
        order: 100000 + i,
      }))
      await db.nodes.bulkPut(rows)
      return rows.length
    },
    [SEED_PREFIX, count],
  )
}

async function cleanupSeeds() {
  try {
    return await page.evaluate(
      async ([prefix, total]) => {
        const { db } = await import('/src/core/db/schema.ts')
        const ids = Array.from({ length: total }, (_, i) => prefix + i)
        await db.nodes.bulkDelete(ids)
        return ids.length
      },
      [SEED_PREFIX, SEED_COUNT],
    )
  } catch (err) {
    log('  清理测试数据失败：' + err.message)
    return 0
  }
}

/** 当前列表容器与虚拟化状态 */
async function gridStats() {
  return page.evaluate(() => {
    const el = document.querySelector('[data-marquee-container]')
    const list = document.querySelector('[data-virtualized]')
    return {
      virtualized: list ? list.getAttribute('data-virtualized') : null,
      virtualTotal: list ? list.getAttribute('data-virtual-total') : null,
      columns: document.querySelector('[data-virtual-columns]')?.getAttribute('data-virtual-columns') || null,
      rows: document.querySelectorAll('[data-virtual-row]').length,
      rendered: document.querySelectorAll('[data-node-id]').length,
      scrollHeight: el ? el.scrollHeight : 0,
      clientHeight: el ? el.clientHeight : 0,
      scrollTop: el ? el.scrollTop : 0,
    }
  })
}

async function scrollToBottom(settle = 500) {
  await page.evaluate(() => {
    const el = document.querySelector('[data-marquee-container]')
    if (el) el.scrollTop = el.scrollHeight
  })
  await page.waitForTimeout(settle)
}

async function renderedNames() {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-node-id]')].map((el) => el.getAttribute('title') || el.textContent || ''),
  )
}

/** 连续滚动 700ms，统计帧间隔 */
async function measureScroll() {
  return page.evaluate(async () => {
    const el = document.querySelector('[data-marquee-container]')
    el.scrollTop = 0
    await new Promise((r) => requestAnimationFrame(r))
    const frames = []
    let last = performance.now()
    const start = last
    await new Promise((resolve) => {
      const tick = () => {
        const now = performance.now()
        frames.push(now - last)
        last = now
        el.scrollTop += 40
        if (now - start < 700) requestAnimationFrame(tick)
        else resolve()
      }
      requestAnimationFrame(tick)
    })
    const long = frames.filter((f) => f > 32).length
    const avg = frames.length ? frames.reduce((a, b) => a + b, 0) / frames.length : 0
    return { frames: frames.length, avg: Number(avg.toFixed(2)), long, max: Number(Math.max(...frames).toFixed(2)), scrollTop: el.scrollTop }
  })
}

/* ------------------------------- 步骤 ------------------------------- */

let baseCount = 0

async function smallDirNotVirtual(stepName) {
  await step('小目录不启用虚拟滚动（基线）', async () => {
    await gotoResource()
    const stats = await gridStats()
    baseCount = stats.rendered
    check(stepName, '列表视图/网格视图存在', stats.virtualized !== null, stats.virtualized)
    check(stepName, '小目录 data-virtualized="false"', stats.virtualized === 'false', stats.virtualized)
    check(stepName, '小目录 DOM 完整渲染', stats.rendered > 0 && stats.rendered < VIRTUAL_THRESHOLD, stats.rendered)
    check(stepName, '小目录无虚拟行容器', stats.rows === 0, stats.rows)
    await shot('d13-01-small-dir.png', '小目录：不虚拟化，DOM 完整')
  })
}

async function gridVirtual(stepName) {
  await step('1000 个文件时网格虚拟化', async () => {
    const seeded = await seedFiles(SEED_COUNT)
    meta.seeded = seeded
    check(stepName, '写入 1000 条测试文件', seeded === SEED_COUNT, seeded)
    await gotoResource()
    const stats = await gridStats()
    check(stepName, '网格 data-virtualized="true"', stats.virtualized === 'true', stats.virtualized)
    check(stepName, '虚拟列表总数 = 基线 + 1000', String(Number(stats.virtualTotal)) === String(baseCount + SEED_COUNT), stats.virtualTotal + ' vs ' + (baseCount + SEED_COUNT))
    check(stepName, '只渲染视口附近的行（< ' + VIRTUAL_THRESHOLD + '）', stats.rendered > 0 && stats.rendered < VIRTUAL_THRESHOLD, stats.rendered)
    check(stepName, '网格列数计算正确（>= 1）', Number(stats.columns) >= 1, stats.columns)
    check(stepName, '滚动高度覆盖全部行', stats.scrollHeight > 10000, stats.scrollHeight)
    check(stepName, '虚拟滚动大幅减少 DOM 节点', stats.rendered < stats.scrollHeight / 200, { rendered: stats.rendered, scrollHeight: stats.scrollHeight })
    await shot('d13-02-grid-virtual-top.png', '1000 个文件：网格虚拟化（顶部）')

    await scrollToBottom()
    const names = await renderedNames()
    const bottom = await gridStats()
    check(stepName, '滚到底部仍渲染有限行', bottom.rendered < VIRTUAL_THRESHOLD, bottom.rendered)
    check(stepName, '滚到底部可见第 1000 个文件', names.some((n) => n.includes('1000')), names.slice(-3))
    await shot('d13-03-grid-virtual-bottom.png', '1000 个文件：网格虚拟化（底部，第 1000 条）')
  })
}

async function gridPerf(stepName) {
  await step('网格滚动流畅（无长帧）', async () => {
    await page.evaluate(() => {
      const el = document.querySelector('[data-marquee-container]')
      if (el) el.scrollTop = 0
    })
    await page.waitForTimeout(200)
    const perf = await measureScroll()
    meta.gridPerf = perf
    check(stepName, '滚动期间有持续绘制（帧数 >= 30）', perf.frames >= 30, perf)
    check(stepName, '平均帧间隔 < 32ms', perf.avg < 32, perf.avg)
    check(stepName, '长帧（> 32ms）<= ' + MAX_LONG_FRAMES, perf.long <= MAX_LONG_FRAMES, perf.long)
    check(stepName, '最长帧 < 100ms', perf.max < 100, perf.max)
  })
}

async function listVirtual(stepName) {
  await step('列表视图同样虚拟化', async () => {
    await page.locator('button[aria-label="列表视图"]').click()
    await page.waitForTimeout(700)
    const stats = await gridStats()
    check(stepName, '列表 data-virtualized="true"', stats.virtualized === 'true', stats.virtualized)
    check(stepName, '只渲染视口行（< ' + VIRTUAL_THRESHOLD + '）', stats.rendered > 0 && stats.rendered < VIRTUAL_THRESHOLD, stats.rendered)
    check(stepName, '列表滚动高度覆盖全部行', stats.scrollHeight > 20000, stats.scrollHeight)
    await shot('d13-04-list-virtual-top.png', '1000 条：列表视图虚拟化（顶部）')

    await scrollToBottom()
    const names = await renderedNames()
    const bottom = await gridStats()
    check(stepName, '列表滚到底部仍渲染有限行', bottom.rendered < VIRTUAL_THRESHOLD, bottom.rendered)
    check(stepName, '列表滚到底部可见第 1000 条', names.some((n) => n.includes('1000')), names.slice(-3))
    await shot('d13-05-list-virtual-bottom.png', '1000 条：列表视图虚拟化（底部）')
  })
}

async function listPerf(stepName) {
  await step('列表滚动流畅（无长帧）', async () => {
    await page.evaluate(() => {
      const el = document.querySelector('[data-marquee-container]')
      if (el) el.scrollTop = 0
    })
    await page.waitForTimeout(200)
    const perf = await measureScroll()
    meta.listPerf = perf
    check(stepName, '列表滚动期间有持续绘制（帧数 >= 30）', perf.frames >= 30, perf)
    check(stepName, '列表平均帧间隔 < 32ms', perf.avg < 32, perf.avg)
    check(stepName, '列表长帧（> 32ms）<= ' + MAX_LONG_FRAMES, perf.long <= MAX_LONG_FRAMES, perf.long)
    check(stepName, '列表最长帧 < 100ms', perf.max < 100, perf.max)
  })
}

async function virtualRowInteraction(stepName) {
  await step('虚拟行点击选中不回归', async () => {
    await page.evaluate(() => {
      const el = document.querySelector('[data-marquee-container]')
      if (el) el.scrollTop = 0
    })
    await page.waitForTimeout(300)
    const first = page.locator('[data-node-id]').first()
    await first.click()
    await page.waitForTimeout(200)
    const selected = await first.getAttribute('aria-selected')
    check(stepName, '点击虚拟行后 aria-selected="true"', selected === 'true', selected)
    const selectedCount = await page.locator('[data-node-id][aria-selected="true"]').count()
    check(stepName, '仅选中被点击的行', selectedCount === 1, selectedCount)
  })
}

async function cleanupAndRestore(stepName) {
  await step('清理测试数据并回到非虚拟路径', async () => {
    const removed = await cleanupSeeds()
    check(stepName, '测试数据已清理', removed === SEED_COUNT, removed)
    await gotoResource()
    const stats = await gridStats()
    check(stepName, '清理后 data-virtualized="false"', stats.virtualized === 'false', stats.virtualized)
    check(stepName, '清理后条目数回到基线', stats.rendered === baseCount, stats.rendered + ' vs ' + baseCount)
    check(stepName, '无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d13-06-cleanup.png', '清理后：回到小目录非虚拟路径')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d13',
    mode: 'browser',
    ok,
    phase,
    scope: ['file-grid-virtual', 'file-list-virtual', 'scroll-perf', 'small-dir-nonvirtual'],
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
    },
    steps,
    checks,
    shots,
    consoleErrorList: consoleErrors,
    pageErrorList: pageErrors,
  }
  const file = path.join(ARTIFACTS, 'verify-report-d13.json')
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
      tmpDir: path.join(TMP_DIR, 'd13-profile'),
    })
    page = session.page
    browserVersion = session.browserInfo ? session.browserInfo.version : null
    meta.launchMode = session.mode
    if (session.viewportApplied === false) meta.viewportAdjusted = true
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      if (/Download the React DevTools|\[vite\]|favicon/i.test(text)) return
      consoleErrors.push({ text, at: new Date().toISOString(), url: page.url() })
    })
    page.on('pageerror', (err) => {
      pageErrors.push({ message: String(err && err.message ? err.message : err), at: new Date().toISOString(), url: page.url() })
    })
  } catch (err) {
    launchError = String(err && err.message ? err.message : err)
    log('浏览器启动失败：' + launchError)
    await writeReport(false, 'launch', launchError)
    await shutdown(2)
  }

  try {
    await smallDirNotVirtual('小目录基线')
    await gridVirtual('网格虚拟化')
    await gridPerf('网格滚动性能')
    await listVirtual('列表虚拟化')
    await listPerf('列表滚动性能')
    await virtualRowInteraction('虚拟行交互')
    await cleanupAndRestore('清理与恢复')
  } catch (err) {
    await cleanupSeeds()
    const failedPhase = steps.find((s) => !s.ok)?.name || 'unknown'
    const message = '阶段失败：' + failedPhase + ' —— ' + String(err && err.message ? err.message : err)
    await writeReport(false, 'run', message)
    await shutdown(1)
  }

  const ok = checks.every((c) => c.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  await writeReport(ok, ok ? 'done' : 'failed-checks', null)
  await shutdown(ok ? 0 : 1)
}

main().catch(async (err) => {
  log('未捕获异常：' + (err && err.stack ? err.stack : err))
  try {
    if (page) await cleanupSeeds()
  } catch {
    /* ignore */
  }
  await writeReport(false, 'fatal', String(err && err.message ? err.message : err))
  await shutdown(1)
})
