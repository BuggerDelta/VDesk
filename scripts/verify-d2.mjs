#!/usr/bin/env node
/**
 * VDesk D2 全链路浏览器验收脚本（playwright-core + 本机 Chrome，无头）
 *
 * 用法：
 *   node scripts/verify-d2.mjs
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d2.mjs
 *
 * 环境变量：
 *   VDESK_URL      dev server 根地址（默认 http://127.0.0.1:5173）
 *   VDESK_TARGET   完整目标 URL（默认 ${VDESK_URL}/#/resource）
 *   VDESK_CHROME   Chrome 可执行文件（默认 C:/Program Files/Google/Chrome/Application/chrome.exe）
 *   VDESK_HEADED=1 以有头模式运行（调试用）
 *
 * 产物（均在 artifacts/）：
 *   resources-initial.png  folder-empty.png  folder-upload.png  preview.png
 *   preview-zoom.png       deleted-toast.png restored.png       list-view.png
 *   verify-report.json     （完整 JSON 报告；同时打印到 stdout）
 *   failures/              （失败时的整页截图 + DOM/按钮/弹层快照）
 *   fixtures/d2-test.png   （自动生成的测试图片）
 *
 * 关键断言（D2 集成后按真实 DOM 校准）：
 *   - 目录定位：nav[aria-label="面包屑"] [aria-current="page"] 的文本 == 当前目录名；
 *     进入 D2验收 后必须满足，且根目录种子文件夹（语文）不可见，防止「假进入」。
 *   - 预览：role=dialog[aria-label^="预览："]，关闭按钮精确为 button[aria-label="关闭"]。
 *   - 上传/删除/撤销/列表视图均在 D2验收 子目录内完成，并验证面包屑未被打回根目录。
 *   - 每张截图记录拍摄时的面包屑路径（breadcrumb）与当前目录（currentFolder）。
 *
 * 退出码：0 = 全部通过且无 console error/pageerror；1 = 存在失败项或控制台错误；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ensureFixtures } from './lib/fixtures.mjs'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const FAILURES = path.join(ARTIFACTS, 'failures')
const FIXTURES = path.join(ARTIFACTS, 'fixtures')
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
for (const dir of [ARTIFACTS, FAILURES, TMP_DIR]) mkdirSync(dir, { recursive: true })
// 无头 Chrome 的临时目录放项目内，规避系统临时目录的沙箱写权限问题
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const CHROME = DEFAULT_CHROME
const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const TARGET = process.env.VDESK_TARGET || `${BASE}/#/resource`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'
const ROOT_LABEL = '资料夹'
const FOLDER_NAME = 'D2验收'
const FILE_NAME = 'd2-test.png'
const ROOT_SEED_FOLDER = '语文'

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

/** 面包屑末级（当前目录）：nav[aria-label="面包屑"] [aria-current="page"] */
function breadcrumbCurrent() {
  return page.locator('nav[aria-label="面包屑"] [aria-current="page"]')
}

async function getBreadcrumbTrail() {
  try {
    const nav = breadcrumbNav()
    const count = await nav.count()
    if (count === 0) return null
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
    const count = await current.count()
    if (count === 0) return null
    return (await current.first().innerText()).trim().replace(/\s+/g, ' ') || null
  } catch {
    return null
  }
}

/** 严格等待面包屑当前目录名等于 expected；超时即失败（防止「假进入」） */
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

/** 断言仍停留在指定子目录（面包屑 aria-current），用于上传/预览/删除/列表前防止被弹回根目录 */
async function expectInFolder(stepName, expected = FOLDER_NAME, timeout = 10000) {
  await waitForCurrentFolder(expected, timeout)
  check(stepName, `面包屑当前目录仍为「${expected}」`, true)
}

/** 截图并记录拍摄时的面包屑路径，便于核对截图的目录归属 */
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

/** 轮询多个 locator，返回第一个可见元素（locator），超时抛错 */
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

