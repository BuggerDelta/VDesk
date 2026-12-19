#!/usr/bin/env node
/**
 * VDesk D18 验收脚本 —— 桌面欢迎语 + 今日计划管理：
 *   1) 桌面恢复英文欢迎语 + 时段问候 + 日期（D20 起），今日计划可增删改
 *   2) 今日计划基线：种子 2 条，每行有勾选 / 编辑 / 删除入口
 *   3) 添加计划（回车提交，默认普通优先级）
 *   4) 勾选完成并在刷新后保持
 *   5) 编辑标题与优先级（重要）
 *   6) 删除计划并可通过 toast「撤销」恢复
 *   7) 以重要优先级添加第二条计划
 *   8) 清理测试计划，零 console / pageerror
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d18.mjs
 * 产物：artifacts/verify-report-d18.json、artifacts/d18-*.png；失败诊断 artifacts/failures/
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
const WELCOME = 'Welcome back, VLearner!'
const PLAN_ONE = 'D18测试计划一'
const PLAN_ONE_EDITED = 'D18测试计划一（已编辑）'
const PLAN_TWO = 'D18测试计划二'
const TEST_PREFIX = 'D18测试'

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

function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  let text = ''
  if (detail !== undefined && detail !== null) text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  log('  ' + (ok ? 'OK ' : 'FAIL ') + label + (text ? '（' + text + '）' : ''))
  return entry
}

function slug(text) {
  return String(text).replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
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

async function countLocator(selector) {
  return page.locator(selector).count()
}

async function bodyText() {
  return page.evaluate(() => document.body.innerText || document.body.textContent || '')
}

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
      await page.screenshot({ path: path.join(FAILURES, 'd18-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd18-' + slug(name) + '.json'),
        JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), body: (await bodyText()).slice(0, 4000) }, null, 2),
      )
    } catch {
      /* ignore */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

async function goto(hash) {
  await page.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(500)
}

async function reload() {
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitVisible(page.locator('[data-desk-welcome]'), 20000, '重载后的桌面欢迎语')
  await page.waitForTimeout(600)
}

async function plansToday() {
  return page.evaluate(async () => {
    const mod = await import('/src/core/db/schema.ts')
    const today = new Date().toISOString().slice(0, 10)
    const list = await mod.db.plans.toArray()
    return list
      .filter((p) => p.date === today)
      .map((p) => ({ id: p.id, title: p.title, done: !!p.done, priority: p.priority, source: p.source, date: p.date }))
  })
}

async function waitForPlans(predicate, timeout, label) {
  const limit = timeout || 8000
  const begin = Date.now()
  let last = []
  for (;;) {
    last = await plansToday()
    if (predicate(last)) return last
    if (Date.now() - begin > limit) throw new StepFailure('等待计划状态超时（' + label + '）：当前 ' + JSON.stringify(last))
    await page.waitForTimeout(150)
  }
}

async function waitProgress(text, timeout) {
  const limit = timeout || 8000
  const begin = Date.now()
  for (;;) {
    const value = (await page.textContent('[data-plan-progress]')) || ''
    if (value.indexOf(text) >= 0) return value
    if (Date.now() - begin > limit) throw new StepFailure('等待计划进度文案超时：期望包含「' + text + '」，实际「' + value + '」')
    await page.waitForTimeout(150)
  }
}

function planItem(id) {
  return page.locator('[data-plan-id="' + id + '"]')
}

async function toastVisible(text, timeout) {
  try {
    await page.locator('div[aria-live="polite"]', { hasText: text }).first().waitFor({ state: 'visible', timeout: timeout || 6000 })
    return true
  } catch {
    return false
  }
}

/* -------------------------------- 步骤 -------------------------------- */

