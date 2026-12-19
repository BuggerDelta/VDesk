#!/usr/bin/env node
/**
 * VDesk D6 验收脚本 —— 错题入库 / 筛选 / 搜索 / 详情 / 掌握度 / 复习模式 / 组卷 / 删除
 *
 * 数据准备复用 D5 UI 流程：新建 3 题试卷（单选 5 / 多选 5 / 填空 5）→ 全部答错（单选选错、多选漏选、
 * 填空填错）→ 交卷 → 加入错题本（预期 3 道：单选 false、多选 partial、填空 false）。
 *
 * 选择器基线（已静态核对 D6 集成后源码 WrongPage/WrongFilters/WrongCardItem/WrongList/
 * GroupPaperDialog/WrongDetail/WrongReviewMode/WrongQuestionView + core wrongbook）：
 *   根 [data-wrong-page]；统计 [data-wrong-stat="total|unmastered|reviewing|mastered|dueToday"]（innerText 纯数字）；
 *   搜索 input[aria-label="搜索错题"]（200ms 防抖）；「复习模式」「组卷复习」aria-label；
 *   筛选容器 [data-wrong-filters]，按钮 [data-wrong-filter="all|due|subject|mastery|tag|reason|time"][data-wrong-filter-value]；
 *   列表 [data-wrong-list]/[data-wrong-list-count]；卡片 [data-wrong-card]（data-wrong-id/data-mastery/data-due、aria-current）；
 *   勾选 input[type=checkbox][aria-label^="选择错题"]；批量条 [data-batch-bar] + 批量设为未掌握/复习中/已掌握、
 *   「把选中错题组卷」「删除选中错题」「清空选择」；空态「还没有错题」「没有符合条件的错题」；
 *   详情 [data-wrong-detail]、select[aria-label="错误原因"]（value=concept/calc/…）、
 *   textarea[aria-label="反思笔记"]（600ms 自动保存，[data-note-status]）、input[aria-label="添加错题标签"]、
 *   button[aria-label="设为未掌握/复习中/已掌握"]、[aria-label="删除错题"]（确认「删除」）；
 *   复习 [data-review-mode]/[data-review-card]（data-review-index/data-review-flipped）、
 *   退出复习/显示答案/隐藏答案/上一张/下一张；进度「第 i / N 张」；掌握度按钮 aria-label 设为…
 *   组卷弹窗标题「组卷复习」、input[aria-label="复习卷标题"]、select[aria-label="复习卷学科"]、
 *   类型「试卷/作业」、button[aria-label="生成复习卷"]；删除确认标题「删除选中的错题？」，确认「确认删除」。
 *
 * 用法：
 *   node scripts/verify-d6.mjs
 *
 * 产物（均在 artifacts/）：
 *   d6-list.png d6-review.png d6-group-paper.png d6-delete.png
 *   verify-report-d6.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/h-*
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
const PAPER_TREE_URL = `${BASE}/#/paper`
const WRONG_URL = `${BASE}/#/wrong`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'

const PAPER_TITLE = 'D6错题卷'
const SINGLE_STEM = '第1题：错题本单选测试'
const MULTIPLE_STEM = '第2题：错题本多选测试'
const FILL_STEM = '第3题：错题本填空测试'
const FILL_CORRECT = '答案A'
const FILL_WRONG = '错误'
const REVIEW_PAPER_TITLE = 'D6复习卷'
const EXPECTED_WRONG_COUNT = 3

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
 * D6 UI 选择器（task-26 约定；待「D6 已集成」后按源码定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  /* 试卷袋 / 编辑页（沿用 D5） */
  newPaper: () => [page.locator('button[aria-label="新建试卷"]')],
  paperTitle: () => [page.locator('[data-paper-title]')],
  paperStats: () => page.locator('[data-paper-stats]'),
  addQuestion: () => [page.locator('button[aria-label="添加题目"]')],
  startAnswer: () => [page.locator('button[aria-label="开始作答"]')],

  /* 题目编辑器（沿用 D5） */
  stemInput: (dialog) => dialog.locator('textarea[aria-label="题干"]'),
  optionInput: (dialog, letter) => dialog.locator(`input[aria-label="选项 ${letter} 内容"]`),
  correctOption: (dialog, letter) => dialog.locator(`input[aria-label="设为正确答案 ${letter}"]`),
  scoreInput: (dialog) => dialog.locator('input[aria-label="分值"]'),
  fillCount: (dialog) => dialog.locator('input[aria-label="填空数量"]'),
  fillAnswer: (dialog) => dialog.locator('textarea[aria-label="填空题答案"]'),
  saveQuestion: (dialog) => [
    dialog.locator('button[aria-label="保存题目"]'),
    dialog.getByRole('button', { name: /保存题目/ }),
  ],

  /* 作答 / 结果页（沿用 D5） */
  answerPage: () => page.locator('[data-answer-page]'),
  submitButton: () => [page.locator('button[aria-label="交卷"]')],
  confirmSubmit: () => [page.getByRole('button', { name: '确认交卷', exact: true })],
  resultPage: () => page.locator('[data-result-page]'),
  addWrongButton: () => [page.locator('button[aria-label="加入错题本"]')],

  /* 错题本页面（已按 WrongPage/WrongFilters/WrongList/WrongCardItem 源码定稿） */
  wrongPage: () => page.locator('[data-wrong-page]'),
  wrongTitle: () => [page.getByRole('heading', { name: '错题本' }), page.getByText('错题本', { exact: true })],
  wrongStat: (key) => page.locator(`[data-wrong-stat="${key}"]`),
  wrongList: () => page.locator('[data-wrong-list]'),
  wrongListCount: () => page.locator('[data-wrong-list-count]'),
  wrongCards: () => page.locator('[data-wrong-card]'),
  wrongSearch: () => page.locator('input[aria-label="搜索错题"]'),
  wrongReviewButton: () => [page.locator('button[aria-label="复习模式"]')],
  wrongGroupButton: () => [page.locator('button[aria-label="组卷复习"]')],
  wrongEmptyFiltered: () => [page.getByText('没有符合条件的错题', { exact: true })],  wrongDetail: () => page.locator('[data-wrong-detail]'),
  reasonSelect: () => page.locator('select[aria-label="错误原因"]'),
  noteInput: () => page.locator('textarea[aria-label="反思笔记"]'),
  noteStatus: () => page.locator('[data-note-status]'),
  wrongTagInput: () => page.locator('input[aria-label="添加错题标签"]'),
  masteryButton: (label) => [page.locator(`button[aria-label="设为${label}"]`)],
  batchMasteredButton: () => [page.locator('button[aria-label="批量设为已掌握"]')],
  deleteSelectedButton: () => [page.locator('button[aria-label="删除选中错题"]')],
  cardCheckbox: (index) =>
    page.locator('input[type="checkbox"][aria-label^="选择错题"]').nth(index),

  /* 复习模式（TODO(D6 集成后按源码定稿)） */
  reviewMode: () => page.locator('[data-review-mode]'),
  reviewCards: () => page.locator('[data-review-card]'),
  reviewProgress: () => page.locator('[data-review-progress]'),
  showAnswerButton: () => [page.locator('button[aria-label="显示答案"]')],
  exitReviewButton: () => [page.locator('button[aria-label="退出复习"]')],
  reviewMasteredButton: () => [page.locator('[data-review-mode] button[aria-label="设为已掌握"]')],

  /* 组卷弹窗（TODO(D6 集成后按源码定稿)） */
  groupDialog: () => page.locator('[role="dialog"]'),
  groupTitleInput: () => [page.locator('input[aria-label="复习卷标题"]')],
  groupSubjectSelect: () => [page.locator('select[aria-label="复习卷学科"]')],
  groupConfirmButton: () => [page.locator('button[aria-label="生成复习卷"]')],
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

