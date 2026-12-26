#!/usr/bin/env node
/**
 * VDesk 0.4.0 浏览器验收脚本（D41：计划页 Clockie 式改造 / 任务清单 / 分区 / 回顾 / 设置与备份 / 弹层内边距 / 手机布局）
 *
 * 用法：VDESK_URL=http://127.0.0.1:5173 node scripts/verify-d41.mjs  （需先 npm run dev，仅对 dev 服务器）
 * 输出：artifacts/verify-report-d41.json + artifacts/d41-*.png
 *
 * 覆盖：
 * A 工作台结构：顶栏（状态/时钟/逻辑日/已投入/已放弃/三个按钮）、侧栏（5 导航/分区/安全卡）、工作台五区、分区卡片加任务、新建任务弹层内边距
 * B 开干会话：开干→加时弹层（分区单选 / 预设 / 自定义 / 摘要）→专注计时→休息→继续→离开→撤销→再次离开
 * C 任务清单：筛选 / 空态 / 子任务 / 折叠展开 / 完成父任务 / 编辑 / 同级排序 / 删除
 * D 分区与时间：ZonePanel / 每周计划 / 分区任务卡 / 公共加时 / 卡片加任务与编辑
 * E 回顾：四项统计 / 7 日条 / 分区投入 / 流水 / 已完成任务 / 撤销最近一条
 * F 设置与备份：规划模式切换持久化 + 备份区
 * G 手机 390px：五个页签无横向溢出、可见元素不越界、新建任务与加时弹层内边距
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
const SHOT_PREFIX = 'd41'
const SCOPE = ['A 工作台结构', 'B 开干会话', 'C 任务清单', 'D 分区与时间', 'E 回顾', 'F 设置与备份', 'G 手机 390px']
const VIEW_SELECTOR = { workbench: '[data-workbench]', tasks: '[data-plan-tasks-view]', zones: '[data-plan-zones-view]', review: '[data-plan-review]', settings: '[data-plan-settings-view]' }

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
let workTask = null
let quickTask = null
let childTask = null
let zoneTask = null
let delTask = null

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
    await page.waitForFunction(function (value) { return (document.body.innerText || '').indexOf(value) >= 0 }, text, { timeout: timeout || 12000 })
    return true
  } catch { return false }
}
async function dbEval(fn, arg) { return page.evaluate(fn, arg) }
async function clickPlanTab(key, pg) {
  const p = pg || page
  const nav = p.locator('[data-plan-nav="' + key + '"]:visible')
  if (await nav.count()) await nav.first().click()
  else await p.locator('[data-plan-tab="' + key + '"]:visible').first().click()
  await p.waitForTimeout(500)
}
async function paddingInfo(pg, selector) {
  return pg.evaluate(function (sel) {
    const target = document.querySelector(sel)
    if (!target) return null
    const dialog = target.closest('[role="dialog"]')
    if (!dialog) return null
    let el = target.parentElement
    let body = null
    while (el && el !== dialog) {
      const cs = getComputedStyle(el)
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && parseFloat(cs.paddingLeft) >= 12) { body = el; break }
      el = el.parentElement
    }
    if (!body) return null
    const tr = target.getBoundingClientRect()
    const br = body.getBoundingClientRect()
    return {
      padLeft: getComputedStyle(body).paddingLeft,
      padRight: getComputedStyle(body).paddingRight,
      leftGap: Math.round(tr.left - br.left),
      rightGap: Math.round(br.right - tr.right),
      bodyClass: String(body.className).slice(0, 100)
    }
  }, selector)
}
function pendingCount(text) { const m = String(text || '').match(/(\d+)\s*件/); return m ? parseInt(m[1], 10) : NaN }
async function closeDialogByCancel(pg) {
  const btn = pg.locator('[role="dialog"] button', { hasText: '取消' }).first()
  await btn.click()
  await pg.waitForFunction(function () { return !document.querySelector('[role="dialog"]') }, null, { timeout: 6000 }).catch(function () {})
  await pg.waitForTimeout(250)
}

async function main() {
  session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
  meta.browserVersion = session.browserInfo ? (session.browserInfo.Browser || '') : ''
  page = session.page
  page.setDefaultTimeout(20000)
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon|DevTools/i.test(m.text())) consoleErrors.push({ text: m.text(), location: m.location() }) })
  page.on('pageerror', function (e) { pageErrors.push({ message: e.message }) })

  await gotoHash('/plan')
  await page.waitForSelector('[data-plan-page] [data-workbench]', { timeout: 30000 })
  const dates = await dbEval(async function () { const t = await import('/src/core/study/time.ts'); return { todayKey: t.logicalDayKey(Date.now()) } })
  const todayKey = dates.todayKey
  meta.todayKey = todayKey

  // ---------------------------------------------------------------- A
  await step('A 工作台结构：Clockie 顶栏 / 侧栏 / 工作台 + 弹层内边距', async function () {
    await page.waitForTimeout(500)
    const top = await page.evaluate(function () {
      function txt(sel) { const el = document.querySelector(sel); return el ? (el.innerText || '').trim() : '' }
      return {
        topbar: !!document.querySelector('[data-plan-topbar]'),
        hasBrand: txt('[data-plan-topbar]').indexOf('现在该干什么') >= 0 && txt('[data-plan-topbar]').indexOf('计划') >= 0,
        phase: document.querySelector('[data-plan-status-phase]') ? document.querySelector('[data-plan-status-phase]').getAttribute('data-plan-status-phase') : null,
        clock: txt('[data-plan-clock]'),
        invested: txt('[data-plan-top-invested]'),
        cleared: txt('[data-plan-top-cleared]'),
        navs: Array.from(document.querySelectorAll('[data-plan-nav]')).map(function (el) { return el.getAttribute('data-plan-nav') }),
        sidebarZones: document.querySelectorAll('[data-plan-sidebar-zones] [data-plan-sidebar-zone]').length,
        safe: !!document.querySelector('[data-plan-sidebar-safe]'),
        newTask: !!document.querySelector('[data-plan-new-task]'),
        exportBtn: !!document.querySelector('[data-plan-export]'),
        leaveBtn: !!document.querySelector('[data-plan-leave]')
      }
    })
    check('A', '顶栏：品牌 / 离开时间 / 时钟与逻辑日 / 今日已投入 / 已放弃', top.topbar && top.hasBrand && top.phase === 'off' && /现在 \d{2}:\d{2} · 逻辑日 \d{4}-\d{2}-\d{2} 04:00 → 次日 03:59/.test(top.clock) && top.invested.indexOf('今日已投入') === 0 && top.cleared.indexOf('已放弃') === 0, top)
    check('A', '顶栏按钮：新建任务 / 导出备份 / 离开', top.newTask && top.exportBtn && top.leaveBtn, top)
    check('A', '桌面侧栏：5 个导航 + 分区列表 + 本机安全保存', top.navs.join(',') === 'workbench,tasks,zones,review,settings' && top.sidebarZones >= 2 && top.safe, top)
    const wb = await page.evaluate(function () {
      function txt(sel) { const el = document.querySelector(sel); return el ? (el.innerText || '').trim() : '' }
      return {
        hero: !!document.querySelector('[data-workbench-hero]'),
        zones: !!document.querySelector('[data-workbench-zones]'),
        timeline: !!document.querySelector('[data-workbench-timeline]'),
        quick: !!document.querySelector('[data-workbench-quick]'),
        done: !!document.querySelector('[data-workbench-done]'),
        title: txt('[data-workbench-title]'),
        pending: txt('[data-workbench-stat="pending"]'),
        groups: Array.from(document.querySelectorAll('[data-workbench-group]')).map(function (el) { return el.getAttribute('data-workbench-group') })
      }
    })
    check('A', '工作台包含 Hero / 分区概览 / 今日排程 / 快速开始 / 今日已完成', wb.hero && wb.zones && wb.timeline && wb.quick && wb.done && wb.title === '现在没在干活', wb)
    check('A', '排程分组计数 4 类齐全', wb.groups.join(',') === 'mustDo,canDo,deferred,atRisk', wb.groups)
    const openCountStart = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ts = await db.studyTasks.toArray(); return ts.filter(function (t) { return t.status !== 'done' }).length })
    const pendingStart = pendingCount(wb.pending)
    check('A', 'Hero 待办数与数据库未完成任务数一致', pendingStart === openCountStart, { pendingStart, openCountStart })

    await page.click('[data-workbench-zone-addtask="zone-study"]')
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 8000 })
    const padDesktop = await paddingInfo(page, '[data-study-task-title]')
    check('A', '新建任务弹层内容有左右内边距（桌面 24px）', !!padDesktop && parseFloat(padDesktop.padLeft) >= 20 && parseFloat(padDesktop.padRight) >= 20 && padDesktop.leftGap >= 20 && padDesktop.rightGap >= 20, padDesktop)
    const defaults = await page.evaluate(function () {
      const dialog = document.querySelector('[role="dialog"]')
      const selects = dialog ? Array.from(dialog.querySelectorAll('select')) : []
      const dateInput = dialog ? dialog.querySelector('input[type="date"]') : null
      return { zone: selects[0] ? selects[0].value : '', importance: selects[1] ? selects[1].value : '', date: dateInput ? dateInput.value : '', heading: (dialog ? dialog.innerText : '').indexOf('新建任务') >= 0 }
    })
    check('A', '分区卡片加任务：默认所属分区为点击的分区、日期为今天、中等重要度', defaults.zone === 'zone-study' && defaults.date === todayKey && defaults.importance === 'medium' && defaults.heading, defaults)
    await page.fill('[data-study-task-title]', 'd41 工作台任务')
    await page.locator('[role="dialog"] input[type="number"]').first().fill('20')
    await page.click('[data-study-task-save]')
    await page.waitForFunction(function () { return !document.querySelector('[data-study-task-title]') }, null, { timeout: 8000 })
    await page.waitForTimeout(500)
    workTask = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ts = await db.studyTasks.toArray(); return ts.find(function (x) { return x.title === 'd41 工作台任务' }) || null })
    check('A', '保存「d41 工作台任务」：zone-study / 今天 / 20 分钟 / 中等', !!workTask && workTask.zoneId === 'zone-study' && workTask.plannedDate === todayKey && workTask.estimateMinutes === 20 && workTask.importance === 'medium', workTask && { id: workTask.id, zoneId: workTask.zoneId, plannedDate: workTask.plannedDate, estimateMinutes: workTask.estimateMinutes, importance: workTask.importance })
    if (workTask) meta.workTaskId = workTask.id

    await page.click('[data-workbench-new-task]')
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 8000 })
    await page.fill('[data-study-task-title]', 'd41 快速任务')
    await page.locator('[role="dialog"] input[type="number"]').first().fill('10')
    await page.click('[data-study-task-save]')
    await page.waitForFunction(function () { return !document.querySelector('[data-study-task-title]') }, null, { timeout: 8000 })
    await page.waitForTimeout(500)
    quickTask = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ts = await db.studyTasks.toArray(); return ts.find(function (x) { return x.title === 'd41 快速任务' }) || null })
    check('A', '快速开始「新任务」创建「d41 快速任务」（默认学习分区、今天、10 分钟）', !!quickTask && quickTask.zoneId === 'zone-study' && quickTask.plannedDate === todayKey && quickTask.estimateMinutes === 10, quickTask && { id: quickTask.id, zoneId: quickTask.zoneId, plannedDate: quickTask.plannedDate, estimateMinutes: quickTask.estimateMinutes })
    if (quickTask) meta.quickTaskId = quickTask.id
    const wb2 = await page.evaluate(function () {
      const p = document.querySelector('[data-workbench-stat="pending"]')
      const q = document.querySelector('[data-workbench-quick]')
      return { pending: p ? (p.innerText || '').trim() : '', quickText: q ? (q.innerText || '') : '' }
    })
    check('A', '创建两项后 Hero 待办数 +2 且快速开始列表显示新任务', pendingCount(wb2.pending) === pendingStart + 2 && wb2.quickText.indexOf('d41 工作台任务') >= 0 && wb2.quickText.indexOf('d41 快速任务') >= 0, wb2)
    await shot('01-workbench', '计划页 Clockie 工作台（桌面 1440x900）')
  })

  // ---------------------------------------------------------------- B
  await step('B 开干会话：加时弹层 → 专注 → 休息 → 继续 → 离开 → 撤销', async function () {
    const winStudyBefore = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ws = await db.studyWindows.toArray(); return ws.filter(function (w) { return w.zoneId === 'zone-study' }).reduce(function (s, w) { return s + w.remainMinutes }, 0) })
    await page.click('[data-workbench-start]')
    await page.waitForSelector('[data-plan-addtime-confirm]', { timeout: 8000 })
    const dlg = await page.evaluate(function () {
      const rows = Array.from(document.querySelectorAll('[data-plan-addtime-row]'))
      return {
        title: (document.querySelector('[role="dialog"]')?.innerText || '').indexOf('开工前：你现在有多少时间？') >= 0,
        rows: rows.map(function (r) { return { key: r.getAttribute('data-plan-addtime-row'), sel: r.getAttribute('data-plan-addtime-selected') } }),
        summary: (document.querySelector('[data-plan-addtime-summary]')?.innerText || '').trim()
      }
    })
    const zoneCount = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; return (await db.studyZones.toArray()).length })
    check('B', '点「开干！」先弹出「你现在有多少时间」加时弹层', dlg.title && dlg.rows.length === zoneCount + 1 && dlg.rows[0].key === 'global' && dlg.rows[0].sel === '1', dlg)
    await page.locator('[data-plan-addtime-row="zone-study"] button').first().click()
    await page.waitForSelector('[data-plan-addtime-row="zone-study"] [data-plan-addtime-preset="30"]', { timeout: 5000 })
    const selInfo = await page.evaluate(function () {
      const r = document.querySelector('[data-plan-addtime-row="zone-study"]')
      return { sel: r ? r.getAttribute('data-plan-addtime-selected') : null, selectedCount: Array.from(document.querySelectorAll('[data-plan-addtime-row]')).filter(function (x) { return x.getAttribute('data-plan-addtime-selected') === '1' }).length }
    })
    check('B', '加时弹层按分区单选（选中「学习」后仅该行高亮）', selInfo.sel === '1' && selInfo.selectedCount === 1, selInfo)
    await page.click('[data-plan-addtime-row="zone-study"] [data-plan-addtime-preset="30"]')
    const sum30 = ((await page.textContent('[data-plan-addtime-summary]')) || '').trim()
    check('B', '预设 30 分钟：摘要显示本次加 30 分钟与分区名', sum30.indexOf('本次加 30m') >= 0 && sum30.indexOf('学习') >= 0, sum30)
    await page.click('[data-plan-addtime-row="zone-study"] [data-plan-addtime-custom-toggle]')
    await page.fill('[data-plan-addtime-row="zone-study"] [data-plan-addtime-custom-input]', '45')
    const sum45 = ((await page.textContent('[data-plan-addtime-summary]')) || '').trim()
    check('B', '自定义 45 分钟：摘要实时为「本次加 45 分钟」', sum45.indexOf('本次加 45m') >= 0, sum45)
    await page.click('[data-plan-addtime-row="zone-study"] [data-plan-addtime-preset="30"]')
    await page.waitForTimeout(150)
    await shot('02-addtime-dialog', '开干前的「你现在有多少时间」加时弹层')
    await page.click('[data-plan-addtime-confirm]')
    await page.waitForFunction(function () { return !document.querySelector('[data-plan-addtime-confirm]') }, null, { timeout: 8000 })
    await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'working' }, null, { timeout: 10000 })
    await page.waitForTimeout(500)
    const sessRow = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; return (await db.kv.get('study.session')) || null })
    const sess = sessRow ? sessRow.value : null
    const winStudyAfter = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ws = await db.studyWindows.toArray(); return ws.filter(function (w) { return w.zoneId === 'zone-study' }).reduce(function (s, w) { return s + w.remainMinutes }, 0) })
    check('B', '确认「加 30 并开干」：为「学习」加 30 分钟当前可用时间', winStudyAfter - winStudyBefore === 30, { winStudyBefore, winStudyAfter })
    check('B', '确认后进入专注会话（kv study.session.phase=working）', !!sess && sess.phase === 'working' && !!sess.taskId, sess && { phase: sess.phase, taskId: sess.taskId, title: sess.title })
    const focusInfo = await page.evaluate(function () {
      const item = document.querySelector('[data-workbench-timeline-item]')
      const titleEl = document.querySelector('[data-workbench-title]')
      const timerEl = document.querySelector('[data-workbench-timer]')
      return {
        firstId: item ? item.getAttribute('data-workbench-timeline-item') : null,
        title: titleEl ? (titleEl.innerText || '').trim() : '',
        timer: timerEl ? (timerEl.innerText || '').trim() : '',
        startBtn: !!document.querySelector('[data-workbench-start]'),
        breakBtn: !!document.querySelector('[data-workbench-break]'),
        completeBtn: !!document.querySelector('[data-workbench-complete]'),
        phase: document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase')
      }
    })
    const sessionTaskTitle = await dbEval(async function (id) { const db = (await import('/src/core/db/schema.ts')).db; const t = id ? await db.studyTasks.get(id) : null; return t ? t.title : '' }, sess && sess.taskId)
    check('B', '专注开始的是排程第一项（Hero 显示任务标题与 MM:SS 计时、顶栏 working）', focusInfo.phase === 'working' && !!sess && sess.taskId === focusInfo.firstId && focusInfo.title === sessionTaskTitle && focusInfo.title !== '现在没在干活' && /^\d{2}:\d{2}$/.test(focusInfo.timer) && !focusInfo.startBtn && focusInfo.breakBtn && focusInfo.completeBtn, { focusInfo, sessionTaskTitle })
    await page.waitForTimeout(1300)
    const timerB = ((await page.textContent('[data-workbench-timer]')) || '').trim()
    check('B', '专注计时每秒走动', /^\d{2}:\d{2}$/.test(timerB) && timerB !== focusInfo.timer, { a: focusInfo.timer, b: timerB })
    await page.click('[data-workbench-break]')
    await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'break' }, null, { timeout: 8000 })
    await page.waitForTimeout(350)
    const breakInfo = await page.evaluate(function () {
      return {
        title: (document.querySelector('[data-workbench-title]')?.innerText || '').trim(),
        timer: (document.querySelector('[data-workbench-timer]')?.innerText || '').trim(),
        resume: !!document.querySelector('[data-workbench-resume]'),
        phase: document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase')
      }
    })
    const sBreak = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const s = await db.kv.get('study.session'); return s && s.value ? s.value.phase : null })
    check('B', '「休息一下」进入 break：Hero 显示「休息一下，马上回来」、倒计时与继续按钮', breakInfo.phase === 'break' && sBreak === 'break' && breakInfo.title === '休息一下，马上回来' && /^\d{2}:\d{2}$/.test(breakInfo.timer) && breakInfo.resume, { breakInfo, sBreak })
    await shot('03-break', '休息中的 Hero（倒计时 + 继续开干）')
    await page.click('[data-workbench-resume]')
    await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'working' }, null, { timeout: 8000 })
    await page.waitForTimeout(350)
    const resumed = await page.evaluate(function () { return { phase: document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase'), timer: !!document.querySelector('[data-workbench-timer]'), breakBtn: !!document.querySelector('[data-workbench-break]') } })
    check('B', '「继续开干」恢复专注计时', resumed.phase === 'working' && resumed.timer && resumed.breakBtn, resumed)
    await page.click('[data-plan-leave]')
    await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'off' }, null, { timeout: 8000 })
    await page.waitForTimeout(450)
    const afterLeave = await page.evaluate(function () {
      return {
        title: (document.querySelector('[data-workbench-title]')?.innerText || '').trim(),
        startBtn: !!document.querySelector('[data-workbench-start]'),
        undoBtn: !!document.querySelector('[data-workbench-undo]'),
        timer: !!document.querySelector('[data-workbench-timer]')
      }
    })
    const leaveDb = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const s = await db.kv.get('study.session'); const ws = await db.studyWindows.toArray(); return { session: s ? s.value : null, windows: ws.length, remain: ws.reduce(function (sum, w) { return sum + w.remainMinutes }, 0) } })
    check('B', '顶栏「离开」：会话清空、可用时间清空、回到离开时间并出现撤销入口', afterLeave.title === '现在没在干活' && afterLeave.startBtn && !afterLeave.timer && leaveDb.session === null && leaveDb.remain === 0 && afterLeave.undoBtn, { afterLeave, leaveDb })
    check('B', '离开后提示「已离开…清空当前可用时间」', await waitText('已离开', 4000), null)
    await page.click('[data-workbench-undo]')
    await page.waitForTimeout(500)
    const undoDb = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ws = await db.studyWindows.toArray(); return { windows: ws.length, remain: ws.reduce(function (s, w) { return s + w.remainMinutes }, 0) } })
    check('B', '撤销离开：恢复被清空的可用时间（30 分钟）', undoDb.windows > 0 && undoDb.remain === 30, undoDb)
    await page.click('[data-plan-leave]')
    await page.waitForTimeout(500)
    const clearedAgain = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ws = await db.studyWindows.toArray(); return { windows: ws.length, remain: ws.reduce(function (sum, w) { return sum + w.remainMinutes }, 0) } })
    check('B', '再次离开后当前可用时间归零（为后续步骤留出干净状态）', clearedAgain.remain === 0, clearedAgain)
    await shot('04-after-leave', '离开后的工作台')
  })

  // ---------------------------------------------------------------- C
  await step('C 任务清单：筛选 / 空态 / 子任务 / 折叠 / 完成 / 编辑 / 排序 / 删除', async function () {
    await clickPlanTab('tasks')
    await page.waitForSelector('[data-plan-tasks-view] [data-pt-tree]', { timeout: 10000 })
    const taskCount = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; return (await db.studyTasks.toArray()).filter(function (t) { return t.status !== 'done' && t.parentId === null }).length })
    const rootRows = await page.locator('li[data-pt-item][data-pt-level="0"]').count()
    const summary0 = ((await page.textContent('[data-pt-summary]')) || '').trim()
    check('C', '任务清单打开默认「未完成」：根任务行数与数据库一致', rootRows === taskCount && summary0.indexOf('显示') === 0 && (await page.locator('[data-pt-filters] select').count()) === 3, { rootRows, taskCount, summary0 })

    await page.selectOption('[data-pt-filter-importance]', 'high')
    await page.waitForTimeout(300)
    const highTitles = await page.locator('[data-pt-title]').allInnerTexts()
    check('C', '按重要度「高」筛选：只剩高重要度任务', highTitles.length > 0 && highTitles.every(function (t) { return t.indexOf('d41 ') !== 0 }) && highTitles.some(function (t) { return t.indexOf('整理本周的数学资料') >= 0 }), highTitles)
    await page.selectOption('[data-pt-filter-status]', 'done')
    await page.waitForTimeout(300)
    const emptyVisible = await page.locator('[data-pt-empty]').count()
    check('C', '无匹配筛选结果时显示空态', emptyVisible === 1, emptyVisible)
    await page.click('[data-pt-filter-clear]')
    await page.waitForTimeout(300)
    const rowsAfterClear = await page.locator('li[data-pt-item][data-pt-level="0"]').count()
    check('C', '「清空筛选」恢复默认未完成列表', rowsAfterClear === taskCount && (await page.locator('[data-pt-empty]').count()) === 0, rowsAfterClear)
    const zoneOptions = await page.locator('[data-pt-filter-zone] option').evaluateAll(function (els) { return els.map(function (e) { return e.value }) })
    const emptyZone = zoneOptions.find(function (v) { return v !== 'all' && v !== 'zone-study' }) || 'all'
    if (emptyZone !== 'all') {
      await page.selectOption('[data-pt-filter-zone]', emptyZone)
      await page.waitForTimeout(300)
      const zoneEmpty = await page.locator('[data-pt-empty]').count()
      check('C', '按无任务分区筛选显示空态', zoneEmpty === 1, { emptyZone, zoneEmpty })
      await page.click('[data-pt-filter-clear]')
      await page.waitForTimeout(300)
    }

    if (!workTask || !quickTask) throw new Error('缺少前置任务 d41 工作台任务/快速任务')
    await page.click('[data-pt-add-child="' + workTask.id + '"]')
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 8000 })
    const headChild = await page.evaluate(function () { return (document.querySelector('[role="dialog"]')?.innerText || '').indexOf('新建子任务') >= 0 })
    check('C', '点击「+」打开新建子任务弹层', headChild, headChild)
    await page.fill('[data-study-task-title]', 'd41 子任务')
    await page.locator('[role="dialog"] input[type="number"]').first().fill('15')
    await page.click('[data-study-task-save]')
    await page.waitForFunction(function () { return !document.querySelector('[data-study-task-title]') }, null, { timeout: 8000 })
    await page.waitForSelector('[data-pt-title]:has-text("d41 子任务")', { timeout: 8000 }).catch(function () {})
    await page.waitForTimeout(400)
    childTask = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ts = await db.studyTasks.toArray(); return ts.find(function (x) { return x.title === 'd41 子任务' }) || null })
    check('C', '子任务入库：parentId=工作台任务、继承学习分区、预估 15 分钟', !!childTask && childTask.parentId === workTask.id && childTask.zoneId === 'zone-study' && childTask.estimateMinutes === 15, childTask && { id: childTask.id, parentId: childTask.parentId, zoneId: childTask.zoneId, estimateMinutes: childTask.estimateMinutes })
    if (childTask) meta.childTaskId = childTask.id
    const childRow = page.locator('li[data-pt-item="' + (childTask ? childTask.id : '') + '"]')
    const childLevel = await childRow.getAttribute('data-pt-level')
    const progress0 = ((await page.textContent('[data-pt-progress="' + workTask.id + '"]')) || '').trim()
    check('C', '子任务行缩进 1 级且父任务显示进度 0/1', childLevel === '1' && progress0 === '0/1', { childLevel, progress0 })
    await page.click('[data-pt-collapse="' + workTask.id + '"]')
    await page.waitForTimeout(250)
    const childHidden = (await page.locator('li[data-pt-item="' + childTask.id + '"]').count()) === 0
    await page.click('[data-pt-collapse="' + workTask.id + '"]')
    await page.waitForTimeout(250)
    const childShown = (await page.locator('li[data-pt-item="' + childTask.id + '"]').count()) === 1
    check('C', '父任务可折叠/展开子任务', childHidden && childShown, { childHidden, childShown })

    await page.click('[data-pt-toggle="' + childTask.id + '"]')
    await page.waitForFunction(function (id) { return document.querySelector('[data-pt-progress="' + id + '"]')?.innerText.trim() === '1/1' }, workTask.id, { timeout: 8000 }).catch(function () {})
    await page.waitForTimeout(400)
    const childDone = await dbEval(async function (id) { const db = (await import('/src/core/db/schema.ts')).db; const t = await db.studyTasks.get(id); return t ? { status: t.status, doneAt: t.doneAt } : null }, childTask.id)
    const progress1 = ((await page.textContent('[data-pt-progress="' + workTask.id + '"]')) || '').trim()
    check('C', '完成任务「d41 子任务」后父任务进度 1/1', !!childDone && childDone.status === 'done' && progress1 === '1/1', { childDone, progress1 })
    await page.click('[data-pt-toggle="' + workTask.id + '"]')
    await page.waitForFunction(function (id) { return !document.querySelector('[data-pt-item="' + id + '"]') }, workTask.id, { timeout: 8000 }).catch(function () {})
    await page.waitForTimeout(400)
    const parentDone = await dbEval(async function (id) { const db = (await import('/src/core/db/schema.ts')).db; const t = await db.studyTasks.get(id); return t ? t.status : null }, workTask.id)
    check('C', '子任务全部完成后可完成父任务，父任务从「未完成」列表消失', parentDone === 'done' && (await page.locator('li[data-pt-item="' + workTask.id + '"]').count()) === 0, { parentDone })

    await page.click('[data-pt-edit="' + quickTask.id + '"]')
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 8000 })
    const editValue = await page.inputValue('[data-study-task-title]')
    check('C', '编辑弹层回填任务标题', editValue === 'd41 快速任务', editValue)
    await page.fill('[data-study-task-title]', 'd41 快速任务改')
    await page.click('[data-study-task-save]')
    await page.waitForFunction(function () { return !document.querySelector('[data-study-task-title]') }, null, { timeout: 8000 })
    await page.waitForFunction(function (id) { return (document.querySelector('[data-pt-item="' + id + '"]')?.innerText || '').indexOf('d41 快速任务改') >= 0 }, quickTask.id, { timeout: 8000 }).catch(function () {})
    await page.waitForTimeout(300)
    const edited = await dbEval(async function (id) { const db = (await import('/src/core/db/schema.ts')).db; const t = await db.studyTasks.get(id); return t ? t.title : '' }, quickTask.id)
    check('C', '编辑任务标题保存成功', edited === 'd41 快速任务改', edited)

    const orderBefore = await page.locator('li[data-pt-item][data-pt-level="0"]').evaluateAll(function (els) { return els.map(function (e) { return e.getAttribute('data-pt-item') }) })
    const quickIndex = orderBefore.indexOf(quickTask.id)
    let moved = false
    if (quickIndex >= 0) {
      if (quickIndex > 0) await page.click('[data-pt-up="' + quickTask.id + '"]')
      else await page.click('[data-pt-down="' + quickTask.id + '"]')
      await page.waitForFunction(function (args) { const rows = Array.from(document.querySelectorAll('li[data-pt-item][data-pt-level="0"]')).map(function (e) { return e.getAttribute('data-pt-item') }); return rows.indexOf(args.id) !== args.index && rows.indexOf(args.id) >= 0 }, { id: quickTask.id, index: quickIndex }, { timeout: 8000 }).catch(function () {})
      await page.waitForTimeout(300)
      const orderAfter = await page.locator('li[data-pt-item][data-pt-level="0"]').evaluateAll(function (els) { return els.map(function (e) { return e.getAttribute('data-pt-item') }) })
      moved = orderAfter.indexOf(quickTask.id) !== quickIndex && Math.abs(orderAfter.indexOf(quickTask.id) - quickIndex) === 1
      check('C', '同级排序：上移/下移按钮调整任务顺序', moved, { before: quickIndex, after: orderAfter.indexOf(quickTask.id) })
    } else {
      check('C', '同级排序：任务在未完成根列表中可见', false, orderBefore)
    }

    await page.click('[data-pt-toggle="' + quickTask.id + '"]')
    await page.waitForFunction(function (id) { return !document.querySelector('[data-pt-item="' + id + '"]') }, quickTask.id, { timeout: 8000 }).catch(function () {})
    await page.waitForTimeout(400)
    const quickDone = await dbEval(async function (id) { const db = (await import('/src/core/db/schema.ts')).db; const t = await db.studyTasks.get(id); return t ? t.status : null }, quickTask.id)
    check('C', '标记完成「d41 快速任务改」并从列表消失', quickDone === 'done' && (await page.locator('li[data-pt-item="' + quickTask.id + '"]').count()) === 0, quickDone)

    await page.selectOption('[data-pt-filter-status]', 'done')
    await page.waitForTimeout(400)
    const doneTitles = await page.locator('[data-pt-title]').allInnerTexts()
    check('C', '「已完成」筛选显示今天完成的 3 项（子任务 / 工作台任务 / 快速任务改）', doneTitles.length === 3 && doneTitles.some(function (t) { return t.indexOf('d41 子任务') >= 0 }) && doneTitles.some(function (t) { return t.indexOf('d41 工作台任务') >= 0 }) && doneTitles.some(function (t) { return t.indexOf('d41 快速任务改') >= 0 }), doneTitles)
    await page.selectOption('[data-pt-filter-status]', 'open')
    await page.waitForTimeout(300)
    await shot('05-tasks', '任务清单（未完成）')

    await page.locator('[data-plan-new-task]:visible').first().click()
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 8000 })
    await page.fill('[data-study-task-title]', 'd41 待删除')
    await page.click('[data-study-task-save]')
    await page.waitForFunction(function () { return !document.querySelector('[data-study-task-title]') }, null, { timeout: 8000 })
    await page.waitForTimeout(450)
    delTask = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ts = await db.studyTasks.toArray(); return ts.find(function (x) { return x.title === 'd41 待删除' }) || null })
    check('C', '顶栏「新建任务」在任务清单中创建新任务', !!delTask, delTask && { id: delTask.id })
    if (delTask) {
      await page.click('[data-pt-delete="' + delTask.id + '"]')
      await page.waitForSelector('[data-confirm-ok]', { timeout: 8000 })
      await page.click('[data-confirm-ok]')
      await page.waitForFunction(function (id) { return !document.querySelector('[data-pt-item="' + id + '"]') }, delTask.id, { timeout: 8000 })
      await page.waitForTimeout(350)
      const delLeft = await dbEval(async function (id) { const db = (await import('/src/core/db/schema.ts')).db; return !!(await db.studyTasks.get(id)) }, delTask.id)
      check('C', '删除任务（确认弹层）后从数据库移除', delLeft === false, delLeft)
    }
  })

  // ---------------------------------------------------------------- D
  await step('D 分区与时间：ZonePanel / 每周计划 / 分区任务卡 / 公共加时 / 卡片加任务', async function () {
    await clickPlanTab('zones')
    await page.waitForSelector('[data-plan-zones-view]', { timeout: 10000 })
    await page.waitForTimeout(400)
    const zoneCount = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; return (await db.studyZones.toArray()).length })
    const zInfo = await page.evaluate(function () { return { time: !!document.querySelector('[data-study-time-section]'), pool: !!document.querySelector('[data-study-global-pool]'), week: !!document.querySelector('[data-study-week-section]'), days: document.querySelectorAll('[data-study-week-day]').length, todayCols: document.querySelectorAll('[data-study-week-today="on"]').length, zonePanels: document.querySelectorAll('[data-study-zone]').length, zoneCards: document.querySelectorAll('[data-zone-task-card]').length } })
    check('D', '分区视图：可用时间面板 + 公共时间池 + 每周计划 7 天（今天 1 列）+ 每分区任务卡', zInfo.time && zInfo.pool && zInfo.week && zInfo.days === 7 && zInfo.todayCols === 1 && zInfo.zonePanels === zoneCount && zInfo.zoneCards === zoneCount, { ...zInfo, zoneCount })
    const globalBefore = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ws = await db.studyWindows.toArray(); return ws.filter(function (w) { return w.zoneId === null }).reduce(function (s, w) { return s + w.remainMinutes }, 0) })
    await page.click('[data-study-add-global="15"]')
    await page.waitForTimeout(450)
    const globalAfter = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ws = await db.studyWindows.toArray(); return ws.filter(function (w) { return w.zoneId === null }).reduce(function (s, w) { return s + w.remainMinutes }, 0) })
    const poolText = ((await page.textContent('[data-study-global-remaining]')) || '').trim()
    check('D', '公共时间池「+15」：全局可用时间 +15 分钟且面板显示 15 分钟', globalAfter - globalBefore === 15 && poolText.indexOf('15 分钟') >= 0, { globalBefore, globalAfter, poolText })

    await page.click('[data-zone-task-add="zone-study"]')
    await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 8000 })
    const zonePreset = await page.evaluate(function () { const d = document.querySelector('[role="dialog"]'); const sels = d ? Array.from(d.querySelectorAll('select')) : []; const date = d ? d.querySelector('input[type="date"]') : null; return { zone: sels[0] ? sels[0].value : '', date: date ? date.value : '' } })
    check('D', '分区任务卡「添加任务」：默认所属分区为该分区、日期为今天', zonePreset.zone === 'zone-study' && zonePreset.date === todayKey, zonePreset)
    await page.fill('[data-study-task-title]', 'd41 分区任务')
    await page.locator('[role="dialog"] input[type="number"]').first().fill('25')
    await page.click('[data-study-task-save]')
    await page.waitForFunction(function () { return !document.querySelector('[data-study-task-title]') }, null, { timeout: 8000 })
    await page.waitForTimeout(500)
    zoneTask = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; const ts = await db.studyTasks.toArray(); return ts.find(function (x) { return x.title === 'd41 分区任务' }) || null })
    const cardText = ((await page.textContent('[data-zone-task-card="zone-study"]')) || '')
    check('D', '保存「d41 分区任务」：出现在学习分区任务卡（zone-study / 今天 / 25 分钟）', !!zoneTask && zoneTask.zoneId === 'zone-study' && zoneTask.plannedDate === todayKey && zoneTask.estimateMinutes === 25 && cardText.indexOf('d41 分区任务') >= 0 && cardText.indexOf('25m') >= 0, zoneTask && { id: zoneTask.id, zoneId: zoneTask.zoneId, plannedDate: zoneTask.plannedDate, estimateMinutes: zoneTask.estimateMinutes })
    if (zoneTask) {
      await page.click('[data-zone-task-edit="' + zoneTask.id + '"]')
      await page.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 8000 })
      const editVal = await page.inputValue('[data-study-task-title]')
      await page.fill('[data-study-task-title]', 'd41 分区任务改')
      await page.click('[data-study-task-save]')
      await page.waitForFunction(function () { return !document.querySelector('[data-study-task-title]') }, null, { timeout: 8000 })
      await page.waitForFunction(function (id) { return (document.querySelector('[data-zone-task-item="' + id + '"]')?.innerText || '').indexOf('d41 分区任务改') >= 0 }, zoneTask.id, { timeout: 8000 }).catch(function () {})
      await page.waitForTimeout(300)
      const renamed = await dbEval(async function (id) { const db = (await import('/src/core/db/schema.ts')).db; const t = await db.studyTasks.get(id); return t ? t.title : '' }, zoneTask.id)
      check('D', '分区任务卡编辑弹层回填并保存新标题', editVal === 'd41 分区任务' && renamed === 'd41 分区任务改', { editVal, renamed })
    }
    const weekTasks = await page.locator('[data-study-week-task]').count()
    check('D', '每周计划显示今日任务条目', weekTasks >= 1, weekTasks)
    await shot('06-zones', '分区与时间视图（桌面 1440x900）')
  })

  // ---------------------------------------------------------------- E
  await step('E 回顾：统计 / 7 日条 / 分区 / 流水 / 已完成 / 撤销', async function () {
    await clickPlanTab('review')
    await page.waitForSelector('[data-plan-review]', { timeout: 10000 })
    await page.waitForTimeout(450)
    const stats = await page.evaluate(function () { return Array.from(document.querySelectorAll('[data-review-stat]')).map(function (el) { return { key: el.getAttribute('data-review-stat'), value: ((el.querySelector('[data-review-value]')?.innerText) || '').trim() } }) })
    const statMap = {}
    for (const s of stats) statMap[s.key] = s.value
    const doneExpected = await dbEval(async function (today) { const db = (await import('/src/core/db/schema.ts')).db; const t = await import('/src/core/study/time.ts'); const ts = await db.studyTasks.toArray(); return ts.filter(function (x) { return x.status === 'done' && x.doneAt && t.logicalDayKey(x.doneAt) === today }).length }, todayKey)
    check('E', '回顾四项统计齐全，今日完成数与数据库一致', stats.length === 4 && ['invested', 'done', 'cleared', 'streak'].every(function (k) { return typeof statMap[k] === 'string' && statMap[k].length > 0 }) && statMap.done === doneExpected + ' 项' && doneExpected === 3, { stats, doneExpected })
    const week = await page.evaluate(function (today) { const days = Array.from(document.querySelectorAll('[data-review-day]')).map(function (el) { return { day: el.getAttribute('data-review-day'), minutes: el.getAttribute('data-review-minutes'), text: (el.innerText || '') } }); const todayEl = days.find(function (d) { return d.day === today }); return { count: days.length, todayMinutes: todayEl ? todayEl.minutes : null, todayText: todayEl ? todayEl.text : '', zones: document.querySelectorAll('[data-review-zone]').length } }, todayKey)
    const zoneN = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; return (await db.studyZones.toArray()).length })
    check('E', '最近 7 天柱状条：7 天且今天列标记为「今天」，分区投入列出全部分区', week.count === 7 && week.todayMinutes !== null && week.todayText.indexOf('今天') >= 0 && /^\d+$/.test(week.todayMinutes) && (zoneN === 0 || week.zones === zoneN), { ...week, zoneN })
    const evInfo = await page.evaluate(function () {
      return Array.from(document.querySelectorAll('[data-review-event]')).map(function (el) { return { kind: el.getAttribute('data-review-event-kind'), undone: el.getAttribute('data-review-event-undone') } })
    })
    const evDb = await dbEval(async function (today) { const db = (await import('/src/core/db/schema.ts')).db; const es = await db.studyEvents.toArray(); const todayEvents = es.filter(function (e) { return e.dayKey === today }); return { count: todayEvents.length, kinds: todayEvents.map(function (e) { return e.kind }), undone: todayEvents.filter(function (e) { return e.undoneAt !== null }).length } }, todayKey)
    check('E', '今日流水条数与数据库一致，含 kind/undone 属性且此前撤销过的记录标记为已撤销', evInfo.length === Math.min(30, evDb.count) && evInfo.length > 0 && evInfo.every(function (e) { return ['progress', 'complete', 'leave', 'addTime'].indexOf(e.kind) >= 0 && (e.undone === '0' || e.undone === '1') }) && evInfo.filter(function (e) { return e.undone === '1' }).length === evDb.undone && evDb.undone >= 1, { evInfo, evDb })
    const recentText = ((await page.textContent('[data-review-recent]')) || '')
    const recentIds = await page.locator('[data-review-done]').evaluateAll(function (els) { return els.map(function (e) { return e.getAttribute('data-review-done') }) })
    check('E', '已完成任务列表包含今天完成的 3 项', recentIds.length === 3 && workTask && quickTask && childTask && recentIds.indexOf(workTask.id) >= 0 && recentIds.indexOf(quickTask.id) >= 0 && recentIds.indexOf(childTask.id) >= 0 && recentText.indexOf('d41 快速任务改') >= 0, recentIds)
    const undoneBefore = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; return (await db.studyEvents.toArray()).filter(function (e) { return e.undoneAt !== null }).length })
    const undoBtn = page.locator('[data-review-undo]')
    check('E', '回顾页有「撤销最近一条」入口', (await undoBtn.count()) > 0, await undoBtn.count())
    if (await undoBtn.count()) {
      await undoBtn.first().click()
      await page.waitForTimeout(600)
      const undoneAfter = await dbEval(async function () { const db = (await import('/src/core/db/schema.ts')).db; return (await db.studyEvents.toArray()).filter(function (e) { return e.undoneAt !== null }).length })
      check('E', '点击撤销后新增一条已撤销记录', undoneAfter === undoneBefore + 1, { undoneBefore, undoneAfter })
    }
    await shot('07-review', '回顾视图（统计 / 7 日 / 分区 / 流水 / 已完成）')
  })

  // ---------------------------------------------------------------- F
  await step('F 设置与备份：规划模式切换持久化 + 备份区', async function () {
    await clickPlanTab('settings')
    await page.waitForSelector('[data-plan-settings-view]', { timeout: 10000 })
    await page.waitForTimeout(450)
    const sInfo = await page.evaluate(function () {
      const root = document.querySelector('[data-plan-settings-view]')
      const text = root ? root.innerText || '' : ''
      return { study: !!root && !!root.querySelector('[data-study-settings-section]'), single: !!root && !!root.querySelector('[data-study-mode-option="single"]'), multi: !!root && !!root.querySelector('[data-study-mode-option="multi"]'), backup: !!root && !!root.querySelector('[data-backup-section="main"]'), hasBackupText: text.indexOf('数据与备份') >= 0 && text.indexOf('导出 ZIP') >= 0 }
    })
    check('F', '设置与备份视图内嵌规划设置（两种模式）与备份区', sInfo.study && sInfo.single && sInfo.multi && sInfo.backup && sInfo.hasBackupText, sInfo)
    await page.click('[data-study-mode-option="multi"]')
    await page.waitForTimeout(450)
    const prefsMulti = await dbEval(async function () { const r = await import('/src/core/study/repo.ts'); const p = await r.loadStudyPrefs(); return p.planningMode })
    const pressedMulti = await page.getAttribute('[data-study-mode-option="multi"]', 'aria-pressed')
    check('F', '切换为「多项并进」：数据库持久化且按钮 aria-pressed=true', prefsMulti === 'multi' && pressedMulti === 'true', { prefsMulti, pressedMulti })
    await page.click('[data-study-mode-option="single"]')
    await page.waitForTimeout(450)
    const prefsSingle = await dbEval(async function () { const r = await import('/src/core/study/repo.ts'); const p = await r.loadStudyPrefs(); return p.planningMode })
    check('F', '切回「专注单项」并持久化', prefsSingle === 'single', prefsSingle)
    await shot('08-settings', '设置与备份视图')
  })

  // ---------------------------------------------------------------- G
  await step('G 手机 390px：五个页签无横向溢出 + 弹层内边距', async function () {
    const mobile = await session.context.newPage()
    await mobile.setViewportSize({ width: 390, height: 844 })
    mobile.on('console', function (m) { if (m.type() === 'error' && !/favicon|DevTools/i.test(m.text())) consoleErrors.push({ text: '[mobile] ' + m.text(), location: m.location() }) })
    mobile.on('pageerror', function (e) { pageErrors.push({ message: '[mobile] ' + e.message }) })
    try {
      await mobile.goto(BASE + '/#/plan', { waitUntil: 'domcontentloaded' })
      await mobile.waitForSelector('[data-plan-page] [data-workbench]', { timeout: 30000 })
      await mobile.waitForTimeout(500)
      for (const key of ['workbench', 'tasks', 'zones', 'review', 'settings']) {
        await clickPlanTab(key, mobile)
        await mobile.waitForSelector(VIEW_SELECTOR[key], { timeout: 10000 })
        await mobile.waitForTimeout(350)
        const m = await mobile.evaluate(function () {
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
          return { innerWidth: window.innerWidth, docScrollW: doc.scrollWidth, bodyScrollW: document.body.scrollWidth, appScrollW: scroll ? scroll.scrollWidth : null, appClientW: scroll ? scroll.clientWidth : null, offenders }
        })
        check('G', '手机 /plan「' + key + '」页签无横向溢出（文档/body/滚动容器）', m.docScrollW <= m.innerWidth + 1 && m.bodyScrollW <= m.innerWidth + 1 && m.appScrollW !== null && m.appScrollW <= m.appClientW + 1, { innerWidth: m.innerWidth, docScrollW: m.docScrollW, bodyScrollW: m.bodyScrollW, appScrollW: m.appScrollW, appClientW: m.appClientW })
        check('G', '手机 /plan「' + key + '」可见元素不超出视口右边界', m.offenders.length === 0, m.offenders)
        if (key === 'workbench' || key === 'tasks' || key === 'review') {
          const file = path.join(ARTIFACTS, SHOT_PREFIX + '-mobile-' + key + '.png')
          await mobile.screenshot({ path: file, fullPage: false })
          shots.push({ name: 'mobile-' + key, note: '手机 390x844 计划页「' + key + '」', file: rel(file) })
          log('  shot ' + rel(file))
        }
      }
      await clickPlanTab('workbench', mobile)
      await mobile.waitForSelector('[data-workbench]', { timeout: 8000 })
      await mobile.locator('[data-plan-new-task]:visible').first().click()
      await mobile.waitForSelector('[role="dialog"] [data-study-task-title]', { timeout: 8000 })
      const padMobileTask = await paddingInfo(mobile, '[data-study-task-title]')
      check('G', '手机新建任务弹层内容左右内边距（p-5 = 20px）', !!padMobileTask && parseFloat(padMobileTask.padLeft) >= 16 && parseFloat(padMobileTask.padRight) >= 16 && padMobileTask.leftGap >= 16 && padMobileTask.rightGap >= 16, padMobileTask)
      const fileDialog = path.join(ARTIFACTS, SHOT_PREFIX + '-mobile-dialog.png')
      await mobile.screenshot({ path: fileDialog, fullPage: false })
      shots.push({ name: 'mobile-dialog', note: '手机 390x844 新建任务弹层', file: rel(fileDialog) })
      await closeDialogByCancel(mobile)
      await mobile.click('[data-workbench-start]')
      await mobile.waitForSelector('[data-plan-addtime-confirm]', { timeout: 8000 })
      const padMobileAdd = await paddingInfo(mobile, '[data-plan-addtime-rows]')
      check('G', '手机加时弹层内容左右内边距（p-5 = 20px）', !!padMobileAdd && parseFloat(padMobileAdd.padLeft) >= 16 && parseFloat(padMobileAdd.padRight) >= 16 && padMobileAdd.leftGap >= 16 && padMobileAdd.rightGap >= 16, padMobileAdd)
      const fileAdd = path.join(ARTIFACTS, SHOT_PREFIX + '-mobile-addtime.png')
      await mobile.screenshot({ path: fileAdd, fullPage: false })
      shots.push({ name: 'mobile-addtime', note: '手机 390x844 加时弹层', file: rel(fileAdd) })
      await closeDialogByCancel(mobile)
    } finally {
      try { await mobile.close() } catch {}
    }
  })

  // ---------------------------------------------------------------- 清理
  await step('清理验收数据', async function () {
    const result = await dbEval(async function () {
      const db = (await import('/src/core/db/schema.ts')).db
      const study = await import('/src/core/study/repo.ts')
      const tasks = await db.studyTasks.toArray()
      for (const t of tasks) { if ((t.title || '').indexOf('d41 ') === 0) await db.studyTasks.delete(t.id) }
      await db.studyWindows.clear()
      await db.studyEvents.clear()
      await db.kv.delete('study.session')
      await study.saveStudyPrefs({ planningMode: 'single', calendar: { holidayWeekdays: [0, 6], dayOverrides: {} } })
      return { tasks: (await db.studyTasks.toArray()).length, windows: (await db.studyWindows.toArray()).length, events: (await db.studyEvents.toArray()).length }
    })
    check('清理', 'd41 验收任务已删除，时间/事件/会话已清空，规划设置已还原', !!result && result.windows === 0 && result.events === 0, result)
  })

  check('全局', '无浏览器控制台错误', consoleErrors.length === 0, consoleErrors.slice(0, 5))
  check('全局', '无页面脚本错误', pageErrors.length === 0, pageErrors.slice(0, 5))
}

function reportSummary() {
  return {
    steps: steps.length, passedSteps: steps.filter(function (s) { return s.status === 'passed' }).length, failedSteps: steps.filter(function (s) { return s.status === 'failed' }).length,
    checks: checks.length, passedChecks: checks.filter(function (c) { return c.ok }).length, failedChecks: checks.filter(function (c) { return !c.ok }).length,
    shots: shots.length, consoleErrors: consoleErrors.length, pageErrors: pageErrors.length
  }
}
function writeReport(ok, phase, error) {
  const finishedAt = Date.now()
  const report = { tool: 'verify-d41', mode: 'browser', ok, phase, scope: SCOPE, base: BASE, viewport: VIEWPORT, chrome: CHROME, headed: HEADED, browserVersion: meta.browserVersion || '', startedAt: startedAtISO, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, error: error ? String(error) : null, meta, summary: reportSummary(), steps, checks, shots, consoleErrorList: consoleErrors, pageErrorList: pageErrors }
  const file = path.join(ARTIFACTS, 'verify-report-d41.json')
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', 'utf8')
  log('')
  log('[verify-d41] 报告：' + rel(file))
}

async function run() {
  let failed = false
  try { await main() } catch (error) { failed = true; log(''); log('[verify-d41] 运行中断：' + (error instanceof Error ? (error.stack || error.message) : String(error))) }
  const summary = reportSummary()
  const ok = !failed && checks.length > 0 && checks.every(function (c) { return c.ok }) && consoleErrors.length === 0 && pageErrors.length === 0
  writeReport(ok, failed ? 'run' : 'all', failed ? '运行过程中断，详见 steps 中的 failed 项' : null)
  log('')
  log('[verify-d41] RESULT ' + (ok ? 'PASS' : 'FAIL') + ' steps=' + summary.passedSteps + '/' + summary.steps + ' checks=' + summary.passedChecks + '/' + summary.checks + ' failedChecks=' + summary.failedChecks + ' consoleErrors=' + summary.consoleErrors + ' pageErrors=' + summary.pageErrors + ' shots=' + summary.shots + ' duration=' + Math.round((Date.now() - startedAt) / 1000) + 's')
  if (session) { try { await session.close() } catch {} }
  process.exit(ok ? 0 : 1)
}
run().catch(function (error) { console.error('[verify-d41] 启动失败：' + (error instanceof Error ? (error.stack || error.message) : String(error))); process.exit(1) })
