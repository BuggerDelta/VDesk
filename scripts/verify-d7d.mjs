#!/usr/bin/env node
/**
 * VDesk D7d 验收脚本 —— 笔记本回退：左只读预览 / 右代码（唯一可编辑）/ 双栏同步滚动
 *
 * 覆盖：
 *   1) 打开笔记：布局 [data-note-split]/[data-note-preview-pane]/[data-note-code-pane]，
 *      预览 pane 在代码 pane 左侧（boundingBox.x 更小）；textarea[aria-label="笔记正文"] 始终可见；
 *      [data-bbcode-preview] 只读（非 contentEditable）；不存在 [data-bbcode-tab]/[data-bbcode-editable]。
 *   2) 代码编辑实时预览：textarea 末尾输入 [b]同步预览测试[/b] → 预览立即出现 strong。
 *   3) 双向同步滚动：长内容下代码 → 预览、预览 → 代码按比例同步（±20%）。
 *   4) 只读预览：点击/键入不改变预览文本与 textarea 内容。
 *   5) 自动保存 + reload：内容/布局保持。
 *   6) 全程 console error/pageerror 为空。
 *
 * 选择器基线（已按 D7d 集成后源码 NotePage/BBCodeEditor/BBCodePreview 定稿）：
 *   [data-note-split] 下 [data-note-preview-pane]（左 44%，标题「预览（只读）」）/
 *   [data-note-code-pane]（右，标题「BBCode 代码（可编辑）」）；
 *   [data-bbcode-preview] 只读 BBCodeView，无 contentEditable；textarea[aria-label="笔记正文"] 始终可见；
 *   不存在 [data-bbcode-tab]/[data-bbcode-editable]；
 *   同步滚动：代码 textarea onScroll → 预览容器 scrollTop；预览容器 scroll 监听 → 代码 textarea；
 *   ratio = scrollTop / max(1, scrollHeight-clientHeight)，guard + rAF，差值 <2px 跳过。
 *
 * 用法：
 *   node scripts/verify-d7d.mjs
 *
 * 产物（均在 artifacts/）：
 *   d7d-layout.png d7d-live-preview.png d7d-scroll.png d7d-persisted.png
 *   verify-report-d7d.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/m-*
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

const LIVE_TEXT = '同步预览测试'
const SYNC_TOLERANCE = 0.2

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
 * D7d UI 选择器（task-45 约定；待「笔记本回退」集成后按源码定稿）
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

/* -------------------------------- 布局 / 只读 helper -------------------------------- */

async function assertLayout(stepName) {
  await findVisible([UI.split()], { timeout: 12000, label: '双栏容器 [data-note-split]' })
  const previewPane = await findVisible([UI.previewPane()], { timeout: 8000, label: '预览栏 [data-note-preview-pane]' })
  const codePane = await findVisible([UI.codePane()], { timeout: 8000, label: '代码栏 [data-note-code-pane]' })
  check(stepName, '存在 [data-note-split]/[data-note-preview-pane]/[data-note-code-pane]', true)
  const previewBox = await previewPane.boundingBox()
  const codeBox = await codePane.boundingBox()
  if (!previewBox || !codeBox) throw new StepFailure('无法读取预览/代码栏 boundingBox')
  check(stepName, '预览栏在代码栏左侧（x 更小）', previewBox.x < codeBox.x, `preview.x=${Math.round(previewBox.x)} code.x=${Math.round(codeBox.x)}`)
  const textarea = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
  check(stepName, '代码 textarea 始终可见', true)
  const preview = await findVisible([UI.preview()], { timeout: 8000, label: '只读预览 [data-bbcode-preview]' })
  const editableAttr = await preview.getAttribute('contenteditable')
  check(stepName, '预览不是 contentEditable', editableAttr === null || editableAttr === 'false', editableAttr ?? '(无 contenteditable)')
  const tabCount = await UI.tab().count()
  check(stepName, '不存在 [data-bbcode-tab] 选项卡', tabCount === 0, `${tabCount} 个`)
  const editableCount = await UI.editable().count()
  check(stepName, '不存在 [data-bbcode-editable] 可编辑预览', editableCount === 0, `${editableCount} 个`)
  return { textarea, preview, previewBox, codeBox }
}

/* -------------------------------- 滚动 helper -------------------------------- */

