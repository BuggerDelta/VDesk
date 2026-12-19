#!/usr/bin/env node
/**
 * VDesk D22 验收脚本 —— 手机端应用外壳 + 笔记本移动端分标签页
 *
 * 覆盖：
 *   1) 桌面 1440x900：左侧 aside 可见、无底部栏、笔记页双栏 + 可拖动分隔条（布局不回归）
 *   2) 移动端 390x844（isMobile / hasTouch / DPR 3）：aside 隐藏、顶部栏 + 底部 6 tab、
 *      六个 tab 可依次导航且高亮/标题正确、无横向滚动
 *   3) 移动端笔记列表全宽；进入详情后详情全宽无分栏、返回列表按钮、编辑/预览标签切换
 *   4) 新建笔记按钮 [aria-label="新建笔记"] 在移动端可点击并成功创建
 *   5) 横屏 844x390 与平板 768x1024 无溢出（>=768 回到桌面布局）
 *
 * 真实浏览器；不启动 dev server（默认 http://127.0.0.1:5174，可用 VDESK_URL 覆盖）。
 * 测试笔记直接写入 IndexedDB（notes 表，标题前缀 D22 移动端测试笔记），结束清理。
 *
 * 用法：
 *   node scripts/verify-d22.mjs
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d22.mjs
 *   VDESK_HEADED=1 node scripts/verify-d22.mjs
 *
 * 产物：artifacts/verify-report-d22.json、artifacts/d22-*.png；失败诊断 artifacts/failures/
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

const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5174').replace(/\/+$/, '')
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = DEFAULT_CHROME
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const NOTE_TITLE = 'D22 移动端测试笔记'
const NOTE_CONTENT = 'D22 移动端预览内容：这一行应当出现在预览标签页里。'

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
  landscape: { width: 844, height: 390 },
  tablet: { width: 768, height: 1024 },
}

/** 底部 6 个 tab：key=选择器值 / hash=期望路由 / title=顶部栏标题 */
const MOBILE_TABS = [
  { key: 'desktop', hash: '#/', title: '桌面' },
  { key: 'resource', hash: '#/resource', title: '资料夹' },
  { key: 'paper', hash: '#/paper', title: '试卷袋' },
  { key: 'wrong', hash: '#/wrong', title: '错题本' },
  { key: 'note', hash: '#/note', title: '笔记本' },
  { key: 'assistant', hash: '#/assistant', title: 'AI 助手' },
]

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const meta = { viewports: VIEWPORTS, devices: {} }

let session = null
let desktopPage = null
let mobilePage = null
let landscapePage = null
let tabletPage = null
let browserVersion = null
let launchError = null
const contexts = []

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

function currentHashFor(p) {
  return p.evaluate(() => location.hash || '')
}

async function shot(p, name, note) {
  if (!p) return null
  try {
    await p.waitForTimeout(220)
    const abs = path.join(ARTIFACTS, name)
    await p.screenshot({ path: abs, fullPage: false })
    const hash = await currentHashFor(p)
    shots.push({ name, path: rel(abs), note: note || null, url: p.url(), hash, viewport: meta.devices[name] || null, at: new Date().toISOString() })
    log('  SHOT ' + rel(abs) + '  [hash：' + hash + ']')
    return rel(abs)
  } catch (err) {
    log('  SHOT 失败（' + name + '）：' + err.message)
    return null
  }
}

async function waitVisible(p, selector, timeout, label) {
  const loc = p.locator(selector).first()
  try {
    await loc.waitFor({ state: 'visible', timeout })
    return loc
  } catch (err) {
    throw new StepFailure('等待可见超时 ' + timeout + 'ms：' + label + '（' + String(err.message).split('\n')[0] + '）')
  }
}

