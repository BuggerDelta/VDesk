#!/usr/bin/env node
/**
 * VDesk D3 资料夹（二）浏览器验收脚本 —— 50 文件场景（已按 D3 集成后源码定稿）
 *
 * 覆盖：50 张极小 PNG 批量上传与渲染性能、列表/网格切换、滚动、排序、
 *       搜索 + 类型/时间筛选、框选多选、拖拽移动、回收站（恢复/彻底删除/空态）、
 *       前进后退、console error/pageerror 必须为空。
 *
 * 选择器基线（静态核对 src/components/file/* 后确定，只读源码不改 src）：
 *   导航    button[aria-label="后退"/"前进"]（disabled 态）
 *   面包屑  nav[aria-label="面包屑"] [aria-current="page"]
 *   搜索    [data-file-search-bar] input（aria-label="搜索资料夹"）、[data-search-status]（找到 N 项）、
 *           [data-search-clear]（aria-label="清除搜索条件"）、button[aria-label="清空搜索"]、button[aria-label="清除筛选"]
 *   筛选    button[aria-label="类型筛选"] / ["时间筛选"]；面板 role=menu[aria-label=...]；项 role=menuitemradio
 *   排序    [data-sort-menu] button[aria-label="排序"]；面板 role=menu[aria-label="排序"]；
 *           项 role=menuitemradio，文本「名称升序/名称降序/修改时间升序/修改时间降序/大小升序/大小降序/类型升序/类型降序」，点击后菜单自动关
 *   回收站  button[aria-label="回收站"]、[data-trash-badge]；视图 [data-trash-view]；
 *           返回 [aria-label="返回资料夹"]；行 tr[data-node-id]；行内 [aria-label="恢复 <name>"/"彻底删除 <name>"]；
 *           确认框按钮「彻底删除」「清空回收站」「取消」；空态「回收站是空的」
 *   拖拽    源 [data-node-id]（拖拽中 data-dragging="true"），目标文件夹 [data-drop-folder="<nodeId>"]
 *   框选    容器 [data-marquee-container]；选中 [role="option"][aria-selected="true"]
 *   dnd-kit 需要真实 pointer 序列：mouse.move(源中心) → down → move(目标中心, steps) → up
 *
 * 用法：
 *   node scripts/verify-d3.mjs
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d3.mjs
 *
 * 产物（均在 artifacts/）：
 *   d3-50-items.png  d3-sort.png  d3-search.png  d3-marquee.png
 *   d3-drag.png      d3-trash.png d3-trash-empty.png
 *   verify-report-d3.json   （完整 JSON 报告，同时打印 stdout）
 *   failures/c-*.png|json  （失败时的整页截图 + DOM/按钮/菜单/弹层快照）
 *
 * 退出码：0 = 全部通过且无 console error/pageerror；1 = 存在失败项或控制台错误；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'
import { makeTinyPngPayloads } from './lib/fixtures.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const FAILURES = path.join(ARTIFACTS, 'failures')
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
for (const dir of [ARTIFACTS, FAILURES, TMP_DIR]) mkdirSync(dir, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const CHROME = DEFAULT_CHROME
const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const TARGET = process.env.VDESK_TARGET || `${BASE}/#/resource`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'
const ROOT_LABEL = '资料夹'
const PERF_FOLDER = 'D3性能'
const MOVE_FOLDER = '目标'
const COUNT = 50
const FIRST_FILE = 'img-01.png'
const LAST_FILE = 'img-50.png'
const SEARCH_DEBOUNCE_WAIT = 450

const started = Date.now()
const steps = []
const checks = []
const shots = []
const perf = {}
const consoleErrors = []
const pageErrors = []
const requestFailures = []

/** @type {import('playwright-core').Browser | undefined} */
let browser
/** @type {import('playwright-core').Page | undefined} */
let page
/** @type {Awaited<ReturnType<typeof launchBrowser>> | undefined} */
let session
let launchError = null

class StepFailure extends Error {
  constructor(message, extra) {
    super(message)
    this.name = 'StepFailure'
    this.extra = extra
  }
}

function rel(abs) {
  return path.relative(ROOT, abs).split(path.sep).join('/')
}

function log(msg) {
  console.error(msg)
}

function slug(text) {
  return text
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
}

function check(stepName, label, ok, detail) {
  checks.push({ step: stepName, label, ok: !!ok, detail: detail ?? null })
  if (!ok) throw new StepFailure(label + (detail ? `（${detail}）` : ''))
  log(`  ✓ ${label}${detail ? `（${detail}）` : ''}`)
}

function checkSoft(stepName, label, ok, detail) {
  checks.push({ step: stepName, label, ok: !!ok, detail: detail ?? null, soft: true })
  log(`  ${ok ? '✓' : '⚠'} ${label}${detail ? `（${detail}）` : ''}`)
}

/* ---------------------------------------------------------------------------
 * D3 UI 选择器（静态核对源码后定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  newFolder: () => [page.locator('button[aria-label="新建文件夹"]')],
  newText: () => [page.locator('button[aria-label="新建文本"]')],
  upload: () => [page.locator('button[aria-label="上传"]')],
  viewList: () => [page.locator('button[aria-label="列表视图"]')],
  viewGrid: () => [page.locator('button[aria-label="网格视图"]')],
  back: () => [page.locator('button[aria-label="后退"]')],
  forward: () => [page.locator('button[aria-label="前进"]')],

  searchInput: () => [
    page.locator('[data-file-search-bar] input'),
    page.locator('input[aria-label="搜索资料夹"]'),
  ],
  searchStatus: () => page.locator('[data-search-status]'),
  searchClear: () => page.locator('[data-search-clear]'),
  clearSearchIcon: () => [page.locator('button[aria-label="清空搜索"]')],
  clearFilterButton: () => [page.locator('button[aria-label="清除筛选"]')],

  typeFilterButton: () => [page.locator('button[aria-label="类型筛选"]')],
  timeFilterButton: () => [page.locator('button[aria-label="时间筛选"]')],
  typeMenu: () => page.locator('[role="menu"][aria-label="类型筛选"]'),
  timeMenu: () => page.locator('[role="menu"][aria-label="时间筛选"]'),

  sortButton: () => [page.locator('[data-sort-menu] button[aria-label="排序"]')],
  sortMenu: () => page.locator('[role="menu"][aria-label="排序"]'),

  trashButton: () => [page.locator('button[aria-label="回收站"]')],
  trashBadge: () => page.locator('[data-trash-badge]'),
  trashView: () => page.locator('[data-trash-view]'),
  trashBack: () => [page.locator('button[aria-label="返回资料夹"]')],
  trashRows: () => page.locator('[data-trash-view] tr[data-node-id]'),
  trashEmpty: () => [page.getByText('回收站是空的', { exact: true })],
  noResult: () => [page.getByText('没有找到匹配的文件', { exact: true })],

  content: () => page.locator('[data-marquee-container]'),
  fileListBox: () => page.locator('[role="listbox"][aria-label="文件列表"]'),
  fileGridBox: () => page.locator('[role="listbox"][aria-label="文件网格"]'),
}

/* ------------------------------ 面包屑 / 目录 ------------------------------ */

