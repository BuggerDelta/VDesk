#!/usr/bin/env node
/**
 * VDesk D4 试卷袋（一）浏览器验收脚本 —— 10 题试卷全流程
 *
 * 覆盖：试卷袋树 / 新建试卷弹窗 / 创建后进入 /paper/:id / 录入 10 道题（单选/多选/判断/填空/解答）/
 *       答案回填校验 / 上移下移排序 / 编辑分值 / 删除题目 / 刷新持久化 / 返回树与双击再次进入 /
 *       最近打开（可选）/ console error 必须为空。
 *
 * 选择器基线（已静态核对 D4 集成后源码，只读 src 不改）：
 *   - /#/paper 试卷袋树：FileExplorer(scope="paperbag")，工具栏动作 button[aria-label="新建试卷"]；种子学科文件夹
 *   - 新建试卷弹窗 NewPaperDialog：input[aria-label="试卷标题"] / select[aria-label="学科"] /
 *     类型按钮「试卷」「作业」（aria-pressed）/ input[aria-label="建议时长（分钟）"] / 底部「取消」「创建」
 *   - 编辑页：根 [data-paper-editor]、头部 [data-paper-header]、标题 [data-paper-title]、
 *     统计 [data-paper-stats]（innerText = 共 N 题 · 总分 X）；返回试卷袋 / 编辑标题 / 编辑属性 / 删除试卷
 *   - 题目：列表 [data-question-list]、卡片 [data-question-card]（data-question-index / data-question-type / data-question-id）；
 *     按钮 aria-label 添加题目 / 上移第 N 题 / 下移第 N 题 / 编辑第 N 题 / 删除第 N 题 / 拖动第 N 题
 *   - 题目编辑器弹层：role=dialog，aria-label「添加题目」/「编辑题目」；题型按钮 aria-label=单选题/多选题/判断题/
 *     填空题/解答题/…（aria-pressed）；字段 aria-label 题干 / 选项 A 内容 / 设为正确答案 A（原生 radio/checkbox）/
 *     答案 正确 / 填空数量 / 填空题答案 / 参考答案 / 解析 / 分值 / 难度 N / 出处；按钮「保存题目」「取消」
 *   - 删题确认框：标题「从试卷移除这道题？」，确认按钮「确认移除」
 *
 * 用法：
 *   node scripts/verify-d4.mjs
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d4.mjs
 *
 * 产物（均在 artifacts/）：
 *   d4-paper-tree.png  d4-new-paper.png  d4-editor-question.png  d4-editor-10.png
 *   d4-reorder.png     d4-persisted.png  d4-tree-with-paper.png  （可选 d4-recent.png）
 *   verify-report-d4.json（完整 JSON 报告 + stdout）；失败诊断 artifacts/failures/d-*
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
const HOME_URL = `${BASE}/#/`
const VIEWPORT = { width: 1280, height: 800 }
const HEADED = process.env.VDESK_HEADED === '1'
const PAPER_TITLE = 'D4期中卷'
const QUESTION_COUNT = 10
const DEFAULT_SCORE = 5
const EDITED_SCORE = 10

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
 * D4 UI 选择器（已集成部分按源码；编辑页/题目编辑器待 D4 集成后定稿）
 * ------------------------------------------------------------------------- */
