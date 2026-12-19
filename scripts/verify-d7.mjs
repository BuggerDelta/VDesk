#!/usr/bin/env node
/**
 * VDesk D7 验收脚本 —— 笔记本（BBCode 全标签渲染 / 工具栏 / 图片 / 公式 / 自动保存 / 列表标签置顶 / 删除）
 *
 * 覆盖：
 *   1) 空态打开 /#/note → 新建笔记 → /#/note/<id>（标题/正文/预览）。
 *   2) 填标题与全标签 BBCode（h1/b/i/u/s/color/bg/size/center/list/ordered list/quote/code/hr/url/
 *      行内与块级 math/table/spoiler/未知标签）。
 *   3) 预览断言：h1、strong/em/u/s、颜色/背景/字号/居中样式、ul/ol 各 2 li、blockquote、pre code
 *      原文未解析、hr、a[href]、.katex ≥2、table th/td、details 展开、未知标签原样。
 *   4) 工具栏：清空后点「粗体」「无序列表」插入 BBCode。
 *   5) 图片：上传 fixtures/d2-test.png → 预览 blob 图片、正文含 [img]。
 *   6) 自动保存 + reload：标题/正文（含 math/img）/图片 blob 重新渲染。
 *   7) 列表：标签「函数」、新建第二条、搜索 D7、标签筛选、置顶。
 *   8) 删除第二条 → 列表 1 条。
 *   9) 撤销/重做（soft，headless execCommand 可能不支持）。
 *  10) 未闭合 BBCode 容错（soft）：[b]未闭合 按纯文本显示。
 *  11) 全程 console error/pageerror 为空。
 *
 * 选择器基线（已按 D7d 回退后源码适配：左只读预览 / 右代码，textarea 始终可见，无 tab）：
 *   [data-note-page]/[data-note-editor]/[data-note-split]/[data-note-preview-pane]/[data-note-code-pane]/
 *   [data-note-list]/[data-note-item]（data-note-id、aria-current）/[data-note-status]/[data-word-count]；
 *   input[aria-label="笔记标题"]、textarea[aria-label="笔记正文"]（始终可见）、[data-bbcode-preview]（只读渲染）；
 *   aria-label：新建笔记 / 搜索笔记 / 清空搜索 / 添加笔记标签 / 置顶笔记 / 取消置顶 / 删除笔记 /
 *   重试保存 / 撤销 / 重做 / 粗体 / 无序列表 / 上传图片 / 选择图片文件；
 *   筛选 [data-note-filter="all"|"pinned"]；标签 [data-note-filter="tag"][data-note-filter-value="函数"]；
 *   工具栏 [data-bbcode-action]（bold / list-ul / image / undo / redo 等）；
 *   删除确认「删除这条笔记？」→「确认删除」→ 跳 /#/note；置顶项 Pin aria-label="已置顶"。
 *   流程：全标签/工具栏断言直接写 textarea；预览断言与图片回到 [data-bbcode-preview] 内。
 *
 * 用法：
 *   node scripts/verify-d7.mjs
 *
 * 产物（均在 artifacts/）：
 *   d7-empty.png d7-preview.png d7-toolbar.png d7-image.png d7-persisted.png d7-list.png
 *   verify-report-d7.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/j-*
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
const FIXTURE_PNG = path.join(ARTIFACTS, 'fixtures', 'd2-test.png')
for (const dir of [ARTIFACTS, FAILURES, TMP_DIR]) mkdirSync(dir, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const CHROME = DEFAULT_CHROME
const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const NOTE_URL = `${BASE}/#/note`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'

const NOTE_TITLE = 'D7 图文笔记'
const SECOND_TITLE = '第二篇'
const NOTE_TAG = '函数'
const BBCode_FULL = [
  '[h1]一级标题[/h1][b]粗体[/b] [i]斜体[/i] [u]下划线[/u] [s]删除线[/s]',
  '[color=#C2571F]橙色文字[/color] [bg=#F6E7DC]底色[/bg] [size=6]大字[/size]',
  '[center]居中段落[/center]',
  '[list][*]无序一[*]无序二[/list][list=1][*]有序一[*]有序二[/list]',
  '[quote]引用内容[/quote]',
  '[code]const a = 1 < 2;[/code]',
  '[hr]',
  '[url=https://example.com]示例链接[/url]',
  '[math]E=mc^2[/math]',
  '[math=block]\\int_0^1 x^2 dx[/math=block]',
  '[table][tr][td]表头A[/td][td]表头B[/td][/tr][tr][td]1[/td][td]2[/td][/tr][/table]',
  '[spoiler]隐藏答案[/spoiler]',
  '[foo]未知标签[/foo]',
].join('\n')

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
 * D7 UI 选择器（task-34 约定；待「D7 已集成」后按源码定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  notePage: () => page.locator('[data-note-page]'),
  noteList: () => page.locator('[data-note-list]'),
  noteItems: () => page.locator('[data-note-item]'),
  newNoteButton: () => [page.locator('button[aria-label="新建笔记"]')],
  titleInput: () => page.locator('input[aria-label="笔记标题"]'),
  bodyInput: () => page.locator('textarea[aria-label="笔记正文"]'),
  previewTab: () => page.locator('button[data-bbcode-tab="preview"]'),
  codeTab: () => page.locator('button[data-bbcode-tab="code"]'),
  /** D7d 回退后：预览为只读 [data-bbcode-preview]（BBCodeView），代码 textarea 始终可见 */
  preview: () => page.locator('[data-bbcode-preview]'),
  split: () => page.locator('[data-note-split]'),
  previewPane: () => page.locator('[data-note-preview-pane]'),
  codePane: () => page.locator('[data-note-code-pane]'),
  status: () => page.locator('[data-note-status]'),
  wordCount: () => page.locator('[data-word-count]'),
  searchInput: () => page.locator('input[aria-label="搜索笔记"]'),
  tagInput: () => page.locator('input[aria-label="添加笔记标签"]'),
  pinButton: () => [
    page.locator('button[aria-label="置顶笔记"]'),
    page.locator('button[aria-label="取消置顶"]'),
  ],
  deleteButton: () => [page.locator('button[aria-label="删除笔记"]')],
  confirmDelete: () => [
    page.getByRole('button', { name: '确认删除', exact: true }),
    page.getByRole('button', { name: '删除', exact: true }),
  ],
  toolbar: (label) => [page.locator(`button[aria-label="${label}"]`)],
  uploadButton: () => [page.locator('button[aria-label="上传图片"]')],
  fileInput: () => page.locator('input[type="file"][aria-label="选择图片文件"]'),
  undoButton: () => [page.locator('button[aria-label="撤销"]')],
  redoButton: () => [page.locator('button[aria-label="重做"]')],
  emptyNotes: () => [page.getByText('还没有笔记', { exact: true })],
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