async function bodyText(p) {
  return p.evaluate(() => document.body.innerText || document.body.textContent || '')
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
      const p = mobilePage || desktopPage
      if (p) {
        await p.screenshot({ path: path.join(FAILURES, 'd22-' + slug(name) + '.png') })
        writeFileSync(
          path.join(FAILURES, 'd22-' + slug(name) + '.json'),
          JSON.stringify({ step: name, error: entry.error, hash: await currentHashFor(p), body: (await bodyText(p)).slice(0, 4000) }, null, 2),
        )
      }
    } catch {
      /* 失败诊断尽力而为 */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

/* --------------------------- 页面与布局工具 --------------------------- */

async function gotoPage(p, hash, waitSelector) {
  await p.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded' })
  if (waitSelector) await waitVisible(p, waitSelector, 20000, '页面就绪 ' + hash)
  await p.waitForTimeout(500)
}

/** 外壳布局快照：aside / 顶部栏 / 底部栏 / 当前 tab / 横向溢出 */
async function layout(p) {
  return p.evaluate(() => {
    const visible = (el) => {
      if (!el) return false
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0
    }
    const shellAside = document.querySelector('[data-search-trigger]') ? document.querySelector('[data-search-trigger]').closest('aside') : null
    const topbar = document.querySelector('[data-mobile-topbar]')
    const nav = document.querySelector('[data-mobile-nav]')
    const mainScroll = document.querySelector('main > div')
    const asideRect = shellAside ? shellAside.getBoundingClientRect() : null
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio,
      touchPoints: navigator.maxTouchPoints || 0,
      coarsePointer: window.matchMedia('(pointer: coarse)').matches,
      mobileMedia: window.matchMedia('(max-width: 767px)').matches,
      asideVisible: visible(shellAside),
      asideWidth: asideRect ? Math.round(asideRect.width) : 0,
      topbarVisible: visible(topbar),
      topbarTitle: topbar ? (topbar.querySelector('[data-mobile-title]') ? topbar.querySelector('[data-mobile-title]').textContent.trim() : '') : '',
      navVisible: visible(nav),
      navTabs: nav ? nav.querySelectorAll('[data-mobile-tab]').length : 0,
      activeTab: nav ? (nav.querySelector('[data-mobile-tab][aria-current="page"]') ? nav.querySelector('[data-mobile-tab][aria-current="page"]').getAttribute('data-mobile-tab') : null) : null,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      mainScrollWidth: mainScroll ? mainScroll.scrollWidth : 0,
      mainClientWidth: mainScroll ? mainScroll.clientWidth : 0,
    }
  })
}

async function overflowInfo(p) {
  return p.evaluate(() => {
    const ms = document.querySelector('main > div')
    return {
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      mainScrollWidth: ms ? ms.scrollWidth : 0,
      mainClientWidth: ms ? ms.clientWidth : 0,
    }
  })
}

/** 断言无横向滚动：文档级必查；可选 main 内容区内部也不允许横向滚动 */
async function checkNoOverflow(p, stepName, label, opts) {
  const o = await overflowInfo(p)
  const docOk = o.docScrollWidth <= o.innerWidth + 1 && o.bodyScrollWidth <= o.innerWidth + 1
  const mainOk = !opts || opts.main === false ? true : o.mainScrollWidth <= o.mainClientWidth + 2
  check(stepName, label, docOk && mainOk, o)
  return o
}

/** 元素盒模型快照（含可见性） */
async function box(p, selector) {
  return p.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    const s = getComputedStyle(el)
    return {
      width: Math.round(r.width),
      height: Math.round(r.height),
      x: Math.round(r.x),
      y: Math.round(r.y),
      visible: s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0,
    }
  }, selector)
}

function attachListeners(p, tag) {
  p.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (/Download the React DevTools|\[vite\]|favicon/i.test(text)) return
    consoleErrors.push({ tag, text, at: new Date().toISOString(), url: p.url() })
  })
  p.on('pageerror', (err) => {
    pageErrors.push({ tag, message: String(err && err.message ? err.message : err), at: new Date().toISOString(), url: p.url() })
  })
}

async function newDevicePage(name, viewport, dpr, isMobile) {
  const options = { viewport, deviceScaleFactor: dpr, hasTouch: true, locale: 'zh-CN' }
  if (isMobile) {
    options.isMobile = true
    options.userAgent = IPHONE_UA
  }
  const context = await session.browser.newContext(options)
  contexts.push(context)
  const p = await context.newPage()
  attachListeners(p, name)
  meta.devices[name] = { viewport, dpr, isMobile: !!isMobile, hasTouch: true }
  return p
}