async function welcomeStep() {
  const stepName = '桌面欢迎语'
  await step(stepName, async () => {
    await goto('/')
    await waitVisible(page.locator('[data-desk-welcome]'), 20000, '桌面欢迎语')
    const heading = ((await page.textContent('[data-desk-welcome]')) || '').trim()
    check(stepName, '桌面标题为 Welcome back, VLearner!', heading === WELCOME, heading)
    const greeting = ((await page.textContent('[data-desk-greeting]')) || '').trim()
    check(stepName, '恢复时段问候（凌晨好/早上好/中午好/下午好/晚上好，同学）', /(凌晨好|早上好|中午好|下午好|晚上好)，同学/.test(greeting), greeting)
    const dateLine = ((await page.textContent('[data-desk-date]')) || '').trim()
    check(stepName, '欢迎语下方保留日期行', dateLine.length > 0 && /202\d/.test(dateLine), dateLine)
    check(stepName, '桌面时钟格式为 HH:MM:SS', /^\d{2}:\d{2}:\d{2}$/.test(((await page.textContent('[data-desk-clock]')) || '').replace(/\s+/g, '')), await page.textContent('[data-desk-clock]').catch(() => null))
    check(stepName, '时钟为钟面（SVG 表盘）', (await countLocator('[data-desk-clock-face]')) === 1)
    check(stepName, '钟面有时 / 分 / 秒三根指针', (await countLocator('[data-desk-clock-hand]')) === 3, await page.$$eval('[data-desk-clock-hand]', (els) => els.map((el) => el.getAttribute('data-desk-clock-hand'))))
    check(stepName, '无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d18-01-desktop-welcome.png', '桌面欢迎语与可管理的今日计划')
  })
}

async function baselineStep() {
  const stepName = '今日计划基线'
  await step(stepName, async () => {
    await waitVisible(page.locator('[data-plan-section]'), 15000, '今日计划区')
    const list = await plansToday()
    meta.baseline = list.length
    const rows = await countLocator('[data-plan-item]')
    check(stepName, '种子今日计划数量与 DOM 一致', rows === list.length, { db: list.length, dom: rows })
    check(stepName, '每行都有勾选 / 编辑 / 删除入口', (await countLocator('[data-plan-toggle]')) === rows && (await countLocator('[data-plan-edit]')) === rows && (await countLocator('[data-plan-delete]')) === rows, rows)
    check(stepName, '基线计划全部来源 user 且未完成', list.every((p) => p.source === 'user' && !p.done), list)
    await shot('d18-02-plan-baseline.png', '今日计划基线（种子 2 条）')
  })
}

async function addStep() {
  const stepName = '添加计划'
  await step(stepName, async () => {
    const before = await plansToday()
    const priority = page.locator('[data-plan-add-priority]')
    check(stepName, '默认优先级为普通', (await priority.textContent()) === '普通' && (await priority.getAttribute('aria-pressed')) === 'false')
    await page.fill('[data-plan-add-input]', PLAN_ONE)
    await page.press('[data-plan-add-input]', 'Enter')
    const after = await waitForPlans((list) => list.length === before.length + 1 && list.some((p) => p.title === PLAN_ONE), 8000, '添加后 +1')
    const plan = after.find((p) => p.title === PLAN_ONE)
    meta.planOneId = plan.id
    check(stepName, '数据库新增 1 条计划', after.length === before.length + 1, after.length)
    check(stepName, '新计划默认普通优先级、来源 user、未完成', plan.priority === 'normal' && plan.source === 'user' && !plan.done, plan)
    const item = planItem(plan.id)
    await waitVisible(item, 6000, '新增计划行')
    check(stepName, '新计划显示在列表中且未完成', (await item.getAttribute('data-plan-done')) === 'off')
    check(stepName, '新计划标题正确', ((await item.locator('[data-plan-title]').textContent()) || '').trim() === PLAN_ONE)
    check(stepName, '添加后出现 toast「已添加今日计划」', await toastVisible('已添加今日计划'))
    const progress = await waitProgress('/ ' + String(before.length + 1) + ' 已完成', 8000)
    meta.addedProgress = progress
    await shot('d18-03-plan-added.png', '回车添加计划后列表与进度更新')
  })
}

