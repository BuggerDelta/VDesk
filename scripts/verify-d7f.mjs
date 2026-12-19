#!/usr/bin/env node
/**
 * VDesk D7f 验收脚本 —— 笔记本修复：列表空首项 / 行内代码 / 多行引用 / 链接后换行
 *
 * 背景（D7d 后代码模式 + 只读预览）：
 *   1) 列表源码 [list] 后紧跟换行时，列表首项只有一个换行，预览多出一个空的第一项；
 *   2) 缺少行内代码标签；[icode] 会被当成未知标签原样输出；
 *   3) 引用块内换行被 HTML 折叠成空格，多行引用只显示一行；
 *   4) 换行一律被折叠，[url] 链接之后的换行不生效；且工具条插入链接后光标停在链接文字内。
 *
 * 覆盖：
 *   1) 打开笔记本 → 新建笔记 → 工具条包含「行内代码」
 *   2) 列表：源码 [list]\n[*]甲\n[*]乙 → 预览只有 2 项（无空首项）；[list=1] 有序；工具条空列表插入不产生空项
 *   3) 行内代码：[icode]a<b[/icode] 渲染为行内 <code>（转义、不解析内部），工具条插入 + 输入
 *   4) 多行引用：[quote] 内换行保留（Range 行数 >= 2）；工具条包裹多行选区
 *   5) 链接后换行：工具条插入链接后光标在 [/url] 之后，回车换行生效，预览中链接后的文字在下一行
 *   6) 刷新后以上渲染结果持久化
 *
 * 用法：
 *   node scripts/verify-d7f.mjs
 *   VDESK_URL=http://127.0.0.1:5173 node scripts/verify-d7f.mjs
 *   VDESK_HEADED=1 node scripts/verify-d7f.mjs
 *
 * 产物：artifacts/verify-report-d7f.json、artifacts/d7f-*.png、失败诊断 artifacts/failures/n-*
 * 退出码：0 = 通过且零 console/pageerror；1 = 存在失败；2 = 浏览器启动失败。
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
const PROMPT_URL = 'https://example.com/d7f'

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const requestFailures = []
const dialogs = []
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

let failedCheckCount = 0

function check(step, label, ok, detail) {
  const entry = { step, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  if (!ok) failedCheckCount += 1
  let text = ''
  if (detail !== undefined && detail !== null) text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  log('  ' + (ok ? '✓' : '✗') + ' ' + label + (text ? '（' + text + '）' : ''))
  return entry
}

const UI = {
  notePage: () => page.locator('[data-note-page]'),
  previewPane: () => page.locator('[data-note-preview-pane]'),
  codePane: () => page.locator('[data-note-code-pane]'),
  preview: () => page.locator('[data-bbcode-preview]'),
  bodyInput: () => page.locator('textarea[aria-label="笔记正文"]'),
  newNoteButton: () => [page.locator('button[aria-label="新建笔记"]')],
}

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
  throw new StepFailure('未找到可见元素：' + (label || '未知目标') + (lastError ? '（最后错误：' + lastError.message + '）' : ''))
}

async function currentHash() {
  return page.evaluate(() => location.hash || '')
}

async function shot(name, note) {
  try {
    await page.waitForTimeout(250)
    const abs = path.join(ARTIFACTS, name)
    await page.screenshot({ path: abs, fullPage: false })
    const entry = { name, path: rel(abs), note: note || null, url: page.url(), hash: await currentHash(), at: new Date().toISOString() }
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
      await page.waitForFunction(() => (document.querySelector('#root')?.childElementCount ?? 0) > 0, null, { timeout: 12000 })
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

async function setCode(source) {
  const ta = await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
  await ta.fill(source)
  await page.waitForTimeout(SETTLE_MS)
  return ta
}

async function readState() {
  const state = await page.evaluate(() => {
    const ta = document.querySelector('textarea[aria-label="笔记正文"]')
    if (!ta) return null
    const start = ta.selectionStart ?? 0
    const end = ta.selectionEnd ?? 0
    return { value: ta.value, start, end, focused: document.activeElement === ta }
  })
  if (!state) throw new StepFailure('读取 textarea 状态失败（元素不存在）')
  return state
}

async function selectAllCode() {
  const result = await page.evaluate(() => {
    const ta = document.querySelector('textarea[aria-label="笔记正文"]')
    if (!ta) return { ok: false }
    ta.focus()
    ta.setSelectionRange(0, ta.value.length)
    return { ok: true, start: 0, end: ta.value.length }
  })
  if (!result.ok) throw new StepFailure('全选源码失败')
  await page.waitForTimeout(180)
  return result
}

async function clickAction(action) {
  const btn = await findVisible([page.locator('[data-bbcode-action="' + action + '"]')], {
    timeout: 8000,
    label: '工具条按钮 ' + action,
  })
  await btn.click()
  await page.waitForTimeout(SETTLE_MS)
}

/** 预览快照：列表 / 引用行数 / 行内代码 / 链接换行 */
async function previewSnapshot() {
  return page.evaluate(() => {
    const view = document.querySelector('[data-bbcode-view]')
    if (!view) return { ok: false, error: 'no [data-bbcode-view]' }
    const listTexts = (tag) => [...view.querySelectorAll(tag)].map((el) => el.textContent.trim())
    const quote = view.querySelector('blockquote')
    let quoteRects = 0
    if (quote) {
      const range = document.createRange()
      range.selectNodeContents(quote)
      quoteRects = range.getClientRects().length
    }
    const codeEls = [...view.querySelectorAll('code')]
    const anchors = [...view.querySelectorAll('a')]
    const anchor = anchors.find((el) => (el.textContent || '').includes('示例链接')) || anchors[anchors.length - 1] || null
    let afterTop = null
    const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT)
    let node
    let last = null
    while ((node = walker.nextNode())) {
      if ((node.textContent || '').includes('链接后的文字')) last = node
    }
    if (last) {
      const range = document.createRange()
      range.selectNodeContents(last)
      const rect = range.getClientRects()[0]
      afterTop = rect ? rect.top : null
    }
    return {
      ok: true,
      html: view.innerHTML.slice(0, 3000),
      text: view.textContent || '',
      ulTexts: listTexts('ul > li'),
      olTexts: listTexts('ol > li'),
      ulCount: view.querySelectorAll('ul').length,
      olCount: view.querySelectorAll('ol').length,
      quoteText: quote ? quote.innerText : null,
      quoteRects,
      quoteHeight: quote ? quote.getBoundingClientRect().height : null,
      codes: codeEls.map((el) => el.textContent),
      codeDisplays: codeEls.map((el) => getComputedStyle(el).display),
      strongCount: view.querySelectorAll('strong').length,
      brCount: view.querySelectorAll('br').length,
      anchorText: anchor ? anchor.textContent : null,
      anchorBottom: anchor ? anchor.getBoundingClientRect().bottom : null,
      afterTop,
    }
  })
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
    shots.push({ name: base + '.png', path: screenshot, note: '失败诊断：' + stepName, url: page.url(), hash: await currentHash(), at: new Date().toISOString(), failure: true })
  } catch (err) {
    log('  🧭 失败诊断截图失败：' + err.message)
  }
  let dom = null
  try {
    dom = await page.evaluate(() => {
      const ta = document.querySelector('textarea[aria-label="笔记正文"]')
      const view = document.querySelector('[data-bbcode-view]')
      return {
        url: location.href,
        hash: location.hash,
        bodyText: (document.body?.innerText || '').slice(0, 2000),
        notePage: !!document.querySelector('[data-note-page]'),
        previewPane: !!document.querySelector('[data-note-preview-pane]'),
        codePane: !!document.querySelector('[data-note-code-pane]'),
        textarea: ta ? { value: ta.value.slice(0, 2000), start: ta.selectionStart, end: ta.selectionEnd, focused: document.activeElement === ta } : null,
        previewHtml: view ? view.innerHTML.slice(0, 2500) : null,
        actions: [...document.querySelectorAll('[data-bbcode-action]')].map((el) => el.getAttribute('data-bbcode-action')),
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
  const shotPath = await shot('d7f-' + index + '-' + slug(name) + '.png', name)
  const stepChecks = checks.slice(checksBefore)
  const stepFailed = stepChecks.filter((c) => !c.ok)
  const ok = !error && stepFailed.length === 0
  const entry = { name, ok, error, ms: Date.now() - t, checks: stepChecks.length, failedChecks: stepFailed.length, shot: shotPath, detail: detail === undefined ? null : detail }
  if (!ok) entry.diagnostics = await dumpDiagnostics(name, shotPath)
  steps.push(entry)
  log('[' + (ok ? 'PASS' : 'FAIL') + '] ' + name + '（' + (Date.now() - t) + 'ms）' + (error ? '：' + error : ''))
  return entry
}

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
  throw new StepFailure('dev server 不可达：' + BASE + '。请先运行 npm run dev -- --port 5173 --strictPort')
}

const SAMPLE = [
  '第一行',
  '第二行',
  '',
  '[quote]',
  '引用第一行',
  '引用第二行',
  '[/quote]',
  '',
  '[icode]const a = 1 < 2[/icode]',
  '',
  '[url=https://example.com]示例链接[/url]',
  '链接后的文字',
  '',
  '[list]',
  '[*]甲',
  '[*]乙',
  '[/list]',
].join('\n')

const scenario = [
  [
    '1. 打开笔记本并新建笔记，工具条包含「行内代码」',
    async () => {
      await gotoWithRetry(NOTE_URL)
      await findVisible([UI.notePage()], { timeout: 15000, label: '笔记页 [data-note-page]' })
      const newBtn = await findVisible(UI.newNoteButton(), { timeout: 8000, label: '「新建笔记」按钮' })
      await newBtn.click()
      await waitHashRegex(/#\/note\/[^/]+$/, 20000)
      await findVisible([UI.codePane()], { timeout: 12000, label: '代码栏 [data-note-code-pane]' })
      await findVisible([UI.bodyInput()], { timeout: 8000, label: '笔记正文 textarea' })
      const toolbar = await page.evaluate(() => ({
        actions: [...document.querySelectorAll('[data-bbcode-action]')].map((el) => el.getAttribute('data-bbcode-action')),
        icodeLabel: !!document.querySelector('[data-bbcode-action="icode"]'),
      }))
      check('setup', '工具条存在 data-bbcode-action="icode"（行内代码）', toolbar.icodeLabel, toolbar.actions.join(','))
      const icodeBtn = page.locator('[data-bbcode-action="icode"]')
      const aria = await icodeBtn.getAttribute('aria-label')
      check('setup', '「行内代码」按钮 aria-label 正确', aria === '行内代码', aria)
      return { hash: await currentHash() }
    },
  ],
  [
    '2. 列表：源码 [list]+换行不再多出空首项；有序列表；工具条空列表不渲染空项',
    async () => {
      await setCode('[list]\n[*]甲\n[*]乙\n[/list]')
      let snap = await previewSnapshot()
      check('列表', '无序列表渲染 ul，且只有 2 项', snap.ulCount === 1 && snap.ulTexts.length === 2 && snap.ulTexts.join('|') === '甲|乙', snap.ulTexts)
      check('列表', '首个列表项是「甲」而非空项', snap.ulTexts[0] === '甲', snap.ulTexts[0])
      await setCode('[list=1]\n[*]一\n[*]二\n[/list]')
      snap = await previewSnapshot()
      check('列表', '[list=1] 渲染有序列表 ol 且 2 项', snap.olCount === 1 && snap.olTexts.join('|') === '一|二', snap.olTexts)
      await setCode('')
      await clickAction('list-ul')
      let state = await readState()
      check('列表', '工具条插入空列表源码为 [list][*][/list]', state.value === '[list][*][/list]', state.value)
      check('列表', '空列表插入后光标落在 [*] 之后', state.start === 9, state.start)
      snap = await previewSnapshot()
      check('列表', '空列表不产生空列表项（渲染 0 项）', snap.ulTexts.length === 0 && (snap.ulCount === 0 || snap.ulTexts.length === 0), snap.html)
      await page.keyboard.type('丙')
      await page.waitForTimeout(SETTLE_MS)
      state = await readState()
      check('列表', '输入后源码为 [list][*]丙[/list]', state.value === '[list][*]丙[/list]', state.value)
      snap = await previewSnapshot()
      check('列表', '输入后列表恰有 1 项「丙」', snap.ulTexts.join('|') === '丙', snap.ulTexts)
      return { ulTexts: snap.ulTexts }
    },
  ],
  [
    '3. 行内代码：[icode] 渲染为行内 code（转义、不解析内部）；工具条可插入',
    async () => {
      await setCode('行内 [icode]a<b[/icode] 结束\n原始 [icode][b]x[/b][/icode]')
      let snap = await previewSnapshot()
      check('行内代码', '渲染出 2 个 <code>', snap.codes.length === 2, snap.codes)
      check('行内代码', '[icode] 内部按原文转义（a<b 显示为 a<b）', snap.codes[0] === 'a<b', snap.codes[0])
      check('行内代码', '[icode] 内部不解析 BBCode（[b]x[/b] 原样）', snap.codes[1] === '[b]x[/b]', snap.codes[1])
      check('行内代码', '未创建 strong（内部标签未被解析）', snap.strongCount === 0, snap.strongCount)
      check('行内代码', 'code 为行内元素（display: inline）', snap.codeDisplays.every((d) => d === 'inline'), snap.codeDisplays)
      check('行内代码', '预览中不残留字面量 [icode]', !snap.text.includes('[icode]'), snap.text.slice(0, 120))
      await setCode('')
      await clickAction('icode')
      let state = await readState()
      check('行内代码', '工具条插入 [icode][/icode]', state.value === '[icode][/icode]', state.value)
      check('行内代码', '插入后光标在 [icode] 与 [/icode] 之间', state.start === 7, state.start)
      await page.keyboard.type('const a = 1')
      await page.waitForTimeout(SETTLE_MS)
      state = await readState()
      check('行内代码', '输入后源码为 [icode]const a = 1[/icode]', state.value === '[icode]const a = 1[/icode]', state.value)
      snap = await previewSnapshot()
      check('行内代码', '输入后预览 code 内容正确', snap.codes.length === 1 && snap.codes[0] === 'const a = 1', snap.codes)
      return { codes: snap.codes }
    },
  ],
  [
    '4. 多行引用：引用块内换行保留；工具条包裹多行选区',
    async () => {
      await setCode('[quote]\n引用第一行\n引用第二行\n[/quote]')
      let snap = await previewSnapshot()
      check('多行引用', '引用块内两行文字都在', snap.quoteText === '引用第一行\n引用第二行', JSON.stringify(snap.quoteText))
      check('多行引用', '引用块按 2 行排版（Range 行数 >= 2）', snap.quoteRects >= 2, snap.quoteRects)
      check('多行引用', '引用块高度大于单行（> 36px）', (snap.quoteHeight || 0) > 36, snap.quoteHeight)
      await setCode('第一段\n第二段')
      await selectAllCode()
      await clickAction('quote')
      const state = await readState()
      check('多行引用', '工具条包裹多行选区得到 [quote]第一段\n第二段[/quote]', state.value === '[quote]第一段\n第二段[/quote]', state.value)
      snap = await previewSnapshot()
      check('多行引用', '工具条生成的引用块渲染 2 行', snap.quoteText === '第一段\n第二段' && snap.quoteRects >= 2, { text: snap.quoteText, rects: snap.quoteRects })
      return { quoteRects: snap.quoteRects }
    },
  ],
  [
    '5. 链接后换行：插入链接后光标在 [/url] 之后，回车换行在预览生效',
    async () => {
      await setCode('')
      await clickAction('link')
      let state = await readState()
      const expected = '[url=' + PROMPT_URL + ']' + PROMPT_URL + '[/url]'
      check('链接换行', '工具条插入链接源码正确', state.value === expected, state.value)
      check('链接换行', '插入后光标停在 [/url] 之后', state.start === expected.length, { start: state.start, length: expected.length })
      await page.keyboard.press('Enter')
      await page.waitForTimeout(SETTLE_MS)
      state = await readState()
      check('链接换行', '回车在链接之后插入换行（源码以 [/url]\\n 结尾）', state.value.endsWith('[/url]\n'), JSON.stringify(state.value.slice(-20)))
      await page.keyboard.type('链接后的文字')
      await page.waitForTimeout(SETTLE_MS)
      const snap = await previewSnapshot()
      check('链接换行', '预览渲染出链接与后续文字', snap.anchorText === PROMPT_URL && snap.text.includes('链接后的文字'), { anchor: snap.anchorText })
      check('链接换行', '链接后的文字在链接下一行（文字 top 大于链接 bottom）', snap.afterTop !== null && snap.anchorBottom !== null && snap.afterTop > snap.anchorBottom - 1, { anchorBottom: snap.anchorBottom, afterTop: snap.afterTop })
      check('链接换行', '链接后存在 <br>（换行不再被折叠）', snap.brCount >= 1, snap.brCount)
      return { anchorBottom: snap.anchorBottom, afterTop: snap.afterTop, brCount: snap.brCount }
    },
  ],
  [
    '6. 刷新后四项渲染结果持久化',
    async () => {
      await setCode(SAMPLE)
      await page.waitForTimeout(1500)
      const before = await readState()
      check('持久化', '样例源码写入成功', before.value === SAMPLE, before.value.length)
      await page.reload({ waitUntil: 'networkidle' })
      await findVisible([UI.bodyInput()], { timeout: 15000, label: '刷新后的笔记正文 textarea' })
      await page.waitForTimeout(600)
      const state = await readState()
      check('持久化', '刷新后源码保持', state.value === SAMPLE, state.value.length)
      const snap = await previewSnapshot()
      check('持久化', '刷新后列表仍为 2 项且无空首项', snap.ulTexts.join('|') === '甲|乙', snap.ulTexts)
      check('持久化', '刷新后引用仍为多行', snap.quoteRects >= 2, snap.quoteRects)
      check('持久化', '刷新后行内代码仍渲染', snap.codes.includes('const a = 1 < 2'), snap.codes)
      check('持久化', '刷新后链接后的文字仍在下一行', snap.afterTop !== null && snap.anchorBottom !== null && snap.afterTop > snap.anchorBottom - 1, { anchorBottom: snap.anchorBottom, afterTop: snap.afterTop })
      return { ulTexts: snap.ulTexts, quoteRects: snap.quoteRects, codes: snap.codes }
    },
  ],
]

try {
  await preflight()
  session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
  browser = session.browser
  page = session.page

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const loc = msg.location()
      consoleErrors.push({ text: msg.text(), url: loc?.url || null, line: loc?.lineNumber ?? null, at: new Date().toISOString() })
    }
  })
  page.on('pageerror', (err) => {
    pageErrors.push({ message: err?.message || String(err), stack: err?.stack || null, at: new Date().toISOString() })
  })
  page.on('requestfailed', (req) => {
    requestFailures.push({ url: req.url(), method: req.method(), error: req.failure()?.errorText || 'unknown', at: new Date().toISOString() })
  })
  page.on('dialog', async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue(), at: new Date().toISOString() })
    try {
      if (dialog.type() === 'prompt') await dialog.accept(PROMPT_URL)
      else await dialog.accept()
    } catch {
      /* 弹窗可能已自动关闭 */
    }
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

