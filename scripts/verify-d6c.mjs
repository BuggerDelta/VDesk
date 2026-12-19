#!/usr/bin/env node
/**
 * VDesk D6c 验收脚本 —— 错题本「手动添加错题」（两步：录题 → 错题信息）
 *
 * 覆盖：
 *   1) 全新浏览器上下文 /#/wrong 空态「还没有错题」→ header「手动添加错题」→ 题目编辑器（录入错题题目）。
 *   2) 录入单选题（选项 A–D、正确答案 A）→「下一步：填写错题信息」→ 错题信息弹层 [data-manual-wrong]。
 *   3) 错题信息：我的答案 B、错误原因 计算失误（calc）、标签 函数 →「保存错题」→ toast「已添加错题」，
 *      列表 1 张、total=1/unmastered=1、详情显示我的答案/原因/标签。
 *   4) 再手动添加填空题（2 空，答案「答案A ||| 答案B」）→ total=2、列表 2 张。
 *   5) 搜索「手动添加」→ 2 张；标签「函数」筛选 → 2 张。
 *   6) 组卷复习生成 2 题复习卷；回到 /#/wrong 后复习模式可用（进度 第 1 / 2 张）。
 *   7) page.reload 后两题仍在、统计 2、原因/标签保留。
 *
 * 选择器基线（已静态核对 D6c 集成后源码 ManualWrongDialog/WrongPage/WrongList/QuestionEditor）：
 *   入口：header button[aria-label="手动添加错题"]（header 唯一；空态按钮仅文本「手动添加错题」）；
 *   录题：role=dialog aria-label「录入错题题目」（QuestionEditor titleOverride）；
 *         题型按钮 aria-label 单选题/填空题；textarea[aria-label="题干"]；input[aria-label="选项 A 内容"]；
 *         input[aria-label="设为正确答案 A"]（原生 radio）；input[aria-label="填空数量"]；
 *         textarea[aria-label="填空题答案"]；下一步按钮 aria-label 仍为「保存题目」（可见文案「下一步：填写错题信息」）；
 *   错题信息：[data-manual-wrong]；role=dialog aria-label「手动添加错题」；input[aria-label="我的答案"]；
 *         select[aria-label="错误原因"]（calc=计算失误 / careless=粗心）；TagInput input[aria-label="添加错题标签"]；
 *         掌握度 button[aria-label="设为未掌握/复习中/已掌握"]；button[aria-label="保存错题"]、
 *         button[aria-label="取消添加错题"]；失败 role=alert；
 *   列表/详情/组卷/复习：沿用 D6 选择器（[data-wrong-stat]/[data-wrong-card]/[data-wrong-detail]/
 *         [data-review-mode] 等）；弹窗打开期间详情被临时隐藏，直接按 aria-label 定位即可。
 *
 * 用法：
 *   node scripts/verify-d6c.mjs
 *
 * 产物（均在 artifacts/）：
 *   d6c-step1.png  d6c-step2.png  d6c-added.png  d6c-group.png
 *   verify-report-d6c.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/i-*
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
const WRONG_URL = `${BASE}/#/wrong`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'

const SINGLE_STEM = '手动添加：函数 y=1/x 的定义域'
const FILL_STEM = '手动添加：填空专项'
const OPTIONS = { A: 'x≠0', B: 'x>0', C: 'x∈R', D: 'x≥0' }
const FILL_CORRECT = '答案A ||| 答案B'
const FILL_MY_ANSWER = '答案A|||错误'
const REVIEW_PAPER_TITLE = 'D6c复习卷'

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
 * D6c UI 选择器（task-30 约定；待「手动添加错题已集成」后按源码定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  /* 入口 / 页面 */
  wrongPage: () => page.locator('[data-wrong-page]'),
  manualAddButton: () => [page.locator('button[aria-label="手动添加错题"]')],
  emptyNoWrong: () => [page.getByText('还没有错题', { exact: true })],
  wrongStat: (key) => page.locator(`[data-wrong-stat="${key}"]`),
  wrongCards: () => page.locator('[data-wrong-card]'),
  wrongSearch: () => page.locator('input[aria-label="搜索错题"]'),
  wrongReviewButton: () => [page.locator('button[aria-label="复习模式"]')],
  wrongGroupButton: () => [page.locator('button[aria-label="组卷复习"]')],
  wrongDetail: () => page.locator('[data-wrong-detail]'),
  reasonSelect: () => page.locator('select[aria-label="错误原因"]'),
  cardCheckbox: (index) =>
    page.locator('input[type="checkbox"][aria-label^="选择错题"]').nth(index),

  /* 两步弹窗：录题编辑器（QuestionEditor 复用 + titleOverride） */
  editorDialog: () => page.locator('[role="dialog"]').last(),
  editorTitle: () => [
    page.locator('[role="dialog"][aria-label="录入错题题目"]'),
    page.locator('[role="dialog"][aria-label="添加题目"]'),
  ],
  stemInput: (dialog) => dialog.locator('textarea[aria-label="题干"]'),
  optionInput: (dialog, letter) => dialog.locator(`input[aria-label="选项 ${letter} 内容"]`),
  correctOption: (dialog, letter) => dialog.locator(`input[aria-label="设为正确答案 ${letter}"]`),
  fillCount: (dialog) => dialog.locator('input[aria-label="填空数量"]'),
  fillAnswer: (dialog) => dialog.locator('textarea[aria-label="填空题答案"]'),
  nextButton: (dialog) => [
    dialog.locator('button[aria-label="保存题目"]'),
    dialog.getByRole('button', { name: /下一步：填写错题信息/ }),
    dialog.getByRole('button', { name: /下一步/ }),
  ],

  /* 错题信息弹窗 */
  manualWrongDialog: () => page.locator('[data-manual-wrong]'),
  manualWrongByLabel: () => [page.locator('[role="dialog"][aria-label="手动添加错题"]')],
  myAnswerInput: () => [page.locator('input[aria-label="我的答案"]')],
  manualReasonSelect: () => [page.locator('[data-manual-wrong] select[aria-label="错误原因"]')],
  manualTagInput: () => [page.locator('[data-manual-wrong] input[aria-label="添加错题标签"]')],
  saveWrongButton: () => [page.locator('button[aria-label="保存错题"]')],

  /* 组卷 / 复习（沿用 D6） */
  groupDialog: () => page.locator('[role="dialog"]'),
  groupTitleInput: () => [page.locator('input[aria-label="复习卷标题"]')],
  groupSubjectSelect: () => [page.locator('select[aria-label="复习卷学科"]')],
  groupConfirmButton: () => [page.locator('button[aria-label="生成复习卷"]')],
  reviewMode: () => page.locator('[data-review-mode]'),
  exitReviewButton: () => [page.locator('button[aria-label="退出复习"]')],
  paperTitle: () => [page.locator('[data-paper-title]')],
  paperStats: () => page.locator('[data-paper-stats]'),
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