/** 确保笔记详情区渲染：选中列表第一条，列表为空则新建一条 */
async function ensureNoteSelected(p) {
  const count = await p.locator('[data-note-item]').count()
  if (count === 0) {
    await p.locator('[data-note-page] [aria-label="新建笔记"]').click()
    await p.waitForFunction(() => /^#\/note\/[^/]+$/.test(location.hash), null, { timeout: 15000 })
    meta.createdViaHelper = true
  } else {
    await p.locator('[data-note-item]').first().click()
  }
  await p.waitForTimeout(800)
}

async function cleanupNotes() {
  const candidates = [mobilePage, desktopPage, landscapePage, tabletPage].filter(Boolean)
  for (const p of candidates) {
    try {
      if (!p.url().startsWith(BASE)) continue
      return await p.evaluate(async () => {
        const { db } = await import('/src/core/db/schema.ts')
        const rows = await db.notes.toArray()
        const targets = rows.filter((n) => String(n.title || '').indexOf('D22 ') === 0)
        await db.notes.bulkDelete(targets.map((n) => n.id))
        return targets.length
      })
    } catch (err) {
      log('  清理测试笔记失败（' + p.url() + '）：' + err.message)
    }
  }
  return 0
}

/* ------------------------------- 步骤 ------------------------------- */

async function desktopBaseline(stepName) {
  await step('桌面 1440x900：外壳与笔记双栏不回归', async () => {
    await gotoPage(desktopPage, '/', '[data-search-trigger]')
    let l = await layout(desktopPage)
    meta.devices.desktop = { viewport: VIEWPORTS.desktop }
    check(stepName, '桌面视口宽 1440', l.innerWidth === 1440, l.innerWidth)
    check(stepName, '桌面：左侧 aside 可见（宽 64）', l.asideVisible && l.asideWidth === 64, { asideVisible: l.asideVisible, asideWidth: l.asideWidth })
    check(stepName, '桌面：无移动端顶部栏', l.topbarVisible === false, l.topbarVisible)
    check(stepName, '桌面：无移动端底部导航栏', l.navVisible === false && l.navTabs === 6, { navVisible: l.navVisible, navTabs: l.navTabs })
    await checkNoOverflow(desktopPage, stepName, '桌面首页无横向滚动', { main: true })
    await shot(desktopPage, 'd22-01-desktop-home.png', '桌面 1440x900：aside 可见、无底部栏')

    await gotoPage(desktopPage, '/note', '[data-note-page]')
    await waitVisible(desktopPage, '[data-note-list]', 10000, '笔记列表')
    // 未选中笔记时详情区不渲染：选中列表第一条（列表为空则新建一条），随后校验双栏
    await ensureNoteSelected(desktopPage)
    l = await layout(desktopPage)
    check(stepName, '桌面笔记页：aside 仍可见', l.asideVisible && l.asideWidth === 64, { asideVisible: l.asideVisible, asideWidth: l.asideWidth })
    check(stepName, '桌面笔记页：底部导航栏隐藏', l.navVisible === false, l.navVisible)

    const list = await box(desktopPage, '[data-note-list]')
    const preview = await box(desktopPage, '[data-note-preview-pane]')
    const code = await box(desktopPage, '[data-note-code-pane]')
    const splitter = await box(desktopPage, '[data-note-splitter]')
    check(stepName, '桌面笔记页：列表栏可见（宽 260）', !!list && list.visible && list.width === 260, list)
    check(stepName, '桌面笔记页：预览栏可见', !!preview && preview.visible, preview)
    check(stepName, '桌面笔记页：编辑栏可见', !!code && code.visible, code)
    check(stepName, '桌面笔记页：分隔条可见', !!splitter && splitter.visible, splitter)
    check(stepName, '桌面笔记页：双栏左右并排', !!preview && !!code && preview.x + preview.width <= code.x + 2, { previewX: preview && preview.x, previewW: preview && preview.width, codeX: code && code.x })
    check(stepName, '桌面笔记页：移动端编辑/预览标签隐藏', (await box(desktopPage, '[data-note-mobile-tabs]')) === null || (await box(desktopPage, '[data-note-mobile-tabs]')).visible === false, null)
    check(stepName, '桌面笔记页：返回列表按钮隐藏', (await box(desktopPage, '[data-note-back]')) === null || (await box(desktopPage, '[data-note-back]')).visible === false, null)
    await checkNoOverflow(desktopPage, stepName, '桌面笔记页无横向滚动', { main: true })
    await shot(desktopPage, 'd22-02-desktop-note.png', '桌面 1440x900：笔记双栏 + 分隔条')

    // 分隔条可拖动：向右拖 80px，预览栏应同步变宽且比例写入 localStorage
    const split = await box(desktopPage, '[data-note-splitter]')
    await desktopPage.mouse.move(split.x + split.width / 2, split.y + split.height / 2)
    await desktopPage.mouse.down()
    await desktopPage.mouse.move(split.x + split.width / 2 + 80, split.y + split.height / 2, { steps: 10 })
    await desktopPage.mouse.up()
    await desktopPage.waitForTimeout(350)
    const previewAfter = await box(desktopPage, '[data-note-preview-pane]')
    const delta = previewAfter && preview ? previewAfter.width - preview.width : 0
    meta.splitterDrag = { before: preview && preview.width, after: previewAfter && previewAfter.width, delta }
    check(stepName, '桌面笔记页：拖动分隔条预览栏随之变宽（±12px）', Math.abs(delta - 80) <= 12, meta.splitterDrag)
    const ratio = await desktopPage.evaluate(() => localStorage.getItem('vdesk.note.splitRatio'))
    check(stepName, '桌面笔记页：拖动后比例已持久化（> 0.44）', !!ratio && Number(ratio) > 0.44, ratio)
    await shot(desktopPage, 'd22-03-desktop-note-drag.png', '桌面：拖动分隔条后')
  })
}

async function mobileShell(stepName) {
  await step('移动端 390x844：外壳（顶部栏 + 底部 6 tab + 导航高亮）', async () => {
    await gotoPage(mobilePage, '/', '[data-mobile-nav]')
    const l = await layout(mobilePage)
    meta.devices.mobile = { viewport: VIEWPORTS.mobile, dpr: l.dpr, touchPoints: l.touchPoints, coarsePointer: l.coarsePointer }
    check(stepName, '移动视口宽 390 / 高 844', l.innerWidth === 390 && l.innerHeight === 844, { w: l.innerWidth, h: l.innerHeight })
    check(stepName, '移动端 DPR 为 3', l.dpr === 3, l.dpr)
    check(stepName, '移动端支持触摸（maxTouchPoints > 0）', l.touchPoints > 0, l.touchPoints)
    check(stepName, '移动端命中 max-width:767px 媒体查询', l.mobileMedia === true, l.mobileMedia)
    check(stepName, '移动端：左侧 aside 隐藏', l.asideVisible === false, { asideVisible: l.asideVisible, asideWidth: l.asideWidth })
    check(stepName, '移动端：顶部栏可见', l.topbarVisible === true, l.topbarVisible)
    check(stepName, '移动端：底部导航栏可见且恰好 6 个 tab', l.navVisible === true && l.navTabs === 6, { navVisible: l.navVisible, navTabs: l.navTabs })
    check(stepName, '移动端首页：顶部栏标题「桌面」', l.topbarTitle === '桌面', l.topbarTitle)
    check(stepName, '移动端首页：当前高亮 tab = desktop', l.activeTab === 'desktop', l.activeTab)
    await checkNoOverflow(mobilePage, stepName, '移动端首页无浏览器级横向滚动', { main: false })
    await shot(mobilePage, 'd22-04-mobile-home.png', '移动端 390x844：顶部栏 + 底部 6 tab')

    for (const tab of MOBILE_TABS) {
      if (tab.key === 'desktop') continue
      await mobilePage.locator('[data-mobile-tab="' + tab.key + '"]').click()
      try {
        await mobilePage.waitForFunction((expected) => location.hash === expected, tab.hash, { timeout: 10000 })
      } catch {
        /* 交给下方断言报出实际 hash */
      }
      await mobilePage.waitForTimeout(450)
      const cur = await layout(mobilePage)
      const hash = await currentHashFor(mobilePage)
      check(stepName, '点击底部 tab「' + tab.key + '」路由切换到 ' + tab.hash, hash === tab.hash, hash)
      check(stepName, 'tab「' + tab.key + '」正确高亮（aria-current=page）', cur.activeTab === tab.key, cur.activeTab)
      check(stepName, 'tab「' + tab.key + '」顶部栏标题为「' + tab.title + '」', cur.topbarTitle === tab.title, cur.topbarTitle)
      check(stepName, 'tab「' + tab.key + '」页面底部导航仍可见', cur.navVisible === true, cur.navVisible)
      await checkNoOverflow(mobilePage, stepName, 'tab「' + tab.key + '」页面无横向滚动', { main: false })
      if (tab.key === 'note') await shot(mobilePage, 'd22-05-mobile-tabs-note.png', '移动端：底部 tab 导航到笔记本')
    }
  })
}

async function mobileNoteList(stepName) {
  await step('移动端笔记本：列表抽屉（默认详情 + 抽屉开合 + 新建笔记）', async () => {
    await gotoPage(mobilePage, '/note', '[data-note-page]')
    await mobilePage.waitForTimeout(500)
    const l = await layout(mobilePage)
    check(stepName, '移动端：aside 仍隐藏、底部导航可见', l.asideVisible === false && l.navVisible === true, { asideVisible: l.asideVisible, navVisible: l.navVisible })
    check(stepName, '手机端默认显示详情区（不渲染常驻列表栏）', (await box(mobilePage, '[data-note-list]')) === null, null)
    check(stepName, '手机端默认不渲染固定列表容器（data-note-list-wrap）', (await box(mobilePage, '[data-note-list-wrap]')) === null, null)
    await checkNoOverflow(mobilePage, stepName, '移动端笔记页无横向滚动', { main: true })

    const toggleBox = await box(mobilePage, '[data-mobile-note-list-toggle]')
    check(stepName, '笔记列表抽屉入口可见且尺寸可点（>= 40px）', !!toggleBox && toggleBox.visible && toggleBox.width >= 40 && toggleBox.height >= 40, toggleBox)
    await mobilePage.locator('[data-mobile-note-list-toggle]').click()
    await waitVisible(mobilePage, '[data-side-drawer-panel]', 10000, '笔记列表抽屉')
    await mobilePage.waitForTimeout(350)
    const list = await box(mobilePage, '[data-note-list]')
    check(stepName, '抽屉打开后笔记列表可见', !!list && list.visible && list.height > 0, list)
    check(stepName, '抽屉内列表宽度符合设计（约 320px / 86vw）', !!list && list.width >= 280 && list.width <= 335, list && list.width)
    const drawerInfo = await mobilePage.evaluate(() => {
      const root = document.querySelector('[data-side-drawer]')
      const panel = document.querySelector('[data-side-drawer-panel]')
      const backdrop = document.querySelector('[data-side-drawer-backdrop]')
      return {
        hasRoot: !!root,
        role: panel ? panel.getAttribute('role') : null,
        ariaModal: panel ? panel.getAttribute('aria-modal') : null,
        hasClose: !!(panel && panel.querySelector('[aria-label="关闭"]')),
        hasBackdrop: !!backdrop,
        bodyOverflow: getComputedStyle(document.body).overflow,
      }
    })
    check(stepName, '抽屉 role=dialog / aria-modal / 关闭按钮 / 遮罩齐备', drawerInfo.role === 'dialog' && drawerInfo.ariaModal === 'true' && drawerInfo.hasClose && drawerInfo.hasBackdrop, drawerInfo)
    check(stepName, '抽屉打开时锁定 body 滚动', drawerInfo.bodyOverflow === 'hidden', drawerInfo.bodyOverflow)
    await checkNoOverflow(mobilePage, stepName, '抽屉打开时无横向滚动', { main: false })
    await shot(mobilePage, 'd22-06-mobile-note-list.png', '移动端：笔记列表抽屉')

    await mobilePage.keyboard.press('Escape')
    await mobilePage.waitForFunction(() => !document.querySelector('[data-side-drawer]'), null, { timeout: 5000 })
    await mobilePage.waitForTimeout(250)
    check(stepName, 'Esc 关闭抽屉后列表消失', (await box(mobilePage, '[data-note-list]')) === null, null)
    check(stepName, 'Esc 关闭后恢复 body 滚动', (await mobilePage.evaluate(() => getComputedStyle(document.body).overflow)) !== 'hidden', null)

    await mobilePage.locator('[data-mobile-note-list-toggle]').click()
    await waitVisible(mobilePage, '[data-side-drawer-panel]', 10000, '笔记列表抽屉（遮罩测试）')
    await mobilePage.waitForTimeout(350)
    await mobilePage.mouse.click(l.innerWidth - 6, Math.round(l.innerHeight / 2))
    await mobilePage.waitForFunction(() => !document.querySelector('[data-side-drawer]'), null, { timeout: 5000 })
    await mobilePage.waitForTimeout(250)
    check(stepName, '点击遮罩关闭抽屉', (await mobilePage.locator('[data-side-drawer]').count()) === 0, null)

    await mobilePage.locator('[data-mobile-note-list-toggle]').click()
    await waitVisible(mobilePage, '[data-side-drawer-panel]', 10000, '笔记列表抽屉（选中测试）')
    await mobilePage.waitForTimeout(350)
    const itemCount = await mobilePage.locator('[data-note-item]').count()
    if (itemCount > 0) {
      await mobilePage.locator('[data-note-item]').first().click()
      await mobilePage.waitForTimeout(600)
      check(stepName, '选中笔记后列表抽屉自动收起', (await mobilePage.locator('[data-side-drawer]').count()) === 0, null)
      await mobilePage.waitForFunction(() => /^#\/note\/[^/]+$/.test(location.hash), null, { timeout: 10000 })
      await waitVisible(mobilePage, '[data-note-editor]', 10000, '选中笔记后的详情编辑区')
    } else {
      await mobilePage.keyboard.press('Escape')
      await mobilePage.waitForFunction(() => !document.querySelector('[data-side-drawer]'), null, { timeout: 5000 })
      check(stepName, '列表为空：跳过选中收起断言', true, '无笔记')
    }
    await mobilePage.waitForTimeout(300)

    const newBtn = mobilePage.locator('[data-note-page] [aria-label="新建笔记"]')
    const btnBox = await box(mobilePage, '[data-note-page] [aria-label="新建笔记"]')
    check(stepName, '新建笔记按钮可见且尺寸可点（>= 36px）', !!btnBox && btnBox.visible && btnBox.width >= 36 && btnBox.height >= 36, btnBox)
    check(stepName, '新建笔记按钮在视口内', !!btnBox && btnBox.x >= 0 && btnBox.x + btnBox.width <= l.innerWidth + 1, btnBox && { x: btnBox.x, w: btnBox.width, vw: l.innerWidth })
    check(stepName, '新建笔记按钮可用（未 disabled）', (await newBtn.isEnabled()) === true, null)

    const hashBefore = await currentHashFor(mobilePage)
    await newBtn.click()
    await mobilePage.waitForFunction(
      (prev) => {
        const h = location.hash
        return /^#\/note\/[^/]+$/.test(h) && h !== prev
      },
      hashBefore,
      { timeout: 15000 },
    )
    await waitVisible(mobilePage, '[data-note-editor]', 10000, '新建笔记后的详情编辑区')
    await mobilePage.waitForTimeout(600)
    const hash = await currentHashFor(mobilePage)
    meta.createdNoteHash = hash
    check(stepName, '点击新建笔记后进入详情路由 /#/note/:id', /^#\/note\/[^/]+$/.test(hash), hash)
    const titleInput = mobilePage.locator('[aria-label="笔记标题"]')
    await waitVisible(mobilePage, '[aria-label="笔记标题"]', 8000, '笔记标题输入框')
    await titleInput.fill(NOTE_TITLE)
    await mobilePage.locator('[aria-label="笔记正文"]').fill(NOTE_CONTENT)
    await mobilePage.waitForTimeout(900)
    check(stepName, '新建笔记标题已写入', (await titleInput.inputValue()) === NOTE_TITLE, await titleInput.inputValue())
    await shot(mobilePage, 'd22-07-mobile-note-new.png', '移动端：新建笔记详情（编辑标签）')
  })
}

async function mobileNoteDetail(stepName) {
  await step('移动端笔记详情：全宽无分栏 + 返回列表 + 编辑/预览切换', async () => {
    const l = await layout(mobilePage)
    const code = await box(mobilePage, '[data-note-code-pane]')
    const preview = await box(mobilePage, '[data-note-preview-pane]')
    const splitter = await box(mobilePage, '[data-note-splitter]')
    const list = await box(mobilePage, '[data-note-list]')
    check(stepName, '详情页：左侧列表隐藏（列表/详情二选一）', !list || list.visible === false, list && list.visible)
    check(stepName, '详情页：编辑栏全宽（宽 ≈ 390）', !!code && code.visible && code.width >= l.innerWidth - 2, { code: code && code.width, viewport: l.innerWidth })
    check(stepName, '详情页：预览栏默认隐藏', !preview || preview.visible === false, preview && preview.visible)
    check(stepName, '详情页：无分栏分隔条', !splitter || splitter.visible === false, splitter && splitter.visible)

    const back = await box(mobilePage, '[data-note-back]')
    check(stepName, '详情页：返回列表按钮可见（>= 36px）', !!back && back.visible && back.width >= 36 && back.height >= 36, back)
    const tabs = await box(mobilePage, '[data-note-mobile-tabs]')
    check(stepName, '详情页：编辑/预览标签栏可见', !!tabs && tabs.visible, tabs)
    check(stepName, '详情页：编辑标签 aria-selected=true', (await mobilePage.locator('[data-note-tab="editor"]').getAttribute('aria-selected')) === 'true', null)
    check(stepName, '详情页：预览标签 aria-selected=false', (await mobilePage.locator('[data-note-tab="preview"]').getAttribute('aria-selected')) === 'false', null)
    const newBtn = await box(mobilePage, '[data-note-page] [aria-label="新建笔记"]')
    check(stepName, '详情页：新建笔记按钮仍可见可点', !!newBtn && newBtn.visible && newBtn.width >= 36, newBtn)
    await checkNoOverflow(mobilePage, stepName, '详情页（编辑）无横向滚动', { main: true })

    await mobilePage.locator('[data-note-tab="preview"]').click()
    await mobilePage.waitForTimeout(450)
    const previewOn = await box(mobilePage, '[data-note-preview-pane]')
    const codeOff = await box(mobilePage, '[data-note-code-pane]')
    check(stepName, '切到预览标签：预览栏显现且全宽', !!previewOn && previewOn.visible && previewOn.width >= l.innerWidth - 2, { preview: previewOn && previewOn.width })
    check(stepName, '切到预览标签：编辑栏隐藏', !codeOff || codeOff.visible === false, codeOff && codeOff.visible)
    check(stepName, '切到预览标签：预览标签 aria-selected=true', (await mobilePage.locator('[data-note-tab="preview"]').getAttribute('aria-selected')) === 'true', null)
    const previewText = await mobilePage.evaluate(() => {
      const el = document.querySelector('[data-note-preview-pane]')
      return el ? el.innerText || '' : ''
    })
    check(stepName, '预览标签渲染出笔记正文', previewText.indexOf('D22 移动端预览内容') >= 0, previewText.slice(0, 80))
    await checkNoOverflow(mobilePage, stepName, '详情页（预览）无横向滚动', { main: true })
    await shot(mobilePage, 'd22-08-mobile-note-preview.png', '移动端：笔记详情预览标签')

    await mobilePage.locator('[data-note-tab="editor"]').click()
    await mobilePage.waitForTimeout(400)
    const codeBack = await box(mobilePage, '[data-note-code-pane]')
    const previewGone = await box(mobilePage, '[data-note-preview-pane]')
    check(stepName, '切回编辑标签：编辑栏显现', !!codeBack && codeBack.visible, codeBack && codeBack.visible)
    check(stepName, '切回编辑标签：预览栏隐藏', !previewGone || previewGone.visible === false, previewGone && previewGone.visible)

    await mobilePage.locator('[data-note-back]').click()
    await mobilePage.waitForFunction(() => location.hash === '#/note', null, { timeout: 10000 })
    // 手机端返回列表：列表以抽屉形式自动打开（不再常驻全宽栏）
    await waitVisible(mobilePage, '[data-side-drawer-panel]', 10000, '返回后自动打开的笔记列表抽屉')
    await mobilePage.waitForTimeout(450)
    const afterList = await box(mobilePage, '[data-note-list]')
    check(stepName, '点击返回：回到 /#/note', (await currentHashFor(mobilePage)) === '#/note', await currentHashFor(mobilePage))
    check(stepName, '点击返回：自动打开笔记列表抽屉且列表可见', !!afterList && afterList.visible && afterList.width >= 280, afterList && afterList.width)
    check(stepName, '点击返回：详情编辑区已隐藏', (await box(mobilePage, '[data-note-editor]')) === null || (await box(mobilePage, '[data-note-editor]')).visible === false, null)
    await checkNoOverflow(mobilePage, stepName, '返回列表后无横向滚动', { main: true })
    await shot(mobilePage, 'd22-09-mobile-note-back.png', '移动端：返回笔记列表（抽屉）')
    await mobilePage.keyboard.press('Escape')
    await mobilePage.waitForFunction(() => !document.querySelector('[data-side-drawer]'), null, { timeout: 5000 })
    await mobilePage.waitForTimeout(200)
  })
}

async function landscapeCheck(stepName) {
  await step('横屏 844x390：无溢出（>=768 回到桌面布局）', async () => {
    await gotoPage(landscapePage, '/note', '[data-note-page]')
    await waitVisible(landscapePage, '[data-note-list]', 10000, '横屏笔记列表')
    await ensureNoteSelected(landscapePage)
    await landscapePage.waitForTimeout(450)
    const l = await layout(landscapePage)
    meta.devices.landscape = { viewport: VIEWPORTS.landscape, dpr: l.dpr }
    check(stepName, '横屏视口宽 844 / 高 390', l.innerWidth === 844 && l.innerHeight === 390, { w: l.innerWidth, h: l.innerHeight })
    check(stepName, '横屏（>=768）：回到桌面布局，aside 可见', l.asideVisible === true && l.asideWidth === 64, { asideVisible: l.asideVisible, asideWidth: l.asideWidth })
    check(stepName, '横屏（>=768）：底部导航栏隐藏', l.navVisible === false, l.navVisible)
    check(stepName, '横屏（>=768）：顶部栏隐藏', l.topbarVisible === false, l.topbarVisible)
    await checkNoOverflow(landscapePage, stepName, '横屏笔记页无横向滚动（含 main 内容区）', { main: true })
    const preview = await box(landscapePage, '[data-note-preview-pane]')
    const code = await box(landscapePage, '[data-note-code-pane]')
    const splitter = await box(landscapePage, '[data-note-splitter]')
    check(stepName, '横屏笔记页：双栏 + 分隔条仍可用', !!preview && preview.visible && !!code && code.visible && !!splitter && splitter.visible, { preview: preview && preview.width, code: code && code.width })
    await shot(landscapePage, 'd22-10-landscape-note.png', '横屏 844x390：桌面布局、无溢出')

    await gotoPage(landscapePage, '/', '[data-search-trigger]')
    await checkNoOverflow(landscapePage, stepName, '横屏首页无横向滚动', { main: true })
  })
}

async function tabletCheck(stepName) {
  await step('平板 768x1024：无溢出（>=768 回到桌面布局）', async () => {
    await gotoPage(tabletPage, '/', '[data-search-trigger]')
    await tabletPage.waitForTimeout(450)
    const l = await layout(tabletPage)
    meta.devices.tablet = { viewport: VIEWPORTS.tablet, dpr: l.dpr }
    check(stepName, '平板视口宽 768 / 高 1024', l.innerWidth === 768 && l.innerHeight === 1024, { w: l.innerWidth, h: l.innerHeight })
    check(stepName, '平板（=768）：桌面布局，aside 可见', l.asideVisible === true && l.asideWidth === 64, { asideVisible: l.asideVisible, asideWidth: l.asideWidth })
    check(stepName, '平板：底部导航栏隐藏', l.navVisible === false, l.navVisible)
    await checkNoOverflow(tabletPage, stepName, '平板首页无横向滚动', { main: true })
    await shot(tabletPage, 'd22-11-tablet-home.png', '平板 768x1024：桌面布局')

    await gotoPage(tabletPage, '/note', '[data-note-page]')
    await waitVisible(tabletPage, '[data-note-list]', 10000, '平板笔记列表')
    await ensureNoteSelected(tabletPage)
    await tabletPage.waitForTimeout(450)
    const list = await box(tabletPage, '[data-note-list]')
    const preview = await box(tabletPage, '[data-note-preview-pane]')
    const code = await box(tabletPage, '[data-note-code-pane]')
    check(stepName, '平板笔记页：列表宽 260', !!list && list.width === 260, list && list.width)
    check(stepName, '平板笔记页：双栏并排', !!preview && preview.visible && !!code && code.visible, { preview: preview && preview.width, code: code && code.width })
    await checkNoOverflow(tabletPage, stepName, '平板笔记页无横向滚动（含 main 内容区）', { main: true })
    await shot(tabletPage, 'd22-12-tablet-note.png', '平板 768x1024：笔记双栏无溢出')
  })
}

async function cleanupStep(stepName) {
  await step('清理测试数据并复核零控制台错误', async () => {
    const removed = await cleanupNotes()
    meta.removedNotes = removed
    check(stepName, '测试笔记已清理（删除 ' + removed + ' 条）', removed >= 1, removed)
    await gotoPage(mobilePage || desktopPage, '/note', '[data-note-page]')
    const crashes = await (mobilePage || desktopPage).locator('[data-crash-fallback]').count()
    check(stepName, '无崩溃兜底页', crashes === 0, crashes)
    check(stepName, '零控制台错误', consoleErrors.length === 0, consoleErrors.length)
    check(stepName, '零页面异常', pageErrors.length === 0, pageErrors.length)
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d22',
    mode: 'browser',
    ok,
    phase,
    scope: ['mobile-app-shell', 'mobile-note-tabs', 'desktop-layout-unmodified', 'landscape-tablet-overflow'],
    base: BASE,
    url: (mobilePage || desktopPage) ? (mobilePage || desktopPage).url() : null,
    viewport: VIEWPORTS.desktop,
    viewports: VIEWPORTS,
    devices: meta.devices,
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
  const file = path.join(ARTIFACTS, 'verify-report-d22.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('\n报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function shutdown(code) {
  for (const context of contexts) {
    try {
      await context.close()
    } catch {
      /* ignore */
    }
  }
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
      viewport: VIEWPORTS.desktop,
      tmpDir: path.join(TMP_DIR, 'd22-profile'),
    })
    desktopPage = session.page
    browserVersion = session.browserInfo ? session.browserInfo.version : null
    meta.launchMode = session.mode
    if (session.viewportApplied === false) meta.viewportAdjusted = true
    attachListeners(desktopPage, 'desktop')
    mobilePage = await newDevicePage('mobile', VIEWPORTS.mobile, 3, true)
    landscapePage = await newDevicePage('landscape', VIEWPORTS.landscape, 2, true)
    tabletPage = await newDevicePage('tablet', VIEWPORTS.tablet, 2, false)
  } catch (err) {
    launchError = String(err && err.message ? err.message : err)
    log('浏览器启动失败：' + launchError)
    await writeReport(false, 'launch', launchError)
    await shutdown(2)
  }

  try {
    await desktopBaseline('桌面基线')
    await mobileShell('移动端外壳')
    await mobileNoteList('移动端笔记列表')
    await mobileNoteDetail('移动端笔记详情')
    await landscapeCheck('横屏 844x390')
    await tabletCheck('平板 768x1024')
    await cleanupStep('清理与复核')
  } catch (err) {
    await cleanupNotes()
    const failedPhase = steps.find((s) => !s.ok) ? steps.find((s) => !s.ok).name : 'unknown'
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
    await cleanupNotes()
  } catch {
    /* ignore */
  }
  await writeReport(false, 'fatal', String(err && err.message ? err.message : err))
  await shutdown(1)
})