async function findVisibleOrNull(locators, { timeout = 3000 } = {}) {
  try {
    return await findVisible(locators, { timeout })
  } catch {
    return null
  }
}

async function waitForNotVisible(locator, { timeout = 10000, label = '' } = {}) {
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

async function bodyText() {
  return page.evaluate(() => document.body?.innerText || '')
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

async function waitToast(stepName, regex, { timeout = 8000, soft = false } = {}) {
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

/** 等待 hash 从 prev 变为新笔记地址（新建笔记时旧地址也匹配 /#/note/<id>，必须比较前后值） */
async function waitHashChanged(prev, timeout = 20000) {
  const deadline = Date.now() + timeout
  let hash = prev
  while (Date.now() < deadline) {
    hash = await currentHash()
    if (hash !== prev && /#\/note\/[^/]+$/.test(hash)) return hash
    await page.waitForTimeout(120)
  }
  throw new StepFailure(`新建笔记后 URL 未变化，仍为「${prev}」`)
}

async function waitNoteItems(count, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout
  let actual = -1
  while (Date.now() < deadline) {
    actual = await UI.noteItems().count()
    if (actual === count) return actual
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`笔记列表数量应为 ${count}，实际 ${actual}`)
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

/* D7 增强：预览 / 代码 tab 切换 */
async function switchTab(tab) {
  const loc = tab === 'code' ? UI.codeTab() : UI.previewTab()
  const btn = await findVisible([loc], { timeout: 8000, label: `${tab === 'code' ? '代码' : '预览'} tab` })
  await btn.click()
  await page.waitForTimeout(500)
}

async function tabSelected(tab) {
  const loc = tab === 'code' ? UI.codeTab() : UI.previewTab()
  const el = await findVisibleOrNull([loc], { timeout: 3000 })
  return el ? (await el.getAttribute('aria-selected')) === 'true' : false
}

/* -------------------------------- 列表 / 筛选 helper -------------------------------- */

async function clickNoteFilter(filter, tagValue) {
  const candidates = tagValue
    ? [
        page.locator(`[data-note-filter="tag"][data-note-filter-value="${tagValue}"]`),
        page.getByRole('button', { name: new RegExp(`^${tagValue}`) }),
      ]
    : [page.locator(`[data-note-filter="${filter}"]`)]
  const btn = await findVisible(candidates, { timeout: 6000, label: `笔记筛选 ${filter}${tagValue ? `=${tagValue}` : ''}` })
  await btn.click()
  await page.waitForTimeout(450)
}

async function selectNoteByText(text) {
  const item = await findVisible(
    [UI.noteItems().filter({ hasText: text })],
    { timeout: 8000, label: `笔记列表项「${text}」` },
  )
  await item.click()
  await page.waitForTimeout(600)
}

/* -------------------------------- 预览断言 helper -------------------------------- */

async function assertPreviewTag(stepName, label, locator, expectedText) {
  const count = await locator.count()
  const ok = count > 0
  let detail = `${count} 个`
  if (ok && expectedText) {
    const text = (await locator.first().innerText()).replace(/\s+/g, ' ').trim()
    detail = `${count} 个，文本「${text.slice(0, 40)}」`
    check(stepName, label, text.includes(expectedText), detail)
    return
  }
  check(stepName, label, ok, detail)
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `j-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      hash: location.hash,
      title: document.title,
      bodyText: (document.body?.innerText || '').slice(0, 4000),
      notePage: !!document.querySelector('[data-note-page]'),
      noteItems: [...document.querySelectorAll('[data-note-item]')].slice(0, 30).map((el) => ({
        id: el.getAttribute('data-note-id'),
        current: el.getAttribute('aria-current'),
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      })),
      noteStatus: document.querySelector('[data-note-status]')?.innerText ?? null,
      wordCount: document.querySelector('[data-word-count]')?.innerText ?? null,
      previewHtml: (document.querySelector('[data-bbcode-preview]')?.innerHTML || '').slice(0, 5000),
      previewText: (document.querySelector('[data-bbcode-preview]')?.innerText || '').slice(0, 2000),
      tabs: [...document.querySelectorAll('[data-bbcode-tab]')].map((el) => ({
        tab: el.getAttribute('data-bbcode-tab'),
        selected: el.getAttribute('aria-selected'),
      })),
      buttons: [...document.querySelectorAll('button')].slice(0, 200).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        ariaLabel: b.getAttribute('aria-label'),
        dataAction: b.getAttribute('data-bbcode-action'),
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.disabled,
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input,textarea,select')].slice(0, 70).map((i) => ({
        tag: i.tagName.toLowerCase(),
        type: i.getAttribute('type'),
        ariaLabel: i.getAttribute('aria-label'),
        value: (i.value || '').slice(0, 400),
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => ({
        label: d.getAttribute('aria-label'),
        text: (d.innerText || '').slice(0, 600),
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
 * 验收链路（已按 D7d 回退后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 新建笔记（标题/正文/预览可见）',
    async () => {
      await gotoWithRetry(NOTE_URL)
      await findVisible([UI.notePage()], { timeout: 15000, label: '笔记页 [data-note-page]' })
      // 首次启动会预置一条「欢迎来到 V书桌」示例笔记，因此不要求空态；
      // 只要列表与新建入口可见即可（后面会造成列表计数包含示例笔记）。
      await findVisible([UI.noteList()], { timeout: 10000, label: '笔记列表 [data-note-list]' })
      check('new-note', '笔记页与列表可见（含预置示例笔记）', true)
      const newBtn = await findVisible(UI.newNoteButton(), { timeout: 8000, label: '「新建笔记」按钮' })
      await newBtn.click()
      await waitHashRegex(/#\/note\/[^/]+$/, 20000)
      await findVisible([UI.titleInput()], { timeout: 12000, label: '笔记标题 input' })
      // D7d 回退后：左只读预览 / 右代码，textarea 始终可见，无预览/代码 tab
      await findVisible([UI.split()], { timeout: 10000, label: '双栏 [data-note-split]' })
      await findVisible([UI.preview()], { timeout: 8000, label: '只读预览 [data-bbcode-preview]' })
      await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
      check('new-note', '双栏布局 + 只读预览 + 代码 textarea 可见', true)
      const tabCount = await page.locator('[data-bbcode-tab]').count()
      check('new-note', '不存在 [data-bbcode-tab] 选项卡', tabCount === 0, `${tabCount} 个`)
      check('new-note', `新建后进入 /#/note/<id>（${await currentHash()}）`, true)
      await shot('d7-empty.png', '新建笔记（左预览/右代码）')
      return {}
    },
  ],
  [
    '2. 填标题与全标签 BBCode',
    async () => {
      const title = await findVisible([UI.titleInput()], { timeout: 8000, label: '笔记标题 input' })
      await title.fill(NOTE_TITLE)
      const body = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
      await body.fill(BBCode_FULL)
      await page.waitForTimeout(600)
      await waitPreviewReady()
      check('fill', '标题与全标签 BBCode 已填入', true)
      return { title: NOTE_TITLE }
    },
  ],
  [
    '3. 预览渲染断言（全标签 / KaTeX / 表格 / 折叠 / 未知标签）',
    async () => {
      const preview = await findVisible([UI.preview()], { timeout: 10000, label: '只读预览 [data-bbcode-preview]' })
      const previewText = (await preview.innerText()).replace(/\s+/g, ' ').trim()

      await assertPreviewTag('preview', 'h1 一级标题', preview.locator('h1'), '一级标题')
      await assertPreviewTag('preview', 'strong 粗体', preview.locator('strong'), '粗体')
      await assertPreviewTag('preview', 'em 斜体', preview.locator('em'), '斜体')
      await assertPreviewTag('preview', 'u 下划线', preview.locator('u'), '下划线')
      await assertPreviewTag('preview', 's/删除线', preview.locator('s, del'), '删除线')
      const colorCount = await preview
        .locator('[style*="rgb(194, 87, 31)"], [style*="#C2571F"], [style*="194, 87, 31"]')
        .count()
      check('preview', 'color 橙色文字样式', colorCount > 0, `${colorCount} 个`)
      const bgCount = await preview
        .locator('[style*="rgb(246, 231, 220)"], [style*="#F6E7DC"], [style*="246, 231, 220"]')
        .count()
      check('preview', 'bg 底色样式', bgCount > 0, `${bgCount} 个`)
      const sizeCount = await preview.locator('[style*="font-size"]').count()
      check('preview', 'size=6 字号样式', sizeCount > 0, `${sizeCount} 个`)
      const centerCount = await preview.locator('[style*="text-align"]').count()
      check('preview', 'center 居中样式', centerCount > 0, `${centerCount} 个`)
      check('preview', '居中段落文本', previewText.includes('居中段落'))

      check('preview', 'ul 2 个 li', (await preview.locator('ul li').count()) === 2, String(await preview.locator('ul li').count()))
      check('preview', 'ol 2 个 li', (await preview.locator('ol li').count()) === 2, String(await preview.locator('ol li').count()))
      await assertPreviewTag('preview', 'blockquote 引用', preview.locator('blockquote'), '引用内容')
      const codeText = (await preview.locator('pre').first().innerText()).replace(/\s+/g, ' ').trim()
      check('preview', 'code 原文未被解析（含 1 < 2）', codeText.includes('1 < 2'), codeText.slice(0, 80))
      check('preview', 'hr 分割线', (await preview.locator('hr').count()) >= 1)
      await assertPreviewTag('preview', '链接 a[href]', preview.locator('a[href="https://example.com"]'), '示例链接')
      const katexCount = await preview.locator('.katex').count()
      check('preview', 'KaTeX 公式 ≥2', katexCount >= 2, `${katexCount} 个`)
      await assertPreviewTag('preview', '表格 th 表头A', preview.locator('table th'), '表头A')
      check('preview', '表格 td 单元格 ≥2', (await preview.locator('table td').count()) >= 2, String(await preview.locator('table td').count()))
      check('preview', 'details/summary 折叠', (await preview.locator('details').count()) >= 1)
      const summary = await findVisibleOrNull([preview.locator('summary')], { timeout: 3000 })
      if (summary) {
        await summary.click()
        await page.waitForTimeout(400)
        const detailsText = (await preview.locator('details').first().innerText()).replace(/\s+/g, ' ').trim()
        check('preview', '点击 summary 后显示「隐藏答案」', detailsText.includes('隐藏答案'), detailsText.slice(0, 80))
      }
      check('preview', '未知标签原样出现 [foo]', previewText.includes('[foo]'), previewText.slice(0, 120))
      await shot('d7-preview.png', 'BBCode 全标签预览')
      return { previewText }
    },
  ],
  [
    '4. 工具栏：粗体 / 无序列表插入',
    async () => {
      // D7d 回退后：代码 textarea 始终可见，工具栏直接断言 textarea value
      const body = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
      await body.fill('')
      const bold = await findVisible(UI.toolbar('粗体'), { timeout: 6000, label: '「粗体」工具按钮' })
      await bold.click()
      await page.waitForTimeout(400)
      const afterBold = await body.inputValue()
      check('toolbar', '点「粗体」插入 [b][/b]', /\[b\][\s\S]*\[\/b\]/.test(afterBold), afterBold.slice(0, 80))

      const listBtn = await findVisibleOrNull(
        [
          page.locator('button[data-bbcode-action="list-ul"]'),
          page.locator('button[data-bbcode-action="list"]'),
          page.locator('button[aria-label="无序列表"]'),
        ],
        { timeout: 4000 },
      )
      if (listBtn) {
        await listBtn.click()
        await page.waitForTimeout(400)
        const afterList = await body.inputValue()
        check('toolbar', '点「无序列表」插入 [list]', /\[list\]/.test(afterList), afterList.slice(0, 120))
      } else {
        checkSoft('toolbar', '未找到无序列表工具按钮', false)
      }
      // 恢复全标签正文，供后续图片 / 持久化断言
      await body.fill(BBCode_FULL)
      await page.waitForTimeout(600)
      await waitPreviewReady()
      await shot('d7-toolbar.png', '工具栏插入测试')
      return { afterBold }
    },
  ],
  [
    '5. 上传图片（fixtures png → blob 预览）',
    async () => {
      // D7d 回退后：图片插入代码，断言只读预览 [data-bbcode-preview] 内 img
      const upload = await findVisible(UI.uploadButton(), { timeout: 8000, label: '「上传图片」按钮' })
      const chooserPromise = page.waitForEvent('filechooser', { timeout: 4000 }).catch(() => null)
      await upload.click()
      const chooser = await chooserPromise
      if (chooser) {
        await chooser.setFiles(FIXTURE_PNG)
      } else {
        const fileInput = await findVisible([UI.fileInput()], { timeout: 8000, label: '选择图片文件 input' })
        await fileInput.setInputFiles(FIXTURE_PNG)
      }
      const deadline = Date.now() + 15000
      let imgCount = 0
      while (Date.now() < deadline) {
        imgCount = await page.locator('[data-bbcode-preview] img[src^="blob:"]').count()
        if (imgCount > 0) break
        await page.waitForTimeout(250)
      }
      check('image', '预览出现 blob 图片', imgCount > 0, `${imgCount} 张`)
      const body = await findVisible([UI.bodyInput()], { timeout: 6000 })
      const value = await body.inputValue()
      check('image', '正文含 [img]', /\[img[^\]]*\]/.test(value), value.slice(-160))
      await shot('d7-image.png', '上传图片后的预览')
      return { imgCount }
    },
  ],
  [
    '6. 自动保存 + reload 持久化（含公式与图片）',
    async () => {
      const statusText = await waitSaved()
      check('persist', '[data-note-status] 显示「已保存」', true, statusText)
      await page.waitForTimeout(400)
      const beforeHash = await currentHash()
      const beforeTitle = await (await findVisible([UI.titleInput()], { timeout: 6000 })).inputValue()
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.notePage()], { timeout: 15000, label: '刷新后的笔记页' })
      await waitHashRegex(/#\/note\/[^/]+$/, 12000)
      await page.waitForTimeout(1200)
      const titleAfter = await (await findVisible([UI.titleInput()], { timeout: 8000 })).inputValue()
      check('persist', `刷新后标题仍为「${NOTE_TITLE}」`, titleAfter === NOTE_TITLE, titleAfter)
      const bodyAfter = await (await findVisible([UI.bodyInput()], { timeout: 8000 })).inputValue()
      check('persist', '刷新后正文仍含 [math] 与 [img]', /\[math[^\]]*\]/.test(bodyAfter) && /\[img[^\]]*\]/.test(bodyAfter), bodyAfter.slice(-120))
      await waitPreviewReady()
      const deadline = Date.now() + 15000
      let imgCount = 0
      while (Date.now() < deadline) {
        imgCount = await page.locator('[data-bbcode-preview] img[src^="blob:"]').count()
        if (imgCount > 0) break
        await page.waitForTimeout(250)
      }
      check('persist', '刷新后预览图片重新渲染（blob URL）', imgCount > 0, `${imgCount} 张`)
      await shot('d7-persisted.png', '刷新后持久化的笔记')
      return { beforeHash, titleAfter, imgCount }
    },
  ],
  [
    '7. 标签 / 新建第二条 / 搜索 / 标签筛选 / 置顶',
    async () => {
      const tagInput = await findVisible([UI.tagInput()], { timeout: 8000, label: '添加笔记标签 input' })
      await tagInput.fill(NOTE_TAG)
      await tagInput.press('Enter')
      await waitSaved()

      const newBtn = await findVisible(UI.newNoteButton(), { timeout: 8000, label: '「新建笔记」按钮' })
      const beforeNewHash = await currentHash()
      await newBtn.click()
      await waitHashChanged(beforeNewHash)
      const title2 = await findVisible([UI.titleInput()], { timeout: 8000 })
      await title2.fill(SECOND_TITLE)
      await waitSaved()
      await waitNoteItems(3) // 预置示例笔记 + 新建的两条
      check('list', '新建第二条后列表 3 条（含预置示例笔记）', true)

      const search = await findVisible([UI.searchInput()], { timeout: 8000, label: '搜索笔记 input' })
      await search.fill('D7')
      await waitNoteItems(1)
      check('list', '搜索「D7」→ 1 条', true)
      await search.fill('')
      await clickNoteFilter('all')
      await waitNoteItems(3)

      await clickNoteFilter('tag', NOTE_TAG)
      await waitNoteItems(1)
      check('list', `标签「${NOTE_TAG}」筛选 → 1 条`, true)
      await clickNoteFilter('all')
      await waitNoteItems(3)

      await selectNoteByText(NOTE_TITLE)
      const pin = await findVisible(UI.pinButton(), { timeout: 6000, label: '「置顶笔记」按钮' })
      await pin.click()
      await page.waitForTimeout(900)
      const firstItemText = (await UI.noteItems().first().innerText()).replace(/\s+/g, ' ').trim()
      check('list', '置顶后列表首项为置顶笔记', firstItemText.includes(NOTE_TITLE), firstItemText.slice(0, 120))
      const pinnedIconCount = await UI.noteItems().first().locator('[aria-label="已置顶"]').count()
      check('list', '置顶项显示 Pin 图标（aria-label=已置顶）', pinnedIconCount >= 1, `${pinnedIconCount} 个`)
      await shot('d7-list.png', '列表标签/搜索/置顶')
      return { firstItemText }
    },
  ],
  [
    '8. 删除第二条笔记',
    async () => {
      await selectNoteByText(SECOND_TITLE)
      const del = await findVisible(UI.deleteButton(), { timeout: 8000, label: '「删除笔记」按钮' })
      await del.click()
      const confirm = await findVisible(UI.confirmDelete(), { timeout: 8000, label: '删除确认按钮' })
      await confirm.click()
      await page.waitForTimeout(1200)
      await waitNoteItems(2)
      check('delete', '删除第二条后列表 2 条（预置示例笔记 + D7 图文笔记）', true)
      return {}
    },
  ],
  [
    '9. 撤销 / 重做（soft）',
    async () => {
      await selectNoteByText(NOTE_TITLE)
      const body = await findVisible([UI.bodyInput()], { timeout: 8000 })
      await body.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type('撤销测试')
      await page.waitForTimeout(400)
      const typedValue = await body.inputValue()
      const undo = await findVisibleOrNull(UI.undoButton(), { timeout: 3000 })
      if (!undo) {
        checkSoft('undo', '未找到「撤销」按钮', false)
      } else {
        await undo.click()
        await page.waitForTimeout(500)
        const afterUndo = await body.inputValue()
        checkSoft('undo', '撤销后内容发生变化', afterUndo !== typedValue, `before=${typedValue.slice(-20)} after=${afterUndo.slice(-20)}`)
        const redo = await findVisibleOrNull(UI.redoButton(), { timeout: 3000 })
        if (redo) {
          await redo.click()
          await page.waitForTimeout(500)
          const afterRedo = await body.inputValue()
          checkSoft('undo', '重做后内容恢复', afterRedo === typedValue, `after=${afterRedo.slice(-20)}`)
        } else {
          checkSoft('undo', '未找到「重做」按钮', false)
        }
        await shot('d7-undo.png', '撤销/重做')
      }
      return {}
    },
  ],
  [
    '10. 未闭合 BBCode 容错（soft）',
    async () => {
      const body = await findVisible([UI.bodyInput()], { timeout: 8000 })
      await body.fill('[b]未闭合')
      await page.waitForTimeout(600)
      const previewText = (await (await findVisible([UI.preview()], { timeout: 8000 })).innerText()).replace(/\s+/g, ' ').trim()
      checkSoft('tolerance', '未闭合 [b] 按纯文本显示', previewText.includes('[b]未闭合'), previewText.slice(0, 120))
      return { previewText }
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
  phase: 'D7（笔记本）',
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d7.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d7.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D7 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
