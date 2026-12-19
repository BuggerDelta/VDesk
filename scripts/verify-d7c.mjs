#!/usr/bin/env node
/**
 * VDesk D7c 验收脚本 —— 笔记本富文本化：行内样式部分拆分 / 再次应用取消 / 同名标签不嵌套
 *
 * 覆盖（代码模式 + 预览模式）：
 *   1) 部分选中颜色拆分：[color=a]texttext[/color] 选中后半段 → [color=a]text[/color][color=b]text[/color]
 *   2) 部分加粗拆分：[b]abcdef[/b] 选中 cd → [b]ab[/b]cd[b]ef[/b]
 *   3) 再次应用取消 / 重新应用：ab[b]cd[/b]ef 选中 cd 点粗体 → abcdef；再点 → ab[b]cd[/b]ef
 *   4) 连续应用不嵌套：连续加粗 4 次 / 连续换色 3 次 → 无 [b][b]、仅 1 个 [color=
 *   5) 字号部分拆分：[size=5]abcdef[/size] 选中 cd 改 3 → 拆分为 5/3/5
 *   6) 跨颜色边界拆分：[color=A]ab[/color][color=B]cd[/color] 选中 bc 设 C → A:a / C:bc / B:d
 *   7) 删除线 / 斜体部分拆分与取消
 *   8) 同名嵌套清理：[b][b]x[/b][/b] 点一次粗体后不含 [b][b]
 *   9) 代码应用样式后预览只读渲染（strong / 颜色 span；预览不可编辑）
 *  10) 全程 console error/pageerror 为空。
 *
 * 选择器基线（D7d 回退后：代码 textarea 常显、预览只读 [data-bbcode-preview]；富文本规则不变）：
 *   textarea[aria-label="笔记正文"]、button[aria-label="粗体"|"斜体"|"删除线"|"文字颜色"]、
 *   [data-color-hex="#XXXXXX"]、select[aria-label="字号"]、select[aria-label="字体"]、[data-note-status]、
 *   [data-bbcode-preview]（只读 BBCodeView）。
 *   行内样式全部在代码 textarea 上走 core applyInlineStyle；应用后 textarea.value 可立即断言精确结果。
 *
 * 用法：
 *   node scripts/verify-d7c.mjs
 *
 * 产物（均在 artifacts/）：
 *   d7c-color-split.png d7c-bold-split.png d7c-cross-color.png
 *   d7c-preview-bold.png d7c-preview-color.png
 *   verify-report-d7c.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/l-*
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

const NOTE_TITLE = 'D7c 富文本化'
const OLD_COLOR = '#aaaaaa' // 源码初始颜色（色板已含）
const NEW_COLOR = '#bbbbbb' // 部分拆分目标色（色板已含）
const CROSS_LEFT = '#111'
const CROSS_RIGHT = '#222'
const CROSS_TARGET = '#333'
const LAST_COLOR = '#333' // 连续换色最后一次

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
 * D7c UI 选择器（沿用 D7b；待「富文本化已集成」后按源码定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  notePage: () => page.locator('[data-note-page]'),
  noteEditor: () => page.locator('[data-note-editor]'),
  newNoteButton: () => [page.locator('button[aria-label="新建笔记"]')],
  titleInput: () => page.locator('input[aria-label="笔记标题"]'),
  bodyInput: () => page.locator('textarea[aria-label="笔记正文"]'),
  status: () => page.locator('[data-note-status]'),
  previewTab: () => page.locator('button[data-bbcode-tab="preview"]'),
  codeTab: () => page.locator('button[data-bbcode-tab="code"]'),
  editable: () => page.locator('[data-bbcode-editable]'),
  boldButton: () => [page.locator('button[aria-label="粗体"]')],
  italicButton: () => [page.locator('button[aria-label="斜体"]')],
  strikeButton: () => [page.locator('button[aria-label="删除线"]')],
  colorButton: () => [page.locator('button[aria-label="文字颜色"]')],
  sizeSelect: () => [page.locator('select[aria-label="字号"]')],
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

async function findVisibleOrNull(locators, { timeout = 2000 } = {}) {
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

/* -------------------------------- 代码模式 helper -------------------------------- */

