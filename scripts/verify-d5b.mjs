#!/usr/bin/env node
/**
 * VDesk D5b 专项验收脚本 —— 填空题多答案判分 + 标记题目（答题卡角标 / 刷新保留）
 *
 * 覆盖：
 * A) 填空多答案判分：填空 2 空、答案「空山新雨后 ||| 派/π」；作答「空山新雨后」「派」→ 结果正确 5/5；
 *    再答一次把第 1 空填错 → 结果错误 0/5（防「一律判对」）。
 * B) 标记题目：作答页 [data-flag-button] 点第 1、3 题 → [data-flag-count]=2、按钮 aria-pressed=true、
 *    [data-answer-nav] [data-flagged="true"] 数量=2；page.reload 后标记保留；取消第 1 题 → 数量=1。
 * C) 交卷后结果页正常（不回归）。
 *
 * 选择器基线（已静态核对 D5 修改集成后源码 AnswerPage/AnswerQuestion/AnswerNav + core gradeFillAnswer/toggleFlag）：
 *   作答页：[data-answer-page]/[data-answer-progress]/[data-timer]/[data-save-status]/
 *           [data-answer-nav]/[data-answer-question]（data-answer-index/type）
 *   标记：题目卡 [data-flag-button]（aria-pressed；aria-label=标记第 N 题/取消标记第 N 题）、
 *         header [data-flag-count]（常驻，文本「已标记 N」）、答题卡 [data-answer-nav] [data-flagged="true"]；
 *         toggleFlag 异步写库 → 断言 count 前轮询
 *   作答控件：第 N 题 第 M 空（填空）；结果页 [data-result-question]（data-correct）、
 *           得分文本「得分 X / Y 分」；按钮 aria-label=再答一次；交卷确认「确认交卷」
 *
 * 用法：
 *   node scripts/verify-d5b.mjs
 *
 * 产物（均在 artifacts/）：
 *   d5b-fill-graded.png  d5b-fill-wrong.png  d5b-flagged.png  d5b-flag-persist.png
 *   verify-report-d5b.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/g-*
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
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'

const PAPER_TITLE = 'D5b专项卷'
const FILL_STEM = '第1题：填空专项测试（多答案判分）'
const FILL_CORRECT = '空山新雨后 ||| 派/π'
const FILL_ANSWER_OK = ['空山新雨后', '派'] // 第 2 空命中可选答案
const FILL_ANSWER_BAD = ['错误答案', '派'] // 第 1 空错误
const FILL_SCORE = 5
const SINGLE_STEM = '第2题：单选测试题干'
const MULTIPLE_STEM = '第3题：多选测试题干'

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
 * D5b UI 选择器（task-22 约定；待「D5 修改已集成」后按源码定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  /* 试卷袋 / 编辑页（沿用 D5） */
  newPaper: () => [page.locator('button[aria-label="新建试卷"]')],
  paperTitle: () => [page.locator('[data-paper-title]'), page.getByText(PAPER_TITLE, { exact: true })],
  paperStats: () => page.locator('[data-paper-stats]'),
  addQuestion: () => [page.locator('button[aria-label="添加题目"]')],
  startAnswer: () => [page.locator('button[aria-label="开始作答"]')],

  /* 题目编辑器（沿用 D4b/D5） */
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

  /* 作答页（标记为 D5 修改新增） */
  answerPage: () => page.locator('[data-answer-page]'),
  answerProgress: () => page.locator('[data-answer-progress]'),
  answerNav: () => page.locator('[data-answer-nav]'),
  answerNavFlagged: () => page.locator('[data-answer-nav] [data-flagged="true"]'),
  flagCount: () => page.locator('[data-flag-count]'),
  answerQuestion: (index) => page.locator(`[data-answer-question][data-answer-index="${index}"]`),
  submitButton: () => [page.locator('button[aria-label="交卷"]')],
  confirmSubmit: () => [page.getByRole('button', { name: '确认交卷', exact: true })],
  saveStatus: () => page.locator('[data-save-status]'),

  /* 结果页 */
  resultPage: () => page.locator('[data-result-page]'),
  resultQuestions: () => page.locator('[data-result-question]'),
  answerAgain: () => [page.locator('button[aria-label="再答一次"]')],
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

