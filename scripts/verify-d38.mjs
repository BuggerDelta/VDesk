#!/usr/bin/env node
/**
 * VDesk 0.3.8 浏览器验收脚本（时间管理迁移 + 错题间隔 + 填空内联空 + 打印分页）
 *
 * 用法：VDESK_URL=http://127.0.0.1:5173 node scripts/verify-d38.mjs  （需先 npm run dev，仅对 dev 服务器）
 * 输出：artifacts/verify-report-d38.json + artifacts/d38-*.png + artifacts/d38-print-long.pdf
 *
 * 覆盖：
 * A 首页欢迎语 / 结构（快捷功能区已被时间管理替代）
 * B 今日计划：快速添加、重要切换、完成、撤销、编辑、删除、高级新建（时间充裕后延 → 每周计划日期）
 * C 可用时间：分区固定额度、工作日/节假日切换、加时间、清空/离开、分区增删改
 * D 设置：专注单项 / 多项并进、每周工作日与节假日、自定义日期覆盖
 * E 每周计划区、还可以干（一键加入）、最近打开
 * F 试卷 / 笔记 / 错题页面「加入计划」按钮
 * G 错题复习间隔：当天 → 1/3/7/14/30 天
 * H 填空题内联空、空宽、插入占位符、预览横线、答题回填
 * I 打印试卷多页分页（长卷 > 1 页、短卷 1 页）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const FAILURES = path.join(ARTIFACTS, 'failures')
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
fs.mkdirSync(ARTIFACTS, { recursive: true })
fs.mkdirSync(FAILURES, { recursive: true })
fs.mkdirSync(TMP_DIR, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const VIEWPORT = { width: 1440, height: 900 }
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = process.env.CHROME_PATH || DEFAULT_CHROME
const SHOT_PREFIX = 'd38'
const SCOPE = ['A 首页欢迎与结构', 'B 今日计划与撤销', 'C 可用时间与分区', 'D 设置模式与工作日节假日', 'E 每周计划与还可以干', 'F 加入计划按钮', 'G 错题复习间隔', 'H 填空内联空与空宽', 'I 打印分页']

let session = null
let page = null
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const startedAt = Date.now()
const startedAtISO = new Date().toISOString()
const meta = { seed: null }

function rel(file) { return path.relative(ROOT, file).replace(/\\/g, '/') }
function log(message) { console.log(String(message)) }
function slug(text) { return String(text).replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'step' }
function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  const suffix = detail === undefined ? '' : '「' + JSON.stringify(detail).slice(0, 300) + '」'
  log('  ' + (ok ? '[PASS]' : '[FAIL]') + ' ' + label + suffix)
  return ok
}
async function shot(name, note) {
  await page.waitForTimeout(200)
  const file = path.join(ARTIFACTS, SHOT_PREFIX + '-' + name + '.png')
  await page.screenshot({ path: file, fullPage: false })
  shots.push({ name, note, file: rel(file) })
  log('  shot ' + rel(file) + (note ? ' — ' + note : ''))
}
async function step(name, fn) {
  const entry = { name, status: 'running', startedAt: new Date().toISOString() }
  steps.push(entry)
  log('')
  log('> ' + name)
  try {
    await fn()
    entry.status = 'passed'
    entry.finishedAt = new Date().toISOString()
    log('OK ' + name)
  } catch (error) {
    entry.status = 'failed'
    entry.error = error instanceof Error ? (error.stack || error.message) : String(error)
    entry.finishedAt = new Date().toISOString()
    try {
      const file = path.join(FAILURES, SHOT_PREFIX + '-' + slug(name) + '.png')
      await page.screenshot({ path: file, fullPage: true })
      entry.failureShot = rel(file)
    } catch {}
    log('FAIL ' + name + ': ' + (error instanceof Error ? error.message : String(error)))
    throw error
  }
}
async function gotoHash(hash) {
  await page.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(250)
}
async function waitText(text, timeout) {
  try {
    await page.waitForFunction((value) => (document.body.innerText || '').indexOf(value) >= 0, text, { timeout: timeout || 12000 })
    return true
  } catch { return false }
}
function parseDuration(text) {
  let minutes = 0
  const h = /(\d+)\s*小时/.exec(text || '')
  const m = /(\d+)\s*分钟/.exec(text || '')
  if (h) minutes += Number(h[1]) * 60
  if (m) minutes += Number(m[1])
  return minutes
}
function countPdfPages(buf) {
  const text = buf.toString('latin1')
  const matches = text.match(/\/Type\s*\/Page\b/g)
  return matches ? matches.length : 0
}
async function dbEval(fn, arg) { return page.evaluate(fn, arg) }

async function clickPlanTab(key) {
  const nav = page.locator('[data-plan-nav="' + key + '"]:visible')
  if (await nav.count()) await nav.first().click()
  else await page.locator('[data-plan-tab="' + key + '"]:visible').first().click()
  await page.waitForTimeout(400)
}
async function studyPlanStats() {
  return dbEval(async () => {
    const db = (await import('/src/core/db/schema.ts')).db
    const sched = await import('/src/core/study/schedule.ts')
    const cap = await import('/src/core/study/capacity.ts')
    const time = await import('/src/core/study/time.ts')
    const repo = await import('/src/core/study/repo.ts')
    const prefs = await repo.loadStudyPrefs()
    const now = Date.now()
    const todayKey = time.logicalDayKey(now)
    const [tasks, zones, windows, usageRow] = await Promise.all([db.studyTasks.toArray(), db.studyZones.toArray(), db.studyWindows.toArray(), db.studyUsage.get(todayKey)])
    const plan = sched.buildPlan({ tasks, zones, windows, usage: usageRow ?? cap.createEmptyUsage(todayKey), now, calendar: prefs.calendar, mode: prefs.planningMode })
    const items = sched.timelineItems(plan)
    return { mode: prefs.planningMode, scheduled: items.map((i) => ({ title: i.task.title, startAt: i.startAt, endAt: i.endAt, minutes: i.scheduledMinutes })) }
  })
}

async function main() {
  session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
  meta.browserVersion = session.browserInfo ? (session.browserInfo.Browser || '') : ''
  page = session.page
  page.setDefaultTimeout(20000)
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|DevTools/i.test(m.text())) consoleErrors.push({ text: m.text(), location: m.location() }) })
  page.on('pageerror', (e) => pageErrors.push({ message: e.message }))

  await gotoHash('/')
  await page.waitForSelector('[data-desk-welcome]', { timeout: 30000 })
  const todayKey = await dbEval(async () => { const t = await import('/src/core/study/time.ts'); return t.logicalDayKey(Date.now()) })
  meta.todayKey = todayKey

  // ---------------------------------------------------------------- A
  await step('A 首页欢迎与结构', async () => {
    const welcome = ((await page.textContent('[data-desk-welcome]')) || '').trim()
    check('A', '欢迎语为「Welcome Back, VLearners!」', welcome === 'Welcome Back, VLearners!', welcome)
    const greetingText = ((await page.textContent('[data-desk-greeting]')) || '').trim()
    const dateText = ((await page.textContent('[data-desk-date]')) || '').trim()
    check('A', '问候语与日期存在', /同学/.test(greetingText) && /\d{4} 年 \d{1,2} 月 \d{1,2} 日/.test(dateText), { greetingText, dateText })
    const clockA = (await page.textContent('[data-desk-clock-value]')) || ''
    await page.waitForTimeout(1300)
    const clockB = (await page.textContent('[data-desk-clock-value]')) || ''
    check('A', '时钟每秒走动（HH:mm:ss）', /^\d{2}:\d{2}:\d{2}$/.test(clockA) && clockA !== clockB, { clockA, clockB })
    const body = await page.evaluate(() => document.body.innerText || '')
    check('A', '旧快捷功能区已移除（不再显示「学习概览 / 今日计划」磁贴）', !body.includes('学习概览'), '')
    const homeSections = await page.evaluate(() => ['[data-study-hero]', '[data-study-today-summary]', '[data-plan-section]', '[data-study-maybe-section]'].map((s) => [s, !!document.querySelector(s)]))
    check('A', '首页包含开干 Hero / 今日概况 / 今日计划 / 还可以干', homeSections.every((s) => s[1]), homeSections)
    const homeOnly = await page.evaluate(() => ['[data-study-time-section]', '[data-study-week-section]', '[data-study-new-task]', '[data-plan-page]'].map((s) => [s, !!document.querySelector(s)]))
    check('A', '首页不再包含时间配置 / 每周计划 / 旧新建任务按钮 / 计划页容器', homeOnly.every((s) => !s[1]), homeOnly)
    check('A', '首页右上角不再有「新建任务 / 新建资料 / 新建试卷」按钮', (await page.locator('button', { hasText: '新建资料' }).count()) === 0 && (await page.locator('button', { hasText: '新建试卷' }).count()) === 0 && (await page.locator('button', { hasText: '新建任务' }).count()) === 0, '')
    check('A', '首页已去掉一句话指挥 AI 输入条', (await page.locator('input[placeholder*="一句话指挥 AI"]').count()) === 0, '')
    await shot('01-home', '新首页「Welcome Back, VLearners!」')
    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-page]', { timeout: 15000 })
    const planSections = await page.evaluate(() => ['[data-plan-page]', '[data-workbench]', '[data-workbench-hero]', '[data-workbench-zones]', '[data-workbench-timeline]', '[data-plan-new-task]', '[data-plan-nav="workbench"]'].map((s) => [s, !!document.querySelector(s)]))
    check('A', '计划页为 Clockie 工作台：顶栏新建任务 + 侧边导航 + Hero/分区/今日排程', planSections.every((s) => s[1]), planSections)
    const views = { tasks: '[data-plan-tasks-view]', zones: '[data-plan-zones-view]', review: '[data-plan-review]', settings: '[data-plan-settings-view]', workbench: '[data-workbench]' }
    const seenViews = {}
    for (const [key, sel] of Object.entries(views)) { await clickPlanTab(key); seenViews[key] = (await page.locator(sel).count()) > 0 }
    check('A', '计划页五个页签（工作台 / 任务 / 分区 / 回顾 / 设置）均可切换', Object.values(seenViews).every(Boolean), seenViews)
    await shot('01b-plan', '计划页（Clockie 工作台）')
    await gotoHash('/')
    await page.waitForSelector('[data-desk-welcome]', { timeout: 15000 })
    await page.keyboard.press('Control+j')
    await page.waitForFunction(() => location.hash.indexOf('/assistant') >= 0, null, { timeout: 10000 })
    check('A', 'Ctrl+J 仍可跳转到 AI 助手页', (await page.evaluate(() => location.hash)).indexOf('/assistant') >= 0, await page.evaluate(() => location.hash))
    await gotoHash('/')
    await page.waitForSelector('[data-plan-section]', { timeout: 15000 })
  })

  // ---------------------------------------------------------------- B
  await step('B 今日计划：快速添加 / 重要 / 完成 / 撤销 / 编辑 / 删除', async () => {
    const before = await page.locator('[data-plan-item]').count()
    await page.fill('[data-plan-add-input]', 'd38 快速任务')
    await page.press('[data-plan-add-input]', 'Enter')
    const item = page.locator('[data-plan-item]', { hasText: 'd38 快速任务' })
    await item.first().waitFor({ state: 'visible', timeout: 10000 })
    const after = await page.locator('[data-plan-item]').count()
    check('B', '回车快速添加任务进入今日计划', after === before + 1, { before, after })
    const badge = ((await item.first().locator('[data-plan-badge]').textContent()) || '').trim()
    check('B', '快速添加默认重要程度为「中」（数据库 medium）', badge === '中' && (await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = (await db.studyTasks.toArray()).find((x) => x.title === 'd38 快速任务'); return row && row.importance })) === 'medium', badge)
    check('B', '新任务计划日期为今天（数据库）', await dbEval(async (t) => { const db = (await import('/src/core/db/schema.ts')).db; const row = (await db.studyTasks.toArray()).find((x) => x.title === 'd38 快速任务'); return row && row.plannedDate === t && row.status === 'todo' }, todayKey))
    const prioBtn = page.locator('[data-plan-add-priority]')
    await prioBtn.click()
    const prioText = ((await prioBtn.textContent()) || '').trim()
    check('B', '重要程度开关切换为「重要」', prioText === '重要' && (await prioBtn.getAttribute('aria-pressed')) === 'true', prioText)
    await page.fill('[data-plan-add-input]', 'd38 重要任务')
    await page.click('[data-plan-add-submit]')
    const itemHigh = page.locator('[data-plan-item]', { hasText: 'd38 重要任务' })
    await itemHigh.first().waitFor({ state: 'visible', timeout: 10000 })
    const badgeHigh = ((await itemHigh.first().locator('[data-plan-badge]').textContent()) || '').trim()
    check('B', '开启「重要」后新增任务重要程度为「高」（数据库 high）', badgeHigh === '高' && (await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = (await db.studyTasks.toArray()).find((x) => x.title === 'd38 重要任务'); return row && row.importance })) === 'high', badgeHigh)
    check('B', '快速添加后输入框清空、重要开关复位', (await page.inputValue('[data-plan-add-input]')) === '' && ((await prioBtn.textContent()) || '').trim() === '普通', '')
    const progressBefore = (await page.textContent('[data-plan-progress]')) || ''
    await item.first().locator('[data-plan-toggle]').click()
    await page.waitForFunction(() => { const el = document.querySelector('[data-study-done-today]'); return el && el.innerText.includes('d38 快速任务') }, null, { timeout: 10000 })
    check('B', '点击勾选后任务进入「今日已完成」并从待办移除', (await page.locator('[data-plan-item]', { hasText: 'd38 快速任务' }).count()) === 0 && (await page.locator('[data-study-done-today]').innerText()).includes('d38 快速任务'), '')
    const progressAfter = (await page.textContent('[data-plan-progress]')) || ''
    check('B', '完成进度计数更新', progressBefore.trim() !== progressAfter.trim(), { before: progressBefore.trim(), after: progressAfter.trim() })
    const doneDb = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = (await db.studyTasks.toArray()).find((x) => x.title === 'd38 快速任务'); return { status: row && row.status, doneAt: row && row.doneAt } })
    check('B', '数据库任务状态变为 done', doneDb.status === 'done' && !!doneDb.doneAt, doneDb)
    await page.locator('[data-study-undo]').first().click()
    await page.waitForFunction(() => { const el = document.querySelector('[data-study-done-today]'); return !el || !el.innerText.includes('d38 快速任务') }, null, { timeout: 10000 })
    check('B', '撤销后任务恢复待办', (await page.locator('[data-plan-item]', { hasText: 'd38 快速任务' }).count()) === 1 && (await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = (await db.studyTasks.toArray()).find((x) => x.title === 'd38 快速任务'); return row && row.status })) === 'todo', '')
    // 编辑
    await item.first().locator('[data-plan-edit]').click()
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 10000 })
    check('B', '编辑弹层回填任务名称', (await page.inputValue('[role="dialog"] [data-study-task-title]')) === 'd38 快速任务', '')
    await page.fill('[role="dialog"] [data-study-task-title]', 'd38 快速任务（已编辑）')
    await page.locator('[role="dialog"] select').nth(1).selectOption('critical')
    await page.click('[role="dialog"] [data-study-task-save]')
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-study-task-title]'), null, { timeout: 10000 })
    const edited = page.locator('[data-plan-item]', { hasText: 'd38 快速任务（已编辑）' })
    await edited.first().waitFor({ state: 'visible', timeout: 10000 })
    const editedBadge = ((await edited.first().locator('[data-plan-badge]').textContent()) || '').trim()
    check('B', '编辑保存后标题与重要程度更新', editedBadge === '紧急', editedBadge)
    // 删除
    await edited.first().locator('[data-plan-delete]').click()
    await page.waitForSelector('[data-confirm-ok]', { timeout: 10000 })
    await page.click('[data-confirm-ok]')
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('[data-plan-item]')).some((el) => el.innerText.includes('d38 快速任务（已编辑）')), null, { timeout: 10000 })
    check('B', '删除（确认弹层）后任务消失', (await page.locator('[data-plan-item]', { hasText: 'd38 快速任务（已编辑）' }).count()) === 0, '')
    await shot('02-plan', '今日计划操作后')
  })

  await step('B2 高级新建任务（时间充裕自动后延）与每周计划', async () => {
    const hard = new Date(Date.now() + 30 * 3600000)
    hard.setMinutes(0, 0, 0)
    const pad = (n) => String(n).padStart(2, '0')
    const hardVal = hard.getFullYear() + '-' + pad(hard.getMonth() + 1) + '-' + pad(hard.getDate()) + 'T' + pad(hard.getHours()) + ':' + pad(hard.getMinutes())
    const hardDay = await dbEval(async (ms) => { const t = await import('/src/core/study/time.ts'); return t.logicalDayKey(ms) }, hard.getTime())
    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-page] [data-plan-new-task]', { timeout: 15000 })
    await page.locator('[data-plan-new-task]:visible').first().click()
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 10000 })
    await page.fill('[role="dialog"] [data-study-task-title]', 'd38 时间充裕任务')
    const dlg = page.locator('[role="dialog"]')
    await dlg.locator('label', { hasText: '预估时间' }).locator('input').fill('30')
    await dlg.locator('label', { hasText: '重要程度' }).locator('select').selectOption('low')
    await dlg.locator('label', { hasText: '所属分区' }).locator('select').selectOption('zone-study')
    // 安排日期：清空
    const clearDate = dlg.locator('label', { hasText: '安排日期' }).locator('button', { hasText: '清空' })
    if (await clearDate.count()) await clearDate.click()
    await dlg.locator('button', { hasText: '时间充裕时自动后延' }).click()
    await dlg.locator('label', { hasText: '硬截止时间' }).locator('input').fill(hardVal)
    await dlg.locator('[data-study-task-save]').click()
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-study-task-title]'), null, { timeout: 10000 })
    const row = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const r = (await db.studyTasks.toArray()).find((x) => x.title === 'd38 时间充裕任务'); return r ? { pacing: r.pacing, plannedDate: r.plannedDate, hardDeadlineAt: r.hardDeadlineAt, importance: r.importance, zoneId: r.zoneId } : null })
    check('B2', '高级新建保存 pacing=spacious、无安排日期、硬截止与分区/重要程度正确', !!row && row.pacing === 'spacious' && row.plannedDate === null && !!row.hardDeadlineAt && row.importance === 'low' && row.zoneId === 'zone-study', row)
    await clickPlanTab('workbench')
    const deferredGroup = page.locator('[data-workbench-group="deferred"]')
    await deferredGroup.waitFor({ state: 'visible', timeout: 10000 })
    const deferredText = await deferredGroup.innerText()
    const timelineText = await page.locator('[data-workbench-timeline]').innerText()
    const deferredCount = Number((deferredText.match(/\d+/) || ['0'])[0])
    check('B2', '时间充裕的远期任务进入「时间充裕后延」分组，不占今天排程', deferredCount >= 1 && !timelineText.includes('d38 时间充裕任务'), { deferredText, timeline: timelineText.slice(0, 160) })
    await clickPlanTab('zones')
    await page.waitForSelector('[data-study-week-section]', { timeout: 10000 })
    // 每周计划：任务按硬截止日落到对应日期（若截止日在下一周则先翻到那一周）
    const currentWeekRange = ((await page.textContent('[data-study-week-range]')) || '').trim()
    for (let i = 0; i < 3 && (await page.locator('[data-study-week-day="' + hardDay + '"]').count()) === 0; i += 1) await page.click('[aria-label="下一周"]')
    const weekCol = page.locator('[data-study-week-day="' + hardDay + '"]')
    const weekText = await weekCol.innerText()
    check('B2', '每周计划按截止日期把任务列到对应一天', (await page.locator('[data-study-week-day]').count()) === 7 && weekText.includes('d38 时间充裕任务'), weekText.slice(0, 120))
    // 硬截止日可能落在下一周（例如周六 + 30 小时）：先回到本周，再验证今天高亮
    if (((await page.textContent('[data-study-week-range]')) || '').trim() !== currentWeekRange) {
      await page.locator('[data-study-week-section] button', { hasText: '回到本周' }).click()
    }
    check('B2', '每周计划高亮今天（data-study-week-today=on 恰好 1 个）', (await page.locator('[data-study-week-today="on"]').count()) === 1, '')
    const rangeBefore = ((await page.textContent('[data-study-week-range]')) || '').trim()
    await page.click('[aria-label="下一周"]')
    const rangeAfter = ((await page.textContent('[data-study-week-range]')) || '').trim()
    check('B2', '下一周切换：周范围变化且不再高亮本周今天', rangeBefore !== rangeAfter && (await page.locator('[data-study-week-today="on"]').count()) === 0, { before: rangeBefore, after: rangeAfter })
    await page.locator('[data-study-week-section] button', { hasText: '回到本周' }).click()
    check('B2', '回到本周恢复范围与今天高亮', ((await page.textContent('[data-study-week-range]')) || '').trim() === rangeBefore && (await page.locator('[data-study-week-today="on"]').count()) === 1, '')
    // 点击每周计划里的任务可改安排日期
    const weekTaskId = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const r = (await db.studyTasks.toArray()).find((x) => x.title === 'd38 时间充裕任务'); return r && r.id })
    for (let i = 0; i < 3 && (await page.locator('[data-study-week-task="' + weekTaskId + '"]').count()) === 0; i += 1) await page.click('[aria-label="下一周"]')
    await page.click('[data-study-week-task="' + weekTaskId + '"]')
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 10000 })
    await page.waitForFunction(() => { const i = document.querySelector('[role="dialog"] [data-study-task-title]'); return i && i.value === 'd38 时间充裕任务' }, null, { timeout: 10000 })
    check('B2', '点击每周计划任务打开编辑弹层（预填标题）', (await page.inputValue('[role="dialog"] [data-study-task-title]')) === 'd38 时间充裕任务', '')
    await page.locator('[role="dialog"] label', { hasText: '安排日期' }).locator('input').fill(todayKey)
    await page.locator('[role="dialog"] button', { hasText: '按今天安排' }).click()
    await page.locator('[role="dialog"] [data-study-task-save]').click()
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-study-task-title]'), null, { timeout: 10000 })
    const backThisWeek = page.locator('[data-study-week-section] button', { hasText: '回到本周' })
    if (await backThisWeek.count()) await backThisWeek.click()
    await page.waitForTimeout(300)
    const todayCol = page.locator('[data-study-week-day="' + todayKey + '"]')
    check('B2', '修改安排日期为今天后：任务落到今天列（每周计划按安排日期归日）', (await todayCol.innerText()).includes('d38 时间充裕任务'), (await todayCol.innerText()).slice(0, 120))
    const row2 = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const r = (await db.studyTasks.toArray()).find((x) => x.title === 'd38 时间充裕任务'); return r ? { plannedDate: r.plannedDate, pacing: r.pacing } : null })
    check('B2', '编辑后任务安排日期为今天、节奏改为按今天安排（数据库）', !!row2 && row2.plannedDate === todayKey && row2.pacing === 'daily', row2)
    await shot('03-week', '每周计划区')
  })

  // ---------------------------------------------------------------- D (设置先于 C 额度验证)
  await step('D 设置：规划模式 / 工作日与节假日 / 自定义日期', async () => {
    const singlePlan = await studyPlanStats()
    const singleScheduled = singlePlan.scheduled.length
    check('D', '默认专注单项模式：时间排程中只有 1 项获得时间建议', singleScheduled === 1, singlePlan)
    await gotoHash('/settings')
    await page.click('[data-settings-tab="study"]')
    await page.waitForSelector('[data-study-settings-section]', { timeout: 15000 })
    const modeBefore = await dbEval(async () => { const r = await import('/src/core/study/repo.ts'); return (await r.loadStudyPrefs()).planningMode })
    check('D', '设置页含时间管理设置区，默认模式 single', (await page.locator('[data-study-mode-option]').count()) === 2 && modeBefore === 'single', modeBefore)
    await page.click('[data-study-mode-option="multi"]')
    await page.waitForFunction(async () => { const r = await import('/src/core/study/repo.ts'); return (await r.loadStudyPrefs()).planningMode === 'multi' }, null, { timeout: 10000 })
    check('D', '切换到「多项并进」并持久化到 kv study.prefs', true)
    const weekdayBefore = await page.getAttribute('[data-study-weekday="3"]', 'data-study-weekday-type')
    await page.click('[data-study-weekday="3"]')
    await page.waitForFunction(() => document.querySelector('[data-study-weekday="3"]') && document.querySelector('[data-study-weekday="3"]').getAttribute('data-study-weekday-type') === 'holiday', null, { timeout: 10000 })
    const cal1 = await dbEval(async () => { const r = await import('/src/core/study/repo.ts'); const p = await r.loadStudyPrefs(); return p.calendar })
    check('D', '周四切换为节假日并写入 holidayWeekdays', weekdayBefore === 'workday' && cal1.holidayWeekdays.includes(3) && cal1.holidayWeekdays.includes(0) && cal1.holidayWeekdays.includes(6), cal1.holidayWeekdays)
    await page.click('[data-study-weekday="3"]')
    await page.waitForFunction(() => document.querySelector('[data-study-weekday="3"]').getAttribute('data-study-weekday-type') === 'workday', null, { timeout: 10000 })
    check('D', '再次点击周四恢复工作日', true)
    // 自定义日期：把今天（周六）临时设为工作日
    await page.fill('[data-study-override-date]', todayKey)
    await page.selectOption('[data-study-override-type]', 'workday')
    await page.click('[data-study-override-add]')
    await page.waitForSelector('[data-study-override-item="' + todayKey + '"]', { timeout: 10000 })
    const cal2 = await dbEval(async () => { const r = await import('/src/core/study/repo.ts'); const p = await r.loadStudyPrefs(); return p.calendar })
    check('D', '自定义日期覆盖：今天设为工作日', cal2.dayOverrides && cal2.dayOverrides[todayKey] === 'workday', cal2.dayOverrides)
    await page.locator('[data-study-override-item="' + todayKey + '"] button', { hasText: '工作日' }).click()
    await page.waitForFunction((k) => { const el = document.querySelector('[data-study-override-item="' + k + '"]'); return el && el.innerText.includes('节假日') }, todayKey, { timeout: 10000 })
    check('D', '点击自定义日期类型徽标可切换为节假日', true)
    await page.locator('[data-study-override-item="' + todayKey + '"] button', { hasText: '节假日' }).click()
    await page.waitForFunction((k) => { const el = document.querySelector('[data-study-override-item="' + k + '"]'); return el && el.innerText.includes('工作日') }, todayKey, { timeout: 10000 })
    await shot('04-settings', '时间管理设置区（多项并进 / 工作日节假日 / 自定义日期）')
    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-page]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const multiPlan = await studyPlanStats()
    check('D', '多项并进模式：时间排程中多项任务同时获得时间建议（≥2）', multiPlan.scheduled.length >= 2, multiPlan)
    await clickPlanTab('settings')
    await page.waitForSelector('[data-study-mode-option="multi"]', { timeout: 10000 })
    const planModePressed = await page.getAttribute('[data-study-mode-option="multi"]', 'aria-pressed')
    check('D', '计划页「设置与备份」同步为「多项并进」', planModePressed === 'true', planModePressed)
    await gotoHash('/')
    await page.waitForSelector('[data-study-today-summary]', { timeout: 15000 })
    await page.waitForTimeout(400)
    const summaryText = await page.locator('[data-study-today-summary]').innerText()
    check('D', '自定义日期覆盖生效：首页今日概况显示「今天是工作日」', summaryText.includes('今天是工作日') && summaryText.includes('并进模式'), summaryText.slice(0, 120))
  })

  // ---------------------------------------------------------------- C
  await step('C 可用时间与分区：固定额度、加时间、清空/离开、分区增删改', async () => {
    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-page]', { timeout: 15000 })
    await clickPlanTab('zones')
    await page.waitForSelector('[data-study-zone="zone-study"]', { timeout: 15000 })
    const zoneStudy = page.locator('[data-study-zone="zone-study"]')
    const effBefore = parseDuration(await zoneStudy.locator('[data-study-zone-effective]').innerText())
    const zoneText = await zoneStudy.innerText()
    check('C', '工作日固定额度生效：学习分区今日固定 120 分钟（节假日 180 分钟）', zoneText.includes('今日固定 120 分钟') && zoneText.includes('工作日 120') && zoneText.includes('节假日 180'), zoneText.slice(0, 120))
    check('C', '学习分区今日还可用 = 120 分钟（无额外时间）', effBefore === 120, effBefore)
    const poolOf = (text) => { const ls = String(text).split('\n').map((x) => x.trim()); const i = ls.indexOf('当前池'); return i >= 0 ? parseDuration(ls[i + 1] || '') : -1 }
    await zoneStudy.locator('[data-study-add-zone="30"]').click()
    await page.waitForTimeout(500)
    const effAfterZoneAdd = parseDuration(await zoneStudy.locator('[data-study-zone-effective]').innerText())
    const poolAfterZoneAdd = poolOf(await zoneStudy.innerText())
    const winZone = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const rows = await db.studyWindows.toArray(); return rows.filter((w) => w.zoneId === 'zone-study').reduce((s, w) => s + w.remainMinutes, 0) })
    check('C', '为学习分区 +30 分钟：当前池变为 30 分钟（固定池 120 更大，今日还可用取较大值，仍为 120）', poolAfterZoneAdd === 30 && effAfterZoneAdd === 120 && winZone === 30, { effAfterZoneAdd, poolAfterZoneAdd, winZone })
    const globalBefore = parseDuration(await page.textContent('[data-study-global-remaining]'))
    await page.click('[data-study-add-global="15"]')
    await page.waitForTimeout(500)
    const globalAfter = parseDuration(await page.textContent('[data-study-global-remaining]'))
    const effAfterGlobal = parseDuration(await zoneStudy.locator('[data-study-zone-effective]').innerText())
    const poolAfterGlobal = poolOf(await zoneStudy.innerText())
    check('C', '公共时间池 +15 分钟：全局剩余 15，学习分区当前池 = 专属 30 + 公共 15 = 45', globalBefore === 0 && globalAfter === 15 && poolAfterGlobal === 45 && effAfterGlobal === 120, { globalBefore, globalAfter, poolAfterGlobal, effAfterGlobal })
    // 清空该分区
    await zoneStudy.locator('button', { hasText: '清空' }).click()
    await page.waitForTimeout(500)
    const effAfterClear = parseDuration(await zoneStudy.locator('[data-study-zone-effective]').innerText())
    const poolAfterClear = poolOf(await zoneStudy.innerText())
    const globalAfterClear = parseDuration(await page.textContent('[data-study-global-remaining]'))
    check('C', '清空学习分区当前池：专属窗口清零，只剩公共池 15 分钟', poolAfterClear === 15 && globalAfterClear === 15 && effAfterClear === 120, { poolAfterClear, globalAfterClear, effAfterClear })
    // 离开：清空全部
    await page.locator('[data-study-global-pool] button', { hasText: '离开' }).click()
    await page.waitForTimeout(600)
    const globalAfterLeave = parseDuration(await page.textContent('[data-study-global-remaining]'))
    const effAfterLeave = parseDuration(await zoneStudy.locator('[data-study-zone-effective]').innerText())
    const poolAfterLeave = poolOf(await zoneStudy.innerText())
    const windows = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const rows = await db.studyWindows.toArray(); const events = await db.studyEvents.toArray(); return { remain: rows.map((w) => w.remainMinutes), cleared: rows.map((w) => w.clearedMinutes), hasLeave: events.some((e) => e.kind === 'leave') } })
    check('C', '离开：公共池与分区当前池清零、回到固定额度 120、窗口剩余全部为 0 且记录 leave 事件', globalAfterLeave === 0 && poolAfterLeave === 0 && effAfterLeave === 120 && windows.remain.every((n) => n === 0) && windows.hasLeave, { globalAfterLeave, poolAfterLeave, effAfterLeave, windows })
    // 新建分区
    await page.locator('[data-study-time-section] button', { hasText: '分区' }).first().click()
    await page.waitForSelector('[role="dialog"] [data-study-zone-name]', { timeout: 10000 })
    await page.fill('[role="dialog"] [data-study-zone-name]', 'd38 英语')
    const nums = page.locator('[role="dialog"] input[type="number"]')
    await nums.nth(0).fill('45')
    await nums.nth(1).fill('90')
    await page.click('[data-study-zone-save]')
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-study-zone-name]'), null, { timeout: 10000 })
    await page.waitForTimeout(400)
    const zoneNew = page.locator('[data-study-zone]', { hasText: 'd38 英语' })
    const zoneNewText = await zoneNew.innerText()
    const zoneNewId = await zoneNew.getAttribute('data-study-zone')
    check('C', '新建分区：工作日 45′ / 节假日 90′，今日（工作日）固定 45 分钟', zoneNewText.includes('今日固定 45 分钟') && zoneNewText.includes('工作日 45') && zoneNewText.includes('节假日 90'), zoneNewText.slice(0, 140))
    // 编辑分区额度 改为 60 / 120
    await zoneNew.locator('button[title="编辑分区"]').click()
    await page.waitForSelector('[role="dialog"] [data-study-zone-name]', { timeout: 10000 })
    await page.locator('[role="dialog"] input[type="number"]').nth(0).fill('60')
    await page.click('[data-study-zone-save]')
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-study-zone-name]'), null, { timeout: 10000 })
    await page.waitForTimeout(400)
    const zoneNewText2 = await page.locator('[data-study-zone="' + zoneNewId + '"]').innerText()
    check('C', '编辑分区：今日固定额度更新为 60 分钟', zoneNewText2.includes('今日固定 60 分钟'), zoneNewText2.slice(0, 100))
    // 删除分区 (确认弹层) → 任务迁移到未分配（此处无任务，只验证删除）
    await page.locator('[data-study-zone="' + zoneNewId + '"] button[title="删除分区"]').click()
    await page.waitForSelector('[data-confirm-ok]', { timeout: 10000 })
    await page.click('[data-confirm-ok]')
    await page.waitForFunction((id) => !document.querySelector('[data-study-zone="' + id + '"]'), zoneNewId, { timeout: 10000 })
    check('C', '删除分区（确认弹层）后分区消失', (await page.locator('[data-study-zone="' + zoneNewId + '"]').count()) === 0, '')
    await shot('05-time', '可用时间与分区')
  })

  // ---------------------------------------------------------------- E / F
  await step('E/F 示例数据、还可以干、加入计划（首页 / 试卷 / 笔记 / 错题）', async () => {
    await gotoHash('/')
    await page.waitForSelector('[data-desk-welcome]', { timeout: 15000 })
    await page.click('[data-demo-desktop-load]')
    await page.waitForFunction(() => !document.querySelector('[data-demo-desktop-load]'), null, { timeout: 30000 })
    await page.waitForTimeout(600)
    const maybeBefore = await page.locator('[data-study-maybe-section] [data-study-maybe-add]').count()
    const maybeKeys = await page.locator('[data-study-maybe-section] [data-study-maybe-add]').evaluateAll((els) => els.map((el) => el.getAttribute('data-study-maybe-add')))
    check('E', '载入示例数据后「还可以干」列出待加入的试卷 / 笔记 / 错题', maybeBefore >= 1 && maybeKeys.some((k) => typeof k === 'string' && k.indexOf('note:') === 0), { maybeBefore, maybeKeys })
    await shot('06-maybe', '还可以干面板')
    const noteKey = maybeKeys.find((k) => typeof k === 'string' && k.indexOf('note:') === 0)
    const noteIdFromKey = noteKey ? noteKey.slice(noteKey.indexOf(':') + 1) : 'demo-note-1'
    await page.click('[data-study-maybe-add="' + noteKey + '"]')
    await waitText('加入今日计划', 8000)
    await page.waitForFunction((k) => !document.querySelector('[data-study-maybe-add="' + k + '"]'), noteKey, { timeout: 10000 })
    const noteTask = await dbEval(async (id) => { const db = (await import('/src/core/db/schema.ts')).db; const rows = await db.studyTasks.toArray(); return rows.filter((r) => r.linkKind === 'note' && r.linkId === id).map((r) => ({ id: r.id, title: r.title, plannedDate: r.plannedDate, importance: r.importance })) }, noteIdFromKey)
    check('E', '首页「还可以干」一键加入：生成关联笔记的任务并从面板移除', noteTask.length === 1, noteTask)
    check('E', '加入的任务出现在今日计划列表', (await page.locator('[data-plan-item]', { hasText: noteTask[0].title }).count()) >= 1, noteTask[0].title)
    // 试卷页加入
    await gotoHash('/paper/demo-paper-1')
    await page.waitForSelector('[data-add-to-plan="paper"]', { timeout: 15000 })
    const paperBtn = page.locator('[data-add-to-plan="paper"]').first()
    const paperAddedBefore = await paperBtn.getAttribute('data-added')
    if (paperAddedBefore !== 'on') await paperBtn.click()
    await page.waitForFunction(() => { const b = document.querySelector('[data-add-to-plan="paper"]'); return b && b.getAttribute('data-added') === 'on' }, null, { timeout: 10000 })
    check('F', '试卷页「加入计划」按钮显示已在计划中', (await paperBtn.innerText()).includes('已在计划中') && (await paperBtn.getAttribute('data-added')) === 'on', await paperBtn.innerText())
    await shot('07-paper-add', '试卷页「加入计划」')
    await paperBtn.click()
    await page.waitForTimeout(400)
    const paperTasks = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const rows = await db.studyTasks.toArray(); return rows.filter((r) => r.linkKind === 'paper' && r.linkId === 'demo-paper-1').map((r) => r.id) })
    check('F', '重复点击不产生重复任务（试卷）', paperTasks.length === 1, paperTasks.length)
    await gotoHash('/note/demo-note-1')
    await page.waitForSelector('[data-add-to-plan="note"]', { timeout: 15000 })
    const noteBtn = page.locator('[data-add-to-plan="note"]').first()
    const noteAdded = await noteBtn.getAttribute('data-added')
    if (noteAdded !== 'on') await noteBtn.click()
    await page.waitForFunction(() => { const b = document.querySelector('[data-add-to-plan="note"]'); return b && b.getAttribute('data-added') === 'on' }, null, { timeout: 10000 })
    const noteBtnText = await noteBtn.innerText()
    // 如果 maybe 加的是 demo-note-1，这里应为已添加；否则点击后已添加
    check('F', '笔记页「加入计划」按钮显示已在计划中', noteBtnText.includes('已在计划中'), noteBtnText)
    await shot('08-note-add', '笔记页「加入计划」')
    await gotoHash('/wrong')
    await page.waitForSelector('[data-add-to-plan="wrong"]', { timeout: 15000 })
    const wrongBtn = page.locator('[data-add-to-plan="wrong"]').first()
    const wrongAdded = await wrongBtn.getAttribute('data-added')
    if (wrongAdded !== 'on') await wrongBtn.click()
    await page.waitForFunction(() => { const b = document.querySelector('[data-add-to-plan="wrong"]'); return b && b.getAttribute('data-added') === 'on' }, null, { timeout: 10000 })
    const wrongBtnText = await wrongBtn.innerText()
    check('F', '错题详情「加入计划」按钮显示已在计划中', wrongBtnText.includes('已在计划中'), wrongBtnText)
    await shot('09-wrong-add', '错题详情「加入计划」')
    await gotoHash('/')
    await page.waitForSelector('[data-plan-section]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const bodyHome = await page.evaluate(() => document.body.innerText || '')
    check('F', '回首页：示例试卷 / 笔记任务出现在今日计划', bodyHome.includes('第三章 函数单元测验（示例）') && bodyHome.includes('函数与导数复习（示例）'), '')
  })

  // ---------------------------------------------------------------- G
  await step('G 错题复习间隔：当天到期，之后 1/3/7/14/30 天', async () => {
    const seed = await dbEval(async () => {
      const repos = await import('/src/core/db/repos/index.ts')
      const wrong = await import('/src/core/wrongbook/index.ts')
      const db = (await import('/src/core/db/schema.ts')).db
      const DAY = 86400000
      const q = await repos.questionsRepo.create({ type: 'single', subject: '数学', stem: 'd38 错题间隔探针题', options: [{ id: 'A', content: 'A' }, { id: 'B', content: 'B' }], answer: 'A' })
      const item = await repos.wrongRepo.add({ questionId: q.id, subject: '数学' })
      const initial = { nextReviewAt: item.nextReviewAt, now: Date.now(), due: wrong.isWrongDue(item), reviewCount: item.reviewCount, delaySeconds: Math.round((Date.now() - item.nextReviewAt) / 1000) }
      const intervals = []
      const reviewCounts = []
      for (let i = 0; i < 6; i += 1) {
        const before = Date.now()
        await wrong.setMastery([item.id], 1)
        const after = await db.wrongItems.get(item.id)
        intervals.push(Math.round(((after.nextReviewAt - before) / DAY) * 1000) / 1000)
        reviewCounts.push(after.reviewCount)
      }
      // 新建一条保持当天到期的错题用于 UI 展示
      const q2 = await repos.questionsRepo.create({ type: 'single', subject: '数学', stem: 'd38 当天到期错题', options: [{ id: 'A', content: 'A' }, { id: 'B', content: 'B' }], answer: 'A' })
      const item2 = await repos.wrongRepo.add({ questionId: q2.id, subject: '数学' })
      return { wrongId: item.id, qid: q.id, initial, intervals, reviewCounts, wrongId2: item2.id, qid2: q2.id }
    })
    meta.wrongSeed = seed
    check('G', '新错题加入后当天即到期（nextReviewAt<=now、isWrongDue=true、复习次数 0）', seed.initial.nextReviewAt <= seed.initial.now && seed.initial.due && seed.initial.reviewCount === 0 && seed.initial.delaySeconds <= 0, seed.initial)
    const expect = [1, 3, 7, 14, 30, 30]
    check('G', '每次计入复习后的下次间隔为 1/3/7/14/30/30 天', JSON.stringify(seed.intervals.map((n) => Math.round(n))) === JSON.stringify(expect), seed.intervals)
    check('G', '复习次数逐次 +1（1..6）', JSON.stringify(seed.reviewCounts) === JSON.stringify([1, 2, 3, 4, 5, 6]), seed.reviewCounts)
    const stored = await dbEval(async (id) => { const db = (await import('/src/core/db/schema.ts')).db; return db.wrongItems.get(id) }, seed.wrongId)
    check('G', '第 6 次复习后 nextReviewAt 约为 30 天后', Math.abs((stored.nextReviewAt - Date.now()) / 86400000 - 30) < 0.01, (stored.nextReviewAt - Date.now()) / 86400000)
    await gotoHash('/wrong')
    await page.waitForSelector('[data-add-to-plan="wrong"]', { timeout: 15000 })
    const wrongBody = await page.evaluate(() => document.body.innerText || '')
    check('G', '错题详情显示「复习信息」', wrongBody.includes('复习信息') && (wrongBody.includes('下次复习') || wrongBody.includes('复习次数')), wrongBody.slice(0, 80))
  })

  // ---------------------------------------------------------------- H
  await step('H 填空内联空与空的大小预设（编辑 / 预览 / 作答 / 打印）', async () => {
    const seed = await dbEval(async () => {
      const papers = await import('/src/core/papers/index.ts')
      const p1 = await papers.createPaper({ title: 'd38 填空内联卷', subject: '数学', kind: 'exam', folderId: null })
      const fillQ = await papers.addQuestion(p1.paper.id, { type: 'fill', subject: '数学', stem: '已知 f(x)=2x+1，则 f(3)={{1}}，f(0)={{2}}，f(-1)={{3}}。', blankCount: 3, blankWidth: 220, answer: '7|||1|||-1', score: 5, difficulty: 2, tags: [], stemImages: [] })
      const p2 = await papers.createPaper({ title: 'd38 普通填空卷', subject: '数学', kind: 'exam', folderId: null })
      const plainQ = await papers.addQuestion(p2.paper.id, { type: 'fill', subject: '数学', stem: '没有占位符的填空题：1+1=____，2+2=____。', blankCount: 2, blankWidth: 160, answer: '2|||4', score: 5, difficulty: 2, tags: [], stemImages: [] })
      return { fillPaperId: p1.paper.id, fillQid: fillQ.id, plainPaperId: p2.paper.id, plainQid: plainQ.id }
    })
    meta.fillSeed = seed
    // 作答页
    await gotoHash('/paper/' + seed.fillPaperId + '/answer')
    await page.waitForSelector('[data-answer-question]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const answerInfo = await page.evaluate(() => {
      const q = document.querySelector('[data-answer-question]')
      const inline = Array.from(q.querySelectorAll('[data-inline-fill-blank]'))
      const visibleInputs = Array.from(q.querySelectorAll('input')).filter((el) => el.offsetParent !== null)
      const visibleLabels = Array.from(q.querySelectorAll('label')).filter((el) => el.offsetParent !== null && /第 \d+ 空/.test(el.textContent || ''))
      return { inlineCount: inline.length, inlineWidths: inline.map((el) => getComputedStyle(el).width), visibleInputs: visibleInputs.length, visibleLabels: visibleLabels.length, text: q.innerText.slice(0, 160) }
    })
    check('H', '答题页：题干内渲染 3 个内联填空输入框', answerInfo.inlineCount === 3 && answerInfo.visibleInputs === 3, answerInfo)
    check('H', '内联输入框宽度 = 旧空宽 220 推断为「中」预设 200px', answerInfo.inlineWidths.every((w) => w === '200px'), answerInfo.inlineWidths)
    check('H', '内联空不再在题干下方重复列出空输入', answerInfo.visibleLabels === 0, answerInfo.visibleLabels)
    await page.locator('[data-inline-fill-blank="1"]').fill('7')
    await page.locator('[data-inline-fill-blank="2"]').fill('1')
    await page.locator('[data-inline-fill-blank="3"]').fill('-1')
    await page.locator('[data-inline-fill-blank="3"]').blur()
    await page.waitForTimeout(1200)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-answer-question]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const savedVals = await page.evaluate(() => Array.from(document.querySelectorAll('[data-inline-fill-blank]')).map((el) => el.value))
    check('H', '内联空作答自动保存并刷新后回填', JSON.stringify(savedVals) === JSON.stringify(['7', '1', '-1']), savedVals)
    await shot('10-fill-answer', '填空内联空作答')
    // 无占位符兜底
    await gotoHash('/paper/' + seed.plainPaperId + '/answer')
    await page.waitForSelector('[data-answer-question]', { timeout: 15000 })
    await page.waitForTimeout(400)
    const plainInfo = await page.evaluate(() => {
      const q = document.querySelector('[data-answer-question]')
      const inputs = Array.from(q.querySelectorAll('input')).filter((el) => el.offsetParent !== null)
      return { inline: q.querySelectorAll('[data-inline-fill-blank]').length, visibleInputs: inputs.length }
    })
    check('H', '无占位符填空题：仍按下方逐行列空（2 个可见输入）', plainInfo.inline === 0 && plainInfo.visibleInputs === 2, plainInfo)
    // 编辑页卡片预览 & 弹层
    await gotoHash('/paper/' + seed.fillPaperId)
    await page.waitForSelector('[data-question-card]', { timeout: 15000 })
    await page.waitForTimeout(400)
    const cardPreview = await page.evaluate(() => {
      const card = document.querySelector('[data-question-card]')
      const lines = Array.from(card.querySelectorAll('[data-fill-blank-line]'))
      return { lines: lines.length, widths: lines.map((el) => getComputedStyle(el).width), hasLiteralMarker: card.innerText.includes('{{1}}'), text: card.innerText.slice(0, 120) }
    })
    check('H', '试卷题目卡片预览：填空题渲染 3 条内联横线（中预设 200px），不显示字面量 {{1}}', cardPreview.lines === 3 && cardPreview.widths.every((w) => w === '200px') && !cardPreview.hasLiteralMarker, cardPreview)
    await page.locator('[data-question-edit]').first().click()
    await page.waitForSelector('[role="dialog"] [data-blank-shape-select]', { timeout: 10000 })
    const editorInfo = await page.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"]')
      const shapeSelect = dlg.querySelector('[data-blank-shape-select]')
      return { shapeValue: shapeSelect.value, hint: dlg.innerText.includes('{{1}}') && dlg.innerText.includes('插入空') }
    })
    check('H', '填空编辑弹层：空的大小回填「中」，并说明 {{1}} 占位符与「插入空」按钮', editorInfo.shapeValue === 'medium' && editorInfo.hint, editorInfo)
    await page.locator('[role="dialog"] [data-blank-shape-select]').selectOption('long')
    await page.locator('[role="dialog"] [data-insert-blank-marker]').click()
    const stemAfterInsert = await page.locator('[role="dialog"] textarea[aria-label="题干"]').inputValue()
    check('H', '点击「插入空」在题干追加 {{4}} 占位符', stemAfterInsert.includes('{{4}}'), stemAfterInsert)
    await page.locator('[role="dialog"] textarea[aria-label="填空题答案"]').fill('7|||1|||-1|||0')
    await page.locator('[role="dialog"] [aria-label="保存题目"]').click()
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-blank-shape-select]'), null, { timeout: 10000 })
    await page.waitForTimeout(500)
    const dbAfterEdit = await dbEval(async (qid) => { const db = (await import('/src/core/db/schema.ts')).db; const q = await db.questions.get(qid); return { blankShape: q.blankShape, blankWidth: q.blankWidth, blankCount: q.blankCount, stem: q.stem, answer: q.answer } }, seed.fillQid)
    check('H', '保存后题库/试卷题目：blankShape=long、blankWidth=320、blankCount=4、题干含 {{4}}', dbAfterEdit.blankShape === 'long' && dbAfterEdit.blankWidth === 320 && dbAfterEdit.blankCount === 4 && dbAfterEdit.stem.includes('{{4}}'), dbAfterEdit)
    await page.waitForTimeout(400)
    const cardAfter = await page.evaluate(() => { const card = document.querySelector('[data-question-card]'); const lines = Array.from(card.querySelectorAll('[data-fill-blank-line]')); return { lines: lines.length, widths: lines.map((el) => getComputedStyle(el).width) } })
    check('H', '保存后卡片预览同步为 4 条宽 320px 横线（长预设）', cardAfter.lines === 4 && cardAfter.widths.every((w) => w === '320px'), cardAfter)
    await gotoHash('/paper/' + seed.fillPaperId + '/answer')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-answer-question]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const afterEditAnswer = await page.evaluate(() => { const q = document.querySelector('[data-answer-question]'); const inline = Array.from(q.querySelectorAll('[data-inline-fill-blank]')); return { count: inline.length, widths: inline.map((el) => getComputedStyle(el).width), values: inline.map((el) => el.value) } })
    check('H', '预设改为「长」后答题页：4 个内联空均 320px，旧作答保留回填', afterEditAnswer.count === 4 && afterEditAnswer.widths.every((w) => w === '320px') && afterEditAnswer.values.slice(0, 3).join(',') === '7,1,-1', afterEditAnswer)
    await shot('11-fill-answer-300', '长预设 320px 的 4 个内联空')
    // 打印页横线
    await gotoHash('/paper/' + seed.fillPaperId + '/print')
    await page.waitForSelector('[data-print-page][data-print-page-state="ready"]', { timeout: 20000 })
    await page.waitForTimeout(500)
    const printFill = await page.evaluate(() => { const lines = Array.from(document.querySelectorAll('[data-print-page] [data-fill-blank-line]')); return { count: lines.length, widths: lines.map((el) => getComputedStyle(el).width) } })
    check('H', '打印页填空题渲染 4 条内联横线（宽 320px）', printFill.count === 4 && printFill.widths.every((w) => w === '320px'), printFill)
  })

  // ---------------------------------------------------------------- I
  await step('I 打印分页：长卷多页、短卷单页', async () => {
    const seed = await dbEval(async () => {
      const papers = await import('/src/core/papers/index.ts')
      await papers.createPaper({ title: 'd38 打印长卷', subject: '数学', kind: 'exam', folderId: null }).then(async (p) => {
        const id = p.paper.id
        for (let i = 1; i <= 36; i += 1) {
          await papers.addQuestion(id, { type: 'answer', subject: '数学', stem: '第 ' + i + ' 题：已知函数 f(x) = x^2 - ' + i + 'x + ' + (i * 2) + '，求函数的最小值，并说明取得最小值时 x 的取值。', answer: '略', score: 5, difficulty: 3, tags: [], stemImages: [] })
        }
        return p
      })
      const longRows = await (await import('/src/core/db/schema.ts')).db.papers.toArray()
      const longPaper = longRows.find((p) => p.title === 'd38 打印长卷')
      const p4 = await papers.createPaper({ title: 'd38 打印短卷', subject: '数学', kind: 'exam', folderId: null })
      await papers.addQuestion(p4.paper.id, { type: 'judge', subject: '数学', stem: '1 + 1 = 2。', answer: 'T', score: 2, difficulty: 1, tags: [], stemImages: [] })
      return { longPaperId: longPaper.id, shortPaperId: p4.paper.id }
    })
    meta.printSeed = seed
    await gotoHash('/paper/' + seed.longPaperId + '/print')
    await page.waitForSelector('[data-print-page][data-print-page-state="ready"]', { timeout: 20000 })
    await page.waitForTimeout(500)
    const printInfo = await page.evaluate(() => ({ questions: document.querySelectorAll('[data-print-question]').length, hasFooter: (document.body.innerText || '').includes('试卷结束'), hasToolbar: !!document.querySelector('[data-no-print]') }))
    check('I', '打印页渲染完整（36 题 + 结束语 + 工具栏）', printInfo.questions === 36 && printInfo.hasFooter && printInfo.hasToolbar, printInfo)
    await page.emulateMedia({ media: 'print' })
    await page.waitForTimeout(300)
    const layout = await page.evaluate(() => {
      const html = getComputedStyle(document.documentElement)
      const body = getComputedStyle(document.body)
      const root = getComputedStyle(document.getElementById('root'))
      const shell = document.querySelector('[data-app-shell]')
      const shellStyle = shell ? getComputedStyle(shell) : null
      const scroller = document.querySelector('[data-app-scroll]')
      const scrollerStyle = scroller ? getComputedStyle(scroller) : null
      const questions = Array.from(document.querySelectorAll('[data-print-question]'))
      const last = questions[questions.length - 1]
      const qStyle = getComputedStyle(questions[0])
      const toolbar = document.querySelector('[data-no-print]')
      return { htmlOverflow: html.overflow, bodyOverflow: body.overflow, rootOverflow: root.overflow, shellDisplay: shellStyle && shellStyle.display, shellOverflow: shellStyle && shellStyle.overflow, scrollerOverflow: scrollerStyle && scrollerStyle.overflow, viewportH: window.innerHeight, docScrollH: document.documentElement.scrollHeight, questionBreak: qStyle.breakInside, questionOverflow: qStyle.overflow, lastBottom: Math.round(last.getBoundingClientRect().bottom), toolbarDisplay: toolbar ? getComputedStyle(toolbar).display : 'missing' }
    })
    check('I', '打印媒体下应用外壳还原为文档流（shell display block、overflow visible）', layout.shellDisplay === 'block' && layout.scrollerOverflow === 'visible' && layout.shellOverflow === 'visible', { shellDisplay: layout.shellDisplay, scrollerOverflow: layout.scrollerOverflow, shellOverflow: layout.shellOverflow })
    check('I', '打印媒体下根节点 overflow visible（不再整屏固定滚动）', layout.htmlOverflow === 'visible' && layout.bodyOverflow === 'visible' && layout.rootOverflow === 'visible', { html: layout.htmlOverflow, body: layout.bodyOverflow, root: layout.rootOverflow })
    check('I', '打印内容高度超过一页（最后一题位于首屏下方）', layout.lastBottom > layout.viewportH && layout.docScrollH > layout.lastBottom, { lastBottom: layout.lastBottom, viewportH: layout.viewportH, docScrollH: layout.docScrollH })
    check('I', '打印时题目允许跨页拆分（break-inside auto / overflow visible），工具栏隐藏', layout.questionBreak === 'auto' && layout.questionOverflow === 'visible' && layout.toolbarDisplay === 'none', { questionBreak: layout.questionBreak, questionOverflow: layout.questionOverflow, toolbarDisplay: layout.toolbarDisplay })
    const longPdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true })
    const longPdfPath = path.join(ARTIFACTS, 'd38-print-long.pdf')
    fs.writeFileSync(longPdfPath, longPdf)
    const longPages = countPdfPages(longPdf)
    meta.longPdf = { pages: longPages, bytes: longPdf.length, file: rel(longPdfPath) }
    check('I', '36 道长题打印 PDF 分页为多页（>1 页）', longPages > 1, meta.longPdf)
    await page.emulateMedia({ media: null })
    await gotoHash('/paper/' + seed.shortPaperId + '/print')
    await page.waitForSelector('[data-print-page][data-print-page-state="ready"]', { timeout: 20000 })
    await page.waitForTimeout(400)
    const shortPdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true })
    const shortPages = countPdfPages(shortPdf)
    check('I', '短卷（1 题）打印仍为 1 页', shortPages === 1, { pages: shortPages })
    await shot('12-print-short', '打印短卷预览')
  })

  // ---------------------------------------------------------------- 清理
  await step('清理验收数据', async () => {
    const result = await dbEval(async (s) => {
      const schema = await import('/src/core/db/schema.ts')
      const db = schema.db
      const study = await import('/src/core/study/repo.ts')
      const paperIds = [s.fillSeed.fillPaperId, s.fillSeed.plainPaperId, s.printSeed.longPaperId, s.printSeed.shortPaperId]
      for (const pid of paperIds) await db.papers.delete(pid)
      await db.questions.delete(s.fillSeed.fillQid)
      await db.questions.delete(s.fillSeed.plainQid)
      await db.questions.delete(s.wrongSeed.qid)
      await db.questions.delete(s.wrongSeed.qid2)
      await db.wrongItems.delete(s.wrongSeed.wrongId)
      await db.wrongItems.delete(s.wrongSeed.wrongId2)
      const tasks = await db.studyTasks.toArray()
      for (const t of tasks) { if (t.title && (t.title.indexOf('d38 ') === 0 || t.linkKind !== null)) await db.studyTasks.delete(t.id) }
      const zones = await db.studyZones.toArray()
      for (const z of zones) { if (z.name === 'd38 英语') await db.studyZones.delete(z.id) }
      await study.saveStudyPrefs({ planningMode: 'single', calendar: { holidayWeekdays: [0, 6], dayOverrides: {} } })
      const papersLeft = await db.papers.toArray()
      const nodes = await db.nodes.toArray()
      for (const n of nodes) { if (!papersLeft.some((p) => p.id === n.paperId)) await db.nodes.delete(n.id) }
      return { papers: papersLeft.length, questions: (await db.questions.toArray()).length, tasks: (await db.studyTasks.toArray()).length }
    }, { fillSeed: meta.fillSeed, printSeed: meta.printSeed, wrongSeed: meta.wrongSeed })
    check('清理', 'd38 验收数据已清理、规划设置已还原', !!result, result)
  })

  check('全局', '无浏览器控制台错误', consoleErrors.length === 0, consoleErrors.slice(0, 5))
  check('全局', '无页面脚本错误', pageErrors.length === 0, pageErrors.slice(0, 5))
}

function reportSummary() {
  return {
    steps: steps.length, passedSteps: steps.filter((s) => s.status === 'passed').length, failedSteps: steps.filter((s) => s.status === 'failed').length,
    checks: checks.length, passedChecks: checks.filter((c) => c.ok).length, failedChecks: checks.filter((c) => !c.ok).length,
    shots: shots.length, consoleErrors: consoleErrors.length, pageErrors: pageErrors.length,
  }
}
function writeReport(ok, phase, error) {
  const finishedAt = Date.now()
  const report = { tool: 'verify-d38', mode: 'browser', ok, phase, scope: SCOPE, base: BASE, viewport: VIEWPORT, chrome: CHROME, headed: HEADED, browserVersion: meta.browserVersion || '', startedAt: startedAtISO, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, error: error ? String(error) : null, meta, summary: reportSummary(), steps, checks, shots, consoleErrorList: consoleErrors, pageErrorList: pageErrors }
  const file = path.join(ARTIFACTS, 'verify-report-d38.json')
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', 'utf8')
  log('')
  log('[verify-d38] 报告：' + rel(file))
}

async function run() {
  let failed = false
  try { await main() } catch (error) { failed = true; log(''); log('[verify-d38] 运行中断：' + (error instanceof Error ? (error.stack || error.message) : String(error))) }
  const summary = reportSummary()
  const ok = !failed && checks.length > 0 && checks.every((c) => c.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  writeReport(ok, failed ? 'run' : 'all', failed ? '运行过程中断，详见 steps 中的 failed 项' : null)
  log('')
  log('[verify-d38] RESULT ' + (ok ? 'PASS' : 'FAIL') + ' steps=' + summary.passedSteps + '/' + summary.steps + ' checks=' + summary.passedChecks + '/' + summary.checks + ' failedChecks=' + summary.failedChecks + ' consoleErrors=' + summary.consoleErrors + ' pageErrors=' + summary.pageErrors + ' shots=' + summary.shots + ' duration=' + Math.round((Date.now() - startedAt) / 1000) + 's')
  if (session) { try { await session.close() } catch {} }
  process.exit(ok ? 0 : 1)
}
run().catch((error) => { console.error('[verify-d38] 启动失败：' + (error instanceof Error ? (error.stack || error.message) : String(error))); process.exit(1) })