async function setCode(source) {
  const ta = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
  await ta.fill(source)
  await page.waitForTimeout(450)
}

async function readCode() {
  const ta = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
  return ta.inputValue()
}

/** 在 textarea 源码中选中第 occurrence 次出现的 needle（0 起） */
async function selectCode(needle, occurrence = 0) {
  const result = await page.evaluate(
    ({ text, index }) => {
      const ta = document.querySelector('textarea[aria-label="笔记正文"]')
      if (!ta) return { ok: false, error: 'no textarea' }
      let at = -1
      let endAt = -1
      let from = 0
      let rawOk = true
      for (let i = 0; i <= index; i++) {
        at = ta.value.indexOf(text, from)
        if (at < 0) {
          rawOk = false
          break
        }
        from = at + text.length
      }
      if (rawOk) {
        endAt = at + text.length
      } else {
        // 选中的文字跨 BBCode 标签（如 [color]ab[/color][color]cd[/color] 中的「bc」）：
        // 先去掉标签得到纯文本，再按纯文本偏移映射回源码位置。
        const src = ta.value
        const chars = []
        const map = []
        let i = 0
        while (i < src.length) {
          if (src[i] === '[') {
            const m = /^\[\/?[a-zA-Z*][^\]]*\]/.exec(src.slice(i))
            if (m) {
              i += m[0].length
              continue
            }
          }
          chars.push(src[i])
          map.push(i)
          i += 1
        }
        const plain = chars.join('')
        let p = -1
        let plainFrom = 0
        for (let k = 0; k <= index; k++) {
          p = plain.indexOf(text, plainFrom)
          if (p < 0) return { ok: false, error: `occurrence ${index} not found (raw/plain)` }
          plainFrom = p + text.length
        }
        at = map[p]
        endAt = map[p + text.length - 1] + 1
      }
      ta.focus()
      ta.setSelectionRange(at, endAt)
      ta.dispatchEvent(new Event('select', { bubbles: true }))
      return { ok: true, start: at, end: at + text.length }
    },
    { text: needle, index: occurrence },
  )
  if (!result.ok) throw new StepFailure(`代码选区失败「${needle}」#${occurrence}：${result.error}`)
  await page.waitForTimeout(200)
  return result
}

async function clickBold() {
  const btn = await findVisible(UI.boldButton(), { timeout: 6000, label: '「粗体」按钮' })
  await btn.click()
  await page.waitForTimeout(450)
}

async function clickItalic() {
  const btn = await findVisible(UI.italicButton(), { timeout: 6000, label: '「斜体」按钮' })
  await btn.click()
  await page.waitForTimeout(450)
}

async function clickStrike() {
  const btn = await findVisible(UI.strikeButton(), { timeout: 6000, label: '「删除线」按钮' })
  await btn.click()
  await page.waitForTimeout(450)
}

/** 点「文字颜色」→ 选 data-color-hex（色板预设色） */
async function pickColor(hex) {
  const colorBtn = await findVisible(UI.colorButton(), { timeout: 8000, label: '「文字颜色」按钮' })
  await colorBtn.click()
  await page.waitForTimeout(350)
  const item = await findVisible(
    [
      page.locator(`[data-color-hex="${hex}"]`),
      page.locator(`[data-color-hex="${hex.toUpperCase()}"]`),
      page.locator(`[data-color-hex="${hex.toLowerCase()}"]`),
    ],
    { timeout: 6000, label: `色板项 ${hex}` },
  )
  await item.click()
  await page.waitForTimeout(500)
}

async function selectSize(value) {
  const select = await findVisible(UI.sizeSelect(), { timeout: 8000, label: '字号 select' })
  await select.selectOption(String(value))
  await page.waitForTimeout(500)
}

/* -------------------------------- 预览模式 helper -------------------------------- */