/** 读取代码/预览滚动状态与比例（预览取 [data-note-preview-pane] 内实际可滚动的元素） */
async function readScrollState() {
  return page.evaluate(() => {
    const ta = document.querySelector('textarea[aria-label="笔记正文"]')
    const pane = document.querySelector('[data-note-preview-pane]')
    const previewRoot = document.querySelector('[data-bbcode-preview]')
    if (!ta || !pane || !previewRoot) return null
    const candidates = [previewRoot, ...previewRoot.querySelectorAll('*'), pane, ...pane.querySelectorAll('*')]
    let scroller = null
    for (const el of candidates) {
      if (!(el instanceof HTMLElement)) continue
      const style = window.getComputedStyle(el)
      if (!/(auto|scroll)/.test(`${style.overflowY} ${style.overflow}`)) continue
      if (el.scrollHeight > el.clientHeight + 2) {
        scroller = el
        break
      }
    }
    const codeMax = Math.max(1, ta.scrollHeight - ta.clientHeight)
    const previewMax = scroller ? Math.max(1, scroller.scrollHeight - scroller.clientHeight) : 0
    return {
      code: {
        scrollTop: ta.scrollTop,
        max: codeMax,
        ratio: ta.scrollTop / codeMax,
        scrollHeight: ta.scrollHeight,
        clientHeight: ta.clientHeight,
      },
      preview: scroller
        ? {
            scrollTop: scroller.scrollTop,
            max: previewMax,
            ratio: scroller.scrollTop / previewMax,
            scrollHeight: scroller.scrollHeight,
            clientHeight: scroller.clientHeight,
          }
        : null,
    }
  })
}

/** 设置代码 textarea 滚动比例并触发 scroll */
async function setCodeScrollRatio(ratio) {
  await page.evaluate((value) => {
    const ta = document.querySelector('textarea[aria-label="笔记正文"]')
    if (!ta) return
    const max = Math.max(0, ta.scrollHeight - ta.clientHeight)
    ta.scrollTop = Math.round(max * value)
    ta.dispatchEvent(new Event('scroll', { bubbles: true }))
  }, ratio)
  await page.waitForTimeout(500)
}

/** 设置预览内部滚动容器比例并触发 scroll */
async function setPreviewScrollRatio(ratio) {
  await page.evaluate((value) => {
    const pane = document.querySelector('[data-note-preview-pane]')
    const previewRoot = document.querySelector('[data-bbcode-preview]')
    if (!pane || !previewRoot) return
    const candidates = [previewRoot, ...previewRoot.querySelectorAll('*'), pane, ...pane.querySelectorAll('*')]
    let scroller = null
    for (const el of candidates) {
      if (!(el instanceof HTMLElement)) continue
      const style = window.getComputedStyle(el)
      if (!/(auto|scroll)/.test(`${style.overflowY} ${style.overflow}`)) continue
      if (el.scrollHeight > el.clientHeight + 2) {
        scroller = el
        break
      }
    }
    if (!scroller) return
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    scroller.scrollTop = Math.round(max * value)
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
  }, ratio)
  await page.waitForTimeout(500)
}

