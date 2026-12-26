#!/usr/bin/env node
/**
 * VDesk 0.6.0 浏览器验收脚本（D43：工作台合并 / 统一样式 / 固定可用时间 / 专注会话接力）
 *
 * 用法：VDESK_URL=http://127.0.0.1:5173 node scripts/verify-d43.mjs  （需先 npm run dev，仅对 dev 服务器）
 * 输出：artifacts/verify-report-d43.json + artifacts/d43-*.png
 *
 * 覆盖：
 * A 统一样式与导航合并：/ 重定向 /plan、无「桌面」导航、计划/目标/题库/AI 助手顶栏高度/底色/标题/图标盒一致、无离开/回顾
 * B 固定可用时间：计划页「调整固定可用时间」→ 设置页学习规划对应位置，分区工作日/节假日固定时间保存、持久化并在计划页生效
 * C 设置入口跳转：顶栏设置与侧栏学习设置跳到设置页学习规划，切页签更新 URL，直接进入 /settings 回到默认 AI 模型
 * D 专注会话接力：开干加时→四按钮→完成当前任务继续下一项不结束专注→暂时跳过→结束本轮专注保留可用时间
 * E 可用时间耗尽：固定时间置 0、自定义加 1 分钟后开干，注入 1 分钟工作，心跳自动结束本轮专注并保留已记投入
 * F 手机 390px：/plan /goals /bank /assistant 无横向溢出、可见元素不越界
 * G 清理：还原分区固定时间 / 规划偏好 / 时间窗口 / 事件 / 会话并删除 d43 任务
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
const SHOT_PREFIX = 'd43'
const SCOPE = ['A 统一样式与导航合并', 'B 固定可用时间', 'C 设置入口跳转', 'D 专注会话接力', 'E 可用时间耗尽自动结束', 'F 手机 390px', 'G 清理']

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
let snap = null
let todayKey = ''

function rel(file) { return path.relative(ROOT, file).replace(/\\/g, '/') }
function log(message) { console.log(String(message)) }
function slug(text) { return String(text).replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'step' }
function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  const suffix = detail === undefined ? '' : '「' + JSON.stringify(detail).slice(0, 360) + '」'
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
  await page.waitForTimeout(300)
}
async function waitText(text, timeout) {
  try {
    await page.waitForFunction(function (value) { return (document.body.innerText || '').indexOf(value) >= 0 }, text, { timeout: timeout || 12000 })
    return true
  } catch { return false }
}
async function dbEval(fn, arg) { return page.evaluate(fn, arg) }
async function waitDb(fn, arg, timeout) {
  const end = Date.now() + (timeout || 8000)
  while (Date.now() < end) {
    const ok = await page.evaluate(fn, arg)
    if (ok) return true
    await page.waitForTimeout(150)
  }
  return false
}
async function sessionState() {
  return dbEval(async function () {
    const db = (await import('/src/core/db/schema.ts')).db
    const row = await db.kv.get('study.session')
    const s = row && row.value ? row.value : null
    const t = s && s.taskId ? await db.studyTasks.get(s.taskId) : null
    const ws = await db.studyWindows.toArray()
    const ev = await db.studyEvents.toArray()
    return {
      session: s ? { phase: s.phase, taskId: s.taskId, workMs: s.workMs, segmentStartedAt: s.segmentStartedAt } : null,
      taskTitle: t ? t.title : '',
      remain: ws.reduce(function (sum, w) { return sum + w.remainMinutes }, 0),
      windowCount: ws.length,
      leaveEvents: ev.filter(function (e) { return e.kind === 'leave' }).length,
      progressEvents: ev.filter(function (e) { return e.kind === 'progress' }).length
    }
  })
}
async function clickPlanTab(key, pg) {
  const p = pg || page
  const nav = p.locator('[data-plan-nav="' + key + '"]:visible')
  if (await nav.count()) await nav.first().click()
  else await p.locator('[data-plan-tab="' + key + '"]:visible').first().click()
  await p.waitForTimeout(500)
}
async function anchorNearTop(anchorSelector) {
  return page.evaluate(function (sel) {
    const anchor = document.querySelector(sel)
    const sc = document.querySelector('[data-app-scroll]')
    if (!anchor || !sc) return { found: false }
    const ar = anchor.getBoundingClientRect()
    const sr = sc.getBoundingClientRect()
    return { found: true, scrollTop: Math.round(sc.scrollTop), diff: Math.round(ar.top - sr.top), anchorH: Math.round(ar.height) }
  }, anchorSelector)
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
  snap = await dbEval(async function () {
    const db = (await import('/src/core/db/schema.ts')).db
    const t = await import('/src/core/study/time.ts')
    const prefsRow = await db.kv.get('study.prefs')
    return { todayKey: t.logicalDayKey(Date.now()), zones: await db.studyZones.toArray(), prefs: prefsRow ? prefsRow.value : null }
  })
  todayKey = snap.todayKey
  meta.todayKey = todayKey
  meta.initialZones = snap.zones.map(function (z) { return { id: z.id, workdayMinutes: z.workdayMinutes, holidayMinutes: z.holidayMinutes } })

  // ---------------------------------------------------------------- A
  await step('A 统一样式与导航合并', async function () {
    await gotoHash('/')
    const redirected = await page.waitForFunction(function () {
      return location.hash.indexOf('#/plan') === 0 && !!document.querySelector('[data-plan-page] [data-workbench]')
    }, null, { timeout: 15000 }).then(function () { return true }).catch(function () { return false })
    check('A', '访问 / 自动重定向到 /plan 并呈现合并后的计划主界面', redirected, await page.evaluate(function () { return location.hash }))
    await page.waitForTimeout(350)
    const nav = await page.evaluate(function () {
      const links = Array.from(document.querySelectorAll('[data-app-shell] > aside a')).map(function (a) {
        const label = (a.innerText || '').trim().split('\n').pop()
        return { href: a.getAttribute('href'), label: label || '', nav: a.getAttribute('data-nav') }
      })
      return {
        links,
        desktop: document.querySelectorAll('[data-nav="desktop"]').length,
        navItems: Array.from(document.querySelectorAll('[data-plan-nav]')).map(function (e) { return e.getAttribute('data-plan-nav') }),
        tabs: Array.from(document.querySelectorAll('[data-plan-tab]')).map(function (e) { return e.getAttribute('data-plan-tab') }),
        leave: !!document.querySelector('[data-plan-leave]'),
        bodyText: (document.body.innerText || '')
      }
    })
    check('A', '主导航合并为 8 项且计划为首项，无「桌面」入口；含目标/题库/AI 助手', nav.desktop === 0 && nav.links.length === 9 && nav.links[0].href === '#/plan' && nav.links[0].label === '计划' && nav.links.some(function (l) { return l.href === '#/goals'; }) && nav.links.some(function (l) { return l.href === '#/bank'; }) && nav.links.some(function (l) { return l.href === '#/assistant'; }) && nav.links.every(function (l) { return l.label !== '桌面'; }), nav.links)
    check('A', '计划页仅保留工作台/任务/分区三视图 + 学习设置链接（无回顾、无离开）', nav.navItems.join(',') === 'workbench,tasks,zones,settings' && Array.from(new Set(nav.tabs)).join(',') === 'workbench,tasks,zones' && !nav.leave && nav.bodyText.indexOf('离开') < 0, { navItems: nav.navItems, tabs: nav.tabs, leave: nav.leave })

    const routes = [
      { hash: '/plan', name: '计划', title: '计划', shot: '01-plan' },
      { hash: '/goals', name: '目标', title: '目标', shot: null },
      { hash: '/bank', name: '题库', title: '题库', shot: null },
      { hash: '/assistant', name: 'AI 助手', title: 'AI 助手', shot: '02-assistant' }
    ]
    const metrics = []
    for (const r of routes) {
      await gotoHash(r.hash)
      await page.waitForFunction(function (t) {
        const hs = Array.from(document.querySelectorAll('header')).filter(function (h) { const b = h.getBoundingClientRect(); return b.width > 0 && b.height > 0; })
        return hs.some(function (h) { const h1 = h.querySelector('h1'); return h1 && (h1.innerText || '').trim() === t })
      }, r.title, { timeout: 15000 }).catch(function () {})
      await page.waitForTimeout(350)
      const m = await page.evaluate(function () {
        const headers = Array.from(document.querySelectorAll('header')).filter(function (h) { const b = h.getBoundingClientRect(); return b.width > 0 && b.height > 0; })
        const h = headers.find(function (x) { const h1 = x.querySelector('h1'); return h1 && (h1.getBoundingClientRect().height > 0); }) || headers[0]
        if (!h) return null
        const h1 = h.querySelector('h1')
        const cs = getComputedStyle(h)
        const hs = h1 ? getComputedStyle(h1) : null
        const iconEl = Array.from(h.querySelectorAll('*')).find(function (el) {
          const b = el.getBoundingClientRect()
          return b.width > 0 && b.height > 0 && b.width <= 40 && b.height <= 40 && typeof el.className === 'string' && el.className.indexOf('bg-accentsoft') >= 0
        })
        const ib = iconEl ? iconEl.getBoundingClientRect() : null
        return {
          height: Math.round(h.getBoundingClientRect().height),
          bg: cs.backgroundColor,
          border: cs.borderBottomWidth + ' ' + cs.borderBottomStyle + ' ' + cs.borderBottomColor,
          title: h1 ? (h1.innerText || '').trim() : '',
          fontSize: hs ? hs.fontSize : null,
          fontWeight: hs ? hs.fontWeight : null,
          fontFamily: hs ? hs.fontFamily : null,
          icon: ib ? { w: Math.round(ib.width), h: Math.round(ib.height), radius: getComputedStyle(iconEl).borderRadius, bg: getComputedStyle(iconEl).backgroundColor } : null
        }
      })
      metrics.push(Object.assign({ route: r.name }, m || {}))
      if (r.shot) await shot(r.shot, r.name + '页统一顶栏')
    }
    const base = metrics[0]
    check('A', '计划 / 目标 / 题库 / AI 助手顶栏均为 52px 高', metrics.every(function (m) { return m.height === 52 }), metrics.map(function (m) { return { route: m.route, height: m.height } }))
    check('A', '四页顶栏背景色、底边线一致', metrics.every(function (m) { return m.bg === base.bg && m.border === base.border }), { base: { bg: base.bg, border: base.border }, all: metrics.map(function (m) { return { route: m.route, bg: m.bg, border: m.border } }) })
    check('A', '四页标题字号 15px / 字重 600 / 同一衬线字体', metrics.every(function (m) { return m.fontSize === '15px' && m.fontWeight === '600' && m.fontFamily === base.fontFamily }), metrics.map(function (m) { return { route: m.route, fontSize: m.fontSize, fontWeight: m.fontWeight, fontFamily: String(m.fontFamily).slice(0, 40) } }))
    check('A', '四页标题图标盒一致（28×28 / 圆角 8px / 强调底色）', metrics.every(function (m) { return !!m.icon && m.icon.w === 28 && m.icon.h === 28 && parseFloat(m.icon.radius) >= 8 && m.icon.bg === base.icon.bg }), metrics.map(function (m) { return { route: m.route, icon: m.icon } }))
    check('A', '四页可见标题与路由一致', metrics.map(function (m) { return m.route + ':' + m.title }).join(',') === '计划:计划,目标:目标,题库:题库,AI 助手:AI 助手', metrics.map(function (m) { return m.title }))
  })

  // ---------------------------------------------------------------- B
  await step('B 固定可用时间：设置页配置并在计划页生效', async function () {
    await gotoHash('/plan')
    await page.waitForSelector('[data-workbench-zones]', { timeout: 15000 })
    await page.locator('[data-workbench-zones] button', { hasText: '调整固定可用时间' }).first().click()
    await page.waitForFunction(function () {
      return location.hash.indexOf('/settings?tab=study') >= 0 && location.hash.indexOf('section=study-fixed') >= 0 && !!document.querySelector('[data-study-fixed-zone="zone-study"]')
    }, null, { timeout: 10000 })
    await page.waitForTimeout(1000)
    const tabStudy = await page.getAttribute('[data-settings-tab="study"]', 'aria-selected')
    const anchorB = await anchorNearTop('#settings-study-fixed')
    check('B', '工作台「调整固定可用时间」跳到设置页学习规划（tab=study&section=study-fixed）并选中学习规划分页', tabStudy === 'true' && (await page.locator('[data-study-fixed-zone]').count()) >= 2, { href: await page.evaluate(function () { return location.hash }), tabStudy })
    check('B', '页面滚动到固定可用时间区块（贴近滚动容器顶部）', anchorB.found && anchorB.scrollTop > 5 && anchorB.diff >= -8 && anchorB.diff <= 320, anchorB)

    await page.fill('[data-study-fixed-workday="zone-study"]', '100')
    await page.fill('[data-study-fixed-holiday="zone-study"]', '200')
    await page.click('[data-study-fixed-save="zone-study"]')
    const toastStudy = await waitText('已更新「学习」的固定可用时间', 5000)
    await page.fill('[data-study-fixed-workday="zone-unassigned"]', '45')
    await page.fill('[data-study-fixed-holiday="zone-unassigned"]', '75')
    await page.click('[data-study-fixed-save="zone-unassigned"]')
    const toastUn = await waitText('已更新「未分配」的固定可用时间', 5000)
    const zonesNow = await dbEval(async function () {
      const db = (await import('/src/core/db/schema.ts')).db
      const zs = await db.studyZones.toArray()
      return zs.map(function (z) { return { id: z.id, workdayMinutes: z.workdayMinutes, holidayMinutes: z.holidayMinutes } })
    })
    const zStudy = zonesNow.find(function (z) { return z.id === 'zone-study' })
    const zUn = zonesNow.find(function (z) { return z.id === 'zone-unassigned' })
    check('B', '保存「学习」工作日 100 / 节假日 200 固定可用时间并持久化', toastStudy && !!zStudy && zStudy.workdayMinutes === 100 && zStudy.holidayMinutes === 200, zStudy)
    check('B', '保存「未分配」工作日 45 / 节假日 75 固定可用时间并持久化', toastUn && !!zUn && zUn.workdayMinutes === 45 && zUn.holidayMinutes === 75, zUn)
    await shot('03-settings-fixed', '设置页学习规划：分区工作日/节假日固定可用时间')

    await gotoHash('/plan')
    await page.waitForSelector('[data-workbench-zone="zone-study"]', { timeout: 15000 })
    await page.waitForTimeout(400)
    const expected = await dbEval(async function () {
      const repo = await import('/src/core/study/repo.ts')
      const time = await import('/src/core/study/time.ts')
      const cal = await import('/src/core/study/calendar.ts')
      const db = (await import('/src/core/db/schema.ts')).db
      const prefs = await repo.loadStudyPrefs()
      const today = time.logicalDayKey(Date.now())
      const dayType = cal.dayTypeOfLogicalKey(today, prefs.calendar)
      const zs = await db.studyZones.toArray()
      const out = {}
      for (const z of zs) {
        const mins = cal.fixedMinutesOf(z, dayType)
        out[z.id] = { minutes: mins, compact: time.formatCompactDuration(mins), dayType: dayType }
      }
      return out
    })
    const wbCard = (await page.textContent('[data-workbench-zone="zone-study"]')) || ''
    check('B', '计划工作台卡片的固定额度按今日工作日/节假日类型生效', !!expected['zone-study'] && wbCard.indexOf('固定额度剩 ' + expected['zone-study'].compact) >= 0, { expect: expected['zone-study'], text: wbCard.replace(/\s+/g, ' ').slice(0, 160) })
    await shot('04-plan-fixed', '计划工作台：修改后的固定可用时间生效')

    await clickPlanTab('zones')
    await page.waitForSelector('[data-plan-zones-view]', { timeout: 10000 })
    await page.waitForTimeout(400)
    const zoneText = (await page.textContent('[data-plan-zones-view]')) || ''
    const zStudyPanel = (await page.textContent('[data-study-zone="zone-study"]')) || ''
    check('B', '分区与时间面板同步显示工作日 100′ / 节假日 200′ 与今日固定额度', zStudyPanel.indexOf('工作日 100') >= 0 && zStudyPanel.indexOf('节假日 200') >= 0 && zStudyPanel.indexOf('今日固定 ' + expected['zone-study'].minutes + ' 分钟') >= 0, zStudyPanel.replace(/\s+/g, ' ').slice(0, 200))
    check('B', '「未分配」分区显示修改后的工作日 45′ / 节假日 75′', zoneText.indexOf('工作日 45') >= 0 && zoneText.indexOf('节假日 75') >= 0, null)
  })

  // ---------------------------------------------------------------- C
  await step('C 设置入口跳转与设置页签同步', async function () {
    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-page]', { timeout: 15000 })
    if (!(await page.locator('[data-workbench]').count())) await clickPlanTab('workbench')
    await page.waitForSelector('[data-workbench]', { timeout: 15000 })
    await page.locator('[data-plan-settings-link]:visible').first().click()
    await page.waitForFunction(function () { return location.hash.indexOf('/settings?tab=study') >= 0 && location.hash.indexOf('section=study') >= 0 && !!document.querySelector('#settings-study') }, null, { timeout: 10000 })
    await page.waitForTimeout(1000)
    const tabStudy = await page.getAttribute('[data-settings-tab="study"]', 'aria-selected')
    const hashC = await page.evaluate(function () { return location.hash })
    const anchorC = await anchorNearTop('#settings-study')
    check('C', '计划顶栏「设置」跳到设置页学习规划并选中学习规划分页', hashC.indexOf('section=study') >= 0 && tabStudy === 'true', { hashC, tabStudy })
    check('C', '学习规划区块滚动到滚动容器顶部附近', anchorC.found && anchorC.diff >= -8 && anchorC.diff <= 320, anchorC)
    await shot('05-settings-study', '计划顶栏设置跳转后的设置页学习规划')

    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-sidebar] [data-plan-nav="settings"]', { timeout: 15000 })
    await page.click('[data-plan-sidebar] [data-plan-nav="settings"]')
    await page.waitForFunction(function () { return location.hash.indexOf('/settings?tab=study') >= 0 && location.hash.indexOf('section=study') >= 0 && !!document.querySelector('#settings-study') }, null, { timeout: 10000 })
    await page.waitForTimeout(1000)
    const tabStudy2 = await page.getAttribute('[data-settings-tab="study"]', 'aria-selected')
    const anchorC2 = await anchorNearTop('#settings-study')
    check('C', '侧栏「学习设置」跳到同一设置位置', tabStudy2 === 'true' && anchorC2.found && anchorC2.diff >= -8 && anchorC2.diff <= 320, { href: await page.evaluate(function () { return location.hash }), anchorC2 })

    await page.click('[data-settings-tab="backup"]')
    await page.waitForFunction(function () { return location.hash.indexOf('tab=backup') >= 0 && document.querySelector('[data-settings-tab="backup"]')?.getAttribute('aria-selected') === 'true' }, null, { timeout: 6000 }).catch(function () {})
    const tabBackup = await page.getAttribute('[data-settings-tab="backup"]', 'aria-selected')
    check('C', '切换设置页签会同步 URL 参数（tab=backup）', tabBackup === 'true' && (await page.evaluate(function () { return location.hash })).indexOf('tab=backup') >= 0, { href: await page.evaluate(function () { return location.hash }), tabBackup })

    await page.click('[data-app-shell] > aside a[href="#/assistant"]')
    await page.waitForFunction(function () { return location.hash.indexOf('/assistant') >= 0 }, null, { timeout: 6000 })
    await page.click('[data-app-shell] > aside a[href="#/settings"]').catch(function () {})
    await page.waitForTimeout(300)
    await gotoHash('/settings')
    await page.waitForSelector('[data-settings-tab="model"]', { timeout: 10000 })
    await page.waitForTimeout(450)
    const tabDefault = await page.getAttribute('[data-settings-tab="model"]', 'aria-selected')
    check('C', '直接进入 /settings（无 tab 参数）回落到默认 AI 模型分页', tabDefault === 'true', { href: await page.evaluate(function () { return location.hash }), tabDefault })
  })

  // ---------------------------------------------------------------- D
  await step('D 专注会话接力：完成当前任务 / 跳过 / 结束本轮专注', async function () {
    const created = await dbEval(async function (today) {
      const db = (await import('/src/core/db/schema.ts')).db
      const repo = await import('/src/core/study/repo.ts')
      await db.studyWindows.clear()
      await db.kv.delete('study.session')
      const a = await repo.addTask({ title: 'd43 接力 A', zoneId: 'zone-study', plannedDate: today, importance: 'high', estimateMinutes: 5 })
      const b = await repo.addTask({ title: 'd43 接力 B', zoneId: 'zone-study', plannedDate: today, importance: 'critical', estimateMinutes: 5 })
      return { a: a.id, b: b.id }
    }, todayKey)
    meta.tasks = created
    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-page]', { timeout: 15000 })
    if (!(await page.locator('[data-workbench]').count())) await clickPlanTab('workbench')
    await page.waitForSelector('[data-workbench]', { timeout: 15000 })
    await page.waitForTimeout(450)
    await page.click('[data-workbench-start]')
    await page.waitForSelector('[data-plan-addtime-confirm]', { timeout: 8000 })
    await page.locator('[data-plan-addtime-row="global"] button').first().click()
    await page.waitForSelector('[data-plan-addtime-row="global"] [data-plan-addtime-preset="30"]', { timeout: 5000 })
    await page.click('[data-plan-addtime-row="global"] [data-plan-addtime-preset="30"]')
    await page.waitForTimeout(150)
    await page.click('[data-plan-addtime-confirm]')
    await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'working' }, null, { timeout: 10000 })
    await page.waitForTimeout(500)
    const s1 = await sessionState()
    const buttons = await page.$$eval('[data-workbench-hero] button', function (els) { return els.map(function (e) { return (e.innerText || '').trim() }) })
    const needed = ['休息一下', '完成当前任务', '结束本轮专注', '暂时跳过该任务']
    check('D', '开干并配置可用时间后出现四个会话按钮，且无「离开」', needed.every(function (t) { return buttons.indexOf(t) >= 0 }) && buttons.indexOf('离开') < 0, buttons)
    check('D', '会话进入 working 并绑定排程第一项任务', !!s1.session && s1.session.phase === 'working' && !!s1.session.taskId && !!s1.taskTitle && s1.remain > 0, { session: s1.session, taskTitle: s1.taskTitle, remain: s1.remain })
    const timerA = ((await page.textContent('[data-workbench-timer]')) || '').trim()
    await shot('06-working', '专注中：四个会话按钮')

    const currentId = s1.session.taskId
    const currentTitle = s1.taskTitle
    await page.click('[data-workbench-complete]')
    const relayed = await waitDb(async function (arg) {
      const db = (await import('/src/core/db/schema.ts')).db
      const row = await db.kv.get('study.session')
      const s = row && row.value ? row.value : null
      const t = await db.studyTasks.get(arg.id)
      return !!(s && s.phase === 'working' && s.taskId !== arg.id && t && t.status === 'done')
    }, { id: currentId }, 9000)
    const relayToast = await waitText('继续下一项', 4000)
    await page.waitForTimeout(350)
    const s2 = await sessionState()
    const phase2 = await page.getAttribute('[data-plan-status-phase]', 'data-plan-status-phase')
    const heroTitle2 = ((await page.textContent('[data-workbench-title]')) || '').trim()
    const buttons2 = await page.$$eval('[data-workbench-hero] button', function (els) { return els.map(function (e) { return (e.innerText || '').trim() }) })
    check('D', '完成当前任务不结束专注：任务完成、会话继续下一项且仍为 working', relayed && !!s2.session && s2.session.phase === 'working' && s2.session.taskId !== currentId && phase2 === 'working' && needed.every(function (t) { return buttons2.indexOf(t) >= 0 }), { before: currentTitle, after: s2.taskTitle, phase: phase2, session: s2.session })
    check('D', '完成接力后提示「已完成…，继续下一项…」并显示下一项标题', relayToast && s2.taskTitle !== currentTitle && heroTitle2 === s2.taskTitle, { relayToast, heroTitle2, next: s2.taskTitle })
    check('D', '接力过程不产生离开事件、可用时间仍保留且不预扣剩余预估', s2.leaveEvents === s1.leaveEvents && s2.remain === s1.remain, { leaveBefore: s1.leaveEvents, leaveAfter: s2.leaveEvents, remain: s2.remain })
    await shot('07-relay', '完成当前任务后自动接力下一项并保持专注')

    const beforeSkipId = s2.session.taskId
    await page.click('[data-workbench-skip]')
    const skipped = await waitDb(async function (arg) {
      const db = (await import('/src/core/db/schema.ts')).db
      const row = await db.kv.get('study.session')
      const s = row && row.value ? row.value : null
      return !!(s && s.phase === 'working' && s.taskId !== arg.id)
    }, { id: beforeSkipId }, 8000)
    const skipToast = await waitText('已暂时跳过', 4000)
    await page.waitForTimeout(350)
    const s3 = await sessionState()
    const phase3 = await page.getAttribute('[data-plan-status-phase]', 'data-plan-status-phase')
    check('D', '「暂时跳过该任务」切换到下一项并保持 working', skipped && skipToast && !!s3.session && s3.session.phase === 'working' && s3.session.taskId !== beforeSkipId && s3.session.taskId !== currentId && phase3 === 'working', { before: s2.taskTitle, after: s3.taskTitle, phase: phase3, skipToast })

    const remainBeforeEnd = s3.remain
    await page.click('[data-workbench-end-focus]')
    const ended = await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'off' }, null, { timeout: 8000 }).then(function () { return true }).catch(function () { return false })
    const endToast = await waitText('已结束本轮专注', 4000)
    await page.waitForTimeout(450)
    const s4 = await sessionState()
    const endTitle = ((await page.textContent('[data-workbench-title]')) || '').trim()
    check('D', '「结束本轮专注」回到未开始、会话清空、可用时间保留', ended && endToast && s4.session === null && endTitle === '准备开始专注' && s4.remain > 0 && s4.remain >= remainBeforeEnd - 2, { endTitle, remainBeforeEnd, remainAfter: s4.remain, session: s4.session })
    await shot('08-end-focus', '结束本轮专注后的工作台')
    meta.timerA = timerA
  })

  // ---------------------------------------------------------------- E
  await step('E 可用时间耗尽自动结束本轮专注', async function () {
    await dbEval(async function () {
      const db = (await import('/src/core/db/schema.ts')).db
      const repo = await import('/src/core/study/repo.ts')
      const zs = await db.studyZones.toArray()
      for (const z of zs) await repo.updateZone(z.id, { workdayMinutes: 0, holidayMinutes: 0 })
      await db.studyWindows.clear()
      await db.kv.delete('study.session')
    })
    await gotoHash('/plan')
    await page.waitForSelector('[data-plan-page]', { timeout: 15000 })
    if (!(await page.locator('[data-workbench]').count())) await clickPlanTab('workbench')
    await page.waitForSelector('[data-workbench]', { timeout: 15000 })
    await page.waitForTimeout(500)
    const availText = await page.evaluate(function () { return (document.querySelector('[data-workbench-stat="available"]')?.innerText || '').replace(/\s+/g, ' ').trim() })
    await page.click('[data-workbench-start]')
    await page.waitForSelector('[data-plan-addtime-confirm]', { timeout: 8000 })
    await page.locator('[data-plan-addtime-row="global"] button').first().click()
    await page.waitForSelector('[data-plan-addtime-row="global"] [data-plan-addtime-custom-toggle]', { timeout: 5000 })
    await page.click('[data-plan-addtime-row="global"] [data-plan-addtime-custom-toggle]')
    await page.fill('[data-plan-addtime-row="global"] [data-plan-addtime-custom-input]', '1')
    await page.waitForTimeout(150)
    const summary = ((await page.textContent('[data-plan-addtime-summary]')) || '').trim()
    await page.click('[data-plan-addtime-confirm]')
    await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'working' }, null, { timeout: 10000 })
    await page.waitForTimeout(300)
    const before = await sessionState()
    check('E', '固定可用时间为 0 时可通过公共池自定义加 1 分钟并开干', before.session !== null && before.session.phase === 'working' && before.remain === 1 && summary.indexOf('本次加 1m') >= 0, { availText, summary, remain: before.remain })
    const injected = await dbEval(async function () {
      const db = (await import('/src/core/db/schema.ts')).db
      const row = await db.kv.get('study.session')
      if (!row || !row.value) return false
      await db.kv.put({ key: 'study.session', value: Object.assign({}, row.value, { workMs: 60000, segmentStartedAt: Date.now() }) })
      return true
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-plan-page] [data-workbench]', { timeout: 15000 }).catch(function () {})
    await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'working' }, null, { timeout: 6000 }).catch(function () {})
    const autoEnded = await page.waitForFunction(function () { return document.querySelector('[data-plan-status-phase]')?.getAttribute('data-plan-status-phase') === 'off' }, null, { timeout: 10000 }).then(function () { return true }).catch(function () { return false })
    const exhaustToast = await waitText('当前可用时间已用完', 5000)
    await page.waitForTimeout(400)
    const after = await sessionState()
    const progressMin = await dbEval(async function () {
      const db = (await import('/src/core/db/schema.ts')).db
      const ev = await db.studyEvents.toArray()
      return ev.filter(function (e) { return e.kind === 'progress' && !e.undoneAt }).reduce(function (s, e) { return s + (e.minutes || 0) }, 0)
    })
    check('E', '可用时间耗尽后自动结束本轮专注：会话清空、回到未开始并提示', injected && autoEnded && exhaustToast && after.session === null, { injected, autoEnded, exhaustToast, session: after.session })
    check('E', '自动结束前心跳记账保留：已记入进度事件且窗口剩余为 0', after.remain === 0 && after.progressEvents >= 1 && progressMin >= 1, { remain: after.remain, progressEvents: after.progressEvents, progressMin: progressMin })
    await shot('09-auto-end', '可用时间耗尽自动结束本轮专注')
  })

  // ---------------------------------------------------------------- F
  await step('F 手机 390px：统一页面无横向溢出', async function () {
    const mobile = await session.context.newPage()
    await mobile.setViewportSize({ width: 390, height: 844 })
    mobile.on('console', function (m) { if (m.type() === 'error' && !/favicon|DevTools/i.test(m.text())) consoleErrors.push({ text: '[mobile] ' + m.text(), location: m.location() }) })
    mobile.on('pageerror', function (e) { pageErrors.push({ message: '[mobile] ' + e.message }) })
    try {
      const routes = [
        { hash: '/plan', name: '计划', wait: '[data-plan-page] [data-workbench]' },
        { hash: '/goals', name: '目标', wait: '[data-goals-page]' },
        { hash: '/bank', name: '题库', wait: '[data-bank-page]' },
        { hash: '/assistant', name: 'AI 助手', wait: '[data-ai-page]' }
      ]
      for (const r of routes) {
        await mobile.goto(BASE + '/#' + r.hash, { waitUntil: 'domcontentloaded' })
        await mobile.waitForSelector(r.wait, { timeout: 30000 })
        await mobile.waitForTimeout(450)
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
          return { innerWidth: window.innerWidth, docScrollW: doc.scrollWidth, bodyScrollW: document.body.scrollWidth, appScrollW: scroll ? scroll.scrollWidth : null, appClientW: scroll ? scroll.clientWidth : null, offenders: offenders }
        })
        check('F', '手机 ' + r.name + ' 页无横向溢出（文档 / body / 滚动容器）', m.docScrollW <= m.innerWidth + 1 && m.bodyScrollW <= m.innerWidth + 1 && m.appScrollW !== null && m.appScrollW <= m.appClientW + 1, { innerWidth: m.innerWidth, docScrollW: m.docScrollW, bodyScrollW: m.bodyScrollW, appScrollW: m.appScrollW, appClientW: m.appClientW })
        check('F', '手机 ' + r.name + ' 页可见元素不超出视口右边界', m.offenders.length === 0, m.offenders)
        if (r.hash === '/plan' || r.hash === '/goals') {
          const file = path.join(ARTIFACTS, SHOT_PREFIX + '-mobile-' + r.hash.slice(1) + '.png')
          await mobile.screenshot({ path: file, fullPage: false })
          shots.push({ name: 'mobile-' + r.hash.slice(1), note: '手机 390x844 ' + r.name + '页', file: rel(file) })
          log('  shot ' + rel(file))
        }
      }
    } finally {
      try { await mobile.close() } catch {}
    }
  })

  // ---------------------------------------------------------------- G
  await step('G 清理验收数据', async function () {
    const restore = { zones: snap.zones, prefs: snap.prefs }
    const result = await dbEval(async function (data) {
      const db = (await import('/src/core/db/schema.ts')).db
      const tasks = await db.studyTasks.toArray()
      for (const t of tasks) { if ((t.title || '').indexOf('d43 ') === 0) await db.studyTasks.delete(t.id) }
      await db.studyWindows.clear()
      await db.studyEvents.clear()
      await db.kv.delete('study.session')
      if (data.zones && data.zones.length) await db.studyZones.bulkPut(data.zones)
      if (data.prefs) await db.kv.put({ key: 'study.prefs', value: data.prefs })
      const zs = await db.studyZones.toArray()
      return {
        d43Tasks: (await db.studyTasks.toArray()).filter(function (t) { return (t.title || '').indexOf('d43 ') === 0 }).length,
        windows: (await db.studyWindows.toArray()).length,
        events: (await db.studyEvents.toArray()).length,
        session: (await db.kv.get('study.session')) ? true : false,
        zones: zs.map(function (z) { return { id: z.id, workdayMinutes: z.workdayMinutes, holidayMinutes: z.holidayMinutes } })
      }
    }, restore)
    const origStudy = snap.zones.find(function (z) { return z.id === 'zone-study' })
    const restoredStudy = result.zones.find(function (z) { return z.id === 'zone-study' })
    check('G', 'd43 任务已删除，时间窗口/事件/会话已清空，分区固定时间与规划偏好已还原', result.d43Tasks === 0 && result.windows === 0 && result.events === 0 && !result.session && !!origStudy && !!restoredStudy && restoredStudy.workdayMinutes === origStudy.workdayMinutes && restoredStudy.holidayMinutes === origStudy.holidayMinutes, result)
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
  const report = { tool: 'verify-d43', mode: 'browser', ok, phase, scope: SCOPE, base: BASE, viewport: VIEWPORT, chrome: CHROME, headed: HEADED, browserVersion: meta.browserVersion || '', startedAt: startedAtISO, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, error: error ? String(error) : null, meta, summary: reportSummary(), steps, checks, shots, consoleErrorList: consoleErrors, pageErrorList: pageErrors }
  const file = path.join(ARTIFACTS, 'verify-report-d43.json')
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', 'utf8')
  log('')
  log('[verify-d43] 报告：' + rel(file))
}

async function run() {
  let failed = false
  try { await main() } catch (error) { failed = true; log(''); log('[verify-d43] 运行中断：' + (error instanceof Error ? (error.stack || error.message) : String(error))) }
  const summary = reportSummary()
  const ok = !failed && checks.length > 0 && checks.every(function (c) { return c.ok }) && consoleErrors.length === 0 && pageErrors.length === 0
  writeReport(ok, failed ? 'run' : 'all', failed ? '运行过程中断，详见 steps 中的 failed 项' : null)
  log('')
  log('[verify-d43] RESULT ' + (ok ? 'PASS' : 'FAIL') + ' steps=' + summary.passedSteps + '/' + summary.steps + ' checks=' + summary.passedChecks + '/' + summary.checks + ' failedChecks=' + summary.failedChecks + ' consoleErrors=' + summary.consoleErrors + ' pageErrors=' + summary.pageErrors + ' shots=' + summary.shots + ' duration=' + Math.round((Date.now() - startedAt) / 1000) + 's')
  if (session) { try { await session.close() } catch {} }
  process.exit(ok ? 0 : 1)
}
run().catch(function (error) { console.error('[verify-d43] 启动失败：' + (error instanceof Error ? (error.stack || error.message) : String(error))); process.exit(1) })