/** 在可编辑预览中选中第 occurrence 次出现的文本（跨文本节点按字符偏移定位） */
async function selectPreview(needle, occurrence = 0) {
  const result = await page.evaluate(
    ({ text, index }) => {
      const root = document.querySelector('[data-bbcode-editable]')
      if (!root) return { ok: false, error: 'no editable' }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      const nodes = []
      let full = ''
      let node
      while ((node = walker.nextNode())) {
        const value = node.nodeValue || ''
        nodes.push({ node, start: full.length, end: full.length + value.length })
        full += value
      }
      let at = -1
      let from = 0
      for (let i = 0; i <= index; i++) {
        at = full.indexOf(text, from)
        if (at < 0) return { ok: false, error: `occurrence ${index} not found` }
        from = at + text.length
      }
      const end = at + text.length
      const startEntry = nodes.find((entry) => at >= entry.start && at < entry.end)
      const endEntry = nodes.find((entry) => end > entry.start && end <= entry.end)
      if (!startEntry || !endEntry) return { ok: false, error: 'no text node range' }
      const range = document.createRange()
      range.setStart(startEntry.node, at - startEntry.start)
      range.setEnd(endEntry.node, end - endEntry.start)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      root.focus()
      return { ok: true, start: at, end }
    },
    { text: needle, index: occurrence },
  )
  if (!result.ok) throw new StepFailure(`预览选区失败「${needle}」#${occurrence}：${result.error}`)
  await page.waitForTimeout(250)
  return result
}