function breadcrumbNav() {
  return page.locator('nav[aria-label="面包屑"]')
}

function breadcrumbCurrent() {
  return page.locator('nav[aria-label="面包屑"] [aria-current="page"]')
}

async function getBreadcrumbTrail() {
  try {
    const nav = breadcrumbNav()
    if ((await nav.count()) === 0) return null
    const text = await nav.first().innerText()
    const tokens = text
      .split(/\s+/)
      .map((token) => token.trim())
      .filter(Boolean)
    return tokens.length > 0 ? tokens.join(' / ') : null
  } catch {
    return null
  }
}

async function getCurrentFolderName() {
  try {
    const current = breadcrumbCurrent()
    if ((await current.count()) === 0) return null
    return (await current.first().innerText()).trim().replace(/\s+/g, ' ') || null
  } catch {
    return null
  }
}

async function waitForCurrentFolder(expected, timeout = 12000) {
  const deadline = Date.now() + timeout
  let actual = null
  while (Date.now() < deadline) {
    actual = await getCurrentFolderName()
    if (actual === expected) return actual
    await page.waitForTimeout(120)
  }
  throw new StepFailure(`面包屑当前目录应为「${expected}」，实际为「${actual ?? '(未找到 aria-current)'}」`)
}

async function expectInFolder(stepName, expected, timeout = 10000) {
  await waitForCurrentFolder(expected, timeout)
  check(stepName, `面包屑当前目录为「${expected}」`, true)
}

async function navigateToBreadcrumb(folderName) {
  const crumbs = page.locator('nav[aria-label="面包屑"] button')
  const btn = await findVisible(
    [crumbs.filter({ hasText: folderName }), page.getByRole('button', { name: folderName, exact: true })],
    { timeout: 6000, label: `面包屑中的「${folderName}」` },
  )
  await btn.click()
  await waitForCurrentFolder(folderName, 12000)
}

async function navigateRoot() {
  await navigateToBreadcrumb(ROOT_LABEL)
}

async function shot(name, note) {
  await page.waitForTimeout(250)
  const abs = path.join(ARTIFACTS, name)
  await page.screenshot({ path: abs, fullPage: false })
  const breadcrumb = await getBreadcrumbTrail()
  const currentFolder = await getCurrentFolderName()
  shots.push({
    name,
    path: rel(abs),
    note: note || null,
    breadcrumb,
    currentFolder,
    at: new Date().toISOString(),
  })
  log(`  📸 ${rel(abs)}  [面包屑：${breadcrumb ?? '?'}]`)
}

/* -------------------------------- 定位工具 -------------------------------- */

async function findVisible(locators, { timeout = 10000, label = '' } = {}) {
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    for (const loc of locators) {
      try {
        const count = await loc.count()
        for (let i = 0; i < Math.min(count, 40); i++) {
          const el = loc.nth(i)
          if (await el.isVisible()) return el
        }
      } catch (err) {
        lastError = err
      }
    }
    await page.waitForTimeout(120)
  }
  throw new StepFailure(
    `未找到可见元素：${label || '未知目标'}` + (lastError ? `（最后错误：${lastError.message}）` : ''),
  )
}

async function findVisibleOrNull(locators, { timeout = 3000 } = {}) {
  try {
    return await findVisible(locators, { timeout })
  } catch {
    return null
  }
}

async function isAnyVisible(locators, timeout = 1500) {
  return (await findVisibleOrNull(locators, { timeout })) !== null
}

async function waitForNotVisible(locator, { timeout = 5000, label = '' } = {}) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const count = await locator.count()
      let visible = false
      for (let i = 0; i < Math.min(count, 40); i++) {
        if (await locator.nth(i).isVisible()) {
          visible = true
          break
        }
      }
      if (!visible) return
    } catch {
      /* ignore */
    }
    await page.waitForTimeout(120)
  }
  throw new StepFailure(`元素在 ${timeout}ms 后仍可见：${label || locator.toString()}`)
}

/** 文件浏览器条目（网格卡片 / 列表行都是 role="option"） */
function options() {
  return page.locator('[role="option"]')
}

function optionByText(text) {
  return options().filter({ hasText: text })
}

async function optionCount() {
  try {
    return await options().count()
  } catch {
    return 0
  }
}