/* -------------------------------- 错题统计/列表 helper -------------------------------- */

async function readWrongStat(key) {
  const el = await findVisible([UI.wrongStat(key)], { timeout: 10000, label: `[data-wrong-stat="${key}"]` })
  return (await el.innerText()).replace(/\s+/g, ' ').trim()
}

function statNumber(text) {
  const match = String(text).match(/(\d+)/)
  return match ? Number(match[1]) : null
}

async function waitWrongStat(key, expected, { timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout
  let text = ''
  while (Date.now() < deadline) {
    text = await readWrongStat(key)
    if (statNumber(text) === expected) return text
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`[data-wrong-stat="${key}"] 应为 ${expected}，实际「${text}」`)
}

async function waitWrongCardCount(expected, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout
  let actual = -1
  while (Date.now() < deadline) {
    actual = await UI.wrongCards().count()
    if (actual === expected) return actual
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`错题卡片数量应为 ${expected}，实际 ${actual}`)
}

async function readWrongListText() {
  const cards = await UI.wrongCards().allInnerTexts()
  return cards.map((text) => (text || '').replace(/\s+/g, ' ').trim()).join(' || ')
}

async function clickTagFilter(value) {
  const btn = await findVisible(
    [page.locator(`[data-wrong-filters] [data-wrong-filter="tag"][data-wrong-filter-value="${value}"]`)],
    { timeout: 6000, label: `标签筛选 ${value}` },
  )
  await btn.click()
  await page.waitForTimeout(450)
}

async function clearWrongFilters() {
  const btn = await findVisible([page.locator('[data-wrong-filters] [data-wrong-filter="all"]')], {
    timeout: 6000,
    label: '全部错题',
  })
  await btn.click()
  await page.waitForTimeout(450)
}

/* -------------------------------- 录题 / 下一步 helper -------------------------------- */

async function openManualEditor() {
  const btn = await findVisible(UI.manualAddButton(), { timeout: 10000, label: '「手动添加错题」按钮' })
  await btn.click()
  const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 10000, label: '录题弹层' })
  await page.waitForTimeout(400)
  return dialog
}