/** 等预览重新渲染后读取可编辑区 innerText */
async function readPreviewText() {
  const el = await findVisible([UI.editable()], { timeout: 8000, label: '可编辑预览' })
  return (await el.innerText()).replace(/\s+/g, ' ').trim()
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `l-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      bodyText: (document.body?.innerText || '').slice(0, 3000),
      tabs: [...document.querySelectorAll('[data-bbcode-tab]')].map((el) => ({
        tab: el.getAttribute('data-bbcode-tab'),
        selected: el.getAttribute('aria-selected'),
      })),
      textarea: (() => {
        const ta = document.querySelector('textarea[aria-label="笔记正文"]')
        if (!ta) return null
        return {
          value: ta.value.slice(0, 1500),
          selectionStart: ta.selectionStart,
          selectionEnd: ta.selectionEnd,
          visible: !!(ta.offsetWidth || ta.offsetHeight || ta.getClientRects().length),
        }
      })(),
      editable: (() => {
        const el = document.querySelector('[data-bbcode-editable]')
        if (!el) return null
        return {
          text: (el.innerText || '').slice(0, 1200),
          html: (el.innerHTML || '').slice(0, 3000),
        }
      })(),
      colorOptions: [...document.querySelectorAll('[data-color-hex]')].map((el) => el.getAttribute('data-color-hex')),
      buttons: [...document.querySelectorAll('button')].slice(0, 160).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        ariaLabel: b.getAttribute('aria-label'),
        dataAction: b.getAttribute('data-bbcode-action'),
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      selects: [...document.querySelectorAll('select')].map((s) => ({
        ariaLabel: s.getAttribute('aria-label'),
        value: s.value,
        options: [...s.options].map((o) => o.value),
      })),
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
 * 验收链路（已按 D7c 集成后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 新建笔记（代码 textarea 常显）→ 颜色部分拆分（需求示例）',
    async () => {
      await gotoWithRetry(NOTE_URL)
      await findVisible([UI.notePage()], { timeout: 15000, label: '笔记页 [data-note-page]' })
      const newBtn = await findVisible(UI.newNoteButton(), { timeout: 8000, label: '「新建笔记」按钮' })
      await newBtn.click()
      await waitHashRegex(/#\/note\/[^/]+$/, 20000)
      await findVisible([UI.titleInput()], { timeout: 12000, label: '笔记标题 input' })
      await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
      const tabCount = await page.locator('[data-bbcode-tab]').count()
      check('setup', '代码 textarea 始终可见且无 [data-bbcode-tab]', tabCount === 0, `${tabCount} 个 tab`)

      await setCode(`[color=${OLD_COLOR}]texttext[/color]`)
      await selectCode('text', 1) // 第二个 text
      await pickColor(NEW_COLOR)
      const value = await readCode()
      const expected = `[color=${OLD_COLOR}]text[/color][color=${NEW_COLOR}]text[/color]`
      check('color-split', '颜色部分拆分精确匹配', value.trim() === expected, value.trim())
      check('color-split', '无同名 color 嵌套', !/\[color=[^\]]+\]\[color=/.test(value), value.trim())
      await shot('d7c-color-split.png', '代码模式：颜色部分拆分')
      return { value }
    },
  ],
  [
    '2. 部分加粗拆分：[b]abcdef[/b] 选中 cd',
    async () => {
      await setCode('[b]abcdef[/b]')
      await selectCode('cd')
      await clickBold()
      const value = await readCode()
      check('bold-split', '加粗部分拆分精确匹配', value.trim() === '[b]ab[/b]cd[b]ef[/b]', value.trim())
      check('bold-split', '无 [b][b] 嵌套', !/\[b\]\s*\[b\]/.test(value), value.trim())
      await shot('d7c-bold-split.png', '代码模式：加粗部分拆分')
      return { value }
    },
  ],
  [
    '3. 再次应用取消 / 重新应用：ab[b]cd[/b]ef',
    async () => {
      await setCode('ab[b]cd[/b]ef')
      await selectCode('cd')
      await clickBold()
      const afterRemove = await readCode()
      check('bold-toggle', '选中已有粗体再点粗体 = 取消（abcdef）', afterRemove.trim() === 'abcdef', afterRemove.trim())
      await selectCode('cd')
      await clickBold()
      const afterReapply = await readCode()
      check('bold-toggle', '再次点粗体 = 重新加粗（ab[b]cd[/b]ef）', afterReapply.trim() === 'ab[b]cd[/b]ef', afterReapply.trim())
      return { afterRemove, afterReapply }
    },
  ],
  [
    '4. 连续应用不嵌套（粗体 4 次 / 换色 3 次）+ 同名嵌套清理',
    async () => {
      await setCode('abcdef')
      await selectCode('cd')
      for (let i = 0; i < 4; i++) await clickBold()
      const boldValue = await readCode()
      const boldOpen = (boldValue.match(/\[b\]/g) || []).length
      check('no-nesting', '连续点粗体 4 次后 [b] 开标签 ≤1', boldOpen <= 1, `${boldOpen} 个：${boldValue.trim()}`)
      check('no-nesting', '连续点粗体后无 [b][b]', !/\[b\]\s*\[b\]/.test(boldValue), boldValue.trim())

      await setCode('abcdef')
      await selectCode('cd')
      await pickColor('#111')
      await selectCode('cd')
      await pickColor('#222')
      await selectCode('cd')
      await pickColor(LAST_COLOR)
      const colorValue = await readCode()
      const colorOpen = (colorValue.match(/\[color=/g) || []).length
      check('no-nesting', '连续换色 3 次后仅 1 个 [color=', colorOpen === 1, `${colorOpen} 个：${colorValue.trim()}`)
      check('no-nesting', `连续换色后颜色为最后一次 ${LAST_COLOR}`, colorValue.includes(`[color=${LAST_COLOR}]`), colorValue.trim())

      await setCode('[b][b]x[/b][/b]')
      await selectCode('x')
      await clickBold()
      const nested = await readCode()
      check('no-nesting', '同名嵌套 [b][b]x[/b][/b] 点一次粗体后不含 [b][b]', !/\[b\]\s*\[b\]/.test(nested), nested.trim())
      return { boldValue, colorValue, nested }
    },
  ],
  [
    '5. 字号部分拆分 / 跨颜色边界拆分',
    async () => {
      await setCode('[size=5]abcdef[/size]')
      await selectCode('cd')
      await selectSize(3)
      const sizeValue = await readCode()
      check('size-split', '字号 5→3 部分拆分精确匹配', sizeValue.trim() === '[size=5]ab[/size][size=3]cd[/size][size=5]ef[/size]', sizeValue.trim())

      await setCode(`[color=${CROSS_LEFT}]ab[/color][color=${CROSS_RIGHT}]cd[/color]`)
      await selectCode('bc')
      await pickColor(CROSS_TARGET)
      const crossValue = await readCode()
      const crossExpected = `[color=${CROSS_LEFT}]a[/color][color=${CROSS_TARGET}]bc[/color][color=${CROSS_RIGHT}]d[/color]`
      check('cross-color', '跨颜色边界拆分精确匹配', crossValue.trim() === crossExpected, crossValue.trim())
      await shot('d7c-cross-color.png', '代码模式：跨颜色边界拆分')
      return { sizeValue, crossValue }
    },
  ],
  [
    '6. 删除线 / 斜体部分拆分与取消',
    async () => {
      await setCode('[i]abcdef[/i]')
      await selectCode('cd')
      await clickItalic()
      const italicSplit = await readCode()
      check('italic-split', '斜体部分拆分精确匹配', italicSplit.trim() === '[i]ab[/i]cd[i]ef[/i]', italicSplit.trim())

      await setCode('[s]abcdef[/s]')
      await selectCode('cd')
      await clickStrike()
      const strikeSplit = await readCode()
      check('strike-split', '删除线部分拆分精确匹配', strikeSplit.trim() === '[s]ab[/s]cd[s]ef[/s]', strikeSplit.trim())

      await setCode('ab[i]cd[/i]ef')
      await selectCode('cd')
      await clickItalic()
      const italicRemoved = await readCode()
      check('italic-split', '斜体再次应用 = 取消（abcdef）', italicRemoved.trim() === 'abcdef', italicRemoved.trim())
      return { italicSplit, strikeSplit, italicRemoved }
    },
  ],
  [
    '7. 代码加粗 → 预览只读渲染 strong',
    async () => {
      await setCode('[b]预览粗体[/b]')
      await page.waitForTimeout(700)
      const preview = await findVisible([page.locator('[data-bbcode-preview]')], { timeout: 8000, label: '只读预览' })
      const previewText = (await preview.innerText()).replace(/\s+/g, ' ').trim()
      check('preview-readonly', '预览出现「预览粗体」', previewText.includes('预览粗体'), previewText.slice(0, 120))
      const strongCount = await preview.locator('strong, b').filter({ hasText: '预览粗体' }).count()
      check('preview-readonly', '预览中「预览粗体」为 strong', strongCount > 0, `${strongCount} 个`)
      const editableAttr = await preview.getAttribute('contenteditable')
      check('preview-readonly', '预览不是 contentEditable', editableAttr === null || editableAttr === 'false', editableAttr ?? '(无)')
      await shot('d7c-preview-bold.png', '代码加粗 → 预览只读渲染')
      return { previewText }
    },
  ],
  [
    '8. 代码颜色 → 预览只读渲染颜色 span',
    async () => {
      await setCode(`[color=${NEW_COLOR}]预览颜色[/color]`)
      await page.waitForTimeout(700)
      const preview = await findVisible([page.locator('[data-bbcode-preview]')], { timeout: 8000, label: '只读预览' })
      const previewText = (await preview.innerText()).replace(/\s+/g, ' ').trim()
      check('preview-readonly', '预览出现「预览颜色」', previewText.includes('预览颜色'), previewText.slice(0, 120))
      const colorCount = await preview
        .locator('[style*="rgb(187, 187, 187)"], [style*="#bbbbbb"], [style*="187, 187, 187"]')
        .count()
      check('preview-readonly', `预览颜色 span 为 ${NEW_COLOR}`, colorCount > 0, `${colorCount} 个`)
      const editableAttr = await preview.getAttribute('contenteditable')
      check('preview-readonly', '预览仍非 contentEditable（不可编辑）', editableAttr === null || editableAttr === 'false', editableAttr ?? '(无)')
      await shot('d7c-preview-color.png', '代码颜色 → 预览只读渲染')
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
  phase: 'D7c（富文本化：部分拆分 / 取消 / 去嵌套）',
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d7c.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d7c.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D7c 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
