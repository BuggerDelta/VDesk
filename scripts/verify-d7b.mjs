#!/usr/bin/env node
/**
 * VDesk D7b 验收脚本（回退后语义）—— 笔记本双栏：左只读预览 / 右代码（唯一可编辑）
 *
 * 原 D7b 是「默认可编辑预览 + 预览/代码 tab」；D7d 回退后改为只读预览 + 常显代码 textarea，
 * 本脚本同步改为：
 *   1) 布局：[data-note-split]/[data-note-preview-pane]/[data-note-code-pane]，预览在左、代码在右；
 *      [data-bbcode-preview] 只读（非 contentEditable）；textarea 始终可见；无 [data-bbcode-tab]。
 *   2) 代码编辑实时预览：textarea 输入 [b]实时预览[/b] → 预览立即出现 strong（无需保存）。
 *   3) 只读预览：点击/键入不改变预览文本与 textarea。
 *   4) 代码编辑 + 颜色样式 → 预览颜色 span；等自动保存。
 *   5) reload：布局与内容保持。
 *   6) console error/pageerror 为空。
 *
 * 用法：
 *   node scripts/verify-d7b.mjs
 *
 * 产物（均在 artifacts/）：
 *   d7b-default-preview.png d7b-preview.png d7b-edit.png d7b-persisted.png
 *   verify-report-d7b.json；失败诊断 artifacts/failures/m-*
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
const NOTE_URL = `${BASE}/#/note`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'

const LIVE_TEXT = '实时预览'
const COLOR_TEXT = '颜色预览'
const COLOR_HEX = '#bbbbbb'

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const requestFailures = []
const meta = {}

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
 * D7b UI 选择器（D7d 回退后）
 * ------------------------------------------------------------------------- */
const UI = {
  notePage: () => page.locator('[data-note-page]'),
  noteEditor: () => page.locator('[data-note-editor]'),
  noteItems: () => page.locator('[data-note-item]'),
  newNoteButton: () => [page.locator('button[aria-label="新建笔记"]')],
  titleInput: () => page.locator('input[aria-label="笔记标题"]'),
  split: () => page.locator('[data-note-split]'),
  previewPane: () => page.locator('[data-note-preview-pane]'),
  codePane: () => page.locator('[data-note-code-pane]'),
  preview: () => page.locator('[data-bbcode-preview]'),
  bodyInput: () => page.locator('textarea[aria-label="笔记正文"]'),
  status: () => page.locator('[data-note-status]'),
  tab: () => page.locator('[data-bbcode-tab]'),
  editable: () => page.locator('[data-bbcode-editable]'),
}

/* -------------------------------- 通用工具 -------------------------------- */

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

async function findVisibleOrNull(locators, { timeout = 2500 } = {}) {
  try {
    return await findVisible(locators, { timeout })
  } catch {
    return null
  }
}

async function currentHash() {
  return page.evaluate(() => location.hash || '')
}

async function shot(name, note) {
  await page.waitForTimeout(250)
  const abs = path.join(ARTIFACTS, name)
  await page.screenshot({ path: abs, fullPage: false })
  shots.push({
    name,
    path: rel(abs),
    note: note || null,
    url: page.url(),
    hash: await currentHash(),
    at: new Date().toISOString(),
  })
  log(`  📸 ${rel(abs)}  [url：${page.url()}]`)
}

async function waitHashRegex(regex, timeout = 20000) {
  const deadline = Date.now() + timeout
  let hash = ''
  while (Date.now() < deadline) {
    hash = await currentHash()
    if (regex.test(hash)) return hash
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`URL hash 未匹配 ${regex}，实际「${hash}」`)
}

async function waitSaved({ timeout = 20000 } = {}) {
  const deadline = Date.now() + timeout
  let text = ''
  while (Date.now() < deadline) {
    const el = await findVisibleOrNull([UI.status()], { timeout: 1200 })
    text = el ? (await el.innerText()).replace(/\s+/g, ' ').trim() : ''
    if (/已保存/.test(text)) return text
    await page.waitForTimeout(300)
  }
  throw new StepFailure(`[data-note-status] 未显示「已保存」，实际「${text}」`)
}