async function selectQuestionType(dialog, labels) {
  const candidates = labels.map((label) => {
    const pattern = label instanceof RegExp ? label : new RegExp(`^${label}$`)
    return dialog.getByRole('button', { name: pattern })
  })
  const btn = await findVisible(candidates, { timeout: 6000, label: '题型按钮' })
  await btn.click()
  await page.waitForTimeout(350)
}

async function fillChoiceOptions(dialog, values) {
  for (const [letter, value] of Object.entries(values)) {
    const input = await findVisible([UI.optionInput(dialog, letter)], {
      timeout: 6000,
      label: `选项 ${letter} 内容输入框`,
    })
    await input.fill(value)
  }
}

async function setCorrectOption(dialog, letter) {
  const input = await findVisible([UI.correctOption(dialog, letter)], {
    timeout: 5000,
    label: `设为正确答案 ${letter}`,
  })
  if (!(await input.isChecked())) await input.click()
}

/** 录题后点「下一步：填写错题信息」，并等错题信息弹层 */
async function clickNextAndWaitInfo(dialog) {
  const next = await findVisible(UI.nextButton(dialog), { timeout: 6000, label: '「下一步：填写错题信息」按钮' })
  await next.click()
  const infoDialog = await findVisible(
    [UI.manualWrongDialog(), ...UI.manualWrongByLabel()],
    { timeout: 12000, label: '错题信息弹层 [data-manual-wrong]' },
  )
  await page.waitForTimeout(400)
  return infoDialog
}

