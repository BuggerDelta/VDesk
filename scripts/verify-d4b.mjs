#!/usr/bin/env node
/**
 * VDesk D4 优化验收脚本 —— 非题目内容 / 不定项 / 试卷级分值 + 漏选分 / AI 判题
 *
 * 覆盖：材料（material）不参与题号与计分、单选/多选/不定项分值与漏选分、
 *       主观题启用 AI 判题 + 评分标准、材料排序与题号重算、刷新持久化、校验规则、console error。
 *
 * 选择器基线（已静态核对 D4 优化集成后源码，只读 src 不改）：
 *   - header：[data-paper-stats] 恰为「共 N 题 · 总分 X」；有材料时另有 [data-material-count]「· 含 M 段材料」；
 *     button[aria-label="AI 判题"] 存在且 disabled（title「AI 判题将在 D8 接入」）
 *   - 卡片：[data-question-card] + data-question-type / data-question-id；
 *     material 无 data-question-index、带 data-material="true"；多选/不定项有 data-partial-score；
 *     answer/essay 启用 AI 后带 data-ai-grading="true"
 *   - material 操作按钮：上移/下移/编辑/删除/拖动 + 「第 M 段材料」（如「下移第 1 段材料」）
 *   - 编辑器：弹层 aria-label「添加题目/编辑题目/添加非题目内容/编辑非题目内容」；
 *     题型按钮 aria-label=单选题/多选题/不定项选择/判断题/填空题/解答题/作文 / 主观题/非题目内容；
 *     textarea[aria-label="题干"]、input[aria-label="分值"]、input[aria-label="漏选分值"]、
 *     checkbox[aria-label="启用 AI 判题"]、textarea[aria-label="评分标准"]、
 *     选项 input[aria-label="选项 A 内容"]、正确答案 input[aria-label="设为正确答案 A"]；
 *     按钮「保存题目」「取消」（aria-label）；校验错误 role=alert（多选/漏选分错误用「；」拼接）
 *
 * 用法：
 *   node scripts/verify-d4b.mjs
 *
 * 产物（均在 artifacts/）：
 *   d4b-material.png  d4b-scores.png  d4b-ai-grading.png
 *   d4b-reorder.png   d4b-persisted.png  d4b-validation.png
 *   verify-report-d4b.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/e-*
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
const PAPER_TITLE = 'D4优化卷'
const MATERIAL_TEXT = '已知：函数 f(x)=x²+2x，据此解答第 6~8 题。'
const RUBRIC_TEXT = '1. 观点 2 分；2. 结构 2 分；3. 语言 1 分'
const SEARCH_TIMEOUT = 12000

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const requestFailures = []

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
 * D4b UI 选择器（task-15 约定；待「D4 优化已集成」后按源码定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  /* 试卷袋树 / 新建试卷（沿用 D4） */
  newPaper: () => [
    page.locator('button[aria-label="新建试卷"]'),
    page.getByRole('button', { name: '新建试卷' }),
  ],
  paperTitle: () => [page.locator('[data-paper-title]'), page.getByText(PAPER_TITLE, { exact: true })],
  paperStats: () => page.locator('[data-paper-stats]'),
  materialCount: () => page.locator('[data-material-count]'),
  addQuestion: () => [
    page.locator('button[aria-label="添加题目"]'),
    page.getByRole('button', { name: '添加题目' }),
  ],
  aiGradingHeader: () => [page.locator('button[aria-label="AI 判题"]')],
  backToTree: () => [page.locator('button[aria-label="返回试卷袋"]')],

  /* 新建试卷弹窗（沿用 D4 选择器；若类型按钮可访问名回归则兼容） */
  paperTitleInput: () => [page.locator('input[aria-label="试卷标题"]')],
  subjectSelect: () => [page.locator('select[aria-label="学科"]')],
  paperKindExam: () => [
    page.getByRole('button', { name: '试卷', exact: true }),
    page.getByRole('button', { name: /试卷$/ }),
  ],
  durationInput: () => [page.locator('input[aria-label="建议时长（分钟）"]')],
  createButton: () => [page.getByRole('button', { name: '创建', exact: true })],

  /* 题目编辑器（D4 优化新增字段） */
  dialog: () => page.locator('[role="dialog"]').last(),
  materialTypeButton: () => [
    page.getByRole('button', { name: '非题目内容', exact: true }),
    page.getByRole('button', { name: /非题目内容/ }),
  ],
  stemInput: (dialog) => dialog.locator('textarea[aria-label="题干"]'),
  optionInput: (dialog, letter) => dialog.locator(`input[aria-label="选项 ${letter} 内容"]`),
  correctOption: (dialog, letter) => dialog.locator(`input[aria-label="设为正确答案 ${letter}"]`),
  scoreInput: (dialog) => dialog.locator('input[aria-label="分值"]'),
  partialScoreInput: (dialog) => dialog.locator('input[aria-label="漏选分值"]'),
  aiGradingCheckbox: (dialog) => dialog.locator('input[type="checkbox"][aria-label="启用 AI 判题"]'),
  rubricInput: (dialog) => dialog.locator('textarea[aria-label="评分标准"]'),
  referenceAnswer: (dialog) => dialog.locator('textarea[aria-label="参考答案"]'),
  saveQuestion: (dialog) => [
    dialog.locator('button[aria-label="保存题目"]'),
    dialog.getByRole('button', { name: /保存题目/ }),
  ],
  cancelQuestion: (dialog) => dialog.locator('button[aria-label="取消"]'),
  alert: (dialog) => dialog.locator('[role="alert"]'),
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

