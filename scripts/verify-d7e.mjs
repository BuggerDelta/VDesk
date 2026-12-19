#!/usr/bin/env node
/**
 * VDesk D7e 验收脚本 —— 行内样式选区 off-by-one 回归
 *
 * 缺陷（D7d 后）：笔记本 #/note 右侧 BBCode 代码 textarea 是唯一编辑区。选中一段文本后
 * 点击工具条（粗体 / 文字颜色 / 字号 …）会调用 src/core/bbcode/inline.ts 的
 * applyInlineStyle，随后 el.setSelectionRange(result.start, result.end)。缺陷版本恢复选区时
 * 把选区左标记也计为 1 个纯文本字符，导致选区终点向后多出字符（选区纯文本比预期多字符）。
 *
 * 修复后选区只落在文字内容上：选中的源码恰好是原选中文字，不含任何 BBCode 标签、
 * 也不向后多选字符（跨标签选区的中间标签不可避免，本脚本用例均无此情况）。
 *
 * 覆盖用例（均断言 textarea.value 精确值 + 选区纯文本 + 选区源码不含标签 + 无多余选中字符）：
 *   A 部分加粗：abcdef 选 cd -> ab[b]cd[/b]ef，选区纯文本 cd
 *   B 再次应用取消：ab[b]cd[/b]ef 选 cd -> abcdef，选区纯文本 cd
 *   C 颜色部分拆分：[color=#aaaaaa]texttext[/color] 选第二个 text + 颜色 #bbbbbb
 *        -> [color=#aaaaaa]text[/color][color=#bbbbbb]text[/color]，选区纯文本 text
 *   D 字号部分拆分：[size=5]abcdef[/size] 选 cd + 字号 3
 *        -> [size=5]ab[/size][size=3]cd[/size][size=5]ef[/size]，选区纯文本 cd
 *   E 整段加粗：abcdef 全选 -> [b]abcdef[/b]，选区纯文本 abcdef
 *
 * 断言读取：page.evaluate 读 textarea.value / selectionStart / selectionEnd，在 Node 侧用
 * 项目约定的标签正则（形如 /\[\/?[a-zA-Z*][^\]]*\]/g）去掉选区源码中的 BBCode 标签得到纯文本再比较；
 * 点击工具条后等待约 450ms 让 React 提交受控 value 并恢复选区。
 *
 * 用法：
 *   node scripts/verify-d7e.mjs
 *   VDESK_URL=http://127.0.0.1:5173 node scripts/verify-d7e.mjs
 *   VDESK_HEADED=1 node scripts/verify-d7e.mjs
 *
 * 产物（均在 artifacts/ 下）：
 *   verify-report-d7e.json（steps / checks / shots / consoleErrors / pageErrors / meta / caseEvidence）
 *   d7e-*.png（每步一张截图）
 *   失败诊断：failures/n-*.png 与 failures/n-*.json
 *
 * 退出码：0 = 全部通过且无 console error/pageerror；1 = 存在失败项/控制台错误；
 *         2 = 浏览器启动失败。
 *
 * 边界：只读页面、只写 artifacts/ 产物；不修改 src/**。不依赖 D7c 的 [data-bbcode-tab] /
 * [data-bbcode-editable]（D7d 后预览只读，这些选择器已失效）。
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
const NOTE_URL = BASE + '/#/note'
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'
const SETTLE_MS = 450

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const requestFailures = []
const meta = {}

let browser
let page
let session
let launchError = null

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

function slug(text) {
  return String(text)
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
}

/* -------------------------------- 断言记录 -------------------------------- */

let failedCheckCount = 0