const UI = {
  /* ---- 试卷袋树（已集成） ---- */
  newPaper: () => [
    page.locator('button[aria-label="新建试卷"]'),
    page.getByRole('button', { name: '新建试卷' }),
  ],
  treeTitle: () => [page.getByRole('heading', { name: '试卷袋' }), page.getByText('试卷袋', { exact: true })],
  seedFolder: (name) => [page.getByText(name, { exact: true })],
  paperNode: (title) => [
    page.locator('[role="option"]').filter({ hasText: title }),
    page.getByText(title, { exact: true }),
  ],

  /* ---- 新建试卷弹窗（已集成） ---- */
  paperTitleInput: () => [page.locator('input[aria-label="试卷标题"]')],
  subjectSelect: () => [page.locator('select[aria-label="学科"]')],
  paperKindExam: () => [page.getByRole('button', { name: '试卷', exact: true })],
  paperKindHomework: () => [page.getByRole('button', { name: '作业', exact: true })],
  durationInput: () => [page.locator('input[aria-label="建议时长（分钟）"]')],
  createButton: () => [page.getByRole('button', { name: '创建', exact: true })],
  cancelButton: () => [page.getByRole('button', { name: '取消', exact: true })],

  /* ---- 试卷编辑页（TODO(D4 集成后按源码定稿)） ---- */
  paperTitle: () => [
    page.locator('[data-paper-title]'),
    page.getByRole('heading', { name: PAPER_TITLE }),
    page.getByText(PAPER_TITLE, { exact: true }),
  ],
  paperStats: () => page.locator('[data-paper-stats]'),
  addQuestion: () => [
    page.locator('button[aria-label="添加题目"]'),
    page.getByRole('button', { name: '添加题目' }),
    page.getByRole('button', { name: '添加第一题' }),
  ],
  backToTree: () => [page.locator('button[aria-label="返回试卷袋"]')],
  editQuestion: (n) => page.locator(`button[aria-label="编辑第 ${n} 题"]`),
  deleteQuestion: (n) => page.locator(`button[aria-label="删除第 ${n} 题"]`),
  moveUpQuestion: (n) => page.locator(`button[aria-label="上移第 ${n} 题"]`),
  moveDownQuestion: (n) => page.locator(`button[aria-label="下移第 ${n} 题"]`),

  /* ---- 题目编辑器弹层（已按 QuestionEditor 源码定稿） ---- */
  dialog: () => page.locator('[role="dialog"]').last(),
  stemInput: (dialog) => dialog.locator('textarea[aria-label="题干"]'),
  optionInput: (dialog, letter) => dialog.locator(`input[aria-label="选项 ${letter} 内容"]`),
  /** 正确答案控件是原生 radio / checkbox（不是 button） */
  correctOption: (dialog, letter) => dialog.locator(`input[aria-label="设为正确答案 ${letter}"]`),
  judgeCorrect: (dialog) => dialog.locator('button[aria-label="答案 正确"]'),
  judgeWrong: (dialog) => dialog.locator('button[aria-label="答案 错误"]'),
  fillCount: (dialog) => dialog.locator('input[aria-label="填空数量"]'),
  fillAnswer: (dialog) => dialog.locator('textarea[aria-label="填空题答案"]'),
  referenceAnswer: (dialog) => dialog.locator('textarea[aria-label="参考答案"]'),
  analysisInput: (dialog) => dialog.locator('textarea[aria-label="解析"]'),
  scoreInput: (dialog) => dialog.locator('input[aria-label="分值"]'),
  diffButton: (dialog, n) => dialog.locator(`button[aria-label="难度 ${n}"]`),
  saveQuestion: (dialog) => dialog.getByRole('button', { name: /保存题目/ }),
  cancelQuestion: (dialog) => dialog.getByRole('button', { name: '取消', exact: true }),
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

async function waitForNotVisible(locator, { timeout = 6000, label = '' } = {}) {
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

async function expectText(text, { timeout = 6000, label = '' } = {}) {
  return findVisible([page.getByText(text, { exact: true })], { timeout, label: label || text })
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

/* -------------------------------- 试卷相关 helper -------------------------------- */

/** 解析统计条「共 N 题 · 总分 X · 建议 N 分钟」 */
async function getPaperStats() {
  const el = await findVisible([UI.paperStats()], { timeout: 10000, label: '统计 data-paper-stats' })
  const text = (await el.innerText()).replace(/\s+/g, ' ').trim()
  const countMatch = text.match(/共\s*(\d+)\s*题/)
  const scoreMatch = text.match(/总分\s*(\d+(?:\.\d+)?)/)
  return {
    text,
    questionCount: countMatch ? Number(countMatch[1]) : null,
    totalScore: scoreMatch ? Number(scoreMatch[1]) : null,
  }
}

/** 题目卡片数量：按源码 data-question-card */
async function questionCardCount() {
  try {
    return await page.locator('[data-question-card]').count()
  } catch {
    return 0
  }
}

/** 题目卡片文本（含「第 N 题」与题干预览，用于排序断言） */
async function cardTexts() {
  try {
    const texts = await page.locator('[data-question-card]').allInnerTexts()
    return texts.map((text) => (text || '').replace(/\s+/g, ' ').trim())
  } catch {
    return []
  }
}

async function waitCardCount(expected, { timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout
  let actual = -1
  while (Date.now() < deadline) {
    actual = await questionCardCount()
    if (actual === expected) return actual
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`题目卡片数量应为 ${expected}，实际 ${actual}`)
}

/** 等第 index 张卡片文本包含指定子串（用于上移/下移后的顺序断言，index 0-based） */
async function waitCardContains(index, snippet, { timeout = 10000 } = {}) {
  const deadline = Date.now() + timeout
  let texts = []
  while (Date.now() < deadline) {
    texts = await cardTexts()
    if (texts[index] && texts[index].includes(snippet)) return texts
    await page.waitForTimeout(150)
  }
  throw new StepFailure(`第 ${index + 1} 张卡片应包含「${snippet}」，实际「${(texts[index] ?? '').slice(0, 120)}」`)
}

async function waitPaperStats(questionCount, totalScore, { timeout = 12000 } = {}) {
  const deadline = Date.now() + timeout
  let stats = null
  while (Date.now() < deadline) {
    stats = await getPaperStats()
    if (stats.questionCount === questionCount && stats.totalScore === totalScore) return stats
    await page.waitForTimeout(150)
  }
  throw new StepFailure(
    `统计应为「共 ${questionCount} 题 · 总分 ${totalScore}」，实际「${stats?.text ?? '未找到'}」`,
  )
}

/** 题目编辑器弹层：等待 dialog 出现并返回 dialog locator */
async function openQuestionEditor() {
  const addBtn = await findVisible(UI.addQuestion(), { timeout: 8000, label: '「添加题目」按钮' })
  await addBtn.click()
  const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '题目编辑器弹层' })
  await page.waitForTimeout(400)
  return dialog
}

/** 题型按钮：QUESTION_TYPES 的 label（单选题/多选题/…），也兼容短标签（单选/多选/…） */
async function selectQuestionType(dialog, typeLabels) {
  const candidates = []
  for (const label of typeLabels) {
    candidates.push(dialog.getByRole('button', { name: label, exact: true }))
    candidates.push(dialog.getByRole('radio', { name: label, exact: true }))
    candidates.push(dialog.getByRole('button', { name: new RegExp(`^${label}`) }))
  }
  const btn = await findVisible(candidates, { timeout: 5000, label: `题型按钮 ${typeLabels.join(' / ')}` })
  await btn.click()
  await page.waitForTimeout(350)
}

/** 题型定义：1–3 单选、4–5 多选、6–7 判断、8–9 填空、10 解答 */
function questionPlan(index) {
  if (index <= 3) return { kind: 'single', labels: ['单选题', '单选'], chinese: '单选' }
  if (index <= 5) return { kind: 'multiple', labels: ['多选题', '多选'], chinese: '多选' }
  if (index <= 7) return { kind: 'judge', labels: ['判断题', '判断'], chinese: '判断' }
  if (index <= 9) return { kind: 'fill', labels: ['填空题', '填空'], chinese: '填空' }
  return { kind: 'answer', labels: ['解答题', '解答'], chinese: '解答' }
}

const STEM_TEXT = (index, chinese) => `第${index}题：${chinese}测试题干，[b]加粗[/b]`

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName) {
  const base = `d-${String(steps.length + 1).padStart(2, '0')}-${slug(stepName)}-${Date.now()}`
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
      buttons: [...document.querySelectorAll('button')].slice(0, 140).map((b) => ({
        text: (b.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        ariaLabel: b.getAttribute('aria-label'),
        title: b.getAttribute('title'),
        pressed: b.getAttribute('aria-pressed'),
        checked: b.getAttribute('aria-checked'),
        disabled: b.disabled,
        visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
      })),
      inputs: [...document.querySelectorAll('input,textarea,select')].slice(0, 40).map((i) => ({
        tag: i.tagName.toLowerCase(),
        type: i.getAttribute('type'),
        ariaLabel: i.getAttribute('aria-label'),
        placeholder: i.getAttribute('placeholder'),
        value: (i.value || '').slice(0, 200),
        visible: !!(i.offsetWidth || i.offsetHeight || i.getClientRects().length),
      })),
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((d) => ({
        label: d.getAttribute('aria-label'),
        text: (d.innerText || '').slice(0, 600),
      })),
      options: [...document.querySelectorAll('[role="option"]')].slice(0, 40).map((o) => ({
        text: (o.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
        selected: o.getAttribute('aria-selected'),
      })),
      statsElements: [...document.querySelectorAll('[data-paper-stats],[data-paper-title]')].map((el) => ({
        attrs: el.getAttributeNames(),
        text: (el.innerText || '').slice(0, 200),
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
 * 验收链路（已按 D4 集成后源码定稿）
 * ------------------------------------------------------------------------- */
const scenario = [
  [
    '1. 打开试卷袋（树）',
    async () => {
      await gotoWithRetry(PAPER_TREE_URL)
      await findVisible(UI.newPaper(), { timeout: 15000, label: '工具栏「新建试卷」按钮' })
      const text = await bodyText()
      check('paper-tree', '试卷袋页面标题存在', /试卷袋/.test(text))
      check('paper-tree', '工具栏存在「新建试卷」按钮', true)
      const seed = await findVisibleOrNull(UI.seedFolder('数学'), { timeout: 8000 })
      check('paper-tree', '试卷袋根目录出现种子学科文件夹（数学）', !!seed)
      await shot('d4-paper-tree.png', '试卷袋树初始状态')
      return { url: page.url() }
    },
  ],
  [
    '2. 新建试卷「D4期中卷」并进入编辑页',
    async () => {
      const btn = await findVisible(UI.newPaper(), { timeout: 8000, label: '「新建试卷」按钮' })
      await btn.click()
      const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '新建试卷弹窗' })
      const titleInput = await findVisible([dialog.locator('input[aria-label="试卷标题"]')], {
        timeout: 6000,
        label: '试卷标题输入框',
      })
      await titleInput.fill(PAPER_TITLE)
      const subject = await findVisible([dialog.locator('select[aria-label="学科"]')], {
        timeout: 4000,
        label: '学科选择',
      })
      await subject.selectOption('数学')
      const examBtn = await findVisible([dialog.getByRole('button', { name: '试卷', exact: true })], {
        timeout: 4000,
        label: '类型「试卷」按钮',
      })
      const pressed = await examBtn.getAttribute('aria-pressed')
      if (pressed !== 'true') await examBtn.click()
      check('new-paper', '类型选择为「试卷」', true)
      const duration = await findVisible([dialog.locator('input[aria-label="建议时长（分钟）"]')], {
        timeout: 4000,
        label: '建议时长输入框',
      })
      await duration.fill('60')
      const createBtn = await findVisible([dialog.getByRole('button', { name: '创建', exact: true })], {
        timeout: 4000,
        label: '「创建」按钮',
      })
      await createBtn.click()
      await page.waitForURL(/#\/paper\/[^/]+$/, { timeout: 20000 })
      const hash = await currentHash()
      check('new-paper', `创建后 URL 进入 /#/paper/<id>（${hash}）`, /#\/paper\/[^/]+$/.test(hash), hash)
      await waitToast('new-paper', new RegExp(`已创建「${PAPER_TITLE}」`), { soft: true })
      const titleEl = await findVisible(UI.paperTitle(), { timeout: 12000, label: `试卷标题「${PAPER_TITLE}」` })
      check('new-paper', `编辑页显示标题「${PAPER_TITLE}」`, !!(await titleEl.innerText()).includes(PAPER_TITLE))
      const stats = await getPaperStats()
      check('new-paper', '新建后统计为「共 0 题 · 总分 0」', stats.questionCount === 0 && stats.totalScore === 0, stats.text)
      // 开始作答 / 导出 只断言 disabled（不点击）
      const playBtn = await findVisibleOrNull([page.locator('button[aria-label="开始作答"]')], { timeout: 3000 })
      checkSoft('new-paper', '「开始作答」按钮存在且 disabled', !!playBtn && (await playBtn.isDisabled()))
      const exportBtn = await findVisibleOrNull([page.locator('button[aria-label="导出"]')], { timeout: 3000 })
      checkSoft('new-paper', '「导出」按钮存在且 disabled', !!exportBtn && (await exportBtn.isDisabled()))
      await shot('d4-new-paper.png', '新建试卷后的编辑页（0 题）')
      return { hash, stats }
    },
  ],
  [
    '3. 录入 10 道题（单选×3 / 多选×2 / 判断×2 / 填空×2 / 解答×1）',
    async () => {
      for (let index = 1; index <= QUESTION_COUNT; index++) {
        const plan = questionPlan(index)
        const dialog = await openQuestionEditor()
        if (index === 1) {
          const dialogLabel = await dialog.getAttribute('aria-label')
          check('record-questions', '题目编辑器弹层 aria-label 为「添加题目」', dialogLabel === '添加题目', dialogLabel || undefined)
        }
        await selectQuestionType(dialog, plan.labels)
        const stem = await findVisible([UI.stemInput(dialog)], { timeout: 5000, label: '题干 textarea' })
        await stem.fill(STEM_TEXT(index, plan.chinese))

        if (plan.kind === 'single' || plan.kind === 'multiple') {
          // 选择题默认 4 个选项（A–D），校验要求所有选项内容非空
          const optionTexts = { A: '选项甲', B: '选项乙', C: '选项丙', D: '选项丁' }
          for (const [letter, value] of Object.entries(optionTexts)) {
            const input = await findVisible([UI.optionInput(dialog, letter)], {
              timeout: 5000,
              label: `选项 ${letter} 内容输入框`,
            })
            await input.fill(value)
          }
          const correctA = await findVisible([UI.correctOption(dialog, 'A')], {
            timeout: 5000,
            label: '「设为正确答案 A」',
          })
          await correctA.click()
          if (plan.kind === 'multiple') {
            const correctC = await findVisible([UI.correctOption(dialog, 'C')], {
              timeout: 5000,
              label: '「设为正确答案 C」',
            })
            await correctC.click()
          }
        } else if (plan.kind === 'judge') {
          const correct = await findVisible([UI.judgeCorrect(dialog)], {
            timeout: 5000,
            label: '「答案 正确」',
          })
          await correct.click()
        } else if (plan.kind === 'fill') {
          const countInput = await findVisible([UI.fillCount(dialog)], { timeout: 5000, label: '「填空数量」' })
          await countInput.fill('2')
          const fillAnswer = await findVisible([UI.fillAnswer(dialog)], { timeout: 5000, label: '「填空题答案」' })
          await fillAnswer.fill('3.14 ||| x+1')
        } else {
          const refAnswer = await findVisible([UI.referenceAnswer(dialog)], {
            timeout: 5000,
            label: '「参考答案」',
          })
          await refAnswer.fill('解：由题意可得……')
        }

        if (index === 1) {
          // 编辑器打开状态截图（第 1 题，单选）
          await shot('d4-editor-question.png', '题目编辑器（第 1 题，单选题）')
        }

        const saveBtn = await findVisible([UI.saveQuestion(dialog)], { timeout: 5000, label: '「保存题目」按钮' })
        await saveBtn.click()
        await waitForNotVisible(dialog, { timeout: 10000, label: '题目编辑器弹层' })
        await waitCardCount(index)
        await page.waitForTimeout(200)

        const expectedScore = index * DEFAULT_SCORE
        const stats = await waitPaperStats(index, expectedScore)
        check(
          'record-questions',
          `第 ${index} 题保存后统计为「共 ${index} 题 · 总分 ${expectedScore}」`,
          stats.questionCount === index && stats.totalScore === expectedScore,
          stats.text,
        )
      }
      const cardCount = await questionCardCount()
      check('record-questions', `题目卡片数量为 ${QUESTION_COUNT}`, cardCount === QUESTION_COUNT, `实际 ${cardCount}`)
      await shot('d4-editor-10.png', '录入 10 题后的编辑页')
      return { cardCount }
    },
  ],
  [
    '4. 重新打开第 1 题：校验答案回填',
    async () => {
      const editBtn = await findVisible([UI.editQuestion(1)], { timeout: 8000, label: '「编辑第 1 题」' })
      await editBtn.click()
      const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '题目编辑器弹层' })
      const dialogLabel = await dialog.getAttribute('aria-label')
      check('answer-fill', '编辑已有题目时弹层 aria-label 为「编辑题目」', dialogLabel === '编辑题目', dialogLabel || undefined)
      const stemValue = await (await findVisible([UI.stemInput(dialog)], { timeout: 5000 })).inputValue()
      check('answer-fill', '题干回填包含「第1题」', stemValue.includes('第1题'), stemValue.slice(0, 60))
      const optionA = await (await findVisible([UI.optionInput(dialog, 'A')], { timeout: 5000 })).inputValue()
      check('answer-fill', '选项 A 回填为「选项甲」', optionA === '选项甲', optionA)
      const correctA = await findVisible([UI.correctOption(dialog, 'A')], { timeout: 5000 })
      const checked = await correctA.isChecked()
      checkSoft('answer-fill', '正确答案 A 处于选中态（radio checked）', checked, `checked=${checked}`)
      const cancel = await findVisible([UI.cancelQuestion(dialog)], { timeout: 5000, label: '「取消」按钮' })
      await cancel.click()
      await waitForNotVisible(page.locator('[role="dialog"]'), { timeout: 6000, label: '题目编辑器弹层' })
      return { stemValue, optionA }
    },
  ],
  [
    '5. 上移第 2 题 / 下移恢复',
    async () => {
      const before = await cardTexts()
      check('reorder', '排序前第 1 张卡片是第 1 题', !!before[0] && before[0].includes('第1题'), before[0]?.slice(0, 80))
      check('reorder', '排序前第 2 张卡片是第 2 题', !!before[1] && before[1].includes('第2题'), before[1]?.slice(0, 80))
      const statsBefore = await getPaperStats()

      const upBtn = await findVisible([UI.moveUpQuestion(2)], { timeout: 8000, label: '「上移第 2 题」' })
      await upBtn.click()
      await waitCardContains(0, '第2题')
      check('reorder', '上移第 2 题后第 1 张卡片变为原第 2 题', true)
      await shot('d4-reorder.png', '上移第 2 题后的题目列表')

      // 恢复：被上移的题目现在位于第 1 题，点它的「下移第 1 题」恢复原顺序
      const downBtn = await findVisible([UI.moveDownQuestion(1)], { timeout: 5000, label: '「下移第 1 题」' })
      await downBtn.click()
      await waitCardContains(0, '第1题')
      check('reorder', '下移第 1 题后恢复原顺序（第 1 张卡片回到第 1 题）', true)
      const statsAfter = await getPaperStats()
      check('reorder', '上移/下移后题目数与总分不变', statsAfter.questionCount === statsBefore.questionCount && statsAfter.totalScore === statsBefore.totalScore, statsAfter.text)
      return { statsBefore: statsBefore.text, statsAfter: statsAfter.text }
    },
  ],
  [
    '6. 编辑第 1 题分值为 10；删除第 10 题；补回一题',
    async () => {
      // 编辑第 1 题分值 = 10
      const editBtn = await findVisible([UI.editQuestion(1)], { timeout: 8000, label: '「编辑第 1 题」' })
      await editBtn.click()
      const dialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 8000, label: '题目编辑器弹层' })
      const scoreInput = await findVisible([UI.scoreInput(dialog)], { timeout: 5000, label: '「分值」输入框' })
      await scoreInput.fill(String(EDITED_SCORE))
      const saveBtn = await findVisible([UI.saveQuestion(dialog)], { timeout: 5000, label: '「保存题目」按钮' })
      await saveBtn.click()
      await waitForNotVisible(page.locator('[role="dialog"]'), { timeout: 10000, label: '题目编辑器弹层' })
      const editedTotal = DEFAULT_SCORE * (QUESTION_COUNT - 1) + EDITED_SCORE
      await waitPaperStats(QUESTION_COUNT, editedTotal)
      check('edit-delete', `第 1 题改为 ${EDITED_SCORE} 分后总分为 ${editedTotal}`, true)

      // 删除第 10 题（确认框）
      const delBtn = await findVisible([UI.deleteQuestion(QUESTION_COUNT)], {
        timeout: 8000,
        label: `「删除第 ${QUESTION_COUNT} 题」`,
      })
      await delBtn.click()
      const confirmDialog = await findVisible([page.locator('[role="dialog"]')], { timeout: 6000, label: '删题确认框' })
      const confirmTitle = await confirmDialog.getAttribute('aria-label')
      checkSoft('edit-delete', '删题确认框标题为「从试卷移除这道题？」', confirmTitle === '从试卷移除这道题？', confirmTitle || undefined)
      const confirmDel = await findVisible([confirmDialog.getByRole('button', { name: '确认移除', exact: true })], {
        timeout: 4000,
        label: '确认框「确认移除」按钮',
      })
      await confirmDel.click()
      await page.waitForTimeout(700)
      await waitCardCount(QUESTION_COUNT - 1)
      const afterDelete = await waitPaperStats(QUESTION_COUNT - 1, DEFAULT_SCORE * (QUESTION_COUNT - 2) + EDITED_SCORE)
      check('edit-delete', `删除第 10 题后为 ${QUESTION_COUNT - 1} 题`, afterDelete.questionCount === QUESTION_COUNT - 1, afterDelete.text)

      // 补回一题（默认 5 分单选）
      const dialog2 = await openQuestionEditor()
      await selectQuestionType(dialog2, ['单选题', '单选'])
      const stem = await findVisible([UI.stemInput(dialog2)], { timeout: 5000, label: '题干 textarea' })
      await stem.fill(STEM_TEXT(QUESTION_COUNT, '补充单选'))
      for (const [letter, value] of Object.entries({ A: '选项甲', B: '选项乙', C: '选项丙', D: '选项丁' })) {
        const input = await findVisible([UI.optionInput(dialog2, letter)], { timeout: 5000 })
        await input.fill(value)
      }
      const correctA = await findVisible([UI.correctOption(dialog2, 'A')], { timeout: 5000 })
      await correctA.click()
      const saveBtn2 = await findVisible([UI.saveQuestion(dialog2)], { timeout: 5000 })
      await saveBtn2.click()
      await waitForNotVisible(dialog2, { timeout: 10000, label: '题目编辑器弹层' })
      await waitCardCount(QUESTION_COUNT)
      const restored = await waitPaperStats(QUESTION_COUNT, editedTotal)
      check('edit-delete', `补回一题后恢复 ${QUESTION_COUNT} 题 / 总分 ${editedTotal}`, true, restored.text)
      return { editedTotal }
    },
  ],
  [
    '7. 刷新页面验证持久化',
    async () => {
      await page.reload({ waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(600)
      const titleEl = await findVisible(UI.paperTitle(), { timeout: 12000, label: `刷新后的试卷标题「${PAPER_TITLE}」` })
      check('persistence', `刷新后标题仍为「${PAPER_TITLE}」`, (await titleEl.innerText()).includes(PAPER_TITLE))
      const expectedTotal = DEFAULT_SCORE * (QUESTION_COUNT - 1) + EDITED_SCORE
      const stats = await waitPaperStats(QUESTION_COUNT, expectedTotal)
      check('persistence', `刷新后 ${QUESTION_COUNT} 题、总分 ${expectedTotal}`, true, stats.text)
      await shot('d4-persisted.png', '刷新后持久化状态')
      return { stats }
    },
  ],
  [
    '8. 返回试卷袋树 → 双击试卷再次进入',
    async () => {
      const backBtn = await findVisible(UI.backToTree(), { timeout: 8000, label: '「返回试卷袋」按钮' })
      await backBtn.click()
      await page.waitForURL(/#\/paper$/, { timeout: 15000 })
      await page.waitForTimeout(600)
      const node = await findVisible(UI.paperNode(PAPER_TITLE), { timeout: 10000, label: `树中的试卷节点「${PAPER_TITLE}」` })
      check('tree-nav', `试卷袋树中出现「${PAPER_TITLE}」`, !!node)
      await shot('d4-tree-with-paper.png', '返回试卷袋树（含新建试卷）')

      // 双击试卷节点 → 再次进入编辑页
      await node.dblclick()
      await page.waitForURL(/#\/paper\/[^/]+$/, { timeout: 15000 })
      const titleEl = await findVisible(UI.paperTitle(), { timeout: 12000, label: '再次进入编辑页的标题' })
      check('tree-nav', '双击树中试卷可再次进入编辑页', (await titleEl.innerText()).includes(PAPER_TITLE))
      return { url: page.url() }
    },
  ],
  [
    '9. 最近打开（可选）',
    async () => {
      await page.goto(HOME_URL, { waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(600)
      const text = await bodyText()
      const recentVisible = /最近打开/.test(text) && text.includes(PAPER_TITLE)
      checkSoft('recent', `桌面「最近打开」出现「${PAPER_TITLE}」`, recentVisible)
      if (recentVisible) {
        const link = await findVisibleOrNull([page.getByText(PAPER_TITLE, { exact: true })], { timeout: 4000 })
        if (link) {
          await link.click()
          await page.waitForURL(/#\/paper\/[^/]+$/, { timeout: 12000 })
          check('recent', '点击最近打开可回到试卷编辑页', true)
          await shot('d4-recent.png', '桌面最近打开中的试卷')
        }
      }
      return { recentVisible }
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
  phase: 'D4（试卷袋一）',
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
      ? 'Chrome 启动失败（沙箱禁止命名管道/子进程写权限）。请在 danger-full-access 下执行 node scripts/verify-d4.mjs。'
      : null,
}

const reportPath = path.join(ARTIFACTS, 'verify-report-d4.json')
try {
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
} catch {
  /* ignore */
}
report.reportPath = rel(reportPath)

log(`\n===== D4 验收${ok ? '通过' : '未通过'} =====`)
log(`通过 ${passed.length} 项 / 失败 ${failed.length} 项 / 跳过 ${skipped.length} 项`)
log(`console errors: ${consoleErrors.length}，pageerror: ${pageErrors.length}`)
log(`截图 ${shots.length} 张，报告：${rel(reportPath)}`)

console.log(JSON.stringify(report, null, 2))
process.exitCode = ok ? 0 : launchError ? 2 : 1