/** 等待 locator 完全不可见；超时抛错（用于「语文」消失、预览关闭、文件被删） */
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

/** 按钮：优先 role=button 的可访问名称，再补 aria-label / title 精确匹配 */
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

/** 文件浏览器里的条目（网格卡片 / 列表行都是 role="option"） */
function optionByText(text) {
  return page.locator('[role="option"]').filter({ hasText: text })
}

/** 预览弹层：PreviewModal 的 role=dialog[aria-label="预览：<文件名>"] */
function previewDialogLocator() {
  return page.locator('[role="dialog"][aria-label^="预览："]')
}

/** 预览关闭按钮：精确 aria-label="关闭"（ToastHost 的「关闭提示」不会被误命中） */
function previewCloseLocator() {
  return page.locator('button[aria-label="关闭"]')
}

async function readZoomPercent() {
  try {
    const status = previewDialogLocator().locator('span[role="status"]')
    const count = await status.count()
    for (let i = 0; i < count; i++) {
      const text = (await status.nth(i).innerText()).trim()
      if (/^\d{2,3}%$/.test(text)) return text
    }
    return null
  } catch {
    return null
  }
}

async function bodyText() {
  return page.evaluate(() => document.body?.innerText || '')
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      rootChildren: document.querySelector('#root')?.childElementCount ?? 0,
      bodyText: (document.body?.innerText || '').slice(0, 2500),
      headings: [...document.querySelectorAll('h1,h2,h3')].map((h) => (h.innerText || '').trim()).slice(0, 20),
      options: [...document.querySelectorAll('[role="option"]')].slice(0, 40).map((o) => ({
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
      fileInputs: [...document.querySelectorAll('input[type=file]')].map((i) => ({
        multiple: i.multiple,
        accept: i.accept,
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input')].slice(0, 20).map((i) => ({
        type: i.type,
        ariaLabel: i.getAttribute('aria-label'),
        value: i.value,
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      menus: [...document.querySelectorAll('[role=menu]')].map((m) => (m.innerText || '').slice(0, 300)),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => ({
        label: d.getAttribute('aria-label'),
        text: (d.innerText || '').slice(0, 300),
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

/** 打开页面：重试 3 次，检测白屏（#root 无子节点 / body 文本过短） */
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
 * 验收链路
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '打开资料夹首页 resources-initial',
    async () => {
      const { attempt } = await gotoWithRetry(TARGET)
      // 等文件浏览器挂载（工具栏「上传」按钮出现）后再断言，避免骨架屏阶段误判
      await expectButton(['上传'], { label: '工具栏「上传」按钮', timeout: 15000 })
      await waitForCurrentFolder(ROOT_LABEL, 12000)
      const trail = await getBreadcrumbTrail()
      check('initial', `面包屑当前目录为「${ROOT_LABEL}」`, true, trail)
      const text = await bodyText()
      check('initial', '页面标题包含「资料夹」', /资料夹/.test(text))
      check('initial', '工具栏存在「新建文件夹」按钮', !!(await expectButton(['新建文件夹'], { label: '「新建文件夹」按钮' })))
      check('initial', '工具栏存在「新建文本」按钮', !!(await expectButton(['新建文本'], { label: '「新建文本」按钮' })))
      const seed = await findVisibleOrNull([page.getByText(ROOT_SEED_FOLDER, { exact: true })], { timeout: 8000 })
      check('initial', `根目录显示种子文件夹「${ROOT_SEED_FOLDER}」`, !!seed)
      await shot('resources-initial.png', '资料夹首页初始状态（1280×800）')
      return { attempt, url: page.url(), breadcrumb: trail }
    },
  ],
  [
    '新建文件夹 D2验收',
    async () => {
      await waitForCurrentFolder(ROOT_LABEL, 8000)
      const btn = await expectButton(['新建文件夹'], { label: '「新建文件夹」按钮' })
      await btn.click()
      const input = await findVisible([page.locator('input[aria-label="重命名"]'), page.locator('input[type="text"]')], {
        timeout: 6000,
        label: '内联重命名输入框',
      })
      await input.fill(FOLDER_NAME)
      await input.press('Enter')
      await page.waitForTimeout(500)
      const folder = await findVisible([optionByText(FOLDER_NAME)], {
        timeout: 12000,
        label: `新建的文件夹条目「${FOLDER_NAME}」`,
      })
      check('new-folder', `新建文件夹后出现条目「${FOLDER_NAME}」`, !!folder)
      await waitForCurrentFolder(ROOT_LABEL, 5000)
      checkSoft('new-folder', '新建后仍停留在根目录（未被误判目录删除）', true)
      await shot('resources-created-folder.png', '新建 D2验收 文件夹后（根目录）')
      return { name: FOLDER_NAME, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '双击进入 D2验收（空态，严格校验面包屑）',
    async () => {
      // 进入前：根目录，「语文」可见
      await waitForCurrentFolder(ROOT_LABEL, 8000)
      await findVisible([page.getByText(ROOT_SEED_FOLDER, { exact: true })], {
        timeout: 8000,
        label: `根目录种子文件夹「${ROOT_SEED_FOLDER}」`,
      })
      const folderOption = await findVisible([optionByText(FOLDER_NAME)], {
        timeout: 8000,
        label: `文件夹条目「${FOLDER_NAME}」`,
      })
      await folderOption.dblclick()

      // 1) 面包屑 aria-current 必须变成 D2验收
      const current = await waitForCurrentFolder(FOLDER_NAME, 12000)
      check('enter-folder', `双击进入后面包屑当前目录为「${FOLDER_NAME}」`, current === FOLDER_NAME, current)
      const trail = await getBreadcrumbTrail()
      const tokens = (trail || '').split(' / ').filter(Boolean)
      check(
        'enter-folder',
        `面包屑路径为「${ROOT_LABEL} → ${FOLDER_NAME}」`,
        tokens.length === 2 && tokens[0] === ROOT_LABEL && tokens[1] === FOLDER_NAME,
        trail,
      )
      // 2) 根目录其他种子文件夹不可见（证明真的进入了子目录）
      await waitForNotVisible(page.getByText(ROOT_SEED_FOLDER, { exact: true }), {
        timeout: 5000,
        label: `根目录种子文件夹「${ROOT_SEED_FOLDER}」`,
      })
      check('enter-folder', `根目录种子文件夹「${ROOT_SEED_FOLDER}」已不可见`, true)
      // 3) 空态可见：「这个文件夹还是空的」/「这里还没有文件」
      const emptyTitle = await findVisible([page.getByText(/还是空的/)], {
        timeout: 8000,
        label: '空态标题（还是空的）',
      })
      check('enter-folder', '空文件夹显示空态「还是空的」', !!emptyTitle)
      const text = await bodyText()
      check('enter-folder', '空态描述包含「还没有文件」', /还没有文件/.test(text))
      await shot('folder-empty.png', '进入 D2验收 空文件夹（空态，面包屑已校验）')
      return { breadcrumb: trail, currentFolder: current, emptyStateDetected: true }
    },
  ],
  [
    '在 D2验收 内上传测试图片',
    async () => {
      await expectInFolder('upload', FOLDER_NAME)
      const { imagePath } = ensureFixtures(FIXTURES)
      const fileInputs = page.locator('input[type="file"]')
      const inputCount = await fileInputs.count()
      if (inputCount > 0) {
        await fileInputs.first().setInputFiles(imagePath)
      } else {
        const uploadBtn = await expectButton(['上传'], { label: '「上传」按钮' })
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser', { timeout: 8000 }),
          uploadBtn.click(),
        ])
        await chooser.setFiles(imagePath)
      }
      const item = await findVisible([optionByText(FILE_NAME)], {
        timeout: 20000,
        label: `上传后的文件 ${FILE_NAME}`,
      })
      await page.waitForTimeout(500)
      // 上传后仍在子目录，且根目录种子文件夹仍不可见
      await expectInFolder('upload', FOLDER_NAME)
      await waitForNotVisible(page.getByText(ROOT_SEED_FOLDER, { exact: true }), {
        timeout: 4000,
        label: `根目录种子文件夹「${ROOT_SEED_FOLDER}」`,
      })
      check('upload', `上传后根目录种子文件夹「${ROOT_SEED_FOLDER}」仍不可见（确认上传到子目录）`, true)
      const toast = await isAnyVisible([page.getByText(/已上传 \d+ 个文件/)], 2000)
      checkSoft('upload', '上传成功 toast（已上传 N 个文件）', toast)
      const emptyGone = !(await isAnyVisible([page.getByText(/还是空的/)], 1000))
      checkSoft('upload', '上传后空态已消失', emptyGone)
      await shot('folder-upload.png', 'D2验收 内上传测试图片后（面包屑已校验）')
      return { inputCount, breadcrumb: await getBreadcrumbTrail(), itemVisible: await item.isVisible() }
    },
  ],
  [
    '在 D2验收 内打开图片预览并放大',
    async () => {
      await expectInFolder('preview', FOLDER_NAME)
      const item = await findVisible([optionByText(FILE_NAME)], { timeout: 8000, label: `文件条目 ${FILE_NAME}` })
      await item.dblclick()
      const dialog = await findVisible([previewDialogLocator()], {
        timeout: 12000,
        label: '预览弹层 role=dialog[aria-label^="预览："]',
      })
      const dialogLabel = await dialog.getAttribute('aria-label')
      check('preview', '双击图片后预览弹层出现', !!dialog, dialogLabel || undefined)
      check('preview', `预览弹层 aria-label 为「预览：${FILE_NAME}」`, dialogLabel === `预览：${FILE_NAME}`, dialogLabel || undefined)
      await page.waitForTimeout(700)
      const percentBefore = await readZoomPercent()
      await shot('preview.png', `图片预览初始（${percentBefore ?? '?'}）`)

      // 放大两次：ImageZoom 的 aria-label="放大"
      const zoomBtn = await findVisible([page.locator('button[aria-label="放大"]')], {
        timeout: 5000,
        label: '预览工具栏「放大」按钮',
      })
      await zoomBtn.click()
      await page.waitForTimeout(350)
      await zoomBtn.click()
      await page.waitForTimeout(500)
      const percentAfter = await readZoomPercent()
      check(
        'preview',
        `点击「放大」两次后缩放百分比上升（${percentBefore ?? '?'} → ${percentAfter ?? '?'}）`,
        !!percentBefore && !!percentAfter && parseInt(percentAfter, 10) > parseInt(percentBefore, 10),
      )
      await shot('preview-zoom.png', `放大两次后（${percentBefore ?? '?'} → ${percentAfter ?? '?'}）`)

      // Esc 关闭；关闭按钮精确 aria-label="关闭"
      checkSoft('preview', '关闭按钮存在（aria-label="关闭"）', await isAnyVisible([previewCloseLocator()], 1500))
      await page.keyboard.press('Escape')
      await waitForNotVisible(previewDialogLocator(), { timeout: 6000, label: '预览弹层' })
      check('preview', '按 Esc 关闭预览（role=dialog 已消失）', true)
      await waitForNotVisible(previewCloseLocator(), { timeout: 3000, label: '预览关闭按钮' })
      await expectInFolder('preview', FOLDER_NAME)
      return { percentBefore, percentAfter, dialogLabel, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '在 D2验收 内右键删除并撤销',
    async () => {
      await expectInFolder('delete-undo', FOLDER_NAME)
      const item = await findVisible([optionByText(FILE_NAME)], { timeout: 8000, label: `文件条目 ${FILE_NAME}` })
      await item.click({ button: 'right' })
      const menu = await findVisible([page.locator('[role="menu"]')], { timeout: 8000, label: '右键菜单' })
      const menuText = (await menu.innerText()).replace(/\s+/g, ' ')
      check('delete-undo', '文件右键菜单包含「删除」', /删除/.test(menuText), menuText.slice(0, 120))
      const del = await findVisible([page.getByRole('menuitem', { name: /删除/ })], {
        timeout: 4000,
        label: '菜单项「删除」',
      })
      await del.click()
      await page.waitForTimeout(700)

      const toast = await findVisible(
        [page.locator('[aria-live="polite"]').filter({ hasText: /已删除/ })],
        { timeout: 6000, label: '删除后的 toast（已删除 N 项）' },
      )
      const toastText = (await toast.innerText()).replace(/\s+/g, ' ').trim()
      check('delete-undo', '删除后出现「已删除 N 项」toast', /已删除/.test(toastText), toastText.slice(0, 120))
      const undoBtn = await findVisible([page.getByRole('button', { name: '撤销', exact: true })], {
        timeout: 4000,
        label: 'toast 内「撤销」按钮',
      })
      check('delete-undo', 'toast 内存在「撤销」按钮', !!undoBtn)
      await waitForNotVisible(optionByText(FILE_NAME), { timeout: 6000, label: `被删除的文件 ${FILE_NAME}` })
      check('delete-undo', '删除后文件从列表消失', true)
      await shot('deleted-toast.png', '删除后的 toast（含「撤销」），仍在 D2验收 内')

      await undoBtn.click()
      await page.waitForTimeout(700)
      await findVisible([optionByText(FILE_NAME)], { timeout: 12000, label: '撤销后恢复的文件' })
      check('delete-undo', '点击「撤销」后文件恢复', true)
      await expectInFolder('delete-undo', FOLDER_NAME)
      await shot('restored.png', '撤销删除后文件恢复（仍在 D2验收 内）')
      return { toastText, breadcrumb: await getBreadcrumbTrail() }
    },
  ],
  [
    '在 D2验收 内切换到列表视图',
    async () => {
      await expectInFolder('list-view', FOLDER_NAME)
      const listBtn = await findVisible([page.locator('button[aria-label="列表视图"]')], {
        timeout: 6000,
        label: '「列表视图」切换按钮',
      })
      await listBtn.click()
      await page.waitForTimeout(700)
      const listbox = await findVisible([page.locator('[role="listbox"][aria-label="文件列表"]')], {
        timeout: 6000,
        label: '列表视图容器 role=listbox[aria-label="文件列表"]',
      })
      const headers = (await listbox.innerText()).replace(/\s+/g, ' ')
      check('list-view', '列表视图表头包含 名称/类型/大小/修改时间', /名称/.test(headers) && /修改时间/.test(headers), headers.slice(0, 120))
      // 切换视图不应丢失目录上下文
      await expectInFolder('list-view', FOLDER_NAME)
      await findVisible([optionByText(FILE_NAME)], { timeout: 6000, label: `列表中的文件 ${FILE_NAME}` })
      check('list-view', `列表视图仍显示文件 ${FILE_NAME}`, true)
      const pressed = await listBtn.getAttribute('aria-pressed')
      checkSoft('list-view', '「列表视图」按钮 aria-pressed=true', pressed === 'true', `aria-pressed=${pressed}`)
      await shot('list-view.png', 'D2验收 列表视图（面包屑已校验）')
      return { headers: headers.slice(0, 200), breadcrumb: await getBreadcrumbTrail() }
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
  fixtures: { image: rel(path.join(FIXTURES, FILE_NAME)) },
  consoleErrors,
  pageErrors,
  requestFailures,
  launchError,
  hint:
    launchError &&
    /spawn|EPERM|ENOENT|Failed to launch|Chrome 进程提前退出|拒绝访问|mojo|platform_channel|DevTools/i.test(
      launchError.message,
    )
      ? 'Chrome 启动失败（playwright launch 与手动 spawn+CDP 兜底均失败；沙箱禁止命名管道/子进程写权限）。请在更高权限（danger-full-access）下执行 node scripts/verify-d2.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D2 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