function check(step, label, ok, detail) {
  const entry = { step, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  if (!ok) failedCheckCount += 1
  let text = ''
  if (detail !== undefined && detail !== null) {
    text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  }
  log('  ' + (ok ? '✓' : '✗') + ' ' + label + (text ? '（' + text + '）' : ''))
  return entry
}

/* -------------------------------- 页面选择器 -------------------------------- */

const UI = {
  notePage: () => page.locator('[data-note-page]'),
  split: () => page.locator('[data-note-split]'),
  previewPane: () => page.locator('[data-note-preview-pane]'),
  codePane: () => page.locator('[data-note-code-pane]'),
  preview: () => page.locator('[data-bbcode-preview]'),
  newNoteButton: () => [page.locator('button[aria-label="新建笔记"]')],
  bodyInput: () => page.locator('textarea[aria-label="笔记正文"]'),
  legacyTab: () => page.locator('[data-bbcode-tab]'),
  legacyEditable: () => page.locator('[data-bbcode-editable]'),
  boldButton: () => [page.locator('button[aria-label="粗体"]')],
  colorButton: () => [page.locator('button[aria-label="文字颜色"]')],
  sizeSelect: () => [page.locator('select[aria-label="字号"]')],
}

/* -------------------------------- 通用工具 -------------------------------- */

async function findVisible(locators, options) {
  const opts = options || {}
  const timeout = opts.timeout === undefined ? 10000 : opts.timeout
  const label = opts.label || ''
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
    '未找到可见元素：' + (label || '未知目标') + (lastError ? '（最后错误：' + lastError.message + '）' : ''),
  )
}

async function currentHash() {
  return page.evaluate(() => location.hash || '')
}

async function shot(name, note) {
  try {
    await page.waitForTimeout(250)
    const abs = path.join(ARTIFACTS, name)
    await page.screenshot({ path: abs, fullPage: false })
    const entry = {
      name,
      path: rel(abs),
      note: note || null,
      url: page.url(),
      hash: await currentHash(),
      at: new Date().toISOString(),
    }
    shots.push(entry)
    log('  📸 ' + rel(abs) + '  [hash：' + entry.hash + ']')
    return rel(abs)
  } catch (err) {
    log('  📸 截图失败（' + name + '）：' + err.message)
    return null
  }
}

async function waitHashRegex(regex, timeout) {
  const limit = timeout === undefined ? 20000 : timeout
  const deadline = Date.now() + limit
  let hash = ''
  while (Date.now() < deadline) {
    hash = await currentHash()
    if (regex.test(hash)) return hash
    await page.waitForTimeout(150)
  }
  throw new StepFailure('URL hash 未匹配 ' + regex + '，实际「' + hash + '」')
}

async function gotoWithRetry(url, attempts) {
  const total = attempts === undefined ? 3 : attempts
  let lastError = null
  for (let attempt = 1; attempt <= total; attempt++) {
    log('[goto] 第 ' + attempt + '/' + total + ' 次打开 ' + url)
    try {
      const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(400)
      if (response && response.status() >= 400) throw new Error('导航返回 HTTP ' + response.status())
      await page.waitForFunction(() => (document.querySelector('#root')?.childElementCount ?? 0) > 0, null, {
        timeout: 12000,
      })
      const textLength = await page.evaluate(() => (document.body?.innerText || '').trim().length)
      if (textLength < 10) throw new Error('页面疑似白屏（body 文本长度 ' + textLength + '）')
      return { response, attempt }
    } catch (err) {
      lastError = err
      log('[goto] 失败：' + err.message)
      if (attempt < total) await page.waitForTimeout(1500)
    }
  }
  throw new StepFailure('打开页面失败（已重试 ' + total + ' 次）：' + (lastError ? lastError.message : lastError))
}

/* -------------------------------- 编辑区 helper -------------------------------- */

async function setCode(source) {
  const ta = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
  await ta.fill(source)
  await page.waitForTimeout(SETTLE_MS)
  return ta
}

/** 在 textarea 源码中选中第 occurrence 次出现的 needle（0 起；跨标签时按纯文本偏移映射） */
async function selectCode(needle, occurrence) {
  const index = occurrence === undefined ? 0 : occurrence
  const result = await page.evaluate(
    ({ text, occurrenceIndex }) => {
      const ta = document.querySelector('textarea[aria-label="笔记正文"]')
      if (!ta) return { ok: false, error: 'no textarea' }
      let at = -1
      let endAt = -1
      let from = 0
      let rawOk = true
      for (let i = 0; i <= occurrenceIndex; i++) {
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
        for (let k = 0; k <= occurrenceIndex; k++) {
          p = plain.indexOf(text, plainFrom)
          if (p < 0) {
            return { ok: false, error: 'occurrence ' + occurrenceIndex + ' of ' + text + ' not found (raw/plain)' }
          }
          plainFrom = p + text.length
        }
        at = map[p]
        endAt = map[p + text.length - 1] + 1
      }
      ta.focus()
      ta.setSelectionRange(at, endAt)
      ta.dispatchEvent(new Event('select', { bubbles: true }))
      return { ok: true, start: at, end: endAt, raw: ta.value.slice(at, endAt) }
    },
    { text: needle, occurrenceIndex: index },
  )
  if (!result.ok) throw new StepFailure('选区失败「' + needle + '」#' + index + '：' + result.error)
  await page.waitForTimeout(180)
  return result
}

