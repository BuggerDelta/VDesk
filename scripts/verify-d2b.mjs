#!/usr/bin/env node
/**
 * VDesk D2 第二阶段补充验收（playwright-core + 本机 Chrome，无头）
 *
 * 覆盖：文本新建/编辑/保存、刷新后 IndexedDB 持久化、重命名、多选删除+撤销、
 *       级联删除恢复（文件夹连子文件）、空白右键菜单、console/pageerror 检查。
 *
 * 用法：
 *   node scripts/verify-d2b.mjs
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d2b.mjs
 *
 * 环境变量同 verify-d2.mjs：VDESK_URL / VDESK_TARGET / VDESK_CHROME / VDESK_HEADED
 *
 * 产物（均在 artifacts/）：
 *   text-editor.png  text-persisted.png  renamed.png
 *   multi-select.png multi-select-before.png  cascade-restored.png  blank-menu.png
 *   verify-report-b.json  （完整 JSON 报告；同时打印到 stdout）
 *   failures/b-*.png|json （失败时的整页截图 + DOM 快照）
 *
 * 断言基线（按集成后的真实 DOM）：
 *   - 目录定位：nav[aria-label="面包屑"] [aria-current="page"] 文本 == 当前目录名。
 *   - 文件条目：网格卡片 / 列表行均为 [role="option"]；选中态 aria-selected="true"。
 *   - 文本预览：role=dialog[aria-label^="预览："] + textarea[aria-label^="编辑"]。
 *   - 右键菜单：role=menu / role=menuitem；删除后 toast 带「撤销」。
 *   - 每张截图记录 breadcrumb / currentFolder。
 *
 * 退出码：0 = 全部通过且无 console error/pageerror；1 = 存在失败项或控制台错误；2 = 浏览器启动失败。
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

const CHROME = DEFAULT_CHROME
const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const TARGET = process.env.VDESK_TARGET || `${BASE}/#/resource`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'
const ROOT_LABEL = '资料夹'
const FOLDER = 'D2补充'
const TEXT_FILE = '课堂笔记.txt'
const TEXT_LINE1 = '第一行：函数的定义域'
const TEXT_LINE2 = '第二行：[b]粗体[/b]'
const TEXT_CONTENT = `${TEXT_LINE1}\n${TEXT_LINE2}`
const TEMP_FOLDER = '临时'
const TEMP_TEXT = '临时笔记.txt'

const started = Date.now()
const steps = []
const checks = []
const shots = []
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

async function expectInFolder(stepName, expected = FOLDER, timeout = 10000) {
  await waitForCurrentFolder(expected, timeout)
  check(stepName, `面包屑当前目录为「${expected}」`, true)
}

/** 点击面包屑中的指定层级（如从「资料夹 / D2补充 / 临时」回到上一层「D2补充」） */
async function navigateToBreadcrumb(folderName) {
  const crumbs = page.locator('nav[aria-label="面包屑"] button')
  const btn = await findVisible(
    [crumbs.filter({ hasText: folderName }), page.getByRole('button', { name: folderName, exact: true })],
    { timeout: 6000, label: `面包屑中的「${folderName}」` },
  )
  await btn.click()
  await waitForCurrentFolder(folderName, 12000)
}

