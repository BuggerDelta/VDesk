#!/usr/bin/env node
/**
 * VDesk D5 验收脚本 —— 作答 / 判分（含漏选）/ 结果 / 错题 / 导出导入 / 打印 / 草稿持久化
 *
 * 覆盖：建材料+4 题试卷（单选5 / 多选10+漏选3 / 填空5 / 作文5 AI）→ 开始作答 →
 *       作答与自动保存 → reload 草稿回填 → 交卷 → 结果判分（8/25、客观 8/20、正确 1/3、部分 1、错题 2）→
 *       加入错题本 → 导出 JSON（download + fs 校验）→ 导入（新 id 副本）→ 打印页与打印媒体隐藏侧栏。
 *
 * 选择器基线（已静态核对 D5 集成后源码：AnswerPage/AnswerQuestion/AnswerNav/ResultPage/
 * PrintPaperPage/ImportPaperDialog/PaperHeader/PaperEditorPage/PaperPage + core attempts/paperJson）：
 *   作答页：[data-answer-page]/[data-answer-title]/[data-answer-progress]「已答 X / N」/[data-timer]/[data-save-status]/
 *           [data-answer-nav]/[data-answer-content]；[data-answer-question] 带 data-answer-question-id/type/index，
 *           material 带 data-answer-type="material" 且无 data-answer-index；aria-label：退出作答/交卷/确认交卷/
 *           跳到第 N 题/第 N 题 选项 A/第 N 题 第 M 空/第 N 题 作答/上一题/下一题（footer 交卷为「交卷（最后一题）」）
 *   结果页：[data-result-page]/[data-result-score]「8 / 25」/[data-result-objective]「8 / 20」/
 *           [data-result-correct]「1 / 3」/[data-result-partial-count]/[data-result-duration]/[data-result-pending]；
 *           [data-result-question]（仅非 material，data-correct=true/false/pending，漏选加 data-result-partial="true"）；
 *           材料 [data-result-material]；按钮 aria-label=返回试卷/打印成绩/再答一次/加入错题本（成功后「已加入错题本」disabled）
 *   导出：编辑页 button[aria-label="导出"] → [role=menu] menuitem「导出 JSON」「打印试卷」（容器 [data-export-menu]）
 *   导入：/#/paper button[aria-label="导入试卷"] → dialog[aria-label="导入试卷"] input[aria-label="选择试卷文件"]
 *   打印页：[data-print-page]/[data-print-question]（非 material，4 个）/[data-print-material]；aria-label=返回试卷/打印试卷
 *
 * 用法：
 *   node scripts/verify-d5.mjs
 *
 * 产物（均在 artifacts/）：
 *   d5-answer.png d5-resume.png d5-result.png d5-wrongbook.png d5-export.png d5-import.png d5-print.png
 *   fixtures/d5-export.vdesk-paper.json（导出的文件副本）
 *   verify-report-d5.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/f-*
 *
 * 退出码：0 = 全部通过且无 console error/pageerror；1 = 存在失败项或控制台错误；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const FAILURES = path.join(ARTIFACTS, 'failures')
const FIXTURES = path.join(ARTIFACTS, 'fixtures')
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
for (const dir of [ARTIFACTS, FAILURES, FIXTURES, TMP_DIR]) mkdirSync(dir, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const CHROME = DEFAULT_CHROME
const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const PAPER_TREE_URL = `${BASE}/#/paper`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'
const PAPER_TITLE = 'D5测试卷'
const MATERIAL_TEXT = '阅读材料：已知函数 f(x)=x²+2x，据此回答下列问题。'
const RUBRIC_TEXT = '1. 观点 2 分；2. 结构 2 分；3. 语言 1 分'
const SINGLE_SCORE = 5
const MULTIPLE_SCORE = 10
const MULTIPLE_PARTIAL = 3
const FILL_SCORE = 5
const ESSAY_SCORE = 5
const TOTAL_SCORE = SINGLE_SCORE + MULTIPLE_SCORE + FILL_SCORE + ESSAY_SCORE // 25
const OBJECTIVE_MAX = SINGLE_SCORE + MULTIPLE_SCORE + FILL_SCORE // 20
const EXPECTED_SCORE = SINGLE_SCORE + MULTIPLE_PARTIAL // 8
const EXPORT_PATH = path.join(FIXTURES, 'd5-export.vdesk-paper.json')
const SEARCH_TIMEOUT = 15000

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
 * D5 UI 选择器（task-19 约定；待「D5 已集成」后按源码定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  /* 试卷袋 / 编辑页（沿用 D4/D4b） */
  newPaper: () => [page.locator('button[aria-label="新建试卷"]')],
  importPaper: () => [page.locator('button[aria-label="导入试卷"]')],
  paperTitle: () => [page.locator('[data-paper-title]'), page.getByText(PAPER_TITLE, { exact: true })],
  paperStats: () => page.locator('[data-paper-stats]'),
  materialCount: () => page.locator('[data-material-count]'),
  addQuestion: () => [page.locator('button[aria-label="添加题目"]')],
  startAnswer: () => [page.locator('button[aria-label="开始作答"]')],
  exportButton: () => [page.locator('button[aria-label="导出"]')],
  exportJsonItem: () => [
    page.getByRole('menuitem', { name: /导出 JSON/ }),
    page.getByRole('button', { name: /导出 JSON/ }),
  ],
  printPaperItem: () => [
    page.getByRole('menuitem', { name: /打印试卷/ }),
    page.getByRole('button', { name: /打印试卷/ }),
  ],

  /* 新建试卷弹窗 */
  createButton: () => [page.getByRole('button', { name: '创建', exact: true })],
  subjectSelect: () => [page.locator('select[aria-label="学科"]')],
  durationInput: () => [page.locator('input[aria-label="建议时长（分钟）"]')],

  /* 题目编辑器（沿用 D4b） */
  dialog: () => page.locator('[role="dialog"]').last(),
  stemInput: (dialog) => dialog.locator('textarea[aria-label="题干"]'),
  optionInput: (dialog, letter) => dialog.locator(`input[aria-label="选项 ${letter} 内容"]`),
  correctOption: (dialog, letter) => dialog.locator(`input[aria-label="设为正确答案 ${letter}"]`),
  scoreInput: (dialog) => dialog.locator('input[aria-label="分值"]'),
  partialScoreInput: (dialog) => dialog.locator('input[aria-label="漏选分值"]'),
  aiGradingCheckbox: (dialog) => dialog.locator('input[type="checkbox"][aria-label="启用 AI 判题"]'),
  rubricInput: (dialog) => dialog.locator('textarea[aria-label="评分标准"]'),
  fillCount: (dialog) => dialog.locator('input[aria-label="填空数量"]'),
  fillAnswer: (dialog) => dialog.locator('textarea[aria-label="填空题答案"]'),
  saveQuestion: (dialog) => [
    dialog.locator('button[aria-label="保存题目"]'),
    dialog.getByRole('button', { name: /保存题目/ }),
  ],

  /* 作答页（已按 AnswerPage/AnswerQuestion/AnswerNav 源码定稿） */
  answerPage: () => page.locator('[data-answer-page]'),
  answerNav: () => page.locator('[data-answer-nav]'),
  answerProgress: () => page.locator('[data-answer-progress]'),
  answerTimer: () => page.locator('[data-timer]'),
  answerQuestions: () => page.locator('[data-answer-question]'),
  answerMaterial: () => page.locator('[data-answer-question][data-answer-type="material"]'),
  saveStatus: () => page.locator('[data-save-status]'),
  submitButton: () => [page.locator('button[aria-label="交卷"]')],
  confirmSubmit: () => [page.getByRole('button', { name: '确认交卷', exact: true })],
  exitAnswer: () => [page.locator('button[aria-label="退出作答"]')],

  /* 结果页（已按 ResultPage 源码定稿） */
  resultPage: () => page.locator('[data-result-page]'),
  resultScore: () => page.locator('[data-result-score]'),
  resultObjective: () => page.locator('[data-result-objective]'),
  resultCorrect: () => page.locator('[data-result-correct]'),
  resultPartialCount: () => page.locator('[data-result-partial-count]'),
  resultDuration: () => page.locator('[data-result-duration]'),
  resultPending: () => page.locator('[data-result-pending]'),
  resultQuestions: () => page.locator('[data-result-question]'),
  resultMaterial: () => page.locator('[data-result-material]'),
  addWrongButton: () => [page.locator('button[aria-label="加入错题本"]')],
  wrongButtonDone: () => [page.locator('button[aria-label="已加入错题本"]')],

  /* 导入弹窗 / 打印页（已按 ImportPaperDialog/PrintPaperPage 源码定稿） */
  importFileInput: () => [page.locator('input[type="file"][aria-label="选择试卷文件"]')],
  importDialog: () => page.locator('[role="dialog"][aria-label="导入试卷"]'),
  printPage: () => page.locator('[data-print-page]'),
  printQuestions: () => page.locator('[data-print-question]'),
  printMaterial: () => page.locator('[data-print-material]'),
  printButton: () => [page.locator('button[aria-label="打印试卷"]')],
  printBack: () => [page.locator('button[aria-label="返回试卷"]')],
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
  let materialCount = 0
  let materialText = ''
  const materialEl = await findVisibleOrNull([UI.materialCount()], { timeout: 1000 })
  if (materialEl) {
    materialText = (await materialEl.innerText()).replace(/\s+/g, ' ').trim()
    const materialMatch = materialText.match(/含\s*(\d+)\s*段材料/)
    if (materialMatch) materialCount = Number(materialMatch[1])
  }
  return {
    text,
    materialText,
    questionCount: countMatch ? Number(countMatch[1]) : null,
    totalScore: scoreMatch ? Number(scoreMatch[1]) : null,
    materialCount,
  }
}