async function selectAllCode() {
  const result = await page.evaluate(() => {
    const ta = document.querySelector('textarea[aria-label="笔记正文"]')
    if (!ta) return { ok: false, error: 'no textarea' }
    ta.focus()
    ta.setSelectionRange(0, ta.value.length)
    ta.dispatchEvent(new Event('select', { bubbles: true }))
    return { ok: true, start: 0, end: ta.value.length, raw: ta.value }
  })
  if (!result.ok) throw new StepFailure('全选失败：' + result.error)
  await page.waitForTimeout(180)
  return result
}

async function readState() {
  const state = await page.evaluate(() => {
    const ta = document.querySelector('textarea[aria-label="笔记正文"]')
    if (!ta) return null
    const start = ta.selectionStart ?? 0
    const end = ta.selectionEnd ?? 0
    return {
      value: ta.value,
      start,
      end,
      selectedSource: ta.value.slice(start, end),
      focused: document.activeElement === ta,
    }
  })
  if (!state) throw new StepFailure('读取 textarea 状态失败（元素不存在）')
  return state
}

const TAG_RE = /\[\/?[a-zA-Z*][^\]]*\]/g

function stripTags(text) {
  return text.replace(TAG_RE, '')
}

/* -------------------------------- 工具条 helper -------------------------------- */

async function clickBold() {
  const btn = await findVisible(UI.boldButton(), { timeout: 8000, label: '「粗体」按钮' })
  await btn.click()
  await page.waitForTimeout(SETTLE_MS)
}

async function pickColor(hex) {
  const colorBtn = await findVisible(UI.colorButton(), { timeout: 8000, label: '「文字颜色」按钮' })
  await colorBtn.click()
  await page.waitForTimeout(350)
  const item = await findVisible([page.locator('[data-color-hex="' + hex + '"]')], {
    timeout: 6000,
    label: '色板项 ' + hex,
  })
  await item.click()
  await page.waitForTimeout(SETTLE_MS)
}

async function selectSize(value) {
  const select = await findVisible(UI.sizeSelect(), { timeout: 8000, label: '字号 select' })
  await select.selectOption(String(value))
  await page.waitForTimeout(SETTLE_MS)
}

/* -------------------------------- 核心断言 -------------------------------- */

function evidenceOf(label, state, expectedValue, expectedPlain) {
  const selectedPlain = stripTags(state.selectedSource)
  return {
    label,
    expectedValue,
    actualValue: state.value,
    expectedSelectedPlain: expectedPlain,
    actualSelectedPlain: selectedPlain,
    selectionStart: state.start,
    selectionEnd: state.end,
    selectedSource: state.selectedSource,
    extraSelectedChars: selectedPlain.length - expectedPlain.length,
    focused: state.focused,
  }
}