async function shot(name, note) {
  await page.waitForTimeout(250)
  const abs = path.join(ARTIFACTS, name)
  await page.screenshot({ path: abs, fullPage: false })
  shots.push({
    name,
    path: rel(abs),
    note: note || null,
    breadcrumb: await getBreadcrumbTrail(),
    currentFolder: await getCurrentFolderName(),
    at: new Date().toISOString(),
  })
  log(`  📸 ${rel(abs)}  [面包屑：${(await getBreadcrumbTrail()) ?? '?'}]`)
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

function buttonLocators(names) {
  const locs = []
  for (const name of names) {
    locs.push(page.getByRole('button', { name }))
    if (typeof name === 'string') {
      locs.push(page.getByRole('button', { name, exact: true }))
      locs.push(page.locator(`button[aria-label="${name}"]`))
      locs.push(page.locator(`button[title="${name}"]`))
    }
  }
  return locs
}

async function expectButton(names, { label, timeout = 10000 } = {}) {
  return findVisible(buttonLocators(names), { timeout, label: label || names.join(' / ') })
}

/** 文件浏览器条目（网格卡片 / 列表行都是 role="option"） */
function optionByText(text) {
  return page.locator('[role="option"]').filter({ hasText: text })
}

function previewDialogLocator() {
  return page.locator('[role="dialog"][aria-label^="预览："]')
}

function previewCloseLocator() {
  return page.locator('button[aria-label="关闭"]')
}

function menuLocator() {
  return page.locator('[role="menu"]')
}

async function waitToast(stepName, regex, { timeout = 6000 } = {}) {
  const toast = await findVisible([page.locator('[aria-live="polite"]').filter({ hasText: regex })], {
    timeout,
    label: `toast ${regex}`,
  })
  const text = (await toast.innerText()).replace(/\s+/g, ' ').trim()
  check(stepName, `toast 出现：${text.slice(0, 80)}`, regex.test(text), text.slice(0, 120))
  return { element: toast, text }
}

/** 点击「撤销」按钮（toast 内） */
async function clickUndo(stepName) {
  const undo = await findVisible([page.getByRole('button', { name: '撤销', exact: true })], {
    timeout: 5000,
    label: 'toast 内「撤销」按钮',
  })
  check(stepName, 'toast 内存在「撤销」按钮', !!undo)
  await undo.click()
  await page.waitForTimeout(600)
}

/** 新建文件夹并直接命名（走内联重命名框，aria-label="重命名"） */
async function createFolderInline(name) {
  const btn = await expectButton(['新建文件夹'], { label: '「新建文件夹」按钮' })
  await btn.click()
  const input = await findVisible([page.locator('input[aria-label="重命名"]')], {
    timeout: 6000,
    label: '新建文件夹的内联输入框',
  })
  await input.fill(name)
  await input.press('Enter')
  await page.waitForTimeout(400)
  return findVisible([optionByText(name)], { timeout: 12000, label: `新文件夹条目「${name}」` })
}

/** 新建文本并直接命名 */
async function createTextInline(name) {
  const btn = await expectButton(['新建文本'], { label: '「新建文本」按钮' })
  await btn.click()
  const input = await findVisible([page.locator('input[aria-label="重命名"]')], {
    timeout: 6000,
    label: '新建文本的内联输入框',
  })
  await input.fill(name)
  await input.press('Enter')
  await page.waitForTimeout(400)
  return findVisible([optionByText(name)], { timeout: 12000, label: `新文本条目「${name}」` })
}

async function closePreview() {
  const close = await findVisible([previewCloseLocator()], { timeout: 5000, label: '预览「关闭」按钮' })
  await close.click()
  await waitForNotVisible(previewDialogLocator(), { timeout: 6000, label: '预览弹层' })
}

async function bodyText() {
  return page.evaluate(() => document.body?.innerText || '')
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `b-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      bodyText: (document.body?.innerText || '').slice(0, 2500),
      options: [...document.querySelectorAll('[role="option"]')].slice(0, 50).map((o) => ({
        text: (o.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60),
        selected: o.getAttribute('aria-selected'),
        visible: !!(o.offsetWidth || o.offsetHeight || o.getClientRects().length),
      })),
      buttons: [...document.querySelectorAll('button')].slice(0, 100).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 50),
        ariaLabel: b.getAttribute('aria-label'),
        title: b.getAttribute('title'),
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.disabled,
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input,textarea')].slice(0, 20).map((i) => ({
        tag: i.tagName.toLowerCase(),
        type: i.getAttribute('type'),
        ariaLabel: i.getAttribute('aria-label'),
        value: (i.value || '').slice(0, 200),
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      menus: [...document.querySelectorAll('[role=menu]')].map((m) => (m.innerText || '').slice(0, 300)),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => ({
        label: d.getAttribute('aria-label'),
        text: (d.innerText || '').slice(0, 400),
      })),
      liveRegions: [...document.querySelectorAll('[aria-live]')].map((t) => (t.innerText || '').slice(0, 300)),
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

/* ---------------------------------------------------------------------------
 * 补充验收链路（第二阶段）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 新建 D2补充 文件夹并新建文本「课堂笔记.txt」',
    async () => {
      await gotoWithRetry(TARGET)
      await expectButton(['上传'], { label: '工具栏「上传」按钮', timeout: 15000 })
      await waitForCurrentFolder(ROOT_LABEL, 12000)
      await createFolderInline(FOLDER)
      const folder = await findVisible([optionByText(FOLDER)], { timeout: 8000, label: `文件夹「${FOLDER}」` })
      await folder.dblclick()
      await waitForCurrentFolder(FOLDER, 12000)
      check('create', `双击进入「${FOLDER}」`, true)
      await createTextInline(TEXT_FILE)
      const item = await findVisible([optionByText(TEXT_FILE)], {
        timeout: 8000,
        label: `文本条目「${TEXT_FILE}」`,
      })
      check('create', `新建文本后出现条目「${TEXT_FILE}」`, !!item)
      await expectInFolder('create', FOLDER)
      return { breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '2. 编辑文本并 Ctrl+S 保存',
    async () => {
      await expectInFolder('text-editor', FOLDER)
      const item = await findVisible([optionByText(TEXT_FILE)], { timeout: 8000, label: `文本条目「${TEXT_FILE}」` })
      await item.dblclick()
      const dialog = await findVisible([previewDialogLocator()], { timeout: 12000, label: '文本预览弹层' })
      const textarea = await findVisible([dialog.locator('textarea')], {
        timeout: 8000,
        label: '文本编辑 textarea',
      })
      const ariaLabel = await textarea.getAttribute('aria-label')
      check('text-editor', '预览出现 textarea 且 aria-label 含「编辑」', /编辑/.test(ariaLabel || ''), ariaLabel || undefined)
      await textarea.fill(TEXT_CONTENT)
      check('text-editor', '已输入两行文本', (await textarea.inputValue()) === TEXT_CONTENT)

      await page.keyboard.press('Control+s')
      await waitToast('text-editor', /已保存/)
      const headerSaved = await findVisible([dialog.getByText('已保存', { exact: true })], {
        timeout: 3000,
        label: '预览头部「已保存」状态',
      })
      check('text-editor', '预览头部出现「已保存」状态', !!headerSaved)
      await shot('text-editor.png', '文本编辑器：Ctrl+S 保存后（头部「已保存」）')

      await closePreview()
      await expectInFolder('text-editor', FOLDER)
      return { ariaLabel, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '3. 刷新页面后 IndexedDB 数据仍在',
    async () => {
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await expectButton(['上传'], { label: '刷新后工具栏「上传」按钮', timeout: 15000 })
      await waitForCurrentFolder(ROOT_LABEL, 12000)
      check('persistence', '刷新后回到资料夹根目录', true)
      const folder = await findVisible([optionByText(FOLDER)], { timeout: 10000, label: `刷新后的文件夹「${FOLDER}」` })
      await folder.dblclick()
      await waitForCurrentFolder(FOLDER, 12000)
      const item = await findVisible([optionByText(TEXT_FILE)], {
        timeout: 10000,
        label: `刷新后仍在的「${TEXT_FILE}」`,
      })
      check('persistence', `刷新后「${TEXT_FILE}」仍存在`, !!item)
      await item.dblclick()
      const dialog = await findVisible([previewDialogLocator()], { timeout: 12000, label: '刷新后的文本预览弹层' })
      const textarea = await findVisible([dialog.locator('textarea')], { timeout: 8000, label: '文本 textarea' })
      const value = await textarea.inputValue()
      check('persistence', `刷新后 textarea.value 包含「${TEXT_LINE1}」`, value.includes(TEXT_LINE1), value.slice(0, 80))
      check('persistence', `刷新后内容包含「${TEXT_LINE2}」`, value.includes(TEXT_LINE2))
      await shot('text-persisted.png', '刷新后重新打开：文本内容从 IndexedDB 恢复')
      await closePreview()
      await expectInFolder('persistence', FOLDER)
      return { textLength: value.length, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '4. 新建文件夹并用右键菜单重命名为「章节一」',
    async () => {
      await expectInFolder('rename', FOLDER)
      // 先新建文件夹，Esc 取消自动命名 → 再用右键「重命名」改名
      const newBtn = await expectButton(['新建文件夹'], { label: '「新建文件夹」按钮' })
      await newBtn.click()
      const inline = await findVisible([page.locator('input[aria-label="重命名"]')], {
        timeout: 6000,
        label: '新建文件夹的内联输入框',
      })
      await inline.press('Escape')
      await page.waitForTimeout(400)
      const defaultFolder = await findVisible([optionByText('新建文件夹')], {
        timeout: 8000,
        label: '默认命名的新文件夹',
      })
      await defaultFolder.click({ button: 'right' })
      const menu = await findVisible([menuLocator()], { timeout: 6000, label: '文件夹右键菜单' })
      const menuText = (await menu.innerText()).replace(/\s+/g, ' ')
      check('rename', '文件夹右键菜单含「重命名」', /重命名/.test(menuText), menuText.slice(0, 120))
      const renameItem = await findVisible([page.getByRole('menuitem', { name: /重命名/ })], {
        timeout: 4000,
        label: '菜单项「重命名」',
      })
      await renameItem.click()
      const renameInput = await findVisible([page.locator('input[aria-label="重命名"]')], {
        timeout: 6000,
        label: '重命名输入框',
      })
      await renameInput.fill('章节一')
      await renameInput.press('Enter')
      await page.waitForTimeout(500)
      await findVisible([optionByText('章节一')], { timeout: 10000, label: '重命名后的文件夹「章节一」' })
      check('rename', '重命名后名称更新为「章节一」', true)
      await expectInFolder('rename', FOLDER)
      checkSoft('rename', '默认名「新建文件夹」已不存在', !(await isAnyVisible([optionByText('新建文件夹')], 1500)))
      await shot('renamed.png', '重命名后（仍未离开 D2补充）')
      return { breadcrumb: await getBreadcrumbTrail(), menuText: menuText.slice(0, 200) }
    },
  ],
  [
    '5. Ctrl 多选两个条目 → Delete → 撤销恢复',
    async () => {
      await expectInFolder('multi-select', FOLDER)
      const note = await findVisible([optionByText(TEXT_FILE)], { timeout: 8000, label: `条目「${TEXT_FILE}」` })
      await note.click()
      const chapter = await findVisible([optionByText('章节一')], { timeout: 8000, label: '条目「章节一」' })
      await chapter.click({ modifiers: ['Control'] })
      await page.waitForTimeout(400)
      const noteSelected = await note.getAttribute('aria-selected')
      const chapterSelected = await chapter.getAttribute('aria-selected')
      check(
        'multi-select',
        'Ctrl+点击后两个条目 aria-selected=true',
        noteSelected === 'true' && chapterSelected === 'true',
        `笔记=${noteSelected}，章节一=${chapterSelected}`,
      )
      await shot('multi-select-before.png', '多选状态（两个条目均选中，删除前）')

      await page.keyboard.press('Delete')
      await waitToast('multi-select', /已删除 2 项/)
      await waitForNotVisible(optionByText(TEXT_FILE), { timeout: 6000, label: `被删除的「${TEXT_FILE}」` })
      await waitForNotVisible(optionByText('章节一'), { timeout: 4000, label: '被删除的「章节一」' })
      check('multi-select', 'Delete 后两个条目都从列表消失', true)
      await clickUndo('multi-select')
      await findVisible([optionByText(TEXT_FILE)], { timeout: 12000, label: `撤销后恢复的「${TEXT_FILE}」` })
      await findVisible([optionByText('章节一')], { timeout: 12000, label: '撤销后恢复的「章节一」' })
      check('multi-select', '撤销后两个条目都恢复', true)
      await expectInFolder('multi-select', FOLDER)
      await shot('multi-select.png', '多选删除并撤销后：两个条目均已恢复')
      return { noteSelected, chapterSelected, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '6. 级联删除与恢复（D2补充 内的「临时」+ 内部文本）',
    async () => {
      await expectInFolder('cascade', FOLDER)
      await createFolderInline(TEMP_FOLDER)
      const temp = await findVisible([optionByText(TEMP_FOLDER)], { timeout: 8000, label: `文件夹「${TEMP_FOLDER}」` })
      await temp.dblclick()
      await waitForCurrentFolder(TEMP_FOLDER, 12000)
      check('cascade', `双击进入「${TEMP_FOLDER}」`, true)
      await createTextInline(TEMP_TEXT)
      await findVisible([optionByText(TEMP_TEXT)], { timeout: 8000, label: `内部文本「${TEMP_TEXT}」` })
      check('cascade', `「${TEMP_FOLDER}」内已新建「${TEMP_TEXT}」`, true)
      const trailInside = await getBreadcrumbTrail()
      check(
        'cascade',
        `面包屑为「${ROOT_LABEL} / ${FOLDER} / ${TEMP_FOLDER}」`,
        trailInside === `${ROOT_LABEL} / ${FOLDER} / ${TEMP_FOLDER}`,
        trailInside,
      )

      // 回到上一层「D2补充」（不是根目录；「临时」就建在 D2补充 里）
      await navigateToBreadcrumb(FOLDER)
      await expectInFolder('cascade', FOLDER)
      check('cascade', `已通过面包屑回到上一层「${FOLDER}」`, true)
      const tempInParent = await findVisible([optionByText(TEMP_FOLDER)], {
        timeout: 8000,
        label: `「${FOLDER}」内的「${TEMP_FOLDER}」`,
      })
      await tempInParent.click({ button: 'right' })
      await findVisible([menuLocator()], { timeout: 6000, label: '「D2补充」内右键菜单' })
      const del = await findVisible([page.getByRole('menuitem', { name: /删除/ })], {
        timeout: 4000,
        label: '菜单项「删除」',
      })
      await del.click()
      await waitToast('cascade', /已删除/)
      await waitForNotVisible(optionByText(TEMP_FOLDER), { timeout: 6000, label: `被删除的「${TEMP_FOLDER}」` })
      check('cascade', `删除后「${FOLDER}」内不可见「${TEMP_FOLDER}」`, true)

      await clickUndo('cascade')
      const restored = await findVisible([optionByText(TEMP_FOLDER)], {
        timeout: 12000,
        label: `撤销后恢复的「${TEMP_FOLDER}」`,
      })
      check('cascade', `撤销后「${FOLDER}」内恢复「${TEMP_FOLDER}」`, true)
      await restored.dblclick()
      await waitForCurrentFolder(TEMP_FOLDER, 12000)
      await findVisible([optionByText(TEMP_TEXT)], { timeout: 8000, label: `级联恢复的内部文本「${TEMP_TEXT}」` })
      check('cascade', `级联恢复后「${TEMP_FOLDER}」内部文本「${TEMP_TEXT}」仍在`, true)
      await shot(
        'cascade-restored.png',
        '级联删除撤销后：文件夹及内部文本均已恢复（面包屑：资料夹 / D2补充 / 临时）',
      )
      return { breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '7. 内容区空白处右键菜单',
    async () => {
      await expectInFolder('blank-menu', TEMP_FOLDER)
      const content = page.locator('div[aria-busy]').first()
      const box = await content.boundingBox()
      check('blank-menu', '找到文件内容区', !!box)
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 24, { button: 'right' })
      const menu = await findVisible([menuLocator()], { timeout: 6000, label: '空白处右键菜单' })
      const menuText = (await menu.innerText()).replace(/\s+/g, ' ')
      check('blank-menu', '菜单含「新建文件夹」', /新建文件夹/.test(menuText), menuText.slice(0, 160))
      check('blank-menu', '菜单含「新建文本」', /新建文本/.test(menuText))
      check('blank-menu', '菜单含「上传文件」', /上传文件/.test(menuText))
      check('blank-menu', '菜单含「粘贴」', /粘贴/.test(menuText))
      await shot('blank-menu.png', '内容区空白处右键菜单')
      await page.keyboard.press('Escape')
      await waitForNotVisible(menuLocator(), { timeout: 4000, label: '空白处右键菜单' })
      check('blank-menu', 'Esc 关闭空白右键菜单', true)
      return { menuText: menuText.slice(0, 240), breadcrumb: await getBreadcrumbTrail() }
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
  phase: 'D2b（补充验收）',
  url: TARGET,
  viewport: VIEWPORT,
  chrome: CHROME,
  browserVersion: browser?.version?.() ?? null,
  launchMode: session?.mode ?? null,
  viewportApplied: session?.viewportApplied ?? null,
  headed: HEADED,
  startedAt: new Date(started).toISOString(),
  durationMs: Date.now() - started,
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
      ? 'Chrome 启动失败（playwright launch 与手动 spawn+CDP 兜底均失败；沙箱禁止命名管道/子进程写权限）。请在更高权限（danger-full-access）下执行 node scripts/verify-d2b.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-b.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D2 补充验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