async function waitPaperStats(questionCount, totalScore, { timeout = 15000, materialCount } = {}) {
  const deadline = Date.now() + timeout
  let stats = null
  while (Date.now() < deadline) {
    stats = await getPaperStats()
    const countOk = stats.questionCount === questionCount
    const scoreOk = stats.totalScore === totalScore
    const materialOk = materialCount === undefined || stats.materialCount === materialCount
    if (countOk && scoreOk && materialOk) return stats
    await page.waitForTimeout(150)
  }
  throw new StepFailure(
    `统计应为「共 ${questionCount} 题 · 总分 ${totalScore}」` +
      (materialCount !== undefined ? ` · 含 ${materialCount} 段材料` : '') +
      `，实际「${stats?.text ?? '未找到'}${stats?.materialText ? ' ' + stats.materialText : ''}」`,
  )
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
  const candidates = []
  for (const label of labels) {
    const pattern = label instanceof RegExp ? label : new RegExp(`^${label}$`)
    candidates.push(dialog.getByRole('button', { name: pattern }))
  }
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

async function saveQuestion(dialog, stepName, { expectClose = true } = {}) {
  const saveBtn = await findVisible(UI.saveQuestion(dialog), { timeout: 6000, label: '「保存题目」按钮' })
  await saveBtn.click()
  if (expectClose) {
    await waitForNotVisible(dialog, { timeout: 15000, label: '题目编辑器弹层' })
    await page.waitForTimeout(300)
  } else {
    await page.waitForTimeout(400)
  }
}

async function createPaperAndEnter() {
  await findVisible(UI.newPaper(), { timeout: 15000, label: '「新建试卷」按钮' })
  const newBtn = await findVisible(UI.newPaper(), { timeout: 8000, label: '「新建试卷」按钮' })
  await newBtn.click()
  const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '新建试卷弹窗' })
  const titleInput = await findVisible([dialog.locator('input[aria-label="试卷标题"]')], { timeout: 6000 })
  await titleInput.fill(PAPER_TITLE)
  const subject = await findVisible([dialog.locator('select[aria-label="学科"]')], { timeout: 4000 })
  await subject.selectOption('数学')
  const duration = await findVisible([dialog.locator('input[aria-label="建议时长（分钟）"]')], { timeout: 4000 })
  await duration.fill('45')
  const createBtn = await findVisible([dialog.getByRole('button', { name: '创建', exact: true })], { timeout: 4000 })
  await createBtn.click()
  await page.waitForURL(/#\/paper\/[^/]+$/, { timeout: 20000 })
  await findVisible([page.locator('[data-paper-editor]')], { timeout: 12000, label: '试卷编辑页' })
  await page.waitForTimeout(500)
  return currentHash()
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `f-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      printPage: !!document.querySelector('[data-print-page]'),
      progress: document.querySelector('[data-answer-progress]')?.innerText ?? null,
      timer: document.querySelector('[data-timer]')?.innerText ?? null,
      saveStatus: document.querySelector('[data-save-status]')?.innerText ?? null,
      resultScore: document.querySelector('[data-result-score]')?.innerText ?? null,
      resultObjective: document.querySelector('[data-result-objective]')?.innerText ?? null,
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
      printQuestions: [...document.querySelectorAll('[data-print-question]')].map((el) =>
        (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      ),
      buttons: [...document.querySelectorAll('button')].slice(0, 180).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        ariaLabel: b.getAttribute('aria-label'),
        title: b.getAttribute('title'),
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

/* ---------------------------------------------------------------------------
 * 验收链路（已按 D5 集成后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 新建「D5测试卷」并录入材料 + 4 题',
    async () => {
      await gotoWithRetry(PAPER_TREE_URL)
      const paperHash = await createPaperAndEnter()
      const paperId = paperHash.replace('#/paper/', '')
      meta.paperId = paperId
      check('build-paper', `已进入试卷编辑页（${paperHash}）`, /^#\/paper\/[^/]+$/.test(paperHash), paperHash)

      // 材料
      let dialog = await openAddEditor()
      await selectQuestionType(dialog, ['非题目内容'])
      let stem = await findVisible([UI.stemInput(dialog)], { timeout: 6000, label: '材料内容 textarea' })
      await stem.fill(MATERIAL_TEXT)
      await saveQuestion(dialog, 'build-paper')

      // 单选（5 分，正确答案 A）
      dialog = await openAddEditor()
      await selectQuestionType(dialog, ['单选题'])
      stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000 })
      await stem.fill('第1题：D5 单选测试题干')
      await fillChoiceOptions(dialog)
      await setCorrectOptions(dialog, ['A'])
      let score = await findVisible([UI.scoreInput(dialog)], { timeout: 5000 })
      await score.fill(String(SINGLE_SCORE))
      await saveQuestion(dialog, 'build-paper')

      // 多选（10 分 + 漏选 3，正确答案 A+B）
      dialog = await openAddEditor()
      await selectQuestionType(dialog, ['多选题'])
      stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000 })
      await stem.fill('第2题：D5 多选测试题干')
      await fillChoiceOptions(dialog)
      await setCorrectOptions(dialog, ['A', 'B'])
      score = await findVisible([UI.scoreInput(dialog)], { timeout: 5000 })
      await score.fill(String(MULTIPLE_SCORE))
      const partial = await findVisible([UI.partialScoreInput(dialog)], { timeout: 6000 })
      await partial.fill(String(MULTIPLE_PARTIAL))
      await saveQuestion(dialog, 'build-paper')

      // 填空（5 分，1 空）
      dialog = await openAddEditor()
      await selectQuestionType(dialog, ['填空题'])
      stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000 })
      await stem.fill('第3题：D5 填空测试题干')
      const blankCount = await findVisible([UI.fillCount(dialog)], { timeout: 5000 })
      await blankCount.fill('1')
      const fillAnswer = await findVisible([UI.fillAnswer(dialog)], { timeout: 5000 })
      await fillAnswer.fill('42')
      score = await findVisible([UI.scoreInput(dialog)], { timeout: 5000 })
      await score.fill(String(FILL_SCORE))
      await saveQuestion(dialog, 'build-paper')

      // 作文（5 分，启用 AI 判题 + 评分标准）
      dialog = await openAddEditor()
      await selectQuestionType(dialog, [/作文/])
      stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000 })
      await stem.fill('第4题：D5 作文测试题干')
      const aiCheckbox = await findVisible([UI.aiGradingCheckbox(dialog)], { timeout: 6000 })
      if (!(await aiCheckbox.isChecked())) await aiCheckbox.click()
      const rubric = await findVisible([UI.rubricInput(dialog)], { timeout: 6000 })
      await rubric.fill(RUBRIC_TEXT)
      score = await findVisible([UI.scoreInput(dialog)], { timeout: 5000 })
      await score.fill(String(ESSAY_SCORE))
      await saveQuestion(dialog, 'build-paper')

      const stats = await waitPaperStats(4, TOTAL_SCORE, { materialCount: 1 })
      check('build-paper', `统计为「共 4 题 · 总分 ${TOTAL_SCORE} · 含 1 段材料」`, true, `${stats.text} ${stats.materialText}`)
      return { paperId, stats }
    },
  ],
  [
    '2. 开始作答进入作答页',
    async () => {
      const startBtn = await findVisible(UI.startAnswer(), { timeout: 8000, label: '「开始作答」按钮' })
      await startBtn.click()
      await waitHashRegex(/#\/paper\/[^/]+\/answer$/, 20000)
      await findVisible([UI.answerPage()], { timeout: 12000, label: '作答页 [data-answer-page]' })
      await findVisible([UI.answerTimer()], { timeout: 6000, label: '[data-timer] 计时器' })
      const progress = (await (await findVisible([UI.answerProgress()], { timeout: 6000 })).innerText())
        .replace(/\s+/g, ' ')
        .trim()
      check('answer', '作答页出现计时器', true)
      check('answer', '进度为「已答 0 / 4」', /已答\s*0\s*\/\s*4/.test(progress), progress)
      check('answer', '存在题号导航 [data-answer-nav]', !!(await findVisible([UI.answerNav()], { timeout: 6000 })))
      const material = await findVisible([UI.answerMaterial()], { timeout: 8000, label: '作答页材料卡' })
      const materialHasIndex = await material.evaluate((el) => el.hasAttribute('data-answer-index'))
      check('answer', '材料卡存在且无 data-answer-index（不占题号）', !materialHasIndex)
      return { progress }
    },
  ],
  [
    '3. 作答 4 题并等待自动保存',
    async () => {
      // 单选 A
      const singleA = await findVisible([page.locator('[aria-label="第 1 题 选项 A"]')], {
        timeout: 8000,
        label: '第 1 题 选项 A',
      })
      await singleA.click()
      // 多选只选 A（故意漏选 B）
      const multiA = await findVisible([page.locator('[aria-label="第 2 题 选项 A"]')], {
        timeout: 6000,
        label: '第 2 题 选项 A',
      })
      await multiA.click()
      // 填空填错误答案
      const blank = await findVisible([page.locator('[aria-label="第 3 题 第 1 空"]')], {
        timeout: 6000,
        label: '第 3 题 第 1 空',
      })
      await blank.fill('错误答案')
      // 作文
      const essay = await findVisible([page.locator('[aria-label="第 4 题 作答"]')], {
        timeout: 6000,
        label: '第 4 题 作答',
      })
      await essay.fill('我的作文内容')

      // 最后一道输入后等待防抖保存真正落盘（500ms debounce + IndexedDB 写入），
      // 避免读到上一题遗留的「已自动保存」状态而提前 reload 丢最后一题。
      await page.waitForTimeout(1000)

      // 进度 4/4 + 自动保存状态
      const deadline = Date.now() + 12000
      let progress = ''
      let saveStatus = ''
      while (Date.now() < deadline) {
        progress = (await (await findVisible([UI.answerProgress()], { timeout: 4000 })).innerText())
          .replace(/\s+/g, ' ')
          .trim()
        saveStatus = (await (await findVisible([UI.saveStatus()], { timeout: 4000 })).innerText())
          .replace(/\s+/g, ' ')
          .trim()
        if (/已答\s*4\s*\/\s*4/.test(progress) && /已自动保存|已保存/.test(saveStatus)) break
        await page.waitForTimeout(300)
      }
      check('answer', '进度为「已答 4 / 4」', /已答\s*4\s*\/\s*4/.test(progress), progress)
      check('answer', '[data-save-status] 显示「已自动保存」', /已自动保存|已保存/.test(saveStatus), saveStatus)
      await shot('d5-answer.png', '作答 4 题后的作答页')
      return { progress, saveStatus }
    },
  ],
  [
    '4. 刷新验证草稿持久化',
    async () => {
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.answerPage()], { timeout: 15000, label: '刷新后的作答页' })
      await page.waitForTimeout(800)
      const progress = (await (await findVisible([UI.answerProgress()], { timeout: 8000 })).innerText())
        .replace(/\s+/g, ' ')
        .trim()
      check('resume', '刷新后进度为「已答 4 / 4」', /已答\s*4\s*\/\s*4/.test(progress), progress)
      const singleA = page.locator('[aria-label="第 1 题 选项 A"]')
      check('resume', '单选 A 回填（checked）', await singleA.isChecked())
      const multiA = page.locator('[aria-label="第 2 题 选项 A"]')
      check('resume', '多选 A 回填（checked）', await multiA.isChecked())
      const blank = page.locator('[aria-label="第 3 题 第 1 空"]')
      check('resume', '填空回填「错误答案」', (await blank.inputValue()) === '错误答案', await blank.inputValue())
      const essay = page.locator('[aria-label="第 4 题 作答"]')
      check('resume', '作文回填「我的作文内容」', (await essay.inputValue()) === '我的作文内容', await essay.inputValue())
      await shot('d5-resume.png', '刷新后草稿回填')
      return { progress }
    },
  ],
  [
    '5. 交卷',
    async () => {
      const submitBtn = await findVisible(UI.submitButton(), { timeout: 8000, label: '「交卷」按钮' })
      await submitBtn.click()
      await page.waitForTimeout(600)
      const confirm = await findVisibleOrNull(UI.confirmSubmit(), { timeout: 3000 })
      if (confirm) {
        await confirm.click()
        await page.waitForTimeout(500)
      }
      const hash = await waitHashRegex(/#\/paper\/[^/]+\/result\/[^/]+$/, 20000)
      await findVisible([UI.resultPage()], { timeout: 12000, label: '结果页 [data-result-page]' })
      check('submit', `交卷后进入结果页（${hash}）`, true, hash)
      meta.resultHash = hash
      return { hash }
    },
  ],
  [
    '6. 判分断言（8/25、客观 8/20、正确 1/3、部分 1）',
    async () => {
      const scoreEl = await findVisible([UI.resultScore()], { timeout: 8000, label: '结果页总分 [data-result-score]' })
      const scoreText = (await scoreEl.innerText()).replace(/\s+/g, ' ').trim()
      check('result', `总分显示 ${EXPECTED_SCORE} / ${TOTAL_SCORE}`, new RegExp(`${EXPECTED_SCORE}\\s*\\/\\s*${TOTAL_SCORE}`).test(scoreText), scoreText)
      const objectiveEl = await findVisible([UI.resultObjective()], { timeout: 6000, label: '客观题得分 [data-result-objective]' })
      const objectiveText = (await objectiveEl.innerText()).replace(/\s+/g, ' ').trim()
      check('result', `客观题得分显示 ${EXPECTED_SCORE} / ${OBJECTIVE_MAX}`, new RegExp(`${EXPECTED_SCORE}\\s*\\/\\s*${OBJECTIVE_MAX}`).test(objectiveText), objectiveText)
      const correctEl = await findVisible([UI.resultCorrect()], { timeout: 6000, label: '正确率 [data-result-correct]' })
      const correctText = (await correctEl.innerText()).replace(/\s+/g, ' ').trim()
      check('result', '正确率显示 1 / 3', /1\s*\/\s*3/.test(correctText), correctText)
      const partialEl = await findVisible([UI.resultPartialCount()], { timeout: 6000, label: '部分正确数 [data-result-partial-count]' })
      const partialText = (await partialEl.innerText()).replace(/\s+/g, ' ').trim()
      check('result', '部分正确数为 1', partialText === '1', partialText)
      const pendingEl = await findVisible([UI.resultPending()], { timeout: 6000, label: '待判分提示 [data-result-pending]' })
      const pendingText = (await pendingEl.innerText()).replace(/\s+/g, ' ').trim()
      check('result', '待判分提示为 1 道主观题', /1\s*道主观题/.test(pendingText), pendingText)
      check('result', '存在用时 [data-result-duration]', !!(await findVisible([UI.resultDuration()], { timeout: 4000 })))
      check('result', '材料卡单独渲染 [data-result-material]', !!(await findVisible([UI.resultMaterial()], { timeout: 4000 })))

      const resultCards = UI.resultQuestions()
      const count = await resultCards.count()
      check('result', '逐题结果卡片数量为 4（不含材料）', count === 4, `实际 ${count}`)
      const expected = [
        { index: 0, correct: 'true', partial: null, label: '单选正确' },
        { index: 1, correct: 'false', partial: 'true', label: '多选漏选（部分正确）' },
        { index: 2, correct: 'false', partial: null, label: '填空错误' },
        { index: 3, correct: 'pending', partial: null, label: '作文待判分' },
      ]
      for (const item of expected) {
        const card = resultCards.nth(item.index)
        const correct = await card.getAttribute('data-correct')
        const partial = await card.getAttribute('data-result-partial')
        check(
          'result',
          `第 ${item.index + 1} 题 data-correct=${item.correct}${item.partial === 'true' ? ' 且 data-result-partial=true' : ''}（${item.label}）`,
          correct === item.correct && (item.partial === null || partial === item.partial),
          `correct=${correct} partial=${partial}`,
        )
      }
      await shot('d5-result.png', '结果页判分概览')
      return { scoreText, objectiveText, correctText, partialText, pendingText }
    },
  ],
  [
    '7. 加入错题本',
    async () => {
      const wrongBtn = await findVisible(UI.addWrongButton(), { timeout: 8000, label: '「加入错题本」按钮' })
      await wrongBtn.click()
      await waitToast('wrongbook', /已加入\s*2\s*道错题/)
      const doneBtn = await findVisible(UI.wrongButtonDone(), { timeout: 6000, label: '「已加入错题本」按钮' })
      check('wrongbook', '按钮变为「已加入错题本」且 disabled', await doneBtn.isDisabled())
      await shot('d5-wrongbook.png', '加入错题本后的结果页')
      return {}
    },
  ],
  [
    '8. 导出 JSON 并校验文件',
    async () => {
      // 回试卷编辑页
      await page.goto(`${BASE}/#/paper/${meta.paperId}`, { waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([page.locator('[data-paper-editor]')], { timeout: 12000, label: '试卷编辑页' })
      const exportBtn = await findVisible(UI.exportButton(), { timeout: 8000, label: '「导出」按钮' })
      await exportBtn.click()
      const exportItem = await findVisible(UI.exportJsonItem(), { timeout: 6000, label: '菜单项「导出 JSON」' })
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        exportItem.click(),
      ])
      await download.saveAs(EXPORT_PATH)
      const payload = JSON.parse(readFileSync(EXPORT_PATH, 'utf8'))
      check('export', '导出文件 format 为 vdesk-paper', payload.format === 'vdesk-paper', payload.format)
      check('export', `paper.title 含「${PAPER_TITLE}」`, String(payload.paper?.title ?? '').includes(PAPER_TITLE), payload.paper?.title)
      check('export', 'questions 数为 5（材料 + 4 题）', Array.isArray(payload.questions) && payload.questions.length === 5, `实际 ${payload.questions?.length}`)
      const settings = payload.paper?.questionSettings ?? {}
      const byType = (type) => (payload.questions ?? []).find((question) => question.type === type)
      const single = byType('single')
      const multiple = byType('multiple')
      const fill = byType('fill')
      const essay = byType('essay')
      check('export', '单选题分值为 5', settings[single?.id]?.score === SINGLE_SCORE, JSON.stringify(settings[single?.id]))
      check(
        'export',
        `多选题分值 10 / 漏选分 ${MULTIPLE_PARTIAL}`,
        settings[multiple?.id]?.score === MULTIPLE_SCORE && settings[multiple?.id]?.partialScore === MULTIPLE_PARTIAL,
        JSON.stringify(settings[multiple?.id]),
      )
      check('export', '填空题分值为 5', settings[fill?.id]?.score === FILL_SCORE, JSON.stringify(settings[fill?.id]))
      check('export', '作文分值为 5 且 aiGrading=true + rubric 存在', settings[essay?.id]?.score === ESSAY_SCORE && essay?.aiGrading === true && !!essay?.rubric, `score=${settings[essay?.id]?.score} ai=${essay?.aiGrading}`)
      check('export', '导出含 1 条 material 非题目内容', (payload.questions ?? []).filter((question) => question.type === 'material').length === 1)
      await shot('d5-export.png', '导出 JSON 后的试卷编辑页')
      return { exportPath: rel(EXPORT_PATH), questionCount: payload.questions.length }
    },
  ],
  [
    '9. 导入 JSON（新 id 副本）',
    async () => {
      await page.goto(PAPER_TREE_URL, { waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(600)
      const importBtn = await findVisible(UI.importPaper(), { timeout: 10000, label: '试卷袋首页「导入试卷」按钮' })
      await importBtn.click()
      const dialog = await findVisible([UI.importDialog()], { timeout: 8000, label: '导入试卷弹窗' })
      const input = await findVisible([dialog.locator('input[type="file"][aria-label="选择试卷文件"]')], {
        timeout: 6000,
        label: '「选择试卷文件」input',
      })
      await input.setInputFiles(EXPORT_PATH)
      const newHash = await waitHashRegex(/#\/paper\/[^/]+$/, 20000)
      const newId = newHash.replace('#/paper/', '')
      const importToast = await findVisibleOrNull(
        [page.locator('[aria-live="polite"]').filter({ hasText: /已导入/ })],
        { timeout: 3000 },
      )
      checkSoft('import', '导入成功 toast（已导入「D5测试卷」）', !!importToast)
      check('import', `导入后进入新试卷页（${newHash}）`, /^#\/paper\/[^/]+$/.test(newHash), newHash)
      check('import', '导入生成新 id（≠ 原试卷 id）', newId !== meta.paperId, `new=${newId} old=${meta.paperId}`)
      const titleEl = await findVisible([page.locator('[data-paper-title]')], { timeout: 12000, label: '导入后的试卷标题' })
      check('import', `标题含「${PAPER_TITLE}」`, (await titleEl.innerText()).includes(PAPER_TITLE))
      const stats = await waitPaperStats(4, TOTAL_SCORE, { materialCount: 1 })
      check('import', `导入后统计「共 4 题 · 总分 ${TOTAL_SCORE} · 含 1 段材料」`, true, `${stats.text} ${stats.materialText}`)
      meta.importedPaperId = newId
      await shot('d5-import.png', '导入后的试卷编辑页')
      return { newHash, newId }
    },
  ],
  [
    '10. 打印页与打印媒体',
    async () => {
      await page.goto(`${BASE}/#/paper/${meta.importedPaperId}/print`, { waitUntil: 'networkidle', timeout: 30000 })
      await findVisible([UI.printPage()], { timeout: 12000, label: '打印页 [data-print-page]' })
      const printCount = await UI.printQuestions().count()
      check('print', '打印页题目数量为 4', printCount === 4, `实际 ${printCount}`)
      const printText = await bodyText()
      check('print', '打印页包含材料正文', printText.includes('阅读材料'))
      check('print', '打印页材料块数量为 1', (await UI.printMaterial().count()) === 1)
      check('print', '打印页存在「打印试卷」按钮', !!(await findVisibleOrNull(UI.printButton(), 4000)))
      check('print', '打印页存在「返回试卷」按钮', !!(await findVisibleOrNull(UI.printBack(), 4000)))
      await page.emulateMedia({ media: 'print' })
      await page.waitForTimeout(400)
      const asideHidden = await page.evaluate(() => {
        const aside = document.querySelector('aside')
        if (!aside) return true
        const style = getComputedStyle(aside)
        return style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0'
      })
      check('print', '打印媒体下应用侧栏被隐藏', asideHidden)
      await shot('d5-print.png', '打印媒体下的打印页')
      await page.emulateMedia({ media: 'screen' })
      return { printCount }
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
  phase: 'D5（作答/结果/错题/导出导入/打印）',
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d5.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d5.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D5 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