function assertCase(stepName, label, state, expectedValue, expectedPlain) {
  const evidence = evidenceOf(label, state, expectedValue, expectedPlain)
  const valueOk = state.value === expectedValue
  check(
    stepName,
    label + '：textarea.value 精确等于「' + expectedValue + '」',
    valueOk,
    valueOk ? null : evidence,
  )
  const plainOk = evidence.actualSelectedPlain === expectedPlain
  check(
    stepName,
    label + '：选区纯文本等于「' + expectedPlain + '」',
    plainOk,
    plainOk ? null : evidence,
  )
  const noExtra = evidence.extraSelectedChars === 0
  check(
    stepName,
    label + '：无多余选中字符（多选 ' + evidence.extraSelectedChars + ' 个，应为 0）',
    noExtra,
    noExtra ? null : evidence,
  )
  const exactOk = state.selectedSource === expectedPlain
  check(
    stepName,
    label + '：选区恰好是选中文字、不含 BBCode 标签',
    exactOk,
    exactOk ? null : evidence,
  )
  return evidence
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName, fallbackShot) {
  const index = String(steps.length + 1).padStart(2, '0')
  const base = 'n-' + index + '-' + slug(stepName) + '-' + Date.now()
  let screenshot = fallbackShot || null
  try {
    await page.waitForTimeout(200)
    const abs = path.join(FAILURES, base + '.png')
    await page.screenshot({ path: abs, fullPage: true })
    screenshot = rel(abs)
    shots.push({
      name: base + '.png',
      path: screenshot,
      note: '失败诊断：' + stepName,
      url: page.url(),
      hash: await currentHash(),
      at: new Date().toISOString(),
      failure: true,
    })
  } catch (err) {
    log('  🧭 失败诊断截图失败：' + err.message)
  }
  let dom = null
  try {
    dom = await page.evaluate(() => {
      const ta = document.querySelector('textarea[aria-label="笔记正文"]')
      return {
        url: location.href,
        hash: location.hash,
        bodyText: (document.body?.innerText || '').slice(0, 2000),
        notePage: !!document.querySelector('[data-note-page]'),
        split: !!document.querySelector('[data-note-split]'),
        previewPane: !!document.querySelector('[data-note-preview-pane]'),
        codePane: !!document.querySelector('[data-note-code-pane]'),
        legacyTabs: document.querySelectorAll('[data-bbcode-tab]').length,
        legacyEditable: document.querySelectorAll('[data-bbcode-editable]').length,
        textarea: ta
          ? {
              value: ta.value.slice(0, 1500),
              selectionStart: ta.selectionStart,
              selectionEnd: ta.selectionEnd,
              selectedSource: ta.value.slice(ta.selectionStart, ta.selectionEnd).slice(0, 500),
              visible: !!(ta.offsetWidth || ta.offsetHeight || ta.getClientRects().length),
              focused: document.activeElement === ta,
            }
          : null,
        toolbarButtons: [...document.querySelectorAll('[data-bbcode-action]')].map((el) => ({
          action: el.getAttribute('data-bbcode-action'),
          ariaLabel: el.getAttribute('aria-label'),
          visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length),
        })),
        colorOptions: [...document.querySelectorAll('[data-color-hex]')].map((el) => el.getAttribute('data-color-hex')),
        noteStatus: document.querySelector('[data-note-status]')?.innerText ?? null,
      }
    })
  } catch (err) {
    dom = { error: err.message }
  }
  const info = { step: stepName, at: new Date().toISOString(), url: page.url(), screenshot, dom }
  try {
    writeFileSync(path.join(FAILURES, base + '.json'), JSON.stringify(info, null, 2), 'utf8')
  } catch (err) {
    log('  🧭 失败诊断写入失败：' + err.message)
  }
  log('  🧭 失败诊断：' + (screenshot || '(截图失败)'))
  return screenshot
}

/* -------------------------------- 步骤执行 -------------------------------- */

async function runStep(name, fn) {
  const t = Date.now()
  const checksBefore = checks.length
  log('\n[STEP] ' + name)
  let error = null
  let detail = null
  try {
    detail = await fn()
  } catch (err) {
    error = err === null || err === undefined ? String(err) : err.message || String(err)
  }
  const index = String(steps.length + 1).padStart(2, '0')
  const shotPath = await shot('d7e-' + index + '-' + slug(name) + '.png', name)
  const stepChecks = checks.slice(checksBefore)
  const stepFailed = stepChecks.filter((c) => !c.ok)
  const ok = !error && stepFailed.length === 0
  const entry = {
    name,
    ok,
    error,
    ms: Date.now() - t,
    checks: stepChecks.length,
    failedChecks: stepFailed.length,
    shot: shotPath,
    detail: detail === undefined ? null : detail,
  }
  if (!ok) entry.diagnostics = await dumpDiagnostics(name, shotPath)
  steps.push(entry)
  log('[' + (ok ? 'PASS' : 'FAIL') + '] ' + name + '（' + (Date.now() - t) + 'ms）' + (error ? '：' + error : ''))
  return entry
}