async function waitPreviewReady({ timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout
  let text = ''
  while (Date.now() < deadline) {
    const preview = await findVisibleOrNull([UI.preview()], { timeout: 1200 })
    text = preview ? (await preview.innerText()).trim() : ''
    if (text.length > 0) return text
    await page.waitForTimeout(150)
  }
  throw new StepFailure('预览 [data-bbcode-preview] 未渲染内容')
}

async function assertLayout(stepName) {
  await findVisible([UI.split()], { timeout: 12000, label: '双栏 [data-note-split]' })
  const previewPane = await findVisible([UI.previewPane()], { timeout: 8000, label: '预览栏' })
  const codePane = await findVisible([UI.codePane()], { timeout: 8000, label: '代码栏' })
  const previewBox = await previewPane.boundingBox()
  const codeBox = await codePane.boundingBox()
  if (!previewBox || !codeBox) throw new StepFailure('无法读取双栏 boundingBox')
  check(stepName, '预览栏在代码栏左侧', previewBox.x < codeBox.x, `preview.x=${Math.round(previewBox.x)} code.x=${Math.round(codeBox.x)}`)
  await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
  const preview = await findVisible([UI.preview()], { timeout: 8000, label: '只读预览' })
  const editableAttr = await preview.getAttribute('contenteditable')
  check(stepName, '预览不是 contentEditable', editableAttr === null || editableAttr === 'false', editableAttr ?? '(无)')
  check(stepName, 'textarea 始终可见', true)
  const tabCount = await UI.tab().count()
  check(stepName, '不存在 [data-bbcode-tab]', tabCount === 0, `${tabCount} 个`)
  const editableCount = await UI.editable().count()
  check(stepName, '不存在 [data-bbcode-editable]', editableCount === 0, `${editableCount} 个`)
  return { preview, previewBox, codeBox }
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `m-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
    dom = await page.evaluate(() => {
      const preview = document.querySelector('[data-bbcode-preview]')
      const ta = document.querySelector('textarea[aria-label="笔记正文"]')
      return {
        url: location.href,
        hash: location.hash,
        bodyText: (document.body?.innerText || '').slice(0, 3000),
        split: !!document.querySelector('[data-note-split]'),
        tabs: document.querySelectorAll('[data-bbcode-tab]').length,
        editables: document.querySelectorAll('[data-bbcode-editable]').length,
        textarea: ta ? { value: ta.value.slice(0, 1200), visible: !!(ta.offsetWidth || ta.offsetHeight || ta.getClientRects().length) } : null,
        preview: preview ? { text: (preview.innerText || '').slice(0, 1200), contentEditable: preview.getAttribute('contenteditable') } : null,
        noteStatus: document.querySelector('[data-note-status]')?.innerText ?? null,
      }
    })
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
 * 验收链路
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 双栏布局（左只读预览 / 右代码）',
    async () => {
      await gotoWithRetry(NOTE_URL)
      await findVisible([UI.notePage()], { timeout: 15000, label: '笔记页 [data-note-page]' })
      const item = await findVisibleOrNull([UI.noteItems().first()], { timeout: 4000 })
      if (item) await item.click()
      else {
        const newBtn = await findVisible(UI.newNoteButton(), { timeout: 8000, label: '「新建笔记」按钮' })
        await newBtn.click()
      }
      await waitHashRegex(/#\/note\/[^/]+$/, 20000)
      await findVisible([UI.titleInput()], { timeout: 12000, label: '笔记标题 input' })
      await assertLayout('layout')
      await shot('d7b-default-preview.png', '双栏：左只读预览 / 右代码')
      return {}
    },
  ],
  [
    '2. 代码编辑实时预览（无需保存）',
    async () => {
      const ta = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
      await ta.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(`\n[b]${LIVE_TEXT}[/b]`)
      await page.waitForTimeout(800)
      const preview = await findVisible([UI.preview()], { timeout: 8000, label: '只读预览' })
      const previewText = (await preview.innerText()).replace(/\s+/g, ' ').trim()
      check('live-preview', `预览实时出现「${LIVE_TEXT}」`, previewText.includes(LIVE_TEXT), previewText.slice(-160))
      const strongCount = await preview.locator('strong, b').filter({ hasText: LIVE_TEXT }).count()
      check('live-preview', `预览中「${LIVE_TEXT}」为粗体`, strongCount > 0, `${strongCount} 个`)
      await shot('d7b-preview.png', '代码编辑实时预览')
      return { previewText }
    },
  ],
  [
    '3. 只读预览：点击 / 键入不改变内容',
    async () => {
      const preview = await findVisible([UI.preview()], { timeout: 8000 })
      const beforePreview = (await preview.innerText()).replace(/\s+/g, ' ').trim()
      const ta = await findVisible([UI.bodyInput()], { timeout: 6000 })
      const beforeCode = await ta.inputValue()
      const box = await preview.boundingBox()
      if (!box) throw new StepFailure('无法读取预览 boundingBox')
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await page.waitForTimeout(250)
      await page.keyboard.type('只读测试')
      await page.waitForTimeout(600)
      const afterPreview = (await preview.innerText()).replace(/\s+/g, ' ').trim()
      const afterCode = await ta.inputValue()
      check('readonly', '预览文本未被键入修改', afterPreview === beforePreview, `${beforePreview.length} → ${afterPreview.length}`)
      check('readonly', '代码 textarea 未被修改', afterCode === beforeCode)
      await shot('d7b-edit.png', '只读预览（点击/键入无效）')
      return { beforePreview, afterPreview }
    },
  ],
  [
    '4. 代码颜色样式 → 预览只读渲染 + 自动保存',
    async () => {
      const ta = await findVisible([UI.bodyInput()], { timeout: 8000 })
      await ta.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(`\n[color=${COLOR_HEX}]${COLOR_TEXT}[/color]`)
      await page.waitForTimeout(800)
      const preview = await findVisible([UI.preview()], { timeout: 8000 })
      const previewText = (await preview.innerText()).replace(/\s+/g, ' ').trim()
      check('color-preview', `预览出现颜色文本「${COLOR_TEXT}」`, previewText.includes(COLOR_TEXT), previewText.slice(-160))
      const colorCount = await preview
        .locator('[style*="rgb(187, 187, 187)"], [style*="#bbbbbb"], [style*="187, 187, 187"]')
        .count()
      check('color-preview', '预览颜色 span 为 #bbbbbb', colorCount > 0, `${colorCount} 个`)
      const statusText = await waitSaved()
      check('color-preview', '[data-note-status] 显示「已保存」', true, statusText)
      return { previewText, statusText }
    },
  ],
  [
    '5. reload 后布局与内容保持',
    async () => {
      const preview = await findVisible([UI.preview()], { timeout: 8000 })
      const beforePreviewText = (await preview.innerText()).replace(/\s+/g, ' ').trim()
      const ta = await findVisible([UI.bodyInput()], { timeout: 6000 })
      const beforeCode = await ta.inputValue()
      const beforeHash = await currentHash()
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.notePage()], { timeout: 15000, label: '刷新后的笔记页' })
      await page.waitForTimeout(1200)
      const afterHash = await currentHash()
      check('persist', '刷新后仍为同一笔记', afterHash === beforeHash, `${beforeHash} → ${afterHash}`)
      await assertLayout('persist')
      const previewAfter = await findVisible([UI.preview()], { timeout: 8000 })
      const afterPreviewText = (await previewAfter.innerText()).replace(/\s+/g, ' ').trim()
      check('persist', `刷新后预览内容仍在（含「${LIVE_TEXT}」）`, afterPreviewText.includes(LIVE_TEXT), afterPreviewText.slice(-160))
      const codeAfter = await (await findVisible([UI.bodyInput()], { timeout: 8000 })).inputValue()
      check('persist', '刷新后代码内容保持', codeAfter === beforeCode, `${beforeCode.length} → ${codeAfter.length}`)
      await shot('d7b-persisted.png', '刷新后双栏与内容保持')
      return { beforeHash, afterHash }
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
  phase: 'D7b（回退后：左只读预览 / 右代码）',
  status: 'final',
  url: NOTE_URL,
  viewport: VIEWPORT,
  chrome: CHROME,
  browserVersion: browser?.version?.() ?? null,
  launchMode: session?.mode ?? null,
  viewportApplied: session?.viewportApplied ?? null,
  headed: HEADED,
  startedAt: new Date(started).toISOString(),
  durationMs: Date.now() - started,
  meta,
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
  selectorTodo: [],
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d7b.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d7b.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D7b 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