async function isAnyVisible(locators, timeout = 1500) {
  return (await findVisibleOrNull(locators, { timeout })) !== null
}

async function waitForNotVisible(locator, { timeout = 8000, label = '' } = {}) {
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

/* -------------------------------- 试卷/统计 helper -------------------------------- */

async function getPaperStats() {
  const el = await findVisible([UI.paperStats()], { timeout: 12000, label: '统计 data-paper-stats' })
  const text = (await el.innerText()).replace(/\s+/g, ' ').trim()
  const countMatch = text.match(/共\s*(\d+)\s*题/)
  const scoreMatch = text.match(/总分\s*(\d+(?:\.\d+)?)/)
  return {
    text,
    questionCount: countMatch ? Number(countMatch[1]) : null,
    totalScore: scoreMatch ? Number(scoreMatch[1]) : null,
  }
}

async function waitPaperStats(questionCount, totalScore, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout
  let stats = null
  while (Date.now() < deadline) {
    stats = await getPaperStats()
    if (stats.questionCount === questionCount && stats.totalScore === totalScore) return stats
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`统计应为「共 ${questionCount} 题 · 总分 ${totalScore}」，实际「${stats?.text ?? '未找到'}」`)
}

/* -------------------------------- 错题统计 helper -------------------------------- */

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

async function waitWrongCardCount(expected, { timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout
  let actual = -1
  while (Date.now() < deadline) {
    actual = await UI.wrongCards().count()
    if (actual === expected) return actual
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`错题卡片数量应为 ${expected}，实际 ${actual}`)
}

/* -------------------------------- 题目编辑器 helper -------------------------------- */

async function openAddEditor() {
  const addBtn = await findVisible(UI.addQuestion(), { timeout: 8000, label: '「添加题目」按钮' })
  await addBtn.click()
  const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '题目编辑器弹层' })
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

async function fillChoiceOptions(dialog, values = { A: '选项甲', B: '选项乙', C: '选项丙', D: '选项丁' }) {
  for (const [letter, value] of Object.entries(values)) {
    const input = await findVisible([UI.optionInput(dialog, letter)], {
      timeout: 6000,
      label: `选项 ${letter} 内容输入框`,
    })
    await input.fill(value)
  }
}

async function setCorrectOptions(dialog, letters) {
  for (const letter of letters) {
    const input = await findVisible([UI.correctOption(dialog, letter)], {
      timeout: 5000,
      label: `设为正确答案 ${letter}`,
    })
    if (!(await input.isChecked())) await input.click()
  }
}

async function saveQuestion(dialog, stepName) {
  const saveBtn = await findVisible(UI.saveQuestion(dialog), { timeout: 6000, label: '「保存题目」按钮' })
  await saveBtn.click()
  await waitForNotVisible(dialog, { timeout: 15000, label: '题目编辑器弹层' })
  await page.waitForTimeout(300)
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `h-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
        due: el.getAttribute('data-due'),
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      })),
      detail: (() => {
        const el = document.querySelector('[data-wrong-detail]')
        return el ? (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 800) : null
      })(),
      noteStatus: document.querySelector('[data-note-status]')?.innerText ?? null,
      reviewMode: !!document.querySelector('[data-review-mode]'),
      reviewCards: document.querySelectorAll('[data-review-card]').length,
      reviewFlipped: document.querySelector('[data-review-card]')?.getAttribute('data-review-flipped') ?? null,
      buttons: [...document.querySelectorAll('button')].slice(0, 180).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        ariaLabel: b.getAttribute('aria-label'),
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.disabled,
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input,textarea,select')].slice(0, 60).map((i) => ({
        tag: i.tagName.toLowerCase(),
        type: i.getAttribute('type'),
        ariaLabel: i.getAttribute('aria-label'),
        value: (i.value || '').slice(0, 200),
        checked: i.checked,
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

/* -------------------------------- 错题筛选 helper -------------------------------- */

/** 点击筛选面板里的按钮（学科/掌握度/标签/原因/全部错题），优先 role=button，再回退文本 */
async function clickFilter(group, value) {
  const selector =
    `[data-wrong-filters] [data-wrong-filter="${group}"]` +
    (value !== undefined ? `[data-wrong-filter-value="${value}"]` : '')
  const btn = await findVisible([page.locator(selector)], {
    timeout: 6000,
    label: `筛选 ${group}${value !== undefined ? `=${value}` : ''}`,
  })
  await btn.click()
  await page.waitForTimeout(450)
}

async function clearWrongFilters() {
  await clickFilter('all')
  await page.waitForTimeout(400)
}

async function readWrongListCount() {
  const el = await findVisible([UI.wrongListCount()], { timeout: 8000, label: '[data-wrong-list-count]' })
  return (await el.innerText()).replace(/\s+/g, ' ').trim()
}

async function waitStatAtLeast(key, minimum, { timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout
  let text = ''
  while (Date.now() < deadline) {
    text = await readWrongStat(key)
    const value = statNumber(text)
    if (value !== null && value >= minimum) return { text, value }
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`[data-wrong-stat="${key}"] 应 ≥ ${minimum}，实际「${text}」`)
}

/* ---------------------------------------------------------------------------
 * 验收链路（已按 D6 集成后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 造错题数据：建 3 题试卷 → 全部答错 → 交卷 → 加入错题本',
    async () => {
      await gotoWithRetry(PAPER_TREE_URL)
      const newBtn = await findVisible(UI.newPaper(), { timeout: 15000, label: '「新建试卷」按钮' })
      await newBtn.click()
      const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '新建试卷弹窗' })
      const titleInput = await findVisible([dialog.locator('input[aria-label="试卷标题"]')], { timeout: 6000 })
      await titleInput.fill(PAPER_TITLE)
      const subject = await findVisible([dialog.locator('select[aria-label="学科"]')], { timeout: 4000 })
      await subject.selectOption('数学')
      const createBtn = await findVisible([dialog.getByRole('button', { name: '创建', exact: true })], { timeout: 4000 })
      await createBtn.click()
      await page.waitForURL(/#\/paper\/[^/]+$/, { timeout: 20000 })
      await findVisible([page.locator('[data-paper-editor]')], { timeout: 12000, label: '试卷编辑页' })
      await page.waitForTimeout(500)
      meta.paperId = (await currentHash()).replace('#/paper/', '')

      // 单选（答案 A）
      let editor = await openAddEditor()
      await selectQuestionType(editor, ['单选题'])
      let stem = await findVisible([UI.stemInput(editor)], { timeout: 5000 })
      await stem.fill(SINGLE_STEM)
      await fillChoiceOptions(editor)
      await setCorrectOptions(editor, ['A'])
      let score = await findVisible([UI.scoreInput(editor)], { timeout: 5000 })
      await score.fill('5')
      await saveQuestion(editor, 'seed')

      // 多选（答案 A+B）
      editor = await openAddEditor()
      await selectQuestionType(editor, ['多选题'])
      stem = await findVisible([UI.stemInput(editor)], { timeout: 5000 })
      await stem.fill(MULTIPLE_STEM)
      await fillChoiceOptions(editor)
      await setCorrectOptions(editor, ['A', 'B'])
      score = await findVisible([UI.scoreInput(editor)], { timeout: 5000 })
      await score.fill('5')
      await saveQuestion(editor, 'seed')

      // 填空（答案「答案A」，1 空）
      editor = await openAddEditor()
      await selectQuestionType(editor, ['填空题'])
      stem = await findVisible([UI.stemInput(editor)], { timeout: 5000 })
      await stem.fill(FILL_STEM)
      const blankCount = await findVisible([UI.fillCount(editor)], { timeout: 5000 })
      await blankCount.fill('1')
      const fillAnswer = await findVisible([UI.fillAnswer(editor)], { timeout: 5000 })
      await fillAnswer.fill(FILL_CORRECT)
      score = await findVisible([UI.scoreInput(editor)], { timeout: 5000 })
      await score.fill('5')
      await saveQuestion(editor, 'seed')

      await waitPaperStats(3, 15)
      check('seed', '建卷统计为「共 3 题 · 总分 15」', true)

      // 开始作答并全部答错
      const startBtn = await findVisible(UI.startAnswer(), { timeout: 8000, label: '「开始作答」按钮' })
      await startBtn.click()
      await waitHashRegex(/#\/paper\/[^/]+\/answer$/, 20000)
      await findVisible([UI.answerPage()], { timeout: 12000, label: '作答页' })
      const singleB = await findVisible([page.locator('[aria-label="第 1 题 选项 B"]')], { timeout: 8000 })
      await singleB.click()
      const multiA = await findVisible([page.locator('[aria-label="第 2 题 选项 A"]')], { timeout: 6000 })
      await multiA.click()
      const blank = await findVisible([page.locator('[aria-label="第 3 题 第 1 空"]')], { timeout: 6000 })
      await blank.fill(FILL_WRONG)
      await page.waitForTimeout(900)
      const submitBtn = await findVisible(UI.submitButton(), { timeout: 8000, label: '「交卷」按钮' })
      await submitBtn.click()
      await page.waitForTimeout(600)
      const confirm = await findVisibleOrNull(UI.confirmSubmit(), { timeout: 3000 })
      if (confirm) {
        await confirm.click()
        await page.waitForTimeout(500)
      }
      await waitHashRegex(/#\/paper\/[^/]+\/result\/[^/]+$/, 20000)
      await findVisible([UI.resultPage()], { timeout: 12000, label: '结果页' })
      meta.resultHash = await currentHash()

      // 加入错题本（预期 3 道：单选错误 + 多选部分正确 + 填空错误）
      const addWrong = await findVisible(UI.addWrongButton(), { timeout: 8000, label: '「加入错题本」按钮' })
      await addWrong.click()
      const toast = await waitToast('seed', /已加入\s*\d+\s*道错题/)
      checkSoft('seed', `加入错题本数量为 ${EXPECTED_WRONG_COUNT} 道`, new RegExp(`已加入\\s*${EXPECTED_WRONG_COUNT}\\s*道错题`).test(toast.text), toast.text)
      return { paperId: meta.paperId, toast: toast.text }
    },
  ],
  [
    '2. 进入错题本：标题 + 统计（total=3 / unmastered=3）',
    async () => {
      await page.goto(WRONG_URL, { waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(700)
      const title = await findVisible(UI.wrongTitle(), { timeout: 12000, label: '错题本标题' })
      check('wrong-list', '错题本页面标题存在', /错题本/.test(await title.innerText()))
      check('wrong-list', '存在根节点 [data-wrong-page] 与列表 [data-wrong-list]', !!(await findVisible([UI.wrongPage()], { timeout: 8000 })) && !!(await findVisible([UI.wrongList()], { timeout: 8000 })))
      const totalText = await waitWrongStat('total', EXPECTED_WRONG_COUNT)
      check('wrong-list', `[data-wrong-stat="total"] 为 ${EXPECTED_WRONG_COUNT}`, true, totalText)
      const unmasteredText = await waitWrongStat('unmastered', EXPECTED_WRONG_COUNT)
      check('wrong-list', `[data-wrong-stat="unmastered"] 为 ${EXPECTED_WRONG_COUNT}`, true, unmasteredText)
      await waitWrongCardCount(EXPECTED_WRONG_COUNT)
      check('wrong-list', '错题列表渲染 3 张 [data-wrong-card]', true)
      const listCountText = await readWrongListCount()
      check('wrong-list', `[data-wrong-list-count] 为 ${EXPECTED_WRONG_COUNT}`, statNumber(listCountText) === EXPECTED_WRONG_COUNT, listCountText)
      await shot('d6-list.png', '错题本列表（3 道，未掌握）')
      return { totalText, unmasteredText }
    },
  ],
  [
    '3. 分类筛选：学科数学 / 未掌握 / 全部错题',
    async () => {
      await clickFilter('subject', '数学')
      await waitWrongCardCount(EXPECTED_WRONG_COUNT)
      check('filters', '学科筛选「数学」后仍为 3 道', true)
      await clickFilter('mastery', '0')
      await waitWrongCardCount(EXPECTED_WRONG_COUNT)
      check('filters', '掌握度筛选「未掌握」后仍为 3 道', true)
      await clearWrongFilters()
      await waitWrongCardCount(EXPECTED_WRONG_COUNT)
      check('filters', '「全部错题」清空筛选后仍为 3 道', true)
      return {}
    },
  ],
  [
    '4. 详情：错误原因 / 反思笔记 / 标签 / 设为复习中',
    async () => {
      // 列表按「今日待复习优先、更新时间倒序」排序，首张不一定是第 1 题；
      // 直接定位题干含「第1题」的卡片，避免依赖排序。
      const firstCard = await findVisible(
        [UI.wrongCards().filter({ hasText: '第1题' })],
        { timeout: 10000, label: '题干含「第1题」的错题卡' },
      )
      await firstCard.click()
      const detail = await findVisible([UI.wrongDetail()], { timeout: 12000, label: '错题详情 [data-wrong-detail]' })
      const detailText = (await detail.innerText()).replace(/\s+/g, ' ').trim()
      check('detail', '详情出现且题干可见（含「错题本单选测试」或「第1题」）', /错题本单选测试|第1题/.test(detailText), detailText.slice(0, 160))

      const reasonSelect = await findVisible([UI.reasonSelect()], { timeout: 8000, label: '错误原因 select' })
      await reasonSelect.selectOption('concept')
      await page.waitForTimeout(400)
      await waitToast('detail', /已保存错误原因/)

      const note = await findVisible([UI.noteInput()], { timeout: 8000, label: '反思笔记 textarea' })
      await note.fill('注意定义域')
      const deadline = Date.now() + 12000
      let noteStatus = ''
      while (Date.now() < deadline) {
        const statusEl = await findVisibleOrNull([UI.noteStatus()], { timeout: 1500 })
        noteStatus = statusEl ? (await statusEl.innerText()).replace(/\s+/g, ' ').trim() : ''
        if (/已保存/.test(noteStatus)) break
        await page.waitForTimeout(300)
      }
      check('detail', '反思笔记自动保存（[data-note-status] 显示已保存）', /已保存/.test(noteStatus), noteStatus)

      const tagInput = await findVisible([UI.wrongTagInput()], { timeout: 8000, label: '添加错题标签 input' })
      await tagInput.fill('函数')
      await tagInput.press('Enter')
      await page.waitForTimeout(600)

      const reviewing = await findVisible(UI.masteryButton('复习中'), { timeout: 6000, label: '「设为复习中」按钮' })
      await reviewing.click()
      await waitWrongStat('unmastered', 2)
      await waitWrongStat('reviewing', 1)
      check('detail', '设为复习中后统计：未掌握 2 / 复习中 1', true)
      return { noteStatus }
    },
  ],
  [
    '5. 筛选联动：标签 / 原因 / 搜索 / 空态',
    async () => {
      await clickFilter('tag', '函数')
      await waitWrongCardCount(1)
      check('filters', '标签「函数」筛选后 1 道', true)
      check('filters', '标签筛选后 [data-wrong-list-count] 为 1', statNumber(await readWrongListCount()) === 1)
      await clearWrongFilters()
      await clickFilter('reason', 'concept')
      await waitWrongCardCount(1)
      check('filters', '错误原因「概念不清」筛选后 1 道', true)
      await clearWrongFilters()

      const search = await findVisible([UI.wrongSearch()], { timeout: 8000, label: '搜索错题 input' })
      await search.fill('第1题')
      await waitWrongCardCount(1)
      check('filters', '搜索「第1题」后 1 道', true)
      await search.fill('zzz')
      await findVisible(UI.wrongEmptyFiltered(), { timeout: 8000, label: '筛选空态' })
      check('filters', '搜索「zzz」出现「没有符合条件的错题」', true)
      await search.fill('')
      await clearWrongFilters()
      await waitWrongCardCount(EXPECTED_WRONG_COUNT)
      check('filters', '清空搜索与筛选后恢复 3 道', true)
      return {}
    },
  ],
  [
    '6. 刷新后详情数据仍在（错误原因 / 反思 / 标签 / 掌握度）',
    async () => {
      // 编辑过的卡片（掌握度=复习中）在排序中可能不在首位，显式选中它
      const reviewingCard = await findVisible([page.locator('[data-wrong-card][data-mastery="1"]')], {
        timeout: 8000,
        label: '复习中的错题卡',
      })
      await reviewingCard.click()
      await findVisible([UI.wrongDetail()], { timeout: 10000, label: '刷新前的错题详情' })
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.wrongPage()], { timeout: 15000, label: '刷新后的错题本页面' })
      const reviewingCardAfter = await findVisible([page.locator('[data-wrong-card][data-mastery="1"]')], {
        timeout: 12000,
        label: '刷新后的复习中错题卡',
      })
      await reviewingCardAfter.click()
      await findVisible([UI.wrongDetail()], { timeout: 12000, label: '刷新后的错题详情' })
      await page.waitForTimeout(700)
      const reasonValue = await (await findVisible([UI.reasonSelect()], { timeout: 8000 })).inputValue()
      check('persistence', '错误原因持久化为 concept', reasonValue === 'concept', reasonValue)
      const noteValue = await (await findVisible([UI.noteInput()], { timeout: 6000 })).inputValue()
      check('persistence', '反思笔记持久化为「注意定义域」', noteValue === '注意定义域', noteValue)
      const detail = await findVisible([UI.wrongDetail()], { timeout: 6000 })
      const detailText = (await detail.innerText()).replace(/\s+/g, ' ').trim()
      checkSoft('persistence', '标签「函数」持久化（详情内）', /函数/.test(detailText), detailText.slice(0, 160))
      const reviewingBtn = await findVisible(UI.masteryButton('复习中'), { timeout: 6000 })
      check('persistence', '掌握度为「复习中」（aria-pressed=true）', (await reviewingBtn.getAttribute('aria-pressed')) === 'true')
      return { reasonValue, noteValue }
    },
  ],
  [
    '7. 批量掌握度：勾选前两道 → 批量设为已掌握',
    async () => {
      const check1 = await findVisible([UI.cardCheckbox(0)], { timeout: 8000, label: '第 1 张卡 checkbox' })
      await check1.check()
      const check2 = await findVisible([UI.cardCheckbox(1)], { timeout: 6000, label: '第 2 张卡 checkbox' })
      await check2.check()
      const batch = await findVisible(UI.batchMasteredButton(), { timeout: 6000, label: '「批量设为已掌握」按钮' })
      await batch.click()
      const mastered = await waitStatAtLeast('mastered', 2)
      check('batch', '批量设为已掌握后已掌握 ≥ 2', true, mastered.text)
      await page.waitForTimeout(500)
      return { masteredText: mastered.text }
    },
  ],
  [
    '8. 复习模式：翻卡显示答案 + 设为已掌握 + 退出',
    async () => {
      const reviewBtn = await findVisible(UI.wrongReviewButton(), { timeout: 8000, label: '「复习模式」按钮' })
      await reviewBtn.click()
      await findVisible([UI.reviewMode()], { timeout: 10000, label: '复习模式 [data-review-mode]' })
      // 复习卡片在弹层挂载后的下一次提交才渲染，轮询避免因首帧为空误判
      let cardCount = 0
      const cardDeadline = Date.now() + 8000
      while (Date.now() < cardDeadline) {
        cardCount = await UI.reviewCards().count()
        if (cardCount >= 1) break
        await page.waitForTimeout(150)
      }
      check('review', '复习模式出现卡片（≥1）', cardCount >= 1, `实际 ${cardCount}`)
      const progressText = (await bodyText()).match(/第\s*\d+\s*\/\s*\d+\s*张/)?.[0] ?? ''
      check('review', '进度文本显示「第 i / N 张」', /第\s*\d+\s*\/\s*\d+\s*张/.test(progressText), progressText)

      const showAnswer = await findVisible(UI.showAnswerButton(), { timeout: 6000, label: '「显示答案」按钮' })
      await showAnswer.click()
      await page.waitForTimeout(500)
      const flipped = await page.locator('[data-review-card]').first().getAttribute('data-review-flipped')
      check('review', '显示答案后 [data-review-flipped="true"]', flipped === 'true', flipped || undefined)
      const body = await bodyText()
      checkSoft('review', '翻面后显示正确答案/解析', /正确答案|我的答案|解析/.test(body))
      await shot('d6-review.png', '复习模式：显示答案（翻面）')

      const mastered = await findVisible(UI.reviewMasteredButton(), { timeout: 6000, label: '复习模式「设为已掌握」' })
      await mastered.click()
      await waitToast('review', /掌握度已更新/, { soft: true })
      const exit = await findVisible(UI.exitReviewButton(), { timeout: 6000, label: '「退出复习」按钮' })
      await exit.click()
      await waitForNotVisible(UI.reviewMode(), { timeout: 8000, label: '复习模式' })
      check('review', '退出复习后关闭复习模式', true)
      return { cardCount, flipped }
    },
  ],
  [
    '9. 组卷复习：勾选 2 道 → 生成 D6复习卷',
    async () => {
      const check1 = await findVisible([UI.cardCheckbox(0)], { timeout: 8000, label: '第 1 张卡 checkbox' })
      await check1.check()
      const check2 = await findVisible([UI.cardCheckbox(1)], { timeout: 6000, label: '第 2 张卡 checkbox' })
      await check2.check()
      const groupBtn = await findVisible(UI.wrongGroupButton(), { timeout: 6000, label: '「组卷复习」按钮' })
      await groupBtn.click()
      const dialog = await findVisible([UI.groupDialog()], { timeout: 8000, label: '组卷弹窗' })
      const dialogLabel = await dialog.getAttribute('aria-label')
      checkSoft('group', '组卷弹窗标题为「组卷复习」', dialogLabel === '组卷复习', dialogLabel || undefined)
      const titleInput = await findVisible([dialog.locator('input[aria-label="复习卷标题"]')], { timeout: 6000 })
      await titleInput.fill(REVIEW_PAPER_TITLE)
      const subjectSelect = await findVisible([dialog.locator('select[aria-label="复习卷学科"]')], { timeout: 6000 })
      await subjectSelect.selectOption('数学')
      const examBtn = await findVisibleOrNull([dialog.getByRole('button', { name: '试卷', exact: true })], { timeout: 2000 })
      if (examBtn) checkSoft('group', '组卷类型默认「试卷」', (await examBtn.getAttribute('aria-pressed')) === 'true')
      const confirm = await findVisible([dialog.locator('button[aria-label="生成复习卷"]')], { timeout: 6000 })
      await confirm.click()
      const groupToast = await findVisibleOrNull(
        [page.locator('[aria-live="polite"]').filter({ hasText: /已生成复习卷/ })],
        { timeout: 5000 },
      )
      checkSoft('group', '生成成功 toast「已生成复习卷…（N 题）」', !!groupToast)
      await waitHashRegex(/#\/paper\/[^/]+$/, 20000)
      const hash = await currentHash()
      check('group', `生成复习卷后进入 /#/paper/<id>（${hash}）`, /#\/paper\/[^/]+$/.test(hash), hash)
      const titleEl = await findVisible([page.locator('[data-paper-title]')], { timeout: 12000, label: '复习卷标题' })
      check('group', `复习卷标题含「${REVIEW_PAPER_TITLE}」`, (await titleEl.innerText()).includes(REVIEW_PAPER_TITLE))
      const stats = await getPaperStats()
      check('group', '复习卷统计「共 2 题」', stats.questionCount === 2, stats.text)
      await shot('d6-group-paper.png', '组卷生成的复习卷')
      await page.goto(WRONG_URL, { waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.wrongPage()], { timeout: 12000, label: '返回错题本页面' })
      await waitWrongCardCount(EXPECTED_WRONG_COUNT)
      await page.waitForTimeout(400)
      return { hash, stats }
    },
  ],
  [
    '10. 删除选中错题：total 3 → 2',
    async () => {
      // 先清空可能残留的选择，再勾选 1 道
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
      const before = statNumber(await readWrongStat('total')) ?? EXPECTED_WRONG_COUNT
      const check1 = await findVisible([UI.cardCheckbox(0)], { timeout: 8000, label: '第 1 张卡 checkbox' })
      await check1.check()
      const delBtn = await findVisible(UI.deleteSelectedButton(), { timeout: 6000, label: '「删除选中错题」按钮' })
      await delBtn.click()
      const dialog = await findVisible([UI.groupDialog()], { timeout: 6000, label: '删除确认框' })
      const dialogLabel = await dialog.getAttribute('aria-label')
      checkSoft('delete', '删除确认框标题为「删除选中的错题？」', dialogLabel === '删除选中的错题？', dialogLabel || undefined)
      const confirm = await findVisible(
        [dialog.getByRole('button', { name: '确认删除', exact: true })],
        { timeout: 4000, label: '「确认删除」按钮' },
      )
      await confirm.click()
      await page.waitForTimeout(800)
      const totalText = await waitWrongStat('total', before - 1)
      check('delete', `删除 1 道后 total 从 ${before} 变为 ${before - 1}`, true, totalText)
      check('delete', `删除后列表数量为 ${before - 1}`, statNumber(await readWrongListCount()) === before - 1)
      await shot('d6-delete.png', '删除错题后的列表')
      return { before, totalText }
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
  phase: 'D6（错题本）',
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d6.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d6.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D6 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