const failedSteps = steps.filter((s) => !s.ok)
const ok = !launchError && failedSteps.length === 0 && failedCheckCount === 0 && consoleErrors.length === 0 && pageErrors.length === 0

const report = {
  ok,
  phase: 'D7f（笔记本：列表空首项 / 行内代码 / 多行引用 / 链接后换行）',
  status: 'final',
  scope: ['note-list', 'note-icode', 'note-quote', 'note-link-newline'],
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
    failedChecks: checks.filter((c) => !c.ok).map((c) => ({ step: c.step, label: c.label, detail: c.detail })),
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
    requestFailures: requestFailures.length,
    dialogs: dialogs.length,
  },
  steps,
  checks,
  shots,
  dialogs,
  consoleErrors,
  pageErrors,
  requestFailures,
  launchError,
  hint: meta.server && meta.server.reachable === false
    ? 'dev server 不可达：' + BASE + '。请先在项目根目录运行 npm run dev -- --port 5173 --strictPort'
    : launchError && /spawn|EPERM|ENOENT|Failed to launch|Chrome 进程提前退出|拒绝访问|mojo|platform_channel|DevTools/i.test(launchError.message)
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在允许启动子进程的环境中执行 node scripts/verify-d7f.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d7f.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch (err) {
  log('报告写入失败：' + err.message)
}
report.reportPath = rel(reportPath)

log('\n===== D7f 验收' + (ok ? '通过' : '未通过') + ' =====')
log('步骤通过 ' + steps.filter((s) => s.ok).length + '/' + steps.length + '，检查通过 ' + checks.filter((c) => c.ok).length + '/' + checks.length)
log('console errors: ' + consoleErrors.length + '，pageerror: ' + pageErrors.length + '，截图 ' + shots.length + ' 张')
log('报告：' + rel(reportPath))

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
