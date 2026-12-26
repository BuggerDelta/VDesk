#!/usr/bin/env node
/**
 * VDesk 0.3.9 浏览器验收脚本（D34：首页改版 / 计划页 / 目标页 / 设置分页 / 开干休息离开 / 填空空宽预设 / 打印固定分页 / 手机首页）
 *
 * 用法：VDESK_URL=http://127.0.0.1:5173 node scripts/verify-d39.mjs  （需先 npm run dev，仅对 dev 服务器）
 * 输出：artifacts/verify-report-d39.json + artifacts/d39-*.png + artifacts/d39-print-long.pdf
 *
 * 覆盖：
 * A 首页改版：左侧大时钟、英文欢迎语、无 AI 输入条与右上新建按钮、无可用时间/每周计划
 * B 目标页：新建/编辑/完成/恢复/删除、分类筛选、实现时间文案、首页钉选上限 3
 * C 计划页：今日计划、可用时间与分区、每周计划、内嵌学习规划设置
 * D 设置分页：6 个分页切换，默认 AI 模型
 * E 开干 / 休息 / 继续开干 / 离开 / 撤销 / 完成任务
 * F 填空空宽预设：短/默认/中/长/多行(n 行) 在答题页、编辑弹层、卡片预览、打印页
 * G 打印固定分页：页眉 VDesk试卷、页脚 第 i 页 / 共 N 页、PDF 页数与 DOM 页数一致
 * H 手机 390px 首页无横向溢出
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
const SHOT_PREFIX = 'd39'
const SCOPE = ['A 首页改版', 'B 目标页与钉选上限', 'C 计划页', 'D 设置分页', 'E 开干休息离开', 'F 填空空宽预设', 'G 打印固定分页', 'H 手机首页无横向溢出']

let session = null
let page = null
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const startedAt = Date.now()
const startedAtISO = new Date().toISOString()
const meta = {}

function rel(file) { return path.relative(ROOT, file).replace(/\\/g, '/') }
function log(message) { console.log(String(message)) }
function slug(text) { return String(text).replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'step' }
function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  const suffix = detail === undefined ? '' : '「' + JSON.stringify(detail).slice(0, 320) + '」'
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
function parseDuration(text) {
  let minutes = 0
  const h = /(\d+)\s*小时/.exec(text || '')
  const m = /(\d+)\s*分钟/.exec(text || '')
  if (h) minutes += Number(h[1]) * 60
  if (m) minutes += Number(m[1])
  return minutes
}

async function main() {
  session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
  meta.browserVersion = session.browserInfo ? (session.browserInfo.Browser || '') : ''
  page = session.page
  page.setDefaultTimeout(20000)
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|DevTools/i.test(m.text())) consoleErrors.push({ text: m.text(), location: m.location() }) })
  page.on('pageerror', (e) => pageErrors.push({ message: e.message }))

  await gotoHash('/')
  await page.waitForSelector('[data-workbench]', { timeout: 30000 })
  const dates = await dbEval(async () => { const t = await import('/src/core/study/time.ts'); const k = t.logicalDayKey(Date.now()); return { todayKey: k, plus10: t.shiftDayKey(k, 10), plus5: t.shiftDayKey(k, 5) } })
  meta.dates = dates
  const todayKey = dates.todayKey

  // ---------------------------------------------------------------- A
  await step('A 统一工作台：登录即计划页（主界面与计划合并）', async () => {
    const url = page.url()
    check('A', '访问 / 重定向到计划工作台', url.indexOf('#/plan') >= 0, url)
    const structure = await page.evaluate(() => ({
      page: !!document.querySelector('[data-plan-page]'), workbench: !!document.querySelector('[data-workbench]'),
      hero: !!document.querySelector('[data-workbench-hero]'), zones: !!document.querySelector('[data-workbench-zones]'),
      timeline: !!document.querySelector('[data-workbench-timeline]'), plan: !!document.querySelector('[data-plan-section]'),
      maybe: !!document.querySelector('[data-study-maybe-section]'), goals: !!document.querySelector('[data-study-goals]'),
      time: !!document.querySelector('[data-study-time-section]'), week: !!document.querySelector('[data-study-week-section]'),
      oldLogin: !!document.querySelector('[data-desk-welcome]'), oldHero: !!document.querySelector('[data-study-hero]'),
      aiInput: !!document.querySelector('input[placeholder*="一句话指挥 AI"]'),
    }))
    check('A', '主界面并入 Clockie 工作台：Hero / 分区 / 排程 / 今日计划 / 还可以干 / 钉选目标', structure.page && structure.workbench && structure.hero && structure.zones && structure.timeline && structure.plan && structure.maybe && structure.goals, structure)
    check('A', '旧登录页 / 旧首页 Hero / AI 指令栏已移除；分区时间与周计划不在工作台默认视图', !structure.time && !structure.week && !structure.oldLogin && !structure.oldHero && !structure.aiInput, structure)

    const emptyGoal = await page.locator('[data-study-goal-empty], [data-workbench-goal-empty]').count()
    check('A', '尚无钉选目标时显示空态', emptyGoal > 0, emptyGoal)
    await shot('01-home', '统一后的工作台（主界面 = 计划页）')

    const navLinks = await page.evaluate(() => Array.from(document.querySelectorAll('aside a, nav a')).map((a) => a.getAttribute('href')))
    check('A', '侧栏导航含 /plan 与 /goals，且无重复的桌面入口', navLinks.some((h) => h && h.indexOf('/plan') >= 0) && navLinks.some((h) => h && h.indexOf('/goals') >= 0) && !navLinks.some((h) => h === '#/' || h === '/'), navLinks)
  })

  // ---------------------------------------------------------------- B
  await step('B 目标页：CRUD、分类筛选、实现时间、钉选上限 3', async () => {
    await page.click('a[href="#/goals"]')
    await page.waitForSelector('[data-goals-page]', { timeout: 15000 })
    const limit = await page.textContent('[data-goal-pin-limit]')
    check('B', '目标页声明钉选上限为 3', (limit || '').trim() === '3', limit)

    async function openNewGoal() {
      await page.click('[data-goal-new]')
      await page.waitForSelector('[role="dialog"] [data-goal-title-input]', { timeout: 8000 })
    }
    async function saveGoal() {
      await page.click('[data-goal-save]')
    }
    async function createGoal(title, opts) {
      await openNewGoal()
      await page.fill('[data-goal-title-input]', title)
      if (opts.category) await page.selectOption('[data-goal-category]', opts.category)
      if (opts.date) await page.fill('[data-goal-date]', opts.date)
      const pinBox = page.locator('[data-goal-pin]')
      if (opts.pin) await pinBox.check(); else await pinBox.uncheck()
      await saveGoal()
      await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-goal-title-input]'), null, { timeout: 10000 })
      await page.waitForTimeout(350)
    }

    await createGoal('d39 目标一：期末数学进前 20%', { category: 'study', date: dates.plus10, pin: true })
    await createGoal('d39 目标二：背完 3000 词', { category: 'habit', date: dates.plus5, pin: true })
    await createGoal('d39 目标三：读完一本书', { category: 'skill', pin: true })
    const countAfter3 = ((await page.textContent('[data-goal-pin-count]')) || '').trim()
    check('B', '新建 3 个并钉选后计数为「已钉选 3 / 3」', countAfter3.includes('3 / 3'), countAfter3)

    // 第 4 个尝试钉选 → 超上限报错
    await openNewGoal()
    await page.fill('[data-goal-title-input]', 'd39 目标四：物理实验报告')
    await page.selectOption('[data-goal-category]', 'exam')
    await page.locator('[data-goal-pin]').check()
    await saveGoal()
    const limitToast = await waitText('最多只能钉选 3 个目标', 6000)
    const dialogStillOpen = await page.locator('[role="dialog"] [data-goal-title-input]').count()
    check('B', '第 4 个目标钉选被拒绝并提示上限（弹层不关闭）', limitToast && dialogStillOpen > 0, { limitToast, dialogStillOpen })
    await page.locator('[data-goal-pin]').uncheck()
    await saveGoal()
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-goal-title-input]'), null, { timeout: 10000 })
    await page.waitForTimeout(350)
    const goalRows = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; return (await db.studyGoals.toArray()).filter((g) => g.title.indexOf('d39 ') === 0).map((g) => ({ id: g.id, title: g.title, pinned: g.pinned, targetDate: g.targetDate, category: g.category, status: g.status })) })
    const g4 = goalRows.find((g) => g.title.indexOf('目标四') >= 0)
    check('B', '取消钉选后第 4 个目标保存成功（pinned=false，分类 exam）', !!g4 && g4.pinned === false && g4.category === 'exam', g4)
    const g1 = goalRows.find((g) => g.title.indexOf('目标一') >= 0)
    const g2 = goalRows.find((g) => g.title.indexOf('目标二') >= 0)
    const g3 = goalRows.find((g) => g.title.indexOf('目标三') >= 0)
    meta.goals = { g1: g1 && g1.id, g2: g2 && g2.id, g3: g3 && g3.id, g4: g4 && g4.id }

    // 编辑目标一：实现时间改为今天
    await page.locator('[data-goal-item="' + g1.id + '"] [data-goal-edit]').click()
    await page.waitForSelector('[role="dialog"] [data-goal-title-input]', { timeout: 8000 })
    await page.fill('[data-goal-date]', todayKey)
    await saveGoal()
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-goal-title-input]'), null, { timeout: 10000 })
    await page.waitForTimeout(350)
    const g1Text = await page.locator('[data-goal-item="' + g1.id + '"]').innerText()
    check('B', '编辑实现时间为今天后显示「今天到期」', g1Text.includes('今天到期'), g1Text.slice(0, 120))
    const g2Text = await page.locator('[data-goal-item="' + g2.id + '"]').innerText()
    check('B', '目标二显示「还剩 5 天」实现时间', g2Text.includes('还剩 5 天'), g2Text.slice(0, 120))
    const pinnedBadges = await page.locator('[data-goal-pinned]').count()
    check('B', '列表显示 3 个「已钉在首页」徽标', pinnedBadges === 3, pinnedBadges)

    // 完成目标二 → 进入已完成、钉选数 2
    await page.locator('[data-goal-item="' + g2.id + '"] [data-goal-done-toggle]').click()
    await page.waitForTimeout(500)
    const doneInside = await page.locator('[data-goals-done] [data-goal-item="' + g2.id + '"]').count()
    const countAfterDone = ((await page.textContent('[data-goal-pin-count]')) || '').trim()
    const g2Done = await dbEval(async (id) => { const db = (await import('/src/core/db/schema.ts')).db; const g = await db.studyGoals.get(id); return { status: g.status, pinned: g.pinned } }, g2.id)
    check('B', '完成目标后移入已完成列表并自动取消钉选（已钉选 2 / 3）', doneInside === 1 && countAfterDone.includes('2 / 3') && g2Done.status === 'done' && g2Done.pinned === false, { doneInside, countAfterDone, g2Done })

    // 恢复目标二
    await page.locator('[data-goals-done] [data-goal-done-toggle]').first().click()
    await page.waitForTimeout(500)
    const g2Restored = await page.locator('[data-goals-active] [data-goal-item="' + g2.id + '"]').count()
    const g2State = await dbEval(async (id) => { const db = (await import('/src/core/db/schema.ts')).db; const g = await db.studyGoals.get(id); return { status: g.status, pinned: g.pinned } }, g2.id)
    check('B', '恢复目标后回到进行中且不自动钉选', g2Restored === 1 && g2State.status === 'active' && g2State.pinned === false, g2State)

    // 分类筛选
    await page.click('[data-goal-filter="exam"]')
    await page.waitForTimeout(200)
    const visibleTitles = await page.locator('[data-goals-active] [data-goal-item]').evaluateAll((els) => els.map((el) => (el.querySelector('[data-goal-title]') || {}).textContent || ''))
    const pressed = await page.getAttribute('[data-goal-filter="exam"]', 'aria-pressed')
    check('B', '分类筛选「考试」仅显示考试目标', pressed === 'true' && visibleTitles.length === 1 && visibleTitles[0].indexOf('目标四') >= 0, visibleTitles)
    await page.click('[data-goal-filter="all"]')
    await page.waitForTimeout(200)
    await shot('02-goals', '目标页：分类 / 钉选 / 进度 / 实现时间')

    // 删除目标四
    await page.locator('[data-goal-item="' + g4.id + '"] [data-goal-delete]').click()
    await page.waitForSelector('[data-confirm-ok]', { timeout: 8000 })
    await page.click('[data-confirm-ok]')
    await page.waitForFunction((id) => !document.querySelector('[data-goal-item="' + id + '"]'), g4.id, { timeout: 8000 })
    const left = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; return (await db.studyGoals.toArray()).filter((g) => g.title.indexOf('d39 ') === 0).length })
    check('B', '删除目标四后剩 3 个目标', left === 3, left)

    // 回首页验证钉选展示
    await gotoHash('/')
    await page.waitForSelector('[data-study-goals]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const pinnedHome = await page.evaluate(() => Array.from(document.querySelectorAll('[data-pinned-goal]')).map((el) => ({ title: (el.querySelector('[data-pinned-goal-title]') || {}).textContent || '', text: el.innerText || '' })))
    const titlesHome = pinnedHome.map((p) => p.title)
    check('B', '首页钉选区显示 2 个钉选目标（目标一、目标三）', pinnedHome.length === 2 && titlesHome.some((t) => t.includes('目标一')) && titlesHome.some((t) => t.includes('目标三')), titlesHome)
    const homeG1 = pinnedHome.find((p) => p.title.includes('目标一'))
    check('B', '首页钉选目标一显示「今天到期」与分类徽标', !!homeG1 && homeG1.text.includes('今天到期') && homeG1.text.includes('学习'), homeG1 && homeG1.text.slice(0, 140))
    check('B', '已完成/未钉选的目标二不出现在首页钉选区', !titlesHome.some((t) => t.includes('目标二')), titlesHome)
    await page.click('[data-pinned-goal="' + g1.id + '"]')
    await page.waitForTimeout(400)
    check('B', '点击首页钉选目标可跳转到目标页', (page.url() || '').indexOf('#/goals') >= 0, page.url())
    await gotoHash('/')
    await page.waitForSelector('[data-study-goals]', { timeout: 15000 })
    await shot('03-home-pinned', '首页右上角显示钉选目标（上限 3）')
  })

  // ---------------------------------------------------------------- C
  await step('C 计划页：今日计划 / 可用时间 / 每周计划 / 学习规划设置', async () => {
    await gotoHash('/')
    await page.waitForSelector('[data-plan-section]', { timeout: 15000 })
    // 今日计划快速添加（首页）
    await page.fill('[data-plan-add-input]', 'd39 计划页任务')
    await page.press('[data-plan-add-input]', 'Enter')
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-plan-title]')).some((el) => (el.textContent || '').includes('d39 计划页任务')), null, { timeout: 8000 })
    await page.waitForTimeout(400)
    const quickTask = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const rows = await db.studyTasks.toArray(); return rows.find((t) => t.title === 'd39 计划页任务') || null })
    check('C', '首页今日计划快速添加任务（plannedDate=今天）', !!quickTask && quickTask.plannedDate === todayKey && quickTask.importance === 'medium', quickTask && { id: quickTask.id, plannedDate: quickTask.plannedDate, importance: quickTask.importance, estimateMinutes: quickTask.estimateMinutes })
    // 计划页 Clockie 工作台
    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-page] [data-workbench]', { timeout: 15000 })
    const sections = await page.evaluate(() => ['[data-plan-page]', '[data-workbench]', '[data-workbench-hero]', '[data-workbench-zones]', '[data-workbench-timeline]', '[data-plan-new-task]', '[data-plan-nav="workbench"]'].map((s) => [s, !!document.querySelector(s)]))
    check('C', '计划页为 Clockie 工作台（Hero / 分区概览 / 今日排程 / 顶栏新建任务 / 侧边导航）', sections.every((s) => s[1]), sections)
    const planInfo = await dbEval(async (id) => {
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
      const inToday = plan.groups.filter((g) => g.key !== 'deferred').flatMap((g) => g.items).some((i) => i.task.id === id)
      const top = sched.timelineItems(plan)[0]
      return { inToday, topTitle: top ? top.task.title : '' }
    }, quickTask.id)
    await page.waitForTimeout(400)
    const timelineText = (await page.locator('[data-workbench-timeline]').innerText()) || ''
    check('C', '刚添加的任务进入今日计划排程；工作台「今日排程」显示排序第一的任务', planInfo.inToday && timelineText.length > 0 && (!planInfo.topTitle || timelineText.includes(planInfo.topTitle)), { planInfo, timelineText: timelineText.slice(0, 160) })
    // 高级新建
    await page.locator('[data-plan-new-task]:visible').first().click()
    await page.waitForSelector('[data-study-task-title]', { timeout: 8000 })
    await page.fill('[data-study-task-title]', 'd39 高级任务')
    await page.locator('[role="dialog"] input[type="number"]').first().fill('45')
    await page.click('[data-study-task-save]')
    await page.waitForFunction(() => !document.querySelector('[data-study-task-title]'), null, { timeout: 8000 })
    await page.waitForTimeout(400)
    const advTask = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const rows = await db.studyTasks.toArray(); return rows.find((t) => t.title === 'd39 高级任务') || null })
    check('C', '顶栏新建任务保存成功（预估 45 分钟）', !!advTask && advTask.estimateMinutes === 45 && advTask.plannedDate === todayKey, advTask && { id: advTask.id, estimateMinutes: advTask.estimateMinutes, plannedDate: advTask.plannedDate, pacing: advTask.pacing })

    // 可用时间：分区 +30，公共 +15
    await clickPlanTab('zones')
    await page.waitForSelector('[data-plan-zones-view] [data-study-time-section]', { timeout: 10000 })
    const zoneSections = await page.evaluate(() => ['[data-study-time-section]', '[data-study-week-section]', '[data-study-zone="zone-study"]', '[data-study-global-pool]'].map((s) => [s, !!document.querySelector(s)]))
    check('C', '计划页「分区与时间」包含可用时间 / 公共池 / 分区 / 每周计划', zoneSections.every((s) => s[1]), zoneSections)
    const before = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const rows = await db.studyWindows.toArray(); return rows.map((w) => ({ zoneId: w.zoneId, remain: w.remainMinutes })) })
    await page.click('[data-study-zone="zone-study"] [data-study-add-zone="30"]')
    await page.waitForTimeout(400)
    await page.click('[data-study-add-global="15"]')
    await page.waitForTimeout(400)
    const after = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const rows = await db.studyWindows.toArray(); return rows.map((w) => ({ zoneId: w.zoneId, remain: w.remainMinutes })) })
    const zoneSumBefore = before.filter((w) => w.zoneId === 'zone-study').reduce((n, w) => n + w.remain, 0)
    const zoneSumAfter = after.filter((w) => w.zoneId === 'zone-study').reduce((n, w) => n + w.remain, 0)
    const globalAfter = after.filter((w) => w.zoneId === null).reduce((n, w) => n + w.remain, 0)
    const globalText = ((await page.textContent('[data-study-global-remaining]')) || '').trim()
    check('C', '学习区 +30 分钟与公共池 +15 分钟生效', zoneSumAfter - zoneSumBefore === 30 && globalAfter === 15 && parseDuration(globalText) === 15, { zoneSumBefore, zoneSumAfter, globalAfter, globalText })
    // 周计划列
    const weekCellHasTask = await page.locator('[data-study-week-day="' + todayKey + '"] [data-study-week-task="' + quickTask.id + '"]').count()
    check('C', '每周计划今天列包含刚添加的任务', weekCellHasTask > 0, weekCellHasTask)
    const weekDays = await page.locator('[data-study-week-day]').count()
    check('C', '每周计划显示 7 天列', weekDays === 7, weekDays)
    // 设置入口：跳转到设置页学习规划（标签页 + 锚点）
    await page.locator('[data-plan-settings-link]:visible').first().click()
    await page.waitForSelector('[data-study-settings-section]', { timeout: 10000 })
    await page.waitForTimeout(400)
    const settingSections = await page.evaluate(() => ({
      hash: location.hash,
      selected: document.querySelector('[data-settings-tab="study"]')?.getAttribute('aria-selected'),
      study: !!document.querySelector('[data-study-settings-section]'),
      fixed: document.querySelectorAll('[data-study-fixed-zone]').length,
      single: !!document.querySelector('[data-study-mode-option="single"]'),
      multi: !!document.querySelector('[data-study-mode-option="multi"]'),
    }))
    check('C', '计划页设置入口跳到设置页学习规划（tab=study）并显示每分区固定可用时间', settingSections.hash.indexOf('tab=study') >= 0 && settingSections.selected === 'true' && settingSections.study && settingSections.fixed >= 2 && settingSections.single && settingSections.multi, settingSections)
    await page.click('[data-study-mode-option="multi"]')
    await page.waitForTimeout(450)
    const modeMulti = await dbEval(async () => { const r = await import('/src/core/study/repo.ts'); const p = await r.loadStudyPrefs(); return p.planningMode })
    check('C', '设置页学习规划：切换为多项并进并持久化', modeMulti === 'multi', modeMulti)
    await page.click('[data-study-mode-option="single"]')
    await page.waitForTimeout(450)
    const modeSingle = await dbEval(async () => { const r = await import('/src/core/study/repo.ts'); const p = await r.loadStudyPrefs(); return p.planningMode })
    check('C', '再切回专注单项并持久化', modeSingle === 'single', modeSingle)
    await page.click('[data-study-weekday="3"]')
    await page.waitForTimeout(450)
    const wd = await dbEval(async () => { const r = await import('/src/core/study/repo.ts'); const p = await r.loadStudyPrefs(); return p.calendar.holidayWeekdays })
    check('C', '设置页学习规划中切换周四为节假日并持久化', wd.includes(3), wd)
    await page.click('[data-study-weekday="3"]')
    await page.waitForTimeout(350)
    await shot('04-settings-study', '设置页：学习规划（固定可用时间 / 模式 / 日历）')
  })

  // ---------------------------------------------------------------- D
  await step('D 设置分页：6 个分页 + 默认 AI 模型', async () => {
    await gotoHash('/settings')
    await page.waitForSelector('[data-ai-settings]', { timeout: 15000 })
    const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('[data-settings-tab]')).map((el) => ({ tab: el.getAttribute('data-settings-tab'), text: (el.innerText || '').trim(), selected: el.getAttribute('aria-selected') })))
    check('D', '设置页拆分为 6 个分页（AI 模型/权限与工具包/学习规划/操作日志/数据与备份/外观与偏好）', tabs.length === 6 && ['model', 'permission', 'study', 'logs', 'backup', 'appearance'].every((t) => tabs.some((x) => x.tab === t)), tabs.map((t) => t.text))
    const defaultSelected = tabs.find((t) => t.selected === 'true')
    const defaultPanel = await page.locator('[data-settings-panel="model"]').count()
    check('D', '默认选中「AI 模型」分页并只显示该面板', defaultSelected && defaultSelected.tab === 'model' && defaultPanel === 1 && (await page.locator('[data-settings-panel]').count()) === 1, { defaultSelected, defaultPanel })

    const expectations = [
      ['permission', '权限'],
      ['study', '学习规划'],
      ['logs', '操作日志'],
      ['backup', '导出 ZIP'],
      ['appearance', '纸感暖色'],
    ]
    for (const [tab, feature] of expectations) {
      await page.click('[data-settings-tab="' + tab + '"]')
      await page.waitForTimeout(350)
      const info = await page.evaluate((t) => { const panels = Array.from(document.querySelectorAll('[data-settings-panel]')); const panel = document.querySelector('[data-settings-panel="' + t + '"]'); return { panelCount: panels.length, active: panels[0] ? panels[0].getAttribute('data-settings-panel') : null, text: panel ? (panel.innerText || '') : '', selected: document.querySelector('[data-settings-tab="' + t + '"]').getAttribute('aria-selected'), hasStudy: !!document.querySelector('[data-settings-panel="' + t + '"] [data-study-settings-section]'), hasMode: !!document.querySelector('[data-settings-panel="' + t + '"] [data-study-mode-option]') } }, tab)
      check('D', '切换到「' + tab + '」分页：仅显示对应面板且内容包含「' + feature + '」', info.panelCount === 1 && info.active === tab && info.selected === 'true' && info.text.includes(feature), { active: info.active, panelCount: info.panelCount, selected: info.selected, text: info.text.slice(0, 80) })
      if (tab === 'study') {
        check('D', '学习规划分页内含模式选择（专注单项 / 多项并进）与工作日设置', info.hasStudy && info.hasMode && info.text.includes('专注单项') && info.text.includes('多项并进') && info.text.includes('节假日'), { hasStudy: info.hasStudy, hasMode: info.hasMode })
        await shot('05-settings-study', '设置页：分页栏 + 学习规划分页')
      }
    }
    await page.click('[data-settings-tab="model"]')
    await page.waitForTimeout(250)
  })

  // ---------------------------------------------------------------- E
  await step('E 开干 / 休息 / 继续 / 结束本轮 / 完成接力 / 暂时跳过', async () => {
    await gotoHash('/')
    await page.waitForSelector('[data-workbench]', { timeout: 15000 })
    await page.fill('[data-plan-add-input]', 'd39 专注任务')
    await page.press('[data-plan-add-input]', 'Enter')
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-plan-title]')).some((el) => (el.textContent || '').includes('d39 专注任务')), null, { timeout: 8000 })
    await page.waitForTimeout(500)
    const baseRemain = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const wins = await db.studyWindows.toArray(); return wins.reduce((n, w) => n + w.remainMinutes, 0) })
    await page.click('[data-workbench-start]')
    await page.waitForSelector('[data-plan-addtime-confirm]', { timeout: 8000 })
    await page.click('[data-plan-addtime-row="zone-study"] button')
    await page.click('[data-plan-addtime-row="zone-study"] [data-plan-addtime-preset="30"]')
    await page.click('[data-plan-addtime-confirm]')
    await page.waitForFunction(() => document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'working', null, { timeout: 10000 })
    await page.waitForTimeout(400)
    const timerA = ((await page.textContent('[data-workbench-timer]')) || '').trim()
    const sessionA = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = await db.kv.get('study.session'); return row ? row.value : null })
    check('E', '开干并加 30 分钟后进入专注（Hero 计时 + 会话 working）', /^\d{2}:\d{2}$/.test(timerA) && !!sessionA && sessionA.phase === 'working', { timerA, phase: sessionA && sessionA.phase, taskId: sessionA && sessionA.taskId })
    const heroButtons = await page.$$eval('[data-workbench-hero] button', (els) => els.map((e) => (e.innerText || '').trim()))
    check('E', '专注时出现：休息一下 / 完成当前任务 / 结束本轮专注 / 暂时跳过该任务', ['休息一下', '完成当前任务', '结束本轮专注', '暂时跳过该任务'].every((t) => heroButtons.indexOf(t) >= 0), heroButtons)
    await page.waitForTimeout(1300)
    const timerB = ((await page.textContent('[data-workbench-timer]')) || '').trim()
    check('E', '专注计时每秒递增', timerA !== timerB, { timerA, timerB })
    await shot('06-session', '开干中：Hero 计时 + 休息 / 完成 / 结束 / 跳过')
    await page.click('[data-workbench-break]')
    await page.waitForFunction(() => document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'break', null, { timeout: 8000 })
    await page.waitForTimeout(350)
    const breakTimer = ((await page.textContent('[data-workbench-timer]')) || '').trim()
    const sessionBreak = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = await db.kv.get('study.session'); return row ? row.value : null })
    check('E', '点击「休息一下」进入 5 分钟休息（break 倒计时 + 持久化）', /^(0[0-5]):\d{2}$/.test(breakTimer) && !!sessionBreak && sessionBreak.phase === 'break' && typeof sessionBreak.breakEndsAt === 'number', { breakTimer, phase: sessionBreak && sessionBreak.phase })
    const resumeLabel = ((await page.locator('[data-workbench-resume]').innerText()) || '').trim()
    await page.click('[data-workbench-resume]')
    await page.waitForFunction(() => document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'working', null, { timeout: 8000 })
    await page.waitForTimeout(300)
    const sessionResume = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = await db.kv.get('study.session'); return row ? row.value : null })
    check('E', '休息中点击「继续开干」恢复工作计时', resumeLabel.includes('继续开干') && !!sessionResume && sessionResume.phase === 'working', { resumeLabel, phase: sessionResume && sessionResume.phase })
    await page.click('[data-workbench-end-focus]')
    await page.waitForFunction(() => document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'off', null, { timeout: 8000 })
    const endToast = await waitText('已结束本轮专注', 4000)
    const afterEnd = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = await db.kv.get('study.session'); const wins = await db.studyWindows.toArray(); return { session: row ? row.value : null, remain: wins.reduce((n, w) => n + w.remainMinutes, 0) } })
    check('E', '「结束本轮专注」结束会话但保留已添加的可用时间（+30 分钟）并提示', endToast && afterEnd.session === null && afterEnd.remain === baseRemain + 30, { endToast, afterEnd, baseRemain })
    await shot('07-ended', '结束本轮专注后的工作台')

    // 再次开干 + 完成当前任务应接力下一项
    await page.click('[data-workbench-start]')
    await page.waitForSelector('[data-plan-addtime-confirm]', { timeout: 8000 })
    await page.click('[data-plan-addtime-row="global"] [data-plan-addtime-preset="15"]')
    await page.click('[data-plan-addtime-confirm]')
    await page.waitForFunction(() => document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'working', null, { timeout: 10000 })
    await page.waitForTimeout(400)
    const beforeComplete = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = await db.kv.get('study.session'); const t = row ? await db.studyTasks.get(row.value.taskId) : null; return { session: row ? row.value : null, task: t ? { id: t.id, title: t.title, status: t.status } : null } })
    await page.click('[data-workbench-complete]')
    await page.waitForTimeout(1200)
    const afterComplete = await dbEval(async (id) => { const db = (await import('/src/core/db/schema.ts')).db; const row = await db.kv.get('study.session'); const t = id ? await db.studyTasks.get(id) : null; return { session: row ? row.value : null, task: t ? { id: t.id, status: t.status } : null, doneText: document.querySelector('[data-workbench-done]')?.innerText || '' } }, beforeComplete.task && beforeComplete.task.id)
    check('E', '专注中完成当前任务：任务标记完成，且在当前可用时间未用完时自动接力下一项继续专注', !!beforeComplete.task && afterComplete.task && afterComplete.task.status === 'done' && !!afterComplete.session && afterComplete.session.phase === 'working' && afterComplete.session.taskId !== beforeComplete.task.id && afterComplete.doneText.indexOf(beforeComplete.task.title) >= 0, { before: beforeComplete.task && beforeComplete.task.title, afterTask: afterComplete.task, next: afterComplete.session && afterComplete.session.title })
    const beforeSkipId = afterComplete.session ? afterComplete.session.taskId : null
    await page.click('[data-workbench-skip]')
    await page.waitForTimeout(900)
    const afterSkip = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const row = await db.kv.get('study.session'); return row ? row.value : null })
    check('E', '「暂时跳过该任务」切换到另一项任务并继续保持专注会话', !!afterSkip && afterSkip.phase === 'working' && afterSkip.taskId !== beforeSkipId, { beforeSkipId, afterTaskId: afterSkip && afterSkip.taskId, title: afterSkip && afterSkip.title })
    await page.click('[data-workbench-end-focus]')
    await page.waitForFunction(() => document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'off', null, { timeout: 8000 })
    await page.waitForTimeout(400)
  })

  // ---------------------------------------------------------------- F
  await step('F 填空空宽预设：短/默认/中/长/多行(n 行)', async () => {
    const seed = await dbEval(async () => {
      const papers = await import('/src/core/papers/index.ts')
      const db = (await import('/src/core/db/schema.ts')).db
      const created = await papers.createPaper({ title: 'd39 填空预设', subject: '数学', kind: 'exam', folderId: null })
      const paperId = created.paper.id
      const shapes = ['short', 'default', 'medium', 'long', 'lines']
      for (const shape of shapes) {
        const isLines = shape === 'lines'
        await papers.addQuestion(paperId, { type: 'fill', subject: '数学', stem: (isLines ? '多行空：' : '空：') + '{{1}}', answer: 'x', score: 5, difficulty: 2, tags: [], stemImages: [], blankCount: 1, blankShape: shape, blankLines: isLines ? 3 : undefined })
      }
      const qs = (await db.questions.toArray()).filter((q) => q.stem === '空：{{1}}' || q.stem === '多行空：{{1}}')
      return { paperId, rows: qs.map((q) => ({ id: q.id, stem: q.stem, blankShape: q.blankShape, blankWidth: q.blankWidth, blankLines: q.blankLines })) }
    })
    meta.fillSeed = seed
    const expectWidths = { short: 60, default: 120, medium: 200, long: 320, lines: 120 }
    const shapesOk = ['short', 'default', 'medium', 'long', 'lines'].every((shape) => seed.rows.some((q) => q.blankShape === shape && q.blankWidth === expectWidths[shape] && (shape === 'lines' ? q.blankLines === 3 : true)))
    check('F', '入库 5 种空宽预设（blankWidth 60/120/200/320/120，多行 3 行）', seed.rows.length === 5 && shapesOk, seed.rows)

    await gotoHash('/paper/' + seed.paperId + '/answer')
    await page.waitForSelector('[data-answer-question]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const answerInfo = await page.evaluate(() => Array.from(document.querySelectorAll('[data-answer-question]')).map((q) => { const el = q.querySelector('[data-inline-fill-blank]'); if (!el) return { missing: true }; const rect = el.getBoundingClientRect(); return { tag: el.tagName, width: Math.round(rect.width), height: Math.round(rect.height), rows: el.getAttribute('rows'), text: (q.innerText || '').slice(0, 20) } }))
    check('F', '答题页：短/默认/中/长 4 个内联空宽度分别为 60/120/200/320px', answerInfo.length === 5 && ['60', '120', '200', '320'].every((w, i) => answerInfo[i] && answerInfo[i].tag === 'INPUT' && answerInfo[i].width === Number(w)), answerInfo)
    const linesInfo = answerInfo[4] || {}
    check('F', '答题页：多行空渲染为 3 行 textarea', linesInfo.tag === 'TEXTAREA' && linesInfo.rows === '3' && linesInfo.height > 55, linesInfo)
    // 填第一空并刷新回填
    const firstBlank = page.locator('[data-answer-question] [data-inline-fill-blank]').first()
    await firstBlank.fill('x')
    await page.evaluate(() => { const el = document.querySelector('[data-answer-question] [data-inline-fill-blank]'); if (el) el.blur() })
    await page.waitForTimeout(1200)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-answer-question]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const firstValue = await page.locator('[data-answer-question] [data-inline-fill-blank]').first().inputValue()
    check('F', '内联空作答自动保存，刷新后回填', firstValue === 'x', firstValue)
    await shot('08-fill-presets-answer', '填空空宽预设：短 / 默认 / 中 / 长 / 多行 3 行')

    // 试卷编辑页：卡片预览 + 编辑弹层选项
    await gotoHash('/paper/' + seed.paperId)
    await page.waitForSelector('[data-question-card]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const cards = await page.locator('[data-question-card]').evaluateAll((els) => els.map((el) => ({ stemText: (el.innerText || '').slice(0, 30), singleLines: Array.from(el.querySelectorAll('[data-fill-blank-line]')).filter((x) => !x.closest('[data-fill-blank-lines]')).length, multiBlocks: Array.from(el.querySelectorAll('[data-fill-blank-lines]')).map((b) => b.querySelectorAll('[data-fill-blank-line]').length), widths: Array.from(el.querySelectorAll('[data-fill-blank-line]')).filter((x) => !x.closest('[data-fill-blank-lines]')).map((x) => Math.round(x.getBoundingClientRect().width)) })))
    const presetCard = cards.find((c) => c.stemText.includes('空：')) || cards[0]
    check('F', '试卷卡片预览：单行空显示对应宽度横线，多行空显示 3 行横线块', cards.some((c) => c.multiBlocks.length === 1 && c.multiBlocks[0] === 3) && cards.filter((c) => c.singleLines > 0).length >= 3, cards)
    await page.locator('[data-question-card]').first().locator('[data-question-edit]').click()
    await page.waitForSelector('[role="dialog"] [data-blank-shape-select]', { timeout: 8000 })
    const shapeOptions = await page.locator('[role="dialog"] [data-blank-shape-select] option').evaluateAll((els) => els.map((o) => o.textContent || ''))
    check('F', '填空编辑弹层提供 5 种空宽预设选项（短/默认/中/长/多行（n 行））', shapeOptions.length === 5 && shapeOptions.some((t) => t.includes('短')) && shapeOptions.some((t) => t.includes('默认')) && shapeOptions.some((t) => t.includes('中')) && shapeOptions.some((t) => t.includes('长')) && shapeOptions.some((t) => t.includes('多行')), shapeOptions)
    await page.selectOption('[role="dialog"] [data-blank-shape-select]', 'lines')
    await page.waitForSelector('[role="dialog"] [data-blank-lines-input]', { timeout: 5000 })
    await page.fill('[role="dialog"] [data-blank-lines-input]', '4')
    await page.click('[role="dialog"] [aria-label="保存题目"]')
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] [data-blank-shape-select]'), null, { timeout: 10000 })
    await page.waitForTimeout(500)
    const edited = await dbEval(async () => { const db = (await import('/src/core/db/schema.ts')).db; const qs = await db.questions.toArray(); const q = qs.find((x) => x.stem === '空：{{1}}' && x.blankShape === 'lines'); return q ? { blankShape: q.blankShape, blankLines: q.blankLines, blankWidth: q.blankWidth } : null })
    check('F', '编辑第一空为多行 4 行并保存：blankShape=lines、blankLines=4、blankWidth=120', !!edited && edited.blankShape === 'lines' && edited.blankLines === 4 && edited.blankWidth === 120, edited)

    // 打印页横线
    await gotoHash('/paper/' + seed.paperId + '/print')
    await page.waitForSelector('[data-print-page][data-print-page-state="ready"]', { timeout: 20000 })
    await page.waitForTimeout(500)
    const printFill = await page.evaluate(() => {
      const all = Array.from(document.querySelectorAll('[data-print-page] [data-fill-blank-line]'))
      const blocks = Array.from(document.querySelectorAll('[data-print-page] [data-fill-blank-lines]')).map((b) => b.querySelectorAll('[data-fill-blank-line]').length)
      const singles = all.filter((el) => !el.closest('[data-fill-blank-lines]')).map((el) => Math.round(el.getBoundingClientRect().width))
      return { total: all.length, blocks, singles: singles.sort((a, b) => a - b) }
    })
    check('F', '打印页：多行空块 4 行 + 3 行，单行横线宽 120/200/320px，共 10 条横线', printFill.total === 10 && printFill.blocks.length === 2 && printFill.blocks.includes(4) && printFill.blocks.includes(3) && printFill.singles.join(',') === '120,200,320', printFill)
  })

  // ---------------------------------------------------------------- G
  await step('G 打印固定分页：页眉 VDesk试卷 / 页脚页码 / PDF 页数', async () => {
    const seed = await dbEval(async () => {
      const papers = await import('/src/core/papers/index.ts')
      const long = await papers.createPaper({ title: 'd39 打印长卷', subject: '数学', kind: 'exam', folderId: null })
      for (let i = 1; i <= 36; i += 1) {
        await papers.addQuestion(long.paper.id, { type: 'answer', subject: '数学', stem: '第 ' + i + ' 题：已知函数 f(x) = x^2 - ' + i + 'x + ' + (i * 2) + '，求函数的最小值，并说明取得最小值时 x 的取值。', answer: '略', score: 5, difficulty: 3, tags: [], stemImages: [] })
      }
      const short = await papers.createPaper({ title: 'd39 打印短卷', subject: '数学', kind: 'exam', folderId: null })
      await papers.addQuestion(short.paper.id, { type: 'judge', subject: '数学', stem: '1 + 1 = 2。', answer: 'T', score: 2, difficulty: 1, tags: [], stemImages: [] })
      return { longPaperId: long.paper.id, shortPaperId: short.paper.id }
    })
    meta.printSeed = seed

    await gotoHash('/paper/' + seed.longPaperId + '/print')
    await page.waitForSelector('[data-print-page][data-print-page-state="ready"]', { timeout: 25000 })
    await page.waitForTimeout(600)
    const info = await page.evaluate(() => {
      const articles = Array.from(document.querySelectorAll('[data-print-sheet-page]'))
      const pages = articles.map((a) => {
        const content = a.querySelector('.print-page-content')
        const rect = content ? content.getBoundingClientRect() : null
        const blocks = content ? Array.from(content.children) : []
        const last = blocks[blocks.length - 1]
        const lastBottom = last && rect ? last.getBoundingClientRect().bottom - rect.bottom : 0
        return { index: Number(a.getAttribute('data-print-sheet-page')), header: ((a.querySelector('.print-page-header') || {}).innerText || '').trim(), footer: ((a.querySelector('.print-page-footer') || {}).innerText || '').trim(), questions: a.querySelectorAll('[data-print-question]').length, overflow: content ? content.scrollHeight - content.clientHeight : 0, lastBottom: Math.round(lastBottom), height: Math.round(a.getBoundingClientRect().height), width: Math.round(a.getBoundingClientRect().width) }
      })
      const toolbar = document.querySelector('[data-no-print]')
      return { totalPages: articles.length, pages, questions: document.querySelectorAll('[data-print-question]').length, toolbar: toolbar ? (toolbar.innerText || '').trim() : '', state: (document.querySelector('[data-print-page]') || { getAttribute: () => null }).getAttribute('data-print-page-state'), measure: document.querySelectorAll('[data-print-measure] [data-print-question]').length, hasFooterText: (document.body.innerText || '').includes('试卷结束') }
    })
    meta.printInfo = { totalPages: info.totalPages, pages: info.pages }
    const N = info.totalPages
    check('G', '长卷固定分页为多页（N ≥ 2）且渲染全部 36 题', N >= 2 && info.questions === 36 && info.pages.reduce((n, p) => n + p.questions, 0) === 36 && info.measure === 0, { N, questions: info.questions, measure: info.measure })
    const headerOk = info.pages.every((p) => p.header.includes('VDesk试卷') && p.header.includes('d39 打印长卷'))
    check('G', '每页页眉包含「VDesk试卷」与试卷标题', headerOk, info.pages.slice(0, 2).map((p) => p.header))
    const footerOk = info.pages.every((p, i) => { const t = p.footer.replace(/\s+/g, ' '); return t.includes('第 ' + (i + 1) + ' 页 / 共 ' + N + ' 页') })
    check('G', '每页页脚为「第 i 页 / 共 N 页」', footerOk, info.pages.slice(0, 3).map((p) => p.footer))
    const noOverflow = info.pages.every((p) => p.overflow <= 2 && p.lastBottom <= 2)
    check('G', '每页内容不溢出页面内容区（未裁切题目）', noOverflow, info.pages.map((p) => ({ page: p.index, overflow: p.overflow, lastBottom: p.lastBottom, q: p.questions })))
    check('G', '工具栏显示「共 N 页 · A4」，正文含结束语且无旧试卷袋顶行', info.toolbar.includes('共 ' + N + ' 页') && info.toolbar.includes('A4') && info.hasFooterText && !info.toolbar.includes('试卷袋'), { toolbar: info.toolbar.slice(0, 120) })
    await shot('09-print-long', '打印预览：固定分页（页眉 VDesk试卷 + 页脚页码）')
    await page.emulateMedia({ media: 'print' })
    await page.waitForTimeout(350)
    const printStyle = await page.evaluate(() => {
      const toolbar = document.querySelector('[data-no-print]')
      const first = document.querySelector('[data-print-sheet-page]')
      const fs = first ? getComputedStyle(first) : null
      const shell = document.querySelector('[data-app-shell]')
      return { toolbarDisplay: toolbar ? getComputedStyle(toolbar).display : 'missing', breakAfter: fs && fs.breakAfter, pageBreakAfter: fs && fs.pageBreakAfter, width: first ? Math.round(first.getBoundingClientRect().width) : 0, height: first ? Math.round(first.getBoundingClientRect().height) : 0, shellDisplay: shell ? getComputedStyle(shell).display : 'missing', shellOverflow: shell ? getComputedStyle(shell).overflow : 'missing' }
    })
    check('G', '打印媒体：隐藏工具栏、分页页 break-after: page、外壳回到文档流', printStyle.toolbarDisplay === 'none' && printStyle.breakAfter === 'page' && printStyle.shellDisplay === 'block' && printStyle.shellOverflow === 'visible', printStyle)
    const longPdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true })
    const longPdfPath = path.join(ARTIFACTS, 'd39-print-long.pdf')
    fs.writeFileSync(longPdfPath, longPdf)
    const longPages = countPdfPages(longPdf)
    meta.longPdf = { pages: longPages, bytes: longPdf.length, file: rel(longPdfPath) }
    check('G', '长卷 PDF 页数与固定分页页数一致（PDF ' + longPages + ' 页 = DOM ' + N + ' 页）', longPages === N, meta.longPdf)
    await page.emulateMedia({ media: null })

    await gotoHash('/paper/' + seed.shortPaperId + '/print')
    await page.waitForSelector('[data-print-page][data-print-page-state="ready"]', { timeout: 20000 })
    await page.waitForTimeout(500)
    const shortInfo = await page.evaluate(() => { const articles = Array.from(document.querySelectorAll('[data-print-sheet-page]')); return { N: articles.length, footer: articles[0] ? ((articles[0].querySelector('.print-page-footer') || {}).innerText || '').trim() : '', toolbar: ((document.querySelector('[data-no-print]') || {}).innerText || '').trim() } })
    const shortPdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true })
    const shortPages = countPdfPages(shortPdf)
    check('G', '短卷固定为 1 页：页脚「第 1 页 / 共 1 页」，PDF 1 页', shortInfo.N === 1 && shortInfo.footer.replace(/\s+/g, ' ').includes('第 1 页 / 共 1 页') && shortPages === 1, { ...shortInfo, pdfPages: shortPages })
    await shot('10-print-short', '短卷：单页含页眉页脚')
  })

  // ---------------------------------------------------------------- H
  await step('H 手机 390px：首页 / 计划页 / 目标页无横向溢出', async () => {
    const mobile = await session.context.newPage()
    await mobile.setViewportSize({ width: 390, height: 844 })
    mobile.on('console', (m) => { if (m.type() === 'error' && !/favicon|DevTools/i.test(m.text())) consoleErrors.push({ text: '[mobile] ' + m.text(), location: m.location() }) })
    mobile.on('pageerror', (e) => pageErrors.push({ message: '[mobile] ' + e.message }))
    try {
      await mobile.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' })
      await mobile.waitForSelector('[data-plan-page]', { timeout: 30000 })
      await mobile.waitForTimeout(400)
      const home = await mobile.evaluate(() => {
        const doc = document.documentElement
        const scroll = document.querySelector('[data-app-scroll]')
        const clock = document.querySelector('[data-desk-clock]')
        const offenders = []
        for (const el of Array.from(document.querySelectorAll('body *'))) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          if (el.classList.contains('sr-only') || (el.closest && el.closest('.sr-only'))) continue
          if (rect.right > window.innerWidth + 0.5) {
            const cs = getComputedStyle(el)
            if (cs.position === 'fixed') continue
            offenders.push({ tag: el.tagName, cls: String(el.className).slice(0, 70), right: Math.round(rect.right), width: Math.round(rect.width) })
            if (offenders.length >= 10) break
          }
        }
        return { innerWidth: window.innerWidth, docScrollW: doc.scrollWidth, bodyScrollW: document.body.scrollWidth, appScrollW: scroll ? scroll.scrollWidth : null, appClientW: scroll ? scroll.clientWidth : null, hero: !!document.querySelector('[data-workbench-hero]'), clockW: clock ? Math.round(clock.getBoundingClientRect().width) : 0, offenders }
      })
      check('H', '手机访问 / 进入统一工作台（Hero 存在）', home.hero, { hero: home.hero })
      check('H', '手机首页无横向溢出（文档 / body / 滚动容器）', home.docScrollW <= home.innerWidth + 1 && home.bodyScrollW <= home.innerWidth + 1 && home.appScrollW !== null && home.appScrollW <= home.appClientW + 1, { innerWidth: home.innerWidth, docScrollW: home.docScrollW, bodyScrollW: home.bodyScrollW, appScrollW: home.appScrollW, appClientW: home.appClientW })
      check('H', '手机首页可见元素均不超出视口右边界', home.offenders.length === 0, home.offenders)
      const mobileShot = path.join(ARTIFACTS, SHOT_PREFIX + '-mobile-home.png')
      await mobile.screenshot({ path: mobileShot, fullPage: true })
      shots.push({ name: 'mobile-home', note: '手机 390px 首页（整页）', file: rel(mobileShot) })
      log('  shot ' + rel(mobileShot))

      const routeCheck = async (route, selector, label) => {
        await mobile.goto(BASE + '/#' + route, { waitUntil: 'domcontentloaded' })
        await mobile.waitForSelector(selector, { timeout: 20000 })
        await mobile.waitForTimeout(500)
        const m = await mobile.evaluate(() => {
          const doc = document.documentElement
          const scroll = document.querySelector('[data-app-scroll]')
          const offenders = []
          for (const el of Array.from(document.querySelectorAll('body *'))) {
            const rect = el.getBoundingClientRect()
            if (rect.width === 0 || rect.height === 0) continue
            if (el.classList.contains('sr-only') || (el.closest && el.closest('.sr-only'))) continue
            if (rect.right > window.innerWidth + 0.5) {
              const cs = getComputedStyle(el)
              if (cs.position === 'fixed') continue
              offenders.push({ tag: el.tagName, cls: String(el.className).slice(0, 70), right: Math.round(rect.right), width: Math.round(rect.width) })
              if (offenders.length >= 10) break
            }
          }
          return { innerWidth: window.innerWidth, docScrollW: doc.scrollWidth, bodyScrollW: document.body.scrollWidth, appScrollW: scroll ? scroll.scrollWidth : null, appClientW: scroll ? scroll.clientWidth : null, offenders, title: (document.querySelector('h1') || {}).innerText || '' }
        })
        check('H', label + '无横向溢出（文档 / body / 滚动容器 / 可见元素）', m.docScrollW <= m.innerWidth + 1 && m.bodyScrollW <= m.innerWidth + 1 && m.appScrollW !== null && m.appScrollW <= m.appClientW + 1 && m.offenders.length === 0, m)
      }
      await routeCheck('/plan', '[data-plan-page]', '手机计划页')
      await routeCheck('/goals', '[data-goals-page]', '手机目标页')
      await routeCheck('/bank', '[data-bank-page]', '手机题库页')
      const mobilePlanShot = path.join(ARTIFACTS, SHOT_PREFIX + '-mobile-goals.png')
      await mobile.screenshot({ path: mobilePlanShot, fullPage: true })
      shots.push({ name: 'mobile-goals', note: '手机 390px 目标页（整页）', file: rel(mobilePlanShot) })
      log('  shot ' + rel(mobilePlanShot))
    } finally {
      await mobile.close().catch(() => {})
    }
  })

  // ---------------------------------------------------------------- 清理
  await step('清理验收数据', async () => {
    const result = await dbEval(async (s) => {
      const db = (await import('/src/core/db/schema.ts')).db
      const study = await import('/src/core/study/repo.ts')
      const paperIds = [s.fillSeed.paperId, s.printSeed.longPaperId, s.printSeed.shortPaperId]
      for (const pid of paperIds) await db.papers.delete(pid)
      const qs = await db.questions.toArray()
      for (const q of qs) { if (q.stem === '空：{{1}}' || q.stem === '多行空：{{1}}' || /^第 \d+ 题：已知函数 f\(x\) = x\^2 - \d+x/.test(q.stem || '')) await db.questions.delete(q.id) }
      const tasks = await db.studyTasks.toArray()
      for (const t of tasks) { if ((t.title || '').indexOf('d39 ') === 0) await db.studyTasks.delete(t.id) }
      const goals = await db.studyGoals.toArray()
      for (const g of goals) { if ((g.title || '').indexOf('d39 ') === 0) await db.studyGoals.delete(g.id) }
      await db.studyWindows.clear()
      await db.studyEvents.clear()
      await db.kv.delete('study.session')
      const nodes = await db.nodes.toArray()
      const papersLeft = await db.papers.toArray()
      for (const n of nodes) { if (!papersLeft.some((p) => p.id === n.paperId)) await db.nodes.delete(n.id) }
      await study.saveStudyPrefs({ planningMode: 'single', calendar: { holidayWeekdays: [0, 6], dayOverrides: {} } })
      return { papers: (await db.papers.toArray()).length, goals: (await db.studyGoals.toArray()).length, tasks: (await db.studyTasks.toArray()).length }
    }, { fillSeed: meta.fillSeed, printSeed: meta.printSeed })
    check('清理', 'd39 验收数据已清理、规划设置已还原', !!result, result)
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
  const report = { tool: 'verify-d39', mode: 'browser', ok, phase, scope: SCOPE, base: BASE, viewport: VIEWPORT, chrome: CHROME, headed: HEADED, browserVersion: meta.browserVersion || '', startedAt: startedAtISO, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, error: error ? String(error) : null, meta, summary: reportSummary(), steps, checks, shots, consoleErrorList: consoleErrors, pageErrorList: pageErrors }
  const file = path.join(ARTIFACTS, 'verify-report-d39.json')
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', 'utf8')
  log('')
  log('[verify-d39] 报告：' + rel(file))
}

async function run() {
  let failed = false
  try { await main() } catch (error) { failed = true; log(''); log('[verify-d39] 运行中断：' + (error instanceof Error ? (error.stack || error.message) : String(error))) }
  const summary = reportSummary()
  const ok = !failed && checks.length > 0 && checks.every((c) => c.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  writeReport(ok, failed ? 'run' : 'all', failed ? '运行过程中断，详见 steps 中的 failed 项' : null)
  log('')
  log('[verify-d39] RESULT ' + (ok ? 'PASS' : 'FAIL') + ' steps=' + summary.passedSteps + '/' + summary.steps + ' checks=' + summary.passedChecks + '/' + summary.checks + ' failedChecks=' + summary.failedChecks + ' consoleErrors=' + summary.consoleErrors + ' pageErrors=' + summary.pageErrors + ' shots=' + summary.shots + ' duration=' + Math.round((Date.now() - startedAt) / 1000) + 's')
  if (session) { try { await session.close() } catch {} }
  process.exit(ok ? 0 : 1)
}
run().catch((error) => { console.error('[verify-d39] 启动失败：' + (error instanceof Error ? (error.stack || error.message) : String(error))); process.exit(1) })