async function optionNames() {
  try {
    const texts = await options().allInnerTexts()
    return texts
      .map((text) => (text || '').split('\n')[0].replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

async function selectedOptionCount() {
  try {
    return await page.locator('[role="option"][aria-selected="true"]').count()
  } catch {
    return 0
  }
}

async function waitOptionCount(expected, { timeout = 15000, label = '' } = {}) {
  const deadline = Date.now() + timeout
  let actual = -1
  while (Date.now() < deadline) {
    actual = await optionCount()
    if (actual === expected) return actual
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`条目数量应为 ${expected}，实际 ${actual}（${label || '目录条目'}）`)
}

async function waitOptionsStable({ timeout = 15000, min = 1, max = COUNT } = {}) {
  const deadline = Date.now() + timeout
  let last = -1
  let stableSince = 0
  while (Date.now() < deadline) {
    const current = await optionCount()
    if (current === last) {
      if (stableSince && Date.now() - stableSince >= 400 && current >= min && current <= max) return current
    } else {
      last = current
      stableSince = Date.now()
    }
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`条目数量在超时后仍未稳定（最后 ${last}）`)
}

async function waitOrder(firstName, lastName, timeout = 10000) {
  const deadline = Date.now() + timeout
  let names = []
  while (Date.now() < deadline) {
    names = await optionNames()
    if (names[0] === firstName && names[names.length - 1] === lastName) return names
    await page.waitForTimeout(150)
  }
  throw new StepFailure(
    `排序结果首/末项应为「${firstName}/${lastName}」，实际「${names[0] ?? '?'}/${names[names.length - 1] ?? '?'}」`,
  )
}

async function waitSearchResultCount(min, max, timeout = 10000) {
  const deadline = Date.now() + timeout
  let stableSince = 0
  let last = -1
  while (Date.now() < deadline) {
    const current = await optionCount()
    if (current === last && current >= min && current <= max) {
      if (!stableSince) stableSince = Date.now()
      if (Date.now() - stableSince >= 350) return current
    } else {
      last = current
      stableSince = 0
    }
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`搜索结果条目数应在 ${min}–${max}，实际 ${last}`)
}

async function bodyText() {
  return page.evaluate(() => document.body?.innerText || '')
}

async function createFolderInline(name) {
  const btn = await findVisible(UI.newFolder(), { timeout: 8000, label: '「新建文件夹」按钮' })
  await btn.click()
  const input = await findVisible([page.locator('input[aria-label="重命名"]')], {
    timeout: 6000,
    label: '新建文件夹的内联输入框',
  })
  await input.fill(name)
  await input.press('Enter')
  await page.waitForTimeout(400)
  return findVisible([optionByText(name)], { timeout: 12000, label: `新文件夹「${name}」` })
}

async function openOption(name) {
  const item = await findVisible([optionByText(name)], { timeout: 8000, label: `条目「${name}」` })
  await item.dblclick()
}

async function waitToast(stepName, regex, { timeout = 6000, soft = false } = {}) {
  let toast = null
  try {
    toast = await findVisible([page.locator('[aria-live="polite"]').filter({ hasText: regex })], {
      timeout,
      label: `toast ${regex}`,
    })
  } catch (err) {
    if (!soft) throw err
    checkSoft(stepName, `未捕获 toast ${regex}`, false)
    return null
  }
  const text = (await toast.innerText()).replace(/\s+/g, ' ').trim()
  if (soft) checkSoft(stepName, `toast：${text.slice(0, 80)}`, regex.test(text), text.slice(0, 120))
  else check(stepName, `toast：${text.slice(0, 80)}`, regex.test(text), text.slice(0, 120))
  return { element: toast, text }
}

/* ------------------------------ 视图 / 排序 helper ------------------------------ */

async function ensureGridView() {
  const btn = await findVisibleOrNull(UI.viewGrid(), { timeout: 2000 })
  if (!btn) return
  const pressed = await btn.getAttribute('aria-pressed')
  if (pressed !== 'true') {
    await btn.click()
    await page.waitForTimeout(400)
  }
}

async function switchToListView() {
  const t0 = Date.now()
  const btn = await findVisible(UI.viewList(), { timeout: 6000, label: '「列表视图」按钮' })
  await btn.click()
  await findVisible([UI.fileListBox()], { timeout: 6000, label: '列表视图容器' })
  await page.waitForTimeout(150)
  return Date.now() - t0
}

async function switchToGridView() {
  const t0 = Date.now()
  const btn = await findVisible(UI.viewGrid(), { timeout: 6000, label: '「网格视图」按钮' })
  await btn.click()
  await findVisible([UI.fileGridBox()], { timeout: 6000, label: '网格视图容器' })
  await page.waitForTimeout(150)
  return Date.now() - t0
}

async function openSortMenu() {
  const btn = await findVisible(UI.sortButton(), { timeout: 6000, label: '「排序」按钮' })
  await btn.click()
  return findVisible([UI.sortMenu()], { timeout: 5000, label: '排序菜单' })
}

/** 应用排序：排序菜单是「名称升序 / 名称降序 / …」8 个合一单选项，点击后菜单自动关 */
async function applySort(label) {
  const t0 = Date.now()
  const panel = await openSortMenu()
  // 菜单项可访问名包含右侧 hint（↑/↓），因此不能用 exact 匹配
  const item = await findVisible([panel.getByRole('menuitemradio', { name: label })], {
    timeout: 4000,
    label: `排序项「${label}」`,
  })
  await item.click()
  await waitForNotVisible(UI.sortMenu(), { timeout: 4000, label: '排序菜单' })
  await page.waitForTimeout(250)
  return { ms: Date.now() - t0, panel }
}

async function getSortCheckedLabels() {
  const panel = await findVisibleOrNull([UI.sortMenu()], { timeout: 1500 })
  if (!panel) return []
  const items = panel.locator('[role="menuitemradio"][aria-checked="true"]')
  const count = await items.count()
  const labels = []
  for (let i = 0; i < count; i++) labels.push((await items.nth(i).innerText()).replace(/\s+/g, ' ').trim())
  return labels
}

/* ------------------------------ 搜索 / 筛选 helper ------------------------------ */

async function fillSearch(text) {
  const input = await findVisible(UI.searchInput(), { timeout: 8000, label: '搜索框' })
  await input.fill(text)
  await page.waitForTimeout(SEARCH_DEBOUNCE_WAIT)
  return input
}

/** 清除搜索 + 全部筛选（优先状态条「清除」，兜底搜索栏内按钮） */
async function clearAllFilters() {
  const statusClear = await findVisibleOrNull([UI.searchClear()], { timeout: 1500 })
  if (statusClear) {
    await statusClear.click()
  } else {
    const iconClear = await findVisibleOrNull(UI.clearSearchIcon(), { timeout: 1200 })
    if (iconClear) await iconClear.click()
    const filterClear = await findVisibleOrNull(UI.clearFilterButton(), { timeout: 1200 })
    if (filterClear) await filterClear.click()
  }
  await page.waitForTimeout(500)
}

async function applyTypeFilter(label) {
  const btn = await findVisible(UI.typeFilterButton(), { timeout: 6000, label: '「类型筛选」按钮' })
  await btn.click()
  const panel = await findVisible([UI.typeMenu()], { timeout: 5000, label: '类型筛选面板' })
  const item = await findVisible([panel.getByRole('menuitemradio', { name: label, exact: true })], {
    timeout: 4000,
    label: `类型筛选项「${label}」`,
  })
  await item.click()
  await page.waitForTimeout(SEARCH_DEBOUNCE_WAIT)
}

async function applyTimeFilter(label) {
  const btn = await findVisible(UI.timeFilterButton(), { timeout: 6000, label: '「时间筛选」按钮' })
  await btn.click()
  const panel = await findVisible([UI.timeMenu()], { timeout: 5000, label: '时间筛选面板' })
  const item = await findVisible([panel.getByRole('menuitemradio', { name: label, exact: true })], {
    timeout: 4000,
    label: `时间筛选项「${label}」`,
  })
  await item.click()
  await page.waitForTimeout(SEARCH_DEBOUNCE_WAIT)
}

async function waitSearchStatus() {
  return findVisible([UI.searchStatus()], { timeout: 6000, label: '搜索状态条' })
}

/* -------------------------------- 回收站 helper -------------------------------- */

async function openTrash() {
  const btn = await findVisible(UI.trashButton(), { timeout: 8000, label: '「回收站」按钮' })
  await btn.click()
  await findVisible([UI.trashView()], { timeout: 6000, label: '回收站视图' })
  await page.waitForTimeout(400)
}

async function waitTrashRows(expected, timeout = 8000) {
  const deadline = Date.now() + timeout
  let actual = -1
  while (Date.now() < deadline) {
    actual = await UI.trashRows().count()
    if (actual === expected) return actual
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`回收站行数应为 ${expected}，实际 ${actual}`)
}

async function trashRowTexts() {
  return (await UI.trashRows().allInnerTexts()).map((text) => (text || '').replace(/\s+/g, ' ').trim())
}

function pickImgName(text) {
  const match = (text || '').match(/img-\d{2}\.png/)
  return match ? match[0] : null
}

async function clickTrashRowButton(index, action) {
  const row = UI.trashRows().nth(index)
  const btn = await findVisible([row.getByRole('button', { name: new RegExp(`^${action} `) })], {
    timeout: 5000,
    label: `回收站行内「${action}」按钮`,
  })
  await btn.click()
  await page.waitForTimeout(500)
}

async function backFromTrash() {
  const btn = await findVisible(UI.trashBack(), { timeout: 6000, label: '回收站「返回资料夹」按钮' })
  await btn.click()
  await page.waitForTimeout(500)
}

async function confirmDialogAction(confirmLabel) {
  const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 6000, label: '确认对话框' })
  const confirm = await findVisible([dialog.getByRole('button', { name: confirmLabel, exact: true })], {
    timeout: 4000,
    label: `确认按钮「${confirmLabel}」`,
  })
  await confirm.click()
  await page.waitForTimeout(600)
}

/* ------------------------------ 前进 / 后退 helper ------------------------------ */

async function clickHistoryButton(which) {
  const loc = which === 'back' ? UI.back() : UI.forward()
  const btn = await findVisible(loc, { timeout: 4000, label: `「${which === 'back' ? '后退' : '前进'}」按钮` })
  if (await btn.isDisabled()) throw new StepFailure(`「${which === 'back' ? '后退' : '前进'}」按钮为 disabled，无法点击`)
  await btn.click()
  await page.waitForTimeout(500)
}

async function historyDisabled(which) {
  const loc = which === 'back' ? UI.back() : UI.forward()
  const btn = await findVisibleOrNull(loc, { timeout: 2000 })
  return btn ? btn.isDisabled() : null
}

/* ------------------------------ 拖拽 / 框选 helper ------------------------------ */

async function dragOptionToOption(sourceLocator, targetLocator) {
  const sourceBox = await sourceLocator.boundingBox()
  const targetBox = await targetLocator.boundingBox()
  if (!sourceBox || !targetBox) throw new StepFailure('拖拽失败：无法取得源/目标坐标')
  const sx = sourceBox.x + sourceBox.width / 2
  const sy = sourceBox.y + sourceBox.height / 2
  const tx = targetBox.x + targetBox.width / 2
  const ty = targetBox.y + targetBox.height / 2

  await page.mouse.move(sx, sy)
  await page.waitForTimeout(120)
  await page.mouse.down()
  // 先移动超过 PointerSensor activationConstraint.distance = 8
  await page.mouse.move(sx + 16, sy + 12, { steps: 4 })
  await page.waitForTimeout(200)
  await page.mouse.move(tx, ty, { steps: 10 })
  await page.waitForTimeout(300)
  await page.mouse.move(tx + 2, ty + 2, { steps: 3 })
  await page.waitForTimeout(150)
  await page.mouse.up()
  await page.waitForTimeout(1000)
}

async function marqueeSelectFirstCards(count) {
  const boxes = []
  for (let i = 0; i < count; i++) {
    const box = await options().nth(i).boundingBox()
    if (box) boxes.push(box)
  }
  if (boxes.length < count) throw new StepFailure(`框选失败：只取得 ${boxes.length}/${count} 张卡片坐标`)
  const content = UI.content()
  const contentBox = await content.boundingBox()
  if (!contentBox) throw new StepFailure('框选失败：无法取得内容区坐标')

  const startX = contentBox.x + 6
  const startY = contentBox.y + 6
  const endX = boxes[count - 1].x + boxes[count - 1].width - 6
  const endY = boxes[count - 1].y + boxes[count - 1].height - 6

  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 24, startY + 12, { steps: 4 })
  await page.mouse.move(endX, endY, { steps: 15 })
  await page.waitForTimeout(200)
  await page.mouse.up()
  await page.waitForTimeout(500)
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `c-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
  let screenshot = null
  try {
    await page.waitForTimeout(200)
    const abs = path.join(FAILURES, `${base}.png`)
    await page.screenshot({ path: abs, fullPage: true })
    screenshot = rel(abs)
  } catch {
    /* ignore */
  }
  let dom = null
  try {
    dom = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      breadcrumb: (() => {
        const nav = document.querySelector('nav[aria-label="面包屑"]')
        return nav ? (nav.innerText || '').replace(/\s+/g, ' ').trim() : null
      })(),
      currentFolder: (() => {
        const el = document.querySelector('nav[aria-label="面包屑"] [aria-current="page"]')
        return el ? (el.textContent || '').trim() : null
      })(),
      bodyText: (document.body?.innerText || '').slice(0, 3000),
      options: [...document.querySelectorAll('[role="option"]')].slice(0, 60).map((o) => ({
        text: (o.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60),
        selected: o.getAttribute('aria-selected'),
        visible: !!(o.offsetWidth || o.offsetHeight || o.getClientRects().length),
      })),
      trashRows: [...document.querySelectorAll('[data-trash-view] tr[data-node-id]')].slice(0, 20).map((r) => ({
        text: (r.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
        selected: r.getAttribute('aria-selected'),
      })),
      buttons: [...document.querySelectorAll('button')].slice(0, 120).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 50),
        ariaLabel: b.getAttribute('aria-label'),
        title: b.getAttribute('title'),
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.disabled,
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input,textarea')].slice(0, 30).map((i) => ({
        tag: i.tagName.toLowerCase(),
        type: i.getAttribute('type'),
        placeholder: i.getAttribute('placeholder'),
        ariaLabel: i.getAttribute('aria-label'),
        value: (i.value || '').slice(0, 200),
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      menus: [...document.querySelectorAll('[role=menu]')].map((m) => ({
        label: m.getAttribute('aria-label'),
        text: (m.innerText || '').slice(0, 600),
      })),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => ({
        label: d.getAttribute('aria-label'),
        text: (d.innerText || '').slice(0, 500),
      })),
      liveRegions: [...document.querySelectorAll('[aria-live]')].map((t) => (t.innerText || '').slice(0, 300)),
      marqueeContainer: !!document.querySelector('[data-marquee-container]'),
      scroll: (() => {
        const el = document.querySelector('[data-marquee-container]')
        return el ? { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight } : null
      })(),
    }))
  } catch (err) {
    dom = { error: err.message }
  }
  const info = { step: stepName, at: new Date().toISOString(), url: page.url(), screenshot, dom }
  try {
    writeFileSync(path.join(FAILURES, `${base}.json`), JSON.stringify(info, null, 2), 'utf8')
  } catch {
    /* ignore */
  }
  log(`  🧭 失败诊断：${screenshot || '(截图失败)'}`)
  return info
}

async function runStep(name, fn) {
  const t = Date.now()
  log(`\n[STEP] ${name}`)
  try {
    const detail = await fn()
    steps.push({ name, ok: true, detail: detail ?? null, ms: Date.now() - t })
    log(`[PASS] ${name}（${Date.now() - t}ms）`)
  } catch (err) {
    const diagnostics = await dumpDiagnostics(name)
    steps.push({ name, ok: false, error: err?.message || String(err), ms: Date.now() - t, diagnostics })
    log(`[FAIL] ${name}：${err?.message || err}`)
    throw new StepFailure(name, { cause: err })
  }
}

async function gotoWithRetry(url, attempts = 3) {
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    log(`[goto] 第 ${attempt}/${attempts} 次打开 ${url}`)
    try {
      const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(400)
      if (response && response.status() >= 400) throw new Error(`导航返回 HTTP ${response.status()}`)
      await page.waitForFunction(() => (document.querySelector('#root')?.childElementCount ?? 0) > 0, null, {
        timeout: 12000,
      })
      const textLength = await page.evaluate(() => (document.body?.innerText || '').trim().length)
      if (textLength < 10) throw new Error(`页面疑似白屏（body 文本长度 ${textLength}）`)
      return { response, attempt }
    } catch (err) {
      lastError = err
      log(`[goto] 失败：${err.message}`)
      if (attempt < attempts) await page.waitForTimeout(1500)
    }
  }
  throw new StepFailure(`打开页面失败（已重试 ${attempts} 次）：${lastError?.message || lastError}`)
}

function recordPerf(stepName, key, ms, threshold, label) {
  perf[key] = ms
  checkSoft(stepName, `${label} ${ms}ms（阈值 ${threshold}ms）`, ms <= threshold)
}

/* ---------------------------------------------------------------------------
 * 验收链路
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 50 文件场景：新建 D3性能 + 批量上传 50 张 PNG',
    async () => {
      await gotoWithRetry(TARGET)
      await findVisible(UI.upload(), { timeout: 15000, label: '工具栏「上传」按钮' })
      await waitForCurrentFolder(ROOT_LABEL, 12000)
      await createFolderInline(PERF_FOLDER)
      await openOption(PERF_FOLDER)
      await waitForCurrentFolder(PERF_FOLDER, 12000)
      check('50-items', `双击进入「${PERF_FOLDER}」`, true)

      const payloads = makeTinyPngPayloads(COUNT)
      const t0 = Date.now()
      const input = page.locator('input[type="file"][multiple]').first()
      await input.setInputFiles(payloads)
      await waitOptionCount(COUNT, { timeout: 25000, label: '上传后的 50 个条目' })
      const uploadMs = Date.now() - t0
      perf.uploadTo50 = uploadMs
      recordPerf('50-items', 'uploadTo50', uploadMs, 5000, '上传完成到 50 项可见')
      const uploadToast = await findVisibleOrNull(
        [page.locator('[aria-live="polite"]').filter({ hasText: /已上传 50 个文件/ })],
        { timeout: 1500 },
      )
      checkSoft('50-items', '上传成功 toast「已上传 50 个文件」', !!uploadToast)

      const names = await optionNames()
      check('50-items', `渲染出 ${COUNT} 个条目`, names.length === COUNT, `实际 ${names.length}`)
      check('50-items', `首项为 ${FIRST_FILE}`, names[0] === FIRST_FILE, names[0])
      check('50-items', `末项为 ${LAST_FILE}`, names[COUNT - 1] === LAST_FILE, names[COUNT - 1])
      await shot('d3-50-items.png', '50 个文件（网格视图）')

      // 列表 / 网格切换性能（最后回到网格）
      const listMs = await switchToListView()
      await waitOptionCount(COUNT, { timeout: 8000, label: '列表视图 50 项' })
      recordPerf('50-items', 'switchToList', listMs, 1200, '切换列表视图')
      const gridMs = await switchToGridView()
      await waitOptionCount(COUNT, { timeout: 8000, label: '网格视图 50 项' })
      recordPerf('50-items', 'switchToGrid', gridMs, 1200, '切换网格视图')

      // 滚动到底部：第 50 项进入内容区可视范围、内容区可滚动
      const content = UI.content()
      await content.evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await page.waitForTimeout(500)
      const lastBox = await page.getByText(LAST_FILE, { exact: true }).boundingBox()
      const contentBox = await content.boundingBox()
      const lastInViewport = !!(
        lastBox &&
        contentBox &&
        lastBox.y >= contentBox.y - 1 &&
        lastBox.y + lastBox.height <= contentBox.y + contentBox.height + 1
      )
      check(
        '50-items',
        `滚动到底部后 ${LAST_FILE} 位于内容区可视范围内`,
        lastInViewport,
        lastBox ? `itemY=${Math.round(lastBox.y)} contentY=${Math.round(contentBox.y)}–${Math.round(contentBox.y + contentBox.height)}` : '无坐标',
      )
      const scrollInfo = await content.evaluate((el) => ({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }))
      check('50-items', '内容区可滚动（scrollHeight > clientHeight）', scrollInfo.scrollHeight > scrollInfo.clientHeight)
      await content.evaluate((el) => {
        el.scrollTop = 0
      })
      await page.waitForTimeout(300)
      return { uploadMs, listMs, gridMs, scrollInfo, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '2. 排序：名称升/降序、大小、修改时间',
    async () => {
      await expectInFolder('sort', PERF_FOLDER)
      await ensureGridView()
      await waitOptionCount(COUNT, { timeout: 8000, label: '排序前条目' })

      const asc = await applySort('名称升序')
      recordPerf('sort', 'sortByNameAsc', asc.ms, 800, '按名称升序')
      await waitOrder(FIRST_FILE, LAST_FILE)
      check('sort', `名称升序首项 ${FIRST_FILE} / 末项 ${LAST_FILE}`, true)

      const desc = await applySort('名称降序')
      recordPerf('sort', 'sortByNameDesc', desc.ms, 800, '按名称降序')
      await waitOrder(LAST_FILE, FIRST_FILE)
      check('sort', `名称降序首项 ${LAST_FILE} / 末项 ${FIRST_FILE}`, true)

      // 大小：50 张同字节；同尺寸下排序应确定且稳定（两次结果一致）
      await applySort('大小升序')
      await page.waitForTimeout(600)
      const sizeNames1 = await optionNames()
      check('sort', '按大小排序后仍为 50 项', sizeNames1.length === COUNT, `实际 ${sizeNames1.length}`)
      await applySort('名称降序')
      await applySort('大小升序')
      await page.waitForTimeout(600)
      const sizeNames2 = await optionNames()
      check(
        'sort',
        '按大小排序结果稳定（两次一致）',
        JSON.stringify(sizeNames1) === JSON.stringify(sizeNames2),
      )

      const byTime = await applySort('修改时间升序')
      recordPerf('sort', 'sortByUpdatedAt', byTime.ms, 800, '按修改时间升序')
      await page.waitForTimeout(600)
      const timeNames = await optionNames()
      check('sort', '按修改时间排序后仍为 50 项', timeNames.length === COUNT, `实际 ${timeNames.length}`)

      // 截图：打开排序菜单，确认当前项 aria-checked=true（文本可能带 ↑/↓ hint，用子串匹配）
      const panel = await openSortMenu()
      const checked = await getSortCheckedLabels()
      checkSoft(
        'sort',
        '排序菜单当前项 aria-checked=true',
        checked.length === 1 && checked.some((label) => label.includes('修改时间升序')),
        checked.join(' / '),
      )
      await shot('d3-sort.png', '排序菜单与排序结果（按修改时间升序）')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
      return { ascMs: asc.ms, descMs: desc.ms, byTimeMs: byTime.ms, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '3. 搜索 + 类型/时间筛选',
    async () => {
      await expectInFolder('search', PERF_FOLDER)
      await ensureGridView()
      await clearAllFilters()
      await waitOptionCount(COUNT, { timeout: 10000, label: '清空筛选后的 50 项' })

      // 搜索 img-1：命中 img-10..img-19（≤15 且都含 img-1）
      await fillSearch('img-1')
      await waitSearchStatus()
      const hitCount = await waitSearchResultCount(1, 15)
      const hitNames = await optionNames()
      check('search', '搜索「img-1」结果数 ≤ 15', hitCount <= 15, `实际 ${hitCount}`)
      check('search', '搜索结果名称都包含「img-1」', hitNames.every((name) => name.includes('img-1')), hitNames.slice(0, 4).join(','))
      await shot('d3-search.png', `搜索 img-1：${hitCount} 项结果`)

      // 无结果搜索
      await fillSearch('zzz')
      await findVisible(UI.noResult(), { timeout: 6000, label: '搜索空态「没有找到匹配的文件」' })
      check('search', '搜索「zzz」出现「没有找到匹配的文件」', true)
      await clearAllFilters()
      await waitOptionCount(COUNT, { timeout: 10000, label: '清空搜索后的 50 项' })

      // 类型筛选：图片 → 50 项仍在
      await applyTypeFilter('图片')
      await waitOptionCount(COUNT, { timeout: 12000, label: '类型筛选图片后的 50 项' })
      const imageNames = await optionNames()
      check('search', '类型筛选「图片」后 50 项仍在', imageNames.length === COUNT, `实际 ${imageNames.length}`)
      check('search', '类型筛选后条目名都形如 img-*.png', imageNames.every((name) => /^img-\d{2}\.png$/.test(name)))
      const statusText = (await (await waitSearchStatus()).innerText()).replace(/\s+/g, ' ')
      checkSoft('search', '状态条显示「找到 50 项」', /找到\s*50\s*项/.test(statusText), statusText.slice(0, 80))

      // 时间筛选：今天 → 50 项仍在
      await applyTimeFilter('今天')
      await waitOptionCount(COUNT, { timeout: 12000, label: '时间筛选今天后的 50 项' })
      check('search', '时间筛选「今天」后 50 项仍在', (await optionCount()) === COUNT)

      // 组合：搜索 img-2 + 图片 + 今天
      await fillSearch('img-2')
      await waitSearchStatus()
      const comboCount = await waitSearchResultCount(1, 15)
      const comboNames = await optionNames()
      check('search', '组合筛选（img-2 + 图片 + 今天）结果都含 img-2', comboNames.every((name) => name.includes('img-2')))
      check('search', '组合筛选结果数 ≤ 15', comboCount <= 15, `实际 ${comboCount}`)

      // 清除全部筛选
      await clearAllFilters()
      await waitOptionCount(COUNT, { timeout: 12000, label: '清除筛选后的 50 项' })
      check('search', '清除筛选后恢复 50 项', true)
      const searchValue = await (await findVisible(UI.searchInput(), { timeout: 4000 })).inputValue()
      checkSoft('search', '清除筛选后搜索框为空', searchValue === '', `value=${searchValue}`)
      return { hitCount, comboCount, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '4. 框选多选（marquee）',
    async () => {
      await expectInFolder('marquee', PERF_FOLDER)
      await ensureGridView()
      await clearAllFilters()
      await applySort('名称升序')
      await waitOrder(FIRST_FILE, LAST_FILE)
      await UI.content().evaluate((el) => {
        el.scrollTop = 0
      })
      await page.waitForTimeout(300)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
      await waitOptionCount(COUNT, { timeout: 8000, label: '框选前 50 项' })

      await marqueeSelectFirstCards(6)
      const selected = await selectedOptionCount()
      check('marquee', '框选后至少 5 个条目 aria-selected=true', selected >= 5, `实际选中 ${selected}`)
      await shot('d3-marquee.png', `框选前 6 张卡片：选中 ${selected} 个`)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(400)
      check('marquee', 'Esc 清空框选', (await selectedOptionCount()) === 0)
      return { selected, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '5. 拖拽移动文件到「目标」文件夹',
    async () => {
      await expectInFolder('drag', PERF_FOLDER)
      await ensureGridView()
      await clearAllFilters()
      await applySort('名称升序')
      await waitOrder(FIRST_FILE, LAST_FILE)
      await UI.content().evaluate((el) => {
        el.scrollTop = 0
      })
      await page.waitForTimeout(300)

      await createFolderInline(MOVE_FOLDER)
      await waitOptionCount(COUNT + 1, { timeout: 10000, label: '新增「目标」文件夹后的条目' })

      const source = await findVisible([optionByText(FIRST_FILE)], { timeout: 8000, label: `源文件 ${FIRST_FILE}` })
      const target = await findVisible([optionByText(MOVE_FOLDER)], { timeout: 8000, label: `目标文件夹「${MOVE_FOLDER}」` })
      await dragOptionToOption(source, target)
      await waitForNotVisible(optionByText(FIRST_FILE), { timeout: 10000, label: `移动后的 ${FIRST_FILE}` })
      check('drag', `拖拽后「${PERF_FOLDER}」内 ${FIRST_FILE} 消失`, true)
      await waitToast('drag', /已移动 1 项/)

      await openOption(MOVE_FOLDER)
      await waitForCurrentFolder(MOVE_FOLDER, 12000)
      await findVisible([optionByText(FIRST_FILE)], { timeout: 8000, label: `目标文件夹内的 ${FIRST_FILE}` })
      check('drag', `进入「${MOVE_FOLDER}」后出现 ${FIRST_FILE}`, true)
      await shot('d3-drag.png', `拖拽移动后：${MOVE_FOLDER} 内出现 ${FIRST_FILE}`)
      await navigateToBreadcrumb(PERF_FOLDER)
      await waitForCurrentFolder(PERF_FOLDER)
      return { breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '6. 回收站：删除 2 项 → 恢复 1 项 → 彻底删除另 1 项',
    async () => {
      await expectInFolder('trash', PERF_FOLDER)
      await ensureGridView()
      await clearAllFilters()
      await applySort('名称升序')
      await UI.content().evaluate((el) => {
        el.scrollTop = 0
      })
      await page.waitForTimeout(300)
      const beforeCount = await optionCount()

      // 选中 2 个文件（img-02 / img-03）
      const f2 = await findVisible([optionByText('img-02.png')], { timeout: 8000, label: 'img-02.png' })
      await f2.click()
      const f3 = await findVisible([optionByText('img-03.png')], { timeout: 8000, label: 'img-03.png' })
      await f3.click({ modifiers: ['Control'] })
      await page.waitForTimeout(300)
      check('trash', 'Ctrl 多选后 2 个条目 aria-selected=true', (await selectedOptionCount()) === 2)
      await page.keyboard.press('Delete')
      await waitToast('trash', /已删除 2 项/)
      await waitOptionCount(beforeCount - 2, { timeout: 10000, label: '删除 2 项后的条目数' })
      check('trash', '删除后目录少 2 项', true)

      // 回收站入口 badge
      const badge = await findVisibleOrNull([UI.trashBadge()], { timeout: 3000 })
      check('trash', '回收站入口 badge 显示 2', !!badge && (await badge.innerText()).trim() === '2', badge ? (await badge.innerText()).trim() : '无 badge')

      await openTrash()
      await waitTrashRows(2)
      check('trash', '回收站显示 2 行', true)
      const rowsText = await trashRowTexts()
      check('trash', '回收站行显示原位置「D3性能」', rowsText.every((text) => /D3性能/.test(text)), rowsText[0]?.slice(0, 120))
      const namesInTrash = rowsText.map((text) => pickImgName(text)).filter(Boolean)
      check('trash', '回收站包含 img-02.png / img-03.png', namesInTrash.length === 2, namesInTrash.join(','))
      await shot('d3-trash.png', '回收站：2 行，原位置 D3性能')

      // 恢复第一行
      const restoreName = namesInTrash[0]
      await clickTrashRowButton(0, '恢复')
      await waitTrashRows(1)
      await waitToast('trash', /已恢复 1 项/, { soft: true })
      check('trash', '恢复 1 项后回收站剩 1 行', true)
      await backFromTrash()
      await waitForCurrentFolder(PERF_FOLDER, 12000)
      await findVisible([optionByText(restoreName)], { timeout: 8000, label: `恢复回目录的 ${restoreName}` })
      check('trash', `恢复的 ${restoreName} 回到「${PERF_FOLDER}」`, true)

      // 再次打开回收站，彻底删除剩余项
      await openTrash()
      await waitTrashRows(1)
      await clickTrashRowButton(0, '彻底删除')
      await confirmDialogAction('彻底删除')
      await findVisible(UI.trashEmpty(), { timeout: 8000, label: '回收站空态「回收站是空的」' })
      check('trash', '彻底删除后回收站显示空态', true)
      await shot('d3-trash-empty.png', '回收站空态')
      await backFromTrash()
      await waitForCurrentFolder(PERF_FOLDER, 12000)
      // 回到文件浏览器后确认入口 badge 已消失（trash 视图内工具栏不渲染，需回到普通视图再断言）
      const badgeGone = !(await isAnyVisible([UI.trashBadge()], 2000))
      check('trash', '清空后工具栏回收站 badge 消失', badgeGone)
      return { restoreName, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '7. 前进 / 后退导航',
    async () => {
      await expectInFolder('history', PERF_FOLDER)
      await navigateRoot()
      await waitForCurrentFolder(ROOT_LABEL)
      check('history', '面包屑返回到根目录「资料夹」', true)
      check('history', '根目录时「后退」可用', (await historyDisabled('back')) === false)
      check('history', '根目录时「前进」不可用', (await historyDisabled('forward')) === true)

      await clickHistoryButton('back')
      await waitForCurrentFolder(PERF_FOLDER, 12000)
      check('history', '后退后回到「D3性能」', true)
      check('history', '此时「前进」可用', (await historyDisabled('forward')) === false)

      await clickHistoryButton('forward')
      await waitForCurrentFolder(ROOT_LABEL, 12000)
      check('history', '前进后回到根目录「资料夹」', true)

      // 快捷键 Alt + ←/→ 兜底验证
      await page.keyboard.press('Alt+ArrowLeft')
      await waitForCurrentFolder(PERF_FOLDER, 12000)
      check('history', 'Alt+← 回到「D3性能」', true)
      await page.keyboard.press('Alt+ArrowRight')
      await waitForCurrentFolder(ROOT_LABEL, 12000)
      check('history', 'Alt+→ 回到根目录「资料夹」', true)
      return { breadcrumb: await getBreadcrumbTrail() }
    },
  ],
]

/* ---------------------------------------------------------------------------
 * 执行
 * ------------------------------------------------------------------------- */
try {
  session = await launchBrowser({
    chromePath: CHROME,
    headless: !HEADED,
    viewport: VIEWPORT,
    tmpDir: TMP_DIR,
  })
  browser = session.browser
  page = session.page

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const loc = msg.location()
      consoleErrors.push({
        text: msg.text(),
        url: loc?.url || null,
        line: loc?.lineNumber ?? null,
        at: new Date().toISOString(),
      })
    }
  })
  page.on('pageerror', (err) => {
    pageErrors.push({
      message: err?.message || String(err),
      stack: err?.stack || null,
      at: new Date().toISOString(),
    })
  })
  page.on('requestfailed', (req) => {
    requestFailures.push({
      url: req.url(),
      method: req.method(),
      error: req.failure()?.errorText || 'unknown',
      at: new Date().toISOString(),
    })
  })

  let aborted = false
  for (const [name, fn] of scenario) {
    if (aborted) {
      steps.push({ name, ok: false, skipped: true })
      continue
    }
    try {
      await runStep(name, fn)
    } catch {
      aborted = true
    }
  }
} catch (err) {
  launchError = { name: err?.name, message: err?.message || String(err), stack: err?.stack || null }
  log(`\n[FATAL] ${launchError.message}`)
} finally {
  if (session) await session.close().catch(() => {})
}

/* ---------------------------------------------------------------------------
 * 报告
 * ------------------------------------------------------------------------- */
const failed = steps.filter((s) => !s.ok)
const passed = steps.filter((s) => s.ok)
const skipped = steps.filter((s) => s.skipped)
const ok = !launchError && failed.length === 0 && consoleErrors.length === 0 && pageErrors.length === 0

const report = {
  ok,
  phase: 'D3（资料夹二）',
  status: 'final',
  url: TARGET,
  viewport: VIEWPORT,
  chrome: CHROME,
  browserVersion: browser?.version?.() ?? null,
  launchMode: session?.mode ?? null,
  viewportApplied: session?.viewportApplied ?? null,
  headed: HEADED,
  startedAt: new Date(started).toISOString(),
  durationMs: Date.now() - started,
  performance: perf,
  summary: {
    steps: steps.length,
    passed: passed.map((s) => s.name),
    failed: failed.map((s) => ({ name: s.name, error: s.error, skipped: !!s.skipped })),
    skipped: skipped.map((s) => s.name),
    checks: checks.length,
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
    requestFailures: requestFailures.length,
  },
  steps,
  checks,
  screenshots: shots,
  consoleErrors,
  pageErrors,
  requestFailures,
  launchError,
  hint:
    launchError &&
    /spawn|EPERM|ENOENT|Failed to launch|Chrome 进程提前退出|拒绝访问|mojo|platform_channel|DevTools/i.test(
      launchError.message,
    )
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d3.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d3.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D3 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