/* -------------------------------- 标记 helper -------------------------------- */

async function flagButton(index) {
  return findVisible([UI.answerQuestion(index).locator('[data-flag-button]')], {
    timeout: 8000,
    label: `第 ${index} 题 [data-flag-button]`,
  })
}

async function flagCountText() {
  const el = await findVisible([UI.flagCount()], { timeout: 8000, label: '[data-flag-count]' })
  return (await el.innerText()).replace(/\s+/g, ' ').trim()
}

async function navFlaggedCount() {
  try {
    return await UI.answerNavFlagged().count()
  } catch {
    return 0
  }
}

/** 等 [data-flag-count] 显示指定数字（toggleFlag 异步写库，断言前轮询） */
async function waitFlagCount(expected, { timeout = 8000 } = {}) {
  const deadline = Date.now() + timeout
  let text = ''
  while (Date.now() < deadline) {
    text = await flagCountText()
    const match = text.match(/(\d+)/)
    if (match && Number(match[1]) === expected) return text
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`[data-flag-count] 应为「已标记 ${expected}」，实际「${text}」`)
}

async function waitNavFlagged(expected, { timeout = 8000 } = {}) {
  const deadline = Date.now() + timeout
  let actual = -1
  while (Date.now() < deadline) {
    actual = await navFlaggedCount()
    if (actual === expected) return actual
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`[data-answer-nav] [data-flagged="true"] 应为 ${expected}，实际 ${actual}`)
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `g-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      answerPage: !!document.querySelector('[data-answer-page]'),
      resultPage: !!document.querySelector('[data-result-page]'),
      progress: document.querySelector('[data-answer-progress]')?.innerText ?? null,
      flagCount: document.querySelector('[data-flag-count]')?.innerText ?? null,
      navFlagged: document.querySelectorAll('[data-answer-nav] [data-flagged="true"]').length,
      flagButtons: [...document.querySelectorAll('[data-flag-button]')].map((el) => ({
        ariaLabel: el.getAttribute('aria-label'),
        pressed: el.getAttribute('aria-pressed'),
        text: (el.innerText || '').trim().slice(0, 40),
      })),
      answerQuestions: [...document.querySelectorAll('[data-answer-question]')].map((el) => ({
        type: el.getAttribute('data-answer-type'),
        index: el.getAttribute('data-answer-index'),
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      })),
      resultQuestions: [...document.querySelectorAll('[data-result-question]')].map((el) => ({
        id: el.getAttribute('data-result-question-id'),
        correct: el.getAttribute('data-correct'),
        partial: el.getAttribute('data-result-partial'),
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      })),
      resultScore: document.querySelector('[data-result-score]')?.innerText ?? null,
      buttons: [...document.querySelectorAll('button')].slice(0, 160).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        ariaLabel: b.getAttribute('aria-label'),
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.disabled,
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input,textarea')].slice(0, 60).map((i) => ({
        tag: i.tagName.toLowerCase(),
        type: i.getAttribute('type'),
        ariaLabel: i.getAttribute('aria-label'),
        value: (i.value || '').slice(0, 200),
        checked: i.checked,
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => ({
        label: d.getAttribute('aria-label'),
        text: (d.innerText || '').slice(0, 500),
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
 * 验收链路（已按 D5 修改集成后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 新建「D5b专项卷」：填空（2 空、多答案）+ 单选 + 多选',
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

      // 填空（2 空，第 2 空可选答案「派/π」）
      let editor = await openAddEditor()
      await selectQuestionType(editor, ['填空题'])
      let stem = await findVisible([UI.stemInput(editor)], { timeout: 5000 })
      await stem.fill(FILL_STEM)
      const blankCount = await findVisible([UI.fillCount(editor)], { timeout: 5000 })
      await blankCount.fill('2')
      const fillAnswer = await findVisible([UI.fillAnswer(editor)], { timeout: 5000 })
      await fillAnswer.fill(FILL_CORRECT)
      const fillScore = await findVisible([UI.scoreInput(editor)], { timeout: 5000 })
      await fillScore.fill(String(FILL_SCORE))
      await saveQuestion(editor, 'build-paper')

      // 单选
      editor = await openAddEditor()
      await selectQuestionType(editor, ['单选题'])
      stem = await findVisible([UI.stemInput(editor)], { timeout: 5000 })
      await stem.fill(SINGLE_STEM)
      await fillChoiceOptions(editor)
      await setCorrectOptions(editor, ['A'])
      const singleScore = await findVisible([UI.scoreInput(editor)], { timeout: 5000 })
      await singleScore.fill('5')
      await saveQuestion(editor, 'build-paper')

      // 多选
      editor = await openAddEditor()
      await selectQuestionType(editor, ['多选题'])
      stem = await findVisible([UI.stemInput(editor)], { timeout: 5000 })
      await stem.fill(MULTIPLE_STEM)
      await fillChoiceOptions(editor)
      await setCorrectOptions(editor, ['A', 'B'])
      const multipleScore = await findVisible([UI.scoreInput(editor)], { timeout: 5000 })
      await multipleScore.fill('5')
      await saveQuestion(editor, 'build-paper')

      const stats = await waitPaperStats(3, 15)
      check('build-paper', '统计为「共 3 题 · 总分 15」', true, stats.text)
      return { paperId: meta.paperId, stats }
    },
  ],
  [
    '2. 开始作答：填对填空 + 标记第 1/3 题 + reload 保留',
    async () => {
      const startBtn = await findVisible(UI.startAnswer(), { timeout: 8000, label: '「开始作答」按钮' })
      await startBtn.click()
      await waitHashRegex(/#\/paper\/[^/]+\/answer$/, 20000)
      await findVisible([UI.answerPage()], { timeout: 12000, label: '作答页' })
      await findVisible([UI.answerNav()], { timeout: 6000, label: '题号导航' })

      // 填空作答（第 1 题 2 空）
      const blank1 = await findVisible([page.locator('[aria-label="第 1 题 第 1 空"]')], { timeout: 8000 })
      await blank1.fill(FILL_ANSWER_OK[0])
      const blank2 = await findVisible([page.locator('[aria-label="第 1 题 第 2 空"]')], { timeout: 6000 })
      await blank2.fill(FILL_ANSWER_OK[1])

      // 标记第 1、3 题（toggleFlag 异步写库，逐次等待）
      const flag1 = await flagButton(1)
      await flag1.click()
      await waitFlagCount(1)
      const flag3 = await flagButton(3)
      await flag3.click()
      const countText = await waitFlagCount(2)
      const navCount = await waitNavFlagged(2)

      check('flags', '[data-flag-count] 显示「已标记 2」', /2/.test(countText), countText)
      check('flags', '第 1 题标记按钮 aria-pressed=true', (await flag1.getAttribute('aria-pressed')) === 'true')
      check('flags', '第 3 题标记按钮 aria-pressed=true', (await flag3.getAttribute('aria-pressed')) === 'true')
      check('flags', '答题卡 [data-flagged="true"] 数量为 2', navCount === 2, `实际 ${navCount}`)
      await shot('d5b-flagged.png', '标记第 1/3 题后的作答页')

      // reload 保留（从 attempt.flaggedQuestionIds 回填）
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.answerPage()], { timeout: 15000, label: '刷新后的作答页' })
      const countAfterReload = await waitFlagCount(2)
      const navAfterReload = await waitNavFlagged(2)
      const progressAfterReload = (await (await findVisible([UI.answerProgress()], { timeout: 8000 })).innerText())
        .replace(/\s+/g, ' ')
        .trim()
      check('flags', '刷新后 [data-flag-count] 仍显示 2', /2/.test(countAfterReload), countAfterReload)
      check('flags', '刷新后答题卡角标数量仍为 2', navAfterReload === 2, `实际 ${navAfterReload}`)
      const flag1After = await flagButton(1)
      check('flags', '刷新后第 1 题按钮仍 aria-pressed=true', (await flag1After.getAttribute('aria-pressed')) === 'true')
      checkSoft('flags', '刷新后作答草稿仍在（已答 1 / 3）', /已答\s*1\s*\/\s*3/.test(progressAfterReload), progressAfterReload)
      await shot('d5b-flag-persist.png', '刷新后标记仍保留')

      // 取消第 1 题标记
      await flag1After.click()
      const countAfterUnflag = await waitFlagCount(1)
      const navAfterUnflag = await waitNavFlagged(1)
      check('flags', '取消第 1 题后 [data-flag-count] 为 1', /1/.test(countAfterUnflag) && !/2/.test(countAfterUnflag), countAfterUnflag)
      check('flags', '取消后答题卡角标数量为 1', navAfterUnflag === 1, `实际 ${navAfterUnflag}`)
      return { countText, countAfterReload, countAfterUnflag, progressAfterReload }
    },
  ],
  [
    '3. 交卷后填空判分：多答案应判对（5/5）',
    async () => {
      await page.waitForTimeout(800) // 等 500ms debounce 自动保存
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
      const firstCard = await findVisible([UI.resultQuestions().nth(0)], { timeout: 8000, label: '结果页第 1 题卡片' })
      const correct = await firstCard.getAttribute('data-correct')
      const text = (await firstCard.innerText()).replace(/\s+/g, ' ').trim()
      check('fill-grading', '填空作答「空山新雨后 + 派」结果 data-correct=true', correct === 'true', correct || undefined)
      checkSoft('fill-grading', '结果第 1 题卡为填空题', /填空/.test(text), text.slice(0, 120))
      check('fill-grading', '填空多答案判分得分为 5 / 5', /得分\s*5\s*\/\s*5\s*分/.test(text), text.slice(0, 200))
      await shot('d5b-fill-graded.png', '多答案填空判对（5/5）')
      return { correct, text }
    },
  ],
  [
    '4. 再答一次：第 1 空填错应判错（0/5，防一律判对）',
    async () => {
      const again = await findVisible(UI.answerAgain(), { timeout: 8000, label: '「再答一次」按钮' })
      await again.click()
      await waitHashRegex(/#\/paper\/[^/]+\/answer$/, 20000)
      await findVisible([UI.answerPage()], { timeout: 12000, label: '新作答页' })
      await page.waitForTimeout(600)
      const freshProgress = (await (await findVisible([UI.answerProgress()], { timeout: 8000 })).innerText())
        .replace(/\s+/g, ' ')
        .trim()
      checkSoft('fill-grading', '再答一次为全新 attempt（已答 0 / 3）', /已答\s*0\s*\/\s*3/.test(freshProgress), freshProgress)

      const blank1 = await findVisible([page.locator('[aria-label="第 1 题 第 1 空"]')], { timeout: 8000 })
      await blank1.fill(FILL_ANSWER_BAD[0])
      const blank2 = await findVisible([page.locator('[aria-label="第 1 题 第 2 空"]')], { timeout: 6000 })
      await blank2.fill(FILL_ANSWER_BAD[1])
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
      const firstCard = await findVisible([UI.resultQuestions().nth(0)], { timeout: 8000, label: '结果页第 1 题卡片' })
      const correct = await firstCard.getAttribute('data-correct')
      const text = (await firstCard.innerText()).replace(/\s+/g, ' ').trim()
      check('fill-grading', '第 1 空填错后 data-correct=false', correct === 'false', correct || undefined)
      check('fill-grading', '填空错误得分为 0 / 5', /得分\s*0\s*\/\s*5\s*分/.test(text), text.slice(0, 200))
      await shot('d5b-fill-wrong.png', '填空填错判 0 分（防一律判对）')
      return { correct, text }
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
  phase: 'D5b（填空多答案判分 + 标记题目）',
  status: 'final',
  url: PAPER_TREE_URL,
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d5b.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d5b.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D5b 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