/* -------------------------------- 试卷/统计 helper -------------------------------- */

/** 解析「共 N 题 · 总分 X」（stats）+ 可选「· 含 M 段材料」（[data-material-count]） */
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
      `，实际「${stats?.text ?? '未找到'}」`,
  )
}

/* -------------------------------- 题目卡片 helper -------------------------------- */

function cards() {
  return page.locator('[data-question-card]')
}

function cardByType(type) {
  return page.locator(`[data-question-card][data-question-type="${type}"]`)
}

async function cardCount() {
  try {
    return await cards().count()
  } catch {
    return 0
  }
}

async function cardTexts() {
  try {
    const texts = await cards().allInnerTexts()
    return texts.map((text) => (text || '').replace(/\s+/g, ' ').trim())
  } catch {
    return []
  }
}

async function cardTypes() {
  try {
    return await cards().evaluateAll((els) => els.map((el) => el.getAttribute('data-question-type')))
  } catch {
    return []
  }
}

async function waitCardCount(expected, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout
  let actual = -1
  while (Date.now() < deadline) {
    actual = await cardCount()
    if (actual === expected) return actual
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`题目卡片数量应为 ${expected}，实际 ${actual}`)
}

async function waitMaterialIndex(expectedIndex, { timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout
  let types = []
  while (Date.now() < deadline) {
    types = await cardTypes()
    if (types[expectedIndex] === 'material') return types
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`材料卡片位置应为第 ${expectedIndex + 1} 项，实际类型顺序 ${JSON.stringify(types)}`)
}

/** 卡片内的编辑/删除/上移/下移按钮（material 的按钮文案可能与题号不同，用正则兼容） */
function cardButton(cardLocator, action) {
  return cardLocator.getByRole('button', { name: new RegExp(action) })
}

async function clickCardButton(cardLocator, action) {
  const btn = await findVisible([cardButton(cardLocator, action)], {
    timeout: 6000,
    label: `卡片内「${action}」按钮`,
  })
  await btn.click()
  await page.waitForTimeout(500)
  return btn
}

/* -------------------------------- 编辑器 helper -------------------------------- */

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
    candidates.push(dialog.getByRole('radio', { name: pattern }))
  }
  const btn = await findVisible(candidates, { timeout: 6000, label: '题型按钮' })
  await btn.click()
  await page.waitForTimeout(350)
}

/** 选择题：填 A–D 选项内容（默认 4 项，校验要求全部非空） */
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