/** 填写错题信息并保存 */
async function fillInfoAndSave({ myAnswer, reason, tag }) {
  const myAnswerInput = await findVisible(UI.myAnswerInput(), { timeout: 8000, label: '我的答案 input' })
  await myAnswerInput.fill(myAnswer)
  if (reason) {
    const select = await findVisible(UI.manualReasonSelect(), { timeout: 6000, label: '错误原因 select' })
    await select.selectOption(reason)
  }
  if (tag) {
    const tagInput = await findVisible(UI.manualTagInput(), { timeout: 6000, label: '添加错题标签 input' })
    await tagInput.fill(tag)
    await tagInput.press('Enter')
    await page.waitForTimeout(400)
  }
  const save = await findVisible(UI.saveWrongButton(), { timeout: 6000, label: '保存错题按钮' })
  await save.click()
  await waitToast('manual', /已添加错题/)
  await page.waitForTimeout(500)
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `i-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      wrongStats: [...document.querySelectorAll('[data-wrong-stat]')].map((el) => ({
        key: el.getAttribute('data-wrong-stat'),
        text: (el.innerText || '').trim().slice(0, 40),
      })),
      wrongCards: [...document.querySelectorAll('[data-wrong-card]')].slice(0, 20).map((el) => ({
        id: el.getAttribute('data-wrong-id'),
        mastery: el.getAttribute('data-mastery'),
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      })),
      manualWrong: (() => {
        const el = document.querySelector('[data-manual-wrong]')
        return el ? (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 800) : null
      })(),
      detail: (() => {
        const el = document.querySelector('[data-wrong-detail]')
        return el ? (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 800) : null
      })(),
      reviewMode: !!document.querySelector('[data-review-mode]'),
      buttons: [...document.querySelectorAll('button')].slice(0, 200).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        ariaLabel: b.getAttribute('aria-label'),
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.disabled,
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input,textarea,select')].slice(0, 70).map((i) => ({
        tag: i.tagName.toLowerCase(),
        type: i.getAttribute('type'),
        ariaLabel: i.getAttribute('aria-label'),
        value: (i.value || '').slice(0, 200),
        checked: i.checked,
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => ({
        label: d.getAttribute('aria-label'),
        text: (d.innerText || '').slice(0, 800),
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
 * 验收链路（已按 D6c 集成后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 空态 → 点「手动添加错题」进入录题',
    async () => {
      await gotoWithRetry(WRONG_URL)
      await findVisible([UI.wrongPage()], { timeout: 15000, label: '错题本页面' })
      await findVisible(UI.emptyNoWrong(), { timeout: 12000, label: '空态「还没有错题」' })
      check('manual-entry', '全新上下文错题本为空态「还没有错题」', true)
      const dialog = await openManualEditor()
      const title = await dialog.getAttribute('aria-label')
      check('manual-entry', '录题弹层标题为「录入错题题目」', title === '录入错题题目', title || undefined)
      await shot('d6c-step1.png', '手动添加错题：步骤 1 录题弹层')
      return { title }
    },
  ],
  [
    '2. 录入单选题 → 下一步进入错题信息',
    async () => {
      const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '录题弹层' })
      await selectQuestionType(dialog, ['单选题'])
      const stem = await findVisible([UI.stemInput(dialog)], { timeout: 6000, label: '题干 textarea' })
      await stem.fill(SINGLE_STEM)
      await fillChoiceOptions(dialog, OPTIONS)
      await setCorrectOption(dialog, 'A')
      const infoDialog = await clickNextAndWaitInfo(dialog)
      const infoLabel = await (await findVisible([page.locator('[role="dialog"][aria-label="手动添加错题"]')], {
        timeout: 6000,
        label: '错题信息弹窗 aria-label',
      })).getAttribute('aria-label')
      check('manual-step2', '已进入错题信息弹窗（标题「手动添加错题」/ [data-manual-wrong]）', true, infoLabel || undefined)
      await shot('d6c-step2.png', '手动添加错题：步骤 2 错题信息弹层')
      return { info: await infoDialog.innerText() }
    },
  ],
  [
    '3. 填写错题信息并保存（第一道）',
    async () => {
      await fillInfoAndSave({ myAnswer: 'B', reason: 'calc', tag: '函数' })
      await waitWrongCardCount(1)
      await waitWrongStat('total', 1)
      await waitWrongStat('unmastered', 1)
      check('manual-add', '保存后列表 1 张、total=1、unmastered=1', true)
      const detail = await findVisible([UI.wrongDetail()], { timeout: 10000, label: '新错题详情' })
      const detailText = (await detail.innerText()).replace(/\s+/g, ' ').trim()
      check('manual-add', '详情显示我的答案 B', /我的答案\s*B\b/.test(detailText), detailText.slice(0, 200))
      check('manual-add', '详情显示错误原因「计算失误」', /计算失误/.test(detailText))
      check('manual-add', '详情显示标签「函数」', /函数/.test(detailText))
      const listText = await readWrongListText()
      check('manual-add', '卡片显示我的答案 B / 计算失误 / 函数', /我的答案[：:]\s*B/.test(listText) && /计算失误/.test(listText) && /函数/.test(listText), listText.slice(0, 200))
      await shot('d6c-added.png', '手动添加第一道错题后的列表与详情')
      return { detailText }
    },
  ],
  [
    '4. 再手动添加一道填空题（2 空）',
    async () => {
      const dialog = await openManualEditor()
      await selectQuestionType(dialog, ['填空题'])
      const stem = await findVisible([UI.stemInput(dialog)], { timeout: 6000 })
      await stem.fill(FILL_STEM)
      const blankCount = await findVisible([UI.fillCount(dialog)], { timeout: 6000, label: '填空数量' })
      await blankCount.fill('2')
      const fillAnswer = await findVisible([UI.fillAnswer(dialog)], { timeout: 6000, label: '填空题答案' })
      await fillAnswer.fill(FILL_CORRECT)
      await clickNextAndWaitInfo(dialog)
      await fillInfoAndSave({ myAnswer: FILL_MY_ANSWER, reason: 'careless', tag: '函数' })
      await waitWrongCardCount(2)
      await waitWrongStat('total', 2)
      check('manual-add-2', '第二道错题保存后 total=2、列表 2 张', true)
      return {}
    },
  ],
  [
    '5. 搜索 + 标签筛选',
    async () => {
      const search = await findVisible([UI.wrongSearch()], { timeout: 8000, label: '搜索错题 input' })
      await search.fill('手动添加')
      await waitWrongCardCount(2)
      check('filters', '搜索「手动添加」后 2 张', true)
      await search.fill('')
      await clearWrongFilters()
      await clickTagFilter('函数')
      await waitWrongCardCount(2)
      check('filters', '标签「函数」筛选后 2 张', true)
      await clearWrongFilters()
      await waitWrongCardCount(2)
      return {}
    },
  ],
  [
    '6. 组卷复习（2 题）+ 复习模式',
    async () => {
      const check1 = await findVisible([UI.cardCheckbox(0)], { timeout: 8000, label: '第 1 张卡 checkbox' })
      await check1.check()
      const check2 = await findVisible([UI.cardCheckbox(1)], { timeout: 6000, label: '第 2 张卡 checkbox' })
      await check2.check()
      const groupBtn = await findVisible(UI.wrongGroupButton(), { timeout: 6000, label: '「组卷复习」按钮' })
      await groupBtn.click()
      const dialog = await findVisible([UI.groupDialog()], { timeout: 8000, label: '组卷弹窗' })
      const titleInput = await findVisible([dialog.locator('input[aria-label="复习卷标题"]')], { timeout: 6000 })
      await titleInput.fill(REVIEW_PAPER_TITLE)
      const subjectSelect = await findVisible([dialog.locator('select[aria-label="复习卷学科"]')], { timeout: 6000 })
      await subjectSelect.selectOption('数学')
      const confirm = await findVisible([dialog.locator('button[aria-label="生成复习卷"]')], { timeout: 6000 })
      await confirm.click()
      await waitHashRegex(/#\/paper\/[^/]+$/, 20000)
      const titleEl = await findVisible(UI.paperTitle(), { timeout: 12000, label: '复习卷标题' })
      check('group', `复习卷标题含「${REVIEW_PAPER_TITLE}」`, (await titleEl.innerText()).includes(REVIEW_PAPER_TITLE))
      const statsEl = await findVisible([UI.paperStats()], { timeout: 8000 })
      const statsText = (await statsEl.innerText()).replace(/\s+/g, ' ').trim()
      check('group', '复习卷统计「共 2 题」', /共\s*2\s*题/.test(statsText), statsText)

      await page.goto(WRONG_URL, { waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.wrongPage()], { timeout: 12000, label: '返回错题本' })
      await waitWrongCardCount(2)
      const reviewBtn = await findVisible(UI.wrongReviewButton(), { timeout: 8000, label: '「复习模式」按钮' })
      await reviewBtn.click()
      await findVisible([UI.reviewMode()], { timeout: 10000, label: '复习模式 [data-review-mode]' })
      // 进度文本在弹层挂载后异步渲染，轮询读取
      let progress = ''
      const deadline = Date.now() + 8000
      while (Date.now() < deadline) {
        progress = await bodyText()
        if (/第\s*\d+\s*\/\s*\d+\s*张/.test(progress)) break
        await page.waitForTimeout(150)
      }
      check('review', '复习模式出现且进度为「第 1 / 2 张」', /第\s*1\s*\/\s*2\s*张/.test(progress), (progress.match(/第\s*\d+\s*\/\s*\d+\s*张/)?.[0] ?? '未找到进度'))
      await shot('d6c-group.png', '组卷复习生成 2 题后的复习模式')
      const exit = await findVisible(UI.exitReviewButton(), { timeout: 6000, label: '「退出复习」按钮' })
      await exit.click()
      await waitForNotVisible(UI.reviewMode(), { timeout: 8000, label: '复习模式' })
      return { statsText }
    },
  ],
  [
    '7. reload 后持久化（2 题 / 统计 / 原因标签）',
    async () => {
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.wrongPage()], { timeout: 15000, label: '刷新后的错题本页面' })
      await waitWrongCardCount(2)
      await waitWrongStat('total', 2)
      check('persistence', '刷新后 2 道错题仍在且 total=2', true)
      const listText = await readWrongListText()
      check('persistence', '刷新后列表保留错误原因（计算失误/粗心）与标签（函数）', /计算失误|粗心/.test(listText) && /函数/.test(listText), listText.slice(0, 240))
      const firstCard = await findVisible([UI.wrongCards().nth(0)], { timeout: 8000, label: '刷新后第 1 张卡' })
      await firstCard.click()
      const detail = await findVisible([UI.wrongDetail()], { timeout: 10000, label: '刷新后详情' })
      const detailText = (await detail.innerText()).replace(/\s+/g, ' ').trim()
      check('persistence', '刷新后详情含标签「函数」', /函数/.test(detailText))
      const reasonValue = await (await findVisible([page.locator('[data-wrong-detail] select[aria-label="错误原因"]')], { timeout: 6000 })).inputValue()
      check('persistence', '刷新后错误原因持久化', reasonValue === 'calc' || reasonValue === 'careless', reasonValue)
      return { listText, reasonValue }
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
  phase: 'D6c（手动添加错题）',
  status: 'final',
  url: WRONG_URL,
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d6c.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d6c.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D6c 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