/* -------------------------------- 预检 dev server -------------------------------- */

async function preflight() {
  const deadline = Date.now() + 20000
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/', { signal: AbortSignal.timeout(4000) })
      if (res.ok) {
        const html = await res.text()
        meta.server = { url: BASE, status: res.status, htmlLength: html.length, looksLikeApp: /vite|module|#root/i.test(html) }
        return true
      }
      lastError = new Error('HTTP ' + res.status)
    } catch (err) {
      lastError = err
    }
    await new Promise((resolve) => setTimeout(resolve, 700))
  }
  meta.server = { url: BASE, reachable: false, error: lastError ? lastError.message : String(lastError) }
  throw new StepFailure(
    'dev server 不可达：' + BASE + '。请先运行 npm run dev -- --port 5173 --strictPort',
  )
}

/* ---------------------------------------------------------------------------
 * 验收链路
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 打开笔记本并新建笔记（D7d 双栏只读预览 / 右侧代码就绪）',
    async () => {
      await gotoWithRetry(NOTE_URL)
      await findVisible([UI.notePage()], { timeout: 15000, label: '笔记页 [data-note-page]' })
      const newBtn = await findVisible(UI.newNoteButton(), { timeout: 8000, label: '「新建笔记」按钮' })
      await newBtn.click()
      await waitHashRegex(/#\/note\/[^/]+$/, 20000)
      await findVisible([UI.split()], { timeout: 12000, label: '双栏容器 [data-note-split]' })
      await findVisible([UI.previewPane()], { timeout: 8000, label: '预览栏 [data-note-preview-pane]' })
      await findVisible([UI.codePane()], { timeout: 8000, label: '代码栏 [data-note-code-pane]' })
      await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
      check('setup', '笔记本页面与 D7d 双栏布局就绪（split/preview/code）', true)
      const legacyTabs = await UI.legacyTab().count()
      check('setup', '不存在旧 [data-bbcode-tab]（D7d 后预览只读）', legacyTabs === 0, String(legacyTabs) + ' 个')
      const legacyEditable = await UI.legacyEditable().count()
      check('setup', '不存在旧 [data-bbcode-editable]', legacyEditable === 0, String(legacyEditable) + ' 个')
      const previewEl = await findVisible([UI.preview()], { timeout: 8000, label: '只读预览' })
      const previewAttr = await previewEl.getAttribute('contenteditable')
      check('setup', '预览不是 contentEditable', previewAttr === null || previewAttr === 'false', previewAttr || '(无 contenteditable)')
      const toolbar = await page.evaluate(() => ({
        bold: !!document.querySelector('button[aria-label="粗体"]'),
        color: !!document.querySelector('button[aria-label="文字颜色"]'),
        size: !!document.querySelector('select[aria-label="字号"]'),
      }))
      check('setup', '工具条存在「粗体」/「文字颜色」/「字号」', toolbar.bold && toolbar.color && toolbar.size, toolbar)
      const hash = await currentHash()
      meta.noteHash = hash
      await setCode('')
      const state = await readState()
      check('setup', '代码 textarea 初始为空且可编辑', state.value === '', 'value=「' + state.value + '」')
      return { hash, toolbar }
    },
  ],
  [
    'A 部分加粗：abcdef 选中 cd -> ab[b]cd[/b]ef（选区纯文本 cd）',
    async () => {
      await setCode('abcdef')
      await selectCode('cd')
      await clickBold()
      return assertCase('A 部分加粗', 'A', await readState(), 'ab[b]cd[/b]ef', 'cd')
    },
  ],
  [
    'B 再次应用取消：ab[b]cd[/b]ef 选中 cd -> abcdef（选区纯文本 cd）',
    async () => {
      await setCode('ab[b]cd[/b]ef')
      await selectCode('cd')
      await clickBold()
      return assertCase('B 再次应用取消', 'B', await readState(), 'abcdef', 'cd')
    },
  ],
  [
    'C 颜色部分拆分：选中第二个 text -> #bbbbbb（选区纯文本 text）',
    async () => {
      await setCode('[color=#aaaaaa]texttext[/color]')
      await selectCode('text', 1)
      await pickColor('#bbbbbb')
      return assertCase(
        'C 颜色部分拆分',
        'C',
        await readState(),
        '[color=#aaaaaa]text[/color][color=#bbbbbb]text[/color]',
        'text',
      )
    },
  ],
  [
    'D 字号部分拆分：[size=5]abcdef[/size] 选中 cd -> 字号 3（选区纯文本 cd）',
    async () => {
      await setCode('[size=5]abcdef[/size]')
      await selectCode('cd')
      await selectSize(3)
      return assertCase(
        'D 字号部分拆分',
        'D',
        await readState(),
        '[size=5]ab[/size][size=3]cd[/size][size=5]ef[/size]',
        'cd',
      )
    },
  ],
  [
    'E 整段加粗：abcdef 全选 -> [b]abcdef[/b]（选区纯文本 abcdef）',
    async () => {
      await setCode('abcdef')
      await selectAllCode()
      await clickBold()
      return assertCase('E 整段加粗', 'E', await readState(), '[b]abcdef[/b]', 'abcdef')
    },
  ],
]

/* ---------------------------------------------------------------------------
 * 执行
 * ------------------------------------------------------------------------- */