async function toggleStep() {
  const stepName = '勾选完成并刷新保持'
  await step(stepName, async () => {
    const id = meta.planOneId
    const item = planItem(id)
    await item.locator('[data-plan-toggle]').click()
    await waitForPlans((list) => list.some((p) => p.id === id && p.done), 8000, '计划 done=true')
    await page.waitForTimeout(300)
    check(stepName, 'DOM 标记为已完成', (await item.getAttribute('data-plan-done')) === 'on')
    const progress = await waitProgress('1 / ', 8000)
    check(stepName, '进度显示至少 1 条已完成', progress.indexOf('1 / ') === 0, progress)
    await reload()
    const list = await plansToday()
    const plan = list.find((p) => p.id === id)
    check(stepName, '刷新后完成状态保持', !!plan && plan.done === true, plan)
    await waitVisible(planItem(id), 10000, '刷新后的计划行')
    check(stepName, '刷新后 DOM 仍为已完成', (await planItem(id).getAttribute('data-plan-done')) === 'on')
    await shot('d18-04-plan-done.png', '勾选完成后刷新仍保持')
  })
}

async function editStep() {
  const stepName = '编辑计划'
  await step(stepName, async () => {
    const id = meta.planOneId
    const item = planItem(id)
    await item.locator('[data-plan-edit]').click()
    const input = item.locator('[data-plan-edit-input]')
    await waitVisible(input, 6000, '编辑输入框')
    check(stepName, '编辑框带出原标题', (await input.inputValue()) === PLAN_ONE)
    await input.fill(PLAN_ONE_EDITED)
    await item.locator('[data-plan-edit-priority]').click()
    check(stepName, '编辑态可切换为重要', (await item.locator('[data-plan-edit-priority]').getAttribute('aria-pressed')) === 'true')
    await input.press('Enter')
    await waitForPlans((list) => list.some((p) => p.id === id && p.title === PLAN_ONE_EDITED && p.priority === 'high'), 8000, '编辑保存')
    await page.waitForTimeout(300)
    check(stepName, '编辑框已关闭', (await item.locator('[data-plan-edit-input]').count()) === 0)
    check(stepName, '列表显示新标题', ((await item.locator('[data-plan-title]').textContent()) || '').trim() === PLAN_ONE_EDITED)
    check(stepName, '列表显示重要徽标', (await item.locator('[data-plan-badge]').count()) === 1 && ((await item.locator('[data-plan-badge]').textContent()) || '').trim() === '重要')
    await shot('d18-05-plan-edited.png', '编辑标题与优先级后列表更新')
  })
}

async function deleteUndoStep() {
  const stepName = '删除计划与撤销'
  await step(stepName, async () => {
    const id = meta.planOneId
    const before = await plansToday()
    await planItem(id).locator('[data-plan-delete]').click()
    await waitForPlans((list) => list.length === before.length - 1 && !list.some((p) => p.id === id), 8000, '删除计划')
    check(stepName, '删除后列表减少 1 条', true)
    check(stepName, '出现 toast「已删除计划」', await toastVisible('已删除计划'))
    await shot('d18-06-plan-deleted.png', '删除计划后的 toast 与撤销入口')
    await page.locator('div[aria-live="polite"] button', { hasText: '撤销' }).first().click()
    const restored = await waitForPlans((list) => list.length === before.length && list.some((p) => p.id === id), 8000, '撤销恢复')
    const plan = restored.find((p) => p.id === id)
    check(stepName, '撤销后恢复同一条计划', !!plan && plan.title === PLAN_ONE_EDITED && plan.done === true, plan)
    await waitVisible(planItem(id), 6000, '撤销后的计划行')
    check(stepName, '撤销后 DOM 行重新出现', (await planItem(id).count()) === 1)
  })
}