async function readEditorAlert(dialog) {
  const alert = await findVisibleOrNull([UI.alert(dialog)], { timeout: 4000 })
  if (!alert) return null
  return (await alert.innerText()).replace(/\s+/g, ' ').trim()
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `e-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      bodyText: (document.body?.innerText || '').slice(0, 3500),
      cards: [...document.querySelectorAll('[data-question-card]')].map((el) => ({
        type: el.getAttribute('data-question-type'),
        index: el.getAttribute('data-question-index'),
        partial: el.getAttribute('data-partial-score'),
        text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      })),
      buttons: [...document.querySelectorAll('button')].slice(0, 160).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        ariaLabel: b.getAttribute('aria-label'),
        title: b.getAttribute('title'),
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.disabled,
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input,textarea,select')].slice(0, 50).map((i) => ({
        tag: i.tagName.toLowerCase(),
        type: i.getAttribute('type'),
        ariaLabel: i.getAttribute('aria-label'),
        placeholder: i.getAttribute('placeholder'),
        value: (i.value || '').slice(0, 200),
        checked: i.checked,
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => ({
        label: d.getAttribute('aria-label'),
        text: (d.innerText || '').slice(0, 800),
      })),
      alerts: [...document.querySelectorAll('[role=alert]')].map((a) => (a.innerText || '').slice(0, 300)),
      stats: [...document.querySelectorAll('[data-paper-stats]')].map((el) => (el.innerText || '').trim()),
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
 * 验收链路（已按 D4 优化集成后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 新建「D4优化卷」并检查 header',
    async () => {
      await gotoWithRetry(PAPER_TREE_URL)
      const newBtn = await findVisible(UI.newPaper(), { timeout: 15000, label: '「新建试卷」按钮' })
      await newBtn.click()
      const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '新建试卷弹窗' })
      const titleInput = await findVisible([dialog.locator('input[aria-label="试卷标题"]')], {
        timeout: 6000,
        label: '试卷标题输入框',
      })
      await titleInput.fill(PAPER_TITLE)
      const subject = await findVisible([dialog.locator('select[aria-label="学科"]')], { timeout: 4000 })
      await subject.selectOption('数学')
      const duration = await findVisible([dialog.locator('input[aria-label="建议时长（分钟）"]')], { timeout: 4000 })
      await duration.fill('60')
      const createBtn = await findVisible([dialog.getByRole('button', { name: '创建', exact: true })], {
        timeout: 4000,
      })
      await createBtn.click()
      await page.waitForURL(/#\/paper\/[^/]+$/, { timeout: 20000 })
      const titleEl = await findVisible(UI.paperTitle(), { timeout: 12000, label: `试卷标题「${PAPER_TITLE}」` })
      check('header', `编辑页标题为「${PAPER_TITLE}」`, (await titleEl.innerText()).includes(PAPER_TITLE))
      // 占位的 disabled「AI 判题」按钮已在界面去 AI 味时移除（AI 判分在作答结果页可用）
      check('header', 'header 不再显示占位「AI 判题」按钮', (await page.locator('button[aria-label="AI 判题"]').count()) === 0)
      const stats = await waitPaperStats(0, 0, { materialCount: 0 })
      check('header', '新建后统计「共 0 题 · 总分 0」', true, stats.text)
      return { hash: await currentHash(), stats }
    },
  ],
  [
    '2. 添加「非题目内容」（material）',
    async () => {
      const dialog = await openAddEditor()
      await selectQuestionType(dialog, ['非题目内容', /非题目内容/])
      const dialogLabel = await dialog.getAttribute('aria-label')
      check('material', '非题目内容弹层标题为「添加非题目内容」', dialogLabel === '添加非题目内容', dialogLabel || undefined)
      const stem = await findVisible([UI.stemInput(dialog)], { timeout: 6000, label: '内容 textarea（题干）' })
      await stem.fill(MATERIAL_TEXT)
      await saveQuestion(dialog, 'material')
      await waitCardCount(1)
      const materialCard = await findVisible([cardByType('material')], { timeout: 8000, label: 'material 卡片' })
      const materialText = (await materialCard.innerText()).replace(/\s+/g, ' ').trim()
      const materialFlag = await materialCard.getAttribute('data-material')
      const materialHasIndex = await materialCard.evaluate((el) => el.hasAttribute('data-question-index'))
      check('material', '出现 data-question-type="material" 且 data-material="true" 卡片', materialFlag === 'true', `data-material=${materialFlag}`)
      check('material', 'material 卡片无 data-question-index（不占题号）', !materialHasIndex)
      check('material', 'material 卡片显示「非题目内容」', /非题目内容/.test(materialText), materialText.slice(0, 120))
      const stats = await waitPaperStats(0, 0, { materialCount: 1 })
      check('material', '统计仍为「共 0 题 · 总分 0」且含 1 段材料', true, `${stats.text}${stats.materialText ? ' ' + stats.materialText : ''}`)
      await shot('d4b-material.png', '添加非题目内容后的编辑页')
      return { materialText, stats }
    },
  ],
  [
    '3. 添加单选题（分值 10）',
    async () => {
      const dialog = await openAddEditor()
      await selectQuestionType(dialog, ['单选题', '单选'])
      const stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000, label: '题干 textarea' })
      await stem.fill('第1题：单选测试题干，[b]加粗[/b]')
      await fillChoiceOptions(dialog)
      await setCorrectOptions(dialog, ['A'])
      const score = await findVisible([UI.scoreInput(dialog)], { timeout: 5000, label: '「分值」输入框' })
      await score.fill('10')
      await saveQuestion(dialog, 'scores')
      await waitCardCount(2)
      const stats = await waitPaperStats(1, 10, { materialCount: 1 })
      check('scores', '添加单选题后统计「共 1 题 · 总分 10」', true, stats.text)

      const texts = await cardTexts()
      const materialCard = await findVisible([cardByType('material')], { timeout: 6000, label: 'material 卡片' })
      const materialHasIndex = await materialCard.evaluate((el) => el.hasAttribute('data-question-index'))
      check('scores', 'material 卡片无 data-question-index（不占题号）', !materialHasIndex)
      const singleCard = await findVisible([cardByType('single')], { timeout: 6000, label: '单选题卡片' })
      const singleText = (await singleCard.innerText()).replace(/\s+/g, ' ').trim()
      check('scores', '单选题卡片显示「10 分」', /10\s*分/.test(singleText), singleText.slice(0, 160))
      await shot('d4b-scores.png', 'material + 单选题（10 分）')
      return { texts, singleText, stats }
    },
  ],
  [
    '4. 添加多选题（分值 10 + 漏选 3，正确答案 A+B）',
    async () => {
      const dialog = await openAddEditor()
      await selectQuestionType(dialog, ['多选题', '多选'])
      const stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000, label: '题干 textarea' })
      await stem.fill('第2题：多选测试题干，[b]加粗[/b]')
      await fillChoiceOptions(dialog)
      await setCorrectOptions(dialog, ['A', 'B'])
      const score = await findVisible([UI.scoreInput(dialog)], { timeout: 5000, label: '「分值」输入框' })
      await score.fill('10')
      const partial = await findVisible([UI.partialScoreInput(dialog)], { timeout: 6000, label: '「漏选分值」输入框' })
      await partial.fill('3')
      await saveQuestion(dialog, 'partial-score')
      await waitCardCount(3)
      const stats = await waitPaperStats(2, 20, { materialCount: 1 })
      check('partial-score', '添加多选题后统计「共 2 题 · 总分 20」', true, stats.text)
      const multipleCard = await findVisible([cardByType('multiple')], { timeout: 6000, label: '多选题卡片' })
      const multipleText = (await multipleCard.innerText()).replace(/\s+/g, ' ').trim()
      const partialAttr = await multipleCard.getAttribute('data-partial-score')
      check('partial-score', '多选题卡片 data-partial-score="3"', partialAttr === '3', partialAttr || undefined)
      check('partial-score', '多选题卡片显示「10 分」与「漏选 3 分」', /10\s*分/.test(multipleText) && /漏选\s*3\s*分/.test(multipleText), multipleText.slice(0, 200))
      return { multipleText, partialAttr, stats }
    },
  ],
  [
    '5. 添加「不定项选择」（分值 5，仅 1 个正确答案）',
    async () => {
      const dialog = await openAddEditor()
      await selectQuestionType(dialog, ['不定项选择', '不定项'])
      const stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000, label: '题干 textarea' })
      await stem.fill('第3题：不定项测试题干，[b]加粗[/b]')
      await fillChoiceOptions(dialog)
      // 只有 1 个正确答案：若编辑器错误套用「多选≥2」规则，保存会失败（记失败）
      await setCorrectOptions(dialog, ['A'])
      const score = await findVisible([UI.scoreInput(dialog)], { timeout: 5000, label: '「分值」输入框' })
      await score.fill('5')
      await saveQuestion(dialog, 'variant')
      await waitCardCount(4)
      const stats = await waitPaperStats(3, 25, { materialCount: 1 })
      check('variant', '不定项仅 1 个正确答案可保存，统计总分 25', true, stats.text)
      const variantCard = await findVisible([cardByType('variant')], { timeout: 6000, label: '不定项卡片' })
      const variantText = (await variantCard.innerText()).replace(/\s+/g, ' ').trim()
      check('variant', '卡片题型文字为「不定项」', /不定项/.test(variantText), variantText.slice(0, 160))
      return { variantText, stats }
    },
  ],
  [
    '6. 添加作文/主观题并启用 AI 判题',
    async () => {
      const dialog = await openAddEditor()
      await selectQuestionType(dialog, [/作文/, '作文 / 主观题'])
      const stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000, label: '题干 textarea' })
      await stem.fill('第4题：作文/主观题测试题干')
      const aiCheckbox = await findVisible([UI.aiGradingCheckbox(dialog)], {
        timeout: 6000,
        label: '「启用 AI 判题」checkbox',
      })
      if (!(await aiCheckbox.isChecked())) await aiCheckbox.click()
      check('ai-grading', '已勾选「启用 AI 判题」', await aiCheckbox.isChecked())
      const rubric = await findVisible([UI.rubricInput(dialog)], { timeout: 6000, label: '「评分标准」textarea' })
      await rubric.fill(RUBRIC_TEXT)
      const score = await findVisible([UI.scoreInput(dialog)], { timeout: 5000, label: '「分值」输入框' })
      await score.fill('5')
      await saveQuestion(dialog, 'ai-grading')
      await waitCardCount(5)
      const stats = await waitPaperStats(4, 30, { materialCount: 1 })
      check('ai-grading', '添加主观题后统计「共 4 题 · 总分 30」', true, stats.text)
      const essayCard = await findVisible([cardByType('essay')], { timeout: 6000, label: '作文/主观题卡片' })
      const essayText = (await essayCard.innerText()).replace(/\s+/g, ' ').trim()
      check('ai-grading', '主观题卡片显示「AI 判题」徽章', /AI\s*判题/.test(essayText), essayText.slice(0, 200))
      check('ai-grading', '主观题卡片带 data-ai-grading="true"', (await essayCard.getAttribute('data-ai-grading')) === 'true')
      await shot('d4b-ai-grading.png', '主观题启用 AI 判题后的卡片')
      return { essayText, stats }
    },
  ],
  [
    '7. 材料排序（material 下移）与题号重算',
    async () => {
      const beforeTypes = await cardTypes()
      check('reorder', '排序前 material 位于第 1 项', beforeTypes[0] === 'material', JSON.stringify(beforeTypes))
      const materialCard = await findVisible([cardByType('material')], { timeout: 6000, label: 'material 卡片' })
      // 材料序号按钮：首位时「上移第 1 段材料」disabled，「下移第 1 段材料」可用
      const downBtn = await findVisible([cardButton(materialCard, '下移')], { timeout: 5000, label: 'material「下移」按钮' })
      const downLabel = await downBtn.getAttribute('aria-label')
      checkSoft('reorder', 'material 下移按钮 aria-label 为「下移第 1 段材料」', downLabel === '下移第 1 段材料', downLabel || undefined)
      await downBtn.click()
      await page.waitForTimeout(700)
      const types = await waitMaterialIndex(1)
      check('reorder', 'material 下移后位于第 2 项', types[1] === 'material', JSON.stringify(types))
      const afterTexts = await cardTexts()
      check('reorder', '第 1 张卡片仍是单选题（题号仍只属于题目）', /第\s*1\s*题/.test(afterTexts[0] ?? ''), (afterTexts[0] ?? '').slice(0, 120))
      check('reorder', '题号重算：原第 2 题（多选）仍为第 2 题、第 3 题仍为第 3 题', /第\s*2\s*题/.test(afterTexts[2] ?? '') && /第\s*3\s*题/.test(afterTexts[3] ?? ''), `${(afterTexts[2] ?? '').slice(0, 60)} | ${(afterTexts[3] ?? '').slice(0, 60)}`)
      const stats = await getPaperStats()
      check('reorder', '排序后统计不变（4 题 / 30 分 / 1 段材料）', stats.questionCount === 4 && stats.totalScore === 30 && stats.materialCount === 1, stats.text)
      await shot('d4b-reorder.png', '材料下移后的列表')
      return { beforeTypes, types, stats }
    },
  ],
  [
    '8. 刷新页面验证持久化',
    async () => {
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(700)
      const titleEl = await findVisible(UI.paperTitle(), { timeout: 12000, label: `刷新后的标题「${PAPER_TITLE}」` })
      check('persistence', `刷新后标题仍为「${PAPER_TITLE}」`, (await titleEl.innerText()).includes(PAPER_TITLE))
      const stats = await waitPaperStats(4, 30, { materialCount: 1 })
      check('persistence', '刷新后统计保持 4 题 / 30 分 / 1 段材料', true, stats.text)
      const materialCard = await findVisible([cardByType('material')], { timeout: 8000, label: '刷新后的 material 卡片' })
      const materialText = (await materialCard.innerText()).replace(/\s+/g, ' ').trim()
      check('persistence', '材料正文持久化（含「x²+2x」或「已知」）', /已知|x²\+2x/.test(materialText), materialText.slice(0, 120))
      check('persistence', '材料卡片 data-material 持久化', (await materialCard.getAttribute('data-material')) === 'true')
      check('persistence', '材料卡片仍无 data-question-index', !(await materialCard.evaluate((el) => el.hasAttribute('data-question-index'))))
      const multipleCard = await findVisible([cardByType('multiple')], { timeout: 6000, label: '刷新后的多选卡片' })
      const multipleText = (await multipleCard.innerText()).replace(/\s+/g, ' ').trim()
      check('persistence', '多选分值/漏选分持久化（10 分 · 漏选 3 分）', /10\s*分/.test(multipleText) && /漏选\s*3\s*分/.test(multipleText), multipleText.slice(0, 200))
      check('persistence', '多选卡 data-partial-score 持久化', (await multipleCard.getAttribute('data-partial-score')) === '3')
      const variantCard = await findVisible([cardByType('variant')], { timeout: 6000, label: '刷新后的不定项卡片' })
      check('persistence', '不定项题型持久化', /不定项/.test((await variantCard.innerText()).replace(/\s+/g, ' ')), undefined)
      const essayCard = await findVisible([cardByType('essay')], { timeout: 6000, label: '刷新后的主观题卡片' })
      check('persistence', 'AI 判题徽章持久化', /AI\s*判题/.test((await essayCard.innerText()).replace(/\s+/g, ' ')), undefined)
      check('persistence', '主观题卡 data-ai-grading 持久化', (await essayCard.getAttribute('data-ai-grading')) === 'true')
      await shot('d4b-persisted.png', '刷新后的持久化状态')
      return { stats }
    },
  ],
  [
    '9. 校验规则：多选仅 1 个正确答案 / 漏选分 ≥ 正确分',
    async () => {
      const multipleCard = await findVisible([cardByType('multiple')], { timeout: 8000, label: '多选题卡片' })
      await clickCardButton(multipleCard, '编辑')
      let dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '题目编辑器弹层' })
      const dialogLabel = await dialog.getAttribute('aria-label')
      checkSoft('validation', '编辑题目弹层 aria-label 为「编辑题目」', dialogLabel === '编辑题目', dialogLabel || undefined)

      // 1) 多选只保留 1 个正确答案（当前为 A+B）
      const correctB = await findVisible([UI.correctOption(dialog, 'B')], { timeout: 5000 })
      if (await correctB.isChecked()) await correctB.click()
      await saveQuestion(dialog, 'validation', { expectClose: false })
      let alertText = await readEditorAlert(dialog)
      check('validation', '多选题仅 1 个正确答案时出现 role=alert 错误', !!alertText && /至少需要\s*2|多选/.test(alertText), alertText || '无错误提示')

      // 2) 恢复 A+B，再构造「漏选分 ≥ 正确分」：先填 9.5（当前正确分 10 的上限），再把正确分降到 5
      const correctBAgain = await findVisible([UI.correctOption(dialog, 'B')], { timeout: 5000 })
      if (!(await correctBAgain.isChecked())) await correctBAgain.click()
      const partial = await findVisible([UI.partialScoreInput(dialog)], { timeout: 6000, label: '「漏选分值」输入框' })
      await partial.fill('9.5')
      const scoreInput = await findVisible([UI.scoreInput(dialog)], { timeout: 6000, label: '「分值」输入框' })
      await scoreInput.fill('5')
      await saveQuestion(dialog, 'validation', { expectClose: false })
      alertText = await readEditorAlert(dialog)
      check('validation', '漏选分 ≥ 正确分时出现 role=alert 错误（含「漏选分必须小于正确分值」）', !!alertText && /漏选分必须小于正确分值/.test(alertText), alertText || '无错误提示')
      await shot('d4b-validation.png', '校验错误提示（漏选分 ≥ 正确分）')

      // 取消关闭（有改动 → 放弃确认）
      const cancelBtn = await findVisible([UI.cancelQuestion(dialog)], { timeout: 5000, label: '「取消」按钮' })
      await cancelBtn.click()
      const confirm = await findVisibleOrNull(
        [page.locator('[role="dialog"]').getByRole('button', { name: /放弃|确认/ })],
        { timeout: 3000 },
      )
      if (confirm) {
        await confirm.click()
        await page.waitForTimeout(400)
      }
      return { alertText }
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
  phase: 'D4b（D4 优化验收）',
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d4b.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d4b.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D4b 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