function ratioClose(actual, expected, tolerance = SYNC_TOLERANCE) {
  return Math.abs(actual - expected) <= tolerance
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
      const pane = document.querySelector('[data-note-preview-pane]')
      const code = document.querySelector('[data-note-code-pane]')
      const ta = document.querySelector('textarea[aria-label="笔记正文"]')
      const preview = document.querySelector('[data-bbcode-preview]')
      const paneBox = pane ? pane.getBoundingClientRect() : null
      const codeBox = code ? code.getBoundingClientRect() : null
      return {
        url: location.href,
        hash: location.hash,
        bodyText: (document.body?.innerText || '').slice(0, 3000),
        split: !!document.querySelector('[data-note-split]'),
        panes: {
          previewX: paneBox ? Math.round(paneBox.x) : null,
          codeX: codeBox ? Math.round(codeBox.x) : null,
        },
        tabs: document.querySelectorAll('[data-bbcode-tab]').length,
        editables: document.querySelectorAll('[data-bbcode-editable]').length,
        textarea: ta
          ? {
              value: ta.value.slice(0, 1500),
              visible: !!(ta.offsetWidth || ta.offsetHeight || ta.getClientRects().length),
              scrollTop: ta.scrollTop,
              scrollHeight: ta.scrollHeight,
              clientHeight: ta.clientHeight,
            }
          : null,
        preview: preview
          ? {
              text: (preview.innerText || '').slice(0, 1500),
              contentEditable: preview.getAttribute('contenteditable'),
              scrollTop: preview.scrollTop,
              scrollHeight: preview.scrollHeight,
              clientHeight: preview.clientHeight,
            }
          : null,
        noteStatus: document.querySelector('[data-note-status]')?.innerText ?? null,
        buttons: [...document.querySelectorAll('button')].slice(0, 160).map((b) => ({
          text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
          ariaLabel: b.getAttribute('aria-label'),
          visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
        })),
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
 * 验收链路（已按 D7d 集成后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 打开笔记：左只读预览 / 右代码布局',
    async () => {
      await gotoWithRetry(NOTE_URL)
      await findVisible([UI.notePage()], { timeout: 15000, label: '笔记页 [data-note-page]' })
      // 预置示例笔记：有列表项则打开第一条，否则新建
      const item = await findVisibleOrNull([UI.noteItems().first()], { timeout: 4000 })
      if (item) {
        await item.click()
      } else {
        const newBtn = await findVisible(UI.newNoteButton(), { timeout: 8000, label: '「新建笔记」按钮' })
        await newBtn.click()
      }
      await waitHashRegex(/#\/note\/[^/]+$/, 20000)
      await findVisible([UI.titleInput()], { timeout: 12000, label: '笔记标题 input' })
      const { previewBox, codeBox } = await assertLayout('layout')
      await shot('d7d-layout.png', '左只读预览 / 右代码 双栏布局')
      return { previewX: previewBox.x, codeX: codeBox.x }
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
      await shot('d7d-live-preview.png', '代码编辑实时预览')
      return { previewText }
    },
  ],
  [
    '3. 双向同步滚动（按比例）',
    async () => {
      const longLines = [`[b]${LIVE_TEXT}[/b]`]
      for (let i = 1; i <= 40; i++) {
        longLines.push(`[h2]第 ${i} 节[/h2]`)
        longLines.push(`这是第 ${i} 段内容，用于验证代码与预览的双向同步滚动。`.repeat(2))
        longLines.push('')
      }
      const longSource = longLines.join('\n')
      const ta = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
      await ta.fill(longSource)
      await page.waitForTimeout(800)
      await waitPreviewReady()

      await setCodeScrollRatio(0.5)
      let state = await readScrollState()
      if (!state || !state.preview) throw new StepFailure('无法读取预览滚动容器')
      check('scroll', '代码滚动到 50% 后预览 scrollTop > 0', state.preview.scrollTop > 0, `preview.scrollTop=${state.preview.scrollTop}`)
      check('scroll', '代码→预览滚动比例接近 0.5（±20%）', ratioClose(state.preview.ratio, 0.5), `code=${state.code.ratio.toFixed(2)} preview=${state.preview.ratio.toFixed(2)}`)

      await setPreviewScrollRatio(0.8)
      state = await readScrollState()
      if (!state) throw new StepFailure('无法读取滚动状态')
      check('scroll', '预览滚动到 80% 后代码 scrollTop > 0', state.code.scrollTop > 0, `code.scrollTop=${state.code.scrollTop}`)
      check('scroll', '预览→代码滚动比例接近 0.8（±20%）', ratioClose(state.code.ratio, 0.8), `preview=${state.preview.ratio.toFixed(2)} code=${state.code.ratio.toFixed(2)}`)
      await shot('d7d-scroll.png', '双栏同步滚动')
      return { state }
    },
  ],
  [
    '4. 只读预览：点击 / 键入不改变内容',
    async () => {
      const preview = await findVisible([UI.preview()], { timeout: 8000, label: '只读预览' })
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
      check('readonly', '代码 textarea 内容未被修改', afterCode === beforeCode)
      const editableAttr = await preview.getAttribute('contenteditable')
      check('readonly', '预览仍非 contentEditable', editableAttr === null || editableAttr === 'false', editableAttr ?? '(无)')
      return { beforePreview, afterPreview }
    },
  ],
  [
    '5. 自动保存 + reload 后内容与布局保持',
    async () => {
      const preview = await findVisible([UI.preview()], { timeout: 8000 })
      const beforePreviewText = (await preview.innerText()).replace(/\s+/g, ' ').trim()
      const ta = await findVisible([UI.bodyInput()], { timeout: 6000 })
      const beforeCode = await ta.inputValue()
      const statusText = await waitSaved()
      check('persist', '[data-note-status] 显示「已保存」', true, statusText)
      const beforeHash = await currentHash()
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.notePage()], { timeout: 15000, label: '刷新后的笔记页' })
      await page.waitForTimeout(1200)
      const afterHash = await currentHash()
      check('persist', '刷新后仍为同一笔记', afterHash === beforeHash, `${beforeHash} → ${afterHash}`)
      await assertLayout('persist')
      const previewAfter = await findVisible([UI.preview()], { timeout: 8000 })
      const afterPreviewText = (await previewAfter.innerText()).replace(/\s+/g, ' ').trim()
      check('persist', '刷新后预览内容仍在（含「同步预览测试」）', afterPreviewText.includes(LIVE_TEXT), afterPreviewText.slice(-160))
      const codeAfter = await (await findVisible([UI.bodyInput()], { timeout: 8000 })).inputValue()
      check('persist', '刷新后代码内容仍在', codeAfter === beforeCode, `${beforeCode.length} → ${codeAfter.length}`)
      await shot('d7d-persisted.png', '刷新后布局与内容保持')
      return { statusText, afterHash }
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
  phase: 'D7d（笔记本回退：左只读预览 / 右代码 / 同步滚动）',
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d7d.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d7d.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D7d 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