async function importantAddStep() {
  const stepName = '添加重要计划'
  await step(stepName, async () => {
    const before = await plansToday()
    const priority = page.locator('[data-plan-add-priority]')
    await priority.click()
    check(stepName, '优先级切换为重要', (await priority.textContent()) === '重要' && (await priority.getAttribute('aria-pressed')) === 'true')
    await page.fill('[data-plan-add-input]', PLAN_TWO)
    await page.click('[data-plan-add-submit]')
    const after = await waitForPlans((list) => list.length === before.length + 1 && list.some((p) => p.title === PLAN_TWO), 8000, '重要计划添加')
    const plan = after.find((p) => p.title === PLAN_TWO)
    meta.planTwoId = plan.id
    check(stepName, '数据库记录为 high 优先级', plan.priority === 'high', plan)
    const item = planItem(plan.id)
    await waitVisible(item, 6000, '重要计划行')
    check(stepName, '列表显示重要徽标', (await item.locator('[data-plan-badge]').count()) === 1)
    await shot('d18-07-plan-important.png', '以重要优先级添加计划')
  })
}

async function cleanupStep() {
  const stepName = '清理测试计划'
  await step(stepName, async () => {
    const result = await page.evaluate(async (prefix) => {
      const mod = await import('/src/core/db/schema.ts')
      const all = await mod.db.plans.toArray()
      const ids = all.filter((p) => String(p.title || '').indexOf(prefix) === 0).map((p) => p.id)
      if (ids.length > 0) await mod.db.plans.bulkDelete(ids)
      return { removed: ids.length }
    }, TEST_PREFIX)
    meta.cleanup = result
    check(stepName, '测试计划已删除', result.removed >= 2, result)
    await reload()
    const list = await plansToday()
    check(stepName, '回到种子基线数量', list.length === meta.baseline, { now: list.length, baseline: meta.baseline })
    const body = await bodyText()
    check(stepName, '页面不再出现测试计划', body.indexOf(TEST_PREFIX) < 0)
    check(stepName, '清理后无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d18-08-plan-cleanup.png', '清理测试计划后的桌面')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d18',
    mode: 'browser',
    ok,
    phase,
    scope: ['desk-welcome', 'plan-crud'],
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
  const file = path.join(ARTIFACTS, 'verify-report-d18.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('')
  log('报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function run() {
  try {
    session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: path.join(TMP_DIR, 'd18-profile') })
  } catch (err) {
    launchError = err
    const report = await writeReport(false, 'launch', '浏览器启动失败：' + err.message)
    log(JSON.stringify(report.summary))
    process.exit(2)
  }
  page = session.page
  try {
    browserVersion = session.browserInfo && session.browserInfo.version ? session.browserInfo.version : null
  } catch {
    browserVersion = null
  }
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push({ text: msg.text(), at: new Date().toISOString() })
  })
  page.on('pageerror', (err) => {
    pageErrors.push({ text: err.message, stack: err.stack, at: new Date().toISOString() })
  })

  try {
    await welcomeStep()
    await baselineStep()
    await addStep()
    await toggleStep()
    await editStep()
    await deleteUndoStep()
    await importantAddStep()
    await cleanupStep()
  } catch (err) {
    await session.close().catch(() => {})
    const report = await writeReport(false, 'done', String(err && err.message ? err.message : err))
    log(JSON.stringify(report.summary))
    process.exit(1)
  }

  check('收尾', '控制台零 error', consoleErrors.length === 0, consoleErrors.slice(0, 5))
  check('收尾', '页面零 pageerror', pageErrors.length === 0, pageErrors.slice(0, 5))

  const ok = checks.every((c) => c.ok) && steps.every((s) => s.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  const report = await writeReport(ok, 'done')
  await session.close().catch(() => {})
  log(JSON.stringify(report.summary))
  process.exit(ok ? 0 : 1)
}

run()