try {
  await preflight()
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

  for (const [name, fn] of scenario) {
    await runStep(name, fn)
  }
} catch (err) {
  launchError = { name: err?.name, message: err?.message || String(err), stack: err?.stack || null }
  log('\n[FATAL] ' + launchError.message)
} finally {
  if (session) await session.close().catch(() => {})
}

/* ---------------------------------------------------------------------------
 * 报告
 * ------------------------------------------------------------------------- */
const failedSteps = steps.filter((s) => !s.ok)
const ok =
  !launchError &&
  failedSteps.length === 0 &&
  failedCheckCount === 0 &&
  consoleErrors.length === 0 &&
  pageErrors.length === 0

const caseEvidence = checks
  .filter((c) => c.detail && typeof c.detail === 'object' && 'actualSelectedPlain' in c.detail)
  .map((c) => c.detail)

const report = {
  ok,
  phase: 'D7e（行内样式选区 off-by-one 回归）',
  status: 'final',
  url: NOTE_URL,
  viewport: VIEWPORT,
  chrome: CHROME,
  base: BASE,
  browserVersion: browser && browser.version ? browser.version() : null,
  launchMode: session ? session.mode : null,
  viewportApplied: session ? session.viewportApplied : null,
  headed: HEADED,
  startedAt: new Date(started).toISOString(),
  durationMs: Date.now() - started,
  meta,
  summary: {
    steps: steps.length,
    passedSteps: steps.filter((s) => s.ok).map((s) => s.name),
    failedSteps: failedSteps.map((s) => ({ name: s.name, error: s.error, failedChecks: s.failedChecks })),
    checks: checks.length,
    passedChecks: checks.filter((c) => c.ok).length,
    failedChecks: checks
      .filter((c) => !c.ok)
      .map((c) => ({ step: c.step, label: c.label, detail: c.detail })),
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
    requestFailures: requestFailures.length,
  },
  steps,
  checks,
  shots,
  consoleErrors,
  pageErrors,
  requestFailures,
  caseEvidence,
  launchError,
  hint:
    meta.server && meta.server.reachable === false
      ? 'dev server 不可达：' + BASE + '。请先在项目根目录运行 npm run dev -- --port 5173 --strictPort'
      : launchError &&
          /spawn|EPERM|ENOENT|Failed to launch|Chrome 进程提前退出|拒绝访问|mojo|platform_channel|DevTools/i.test(
            launchError.message,
          )
        ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在允许启动子进程的环境中执行 node scripts/verify-d7e.mjs。'
        : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d7e.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch (err) {
  log('报告写入失败：' + err.message)
}
report.reportPath = rel(reportPath)

log('\n===== D7e 验收' + (ok ? '通过' : '未通过') + ' =====')
log('步骤通过 ' + steps.filter((s) => s.ok).length + '/' + steps.length + '，检查通过 ' + checks.filter((c) => c.ok).length + '/' + checks.length)
log('console errors: ' + consoleErrors.length + '，pageerror: ' + pageErrors.length + '，截图 ' + shots.length + ' 张')
log('报告：' + rel(reportPath))

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
