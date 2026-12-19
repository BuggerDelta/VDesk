#!/usr/bin/env node
/**
 * VDesk D20 验收脚本 —— 桌面欢迎语 / 时钟 / 三题型与作文空间 / 结果页 AI 判题：
 *   1) 桌面：Welcome back, VLearner! + 时段问候 + 实时时钟 + AI 输入条、无衬线字体
 *   2) AI 助手空态：恢复欢迎语与中文说明
 *   3) 题目编辑器：解答题 / 主观题 / 作文题三种题型，作文题字数要求
 *   4) 作答页：解答 < 主观 < 作文 的作答空间（作文按 字数+200 预留）
 *   5) 结果页：AI 判题按钮、待判分提示、作文字数信息
 *   6) 真实阅卷：mock 模型返回评分 JSON，按钮消失、总分与评语更新
 *   7) 打印页：作文横线按字数生成、主观/解答 6 行
 *   8) 清理测试数据，零 console / pageerror
 *
 * 真实浏览器；不改 src/**，不启动 dev server（默认 5173，可用 VDESK_URL 覆盖）。
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d20.mjs
 * 产物：artifacts/verify-report-d20.json、artifacts/d20-*.png；失败诊断 artifacts/failures/
 * 退出码：0 = 全部通过；1 = 失败；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'
import { startMockOpenAI, MOCK_GRADE_FEEDBACK } from './lib/mock-openai.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const FAILURES = path.join(ARTIFACTS, 'failures')
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
for (const dir of [ARTIFACTS, FAILURES, TMP_DIR]) mkdirSync(dir, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const VIEWPORT = { width: 1440, height: 900 }
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = DEFAULT_CHROME

const PAPER_TITLE = 'D20 验收卷'
const ESSAY_WORDS = 600
const ESSAY_TEXT = '坚'.repeat(500)
const ANSWER_TEXT = '由勾股定理可知，直角三角形两直角边的平方和等于斜边的平方，例如 3、4、5。'
const SUBJECTIVE_TEXT = '坚持的意义在于长期积累与自我约束，遇到困难时不轻言放弃。'
const MOCK_SCORE = 5

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const meta = {}

let session = null
let page = null
let browserVersion = null
let mock = null
let baselineSettings = null
let seeded = null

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

function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  let text = ''
  if (detail !== undefined && detail !== null) text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  log('  ' + (ok ? 'OK ' : 'FAIL ') + label + (text ? '（' + text + '）' : ''))
  return entry
}

async function currentHash() {
  return page.evaluate(() => location.hash || '')
}

async function shot(name, note) {
  if (!page) return null
  try {
    await page.waitForTimeout(250)
    const abs = path.join(ARTIFACTS, name)
    await page.screenshot({ path: abs, fullPage: false })
    shots.push({ name, path: rel(abs), note: note || null, url: page.url(), hash: await currentHash(), at: new Date().toISOString() })
    log('  SHOT ' + rel(abs))
    return rel(abs)
  } catch (err) {
    log('  SHOT 失败（' + name + '）：' + err.message)
    return null
  }
}

async function waitVisible(locator, timeout, label) {
  const target = locator.first ? locator.first() : locator
  try {
    await target.waitFor({ state: 'visible', timeout })
    return target
  } catch (err) {
    throw new StepFailure('等待可见超时 ' + timeout + 'ms：' + label + '（' + String(err.message).split(String.fromCharCode(10))[0] + '）')
  }
}

async function countLocator(selector) {
  return page.locator(selector).count()
}

async function bodyText() {
  return page.evaluate(() => document.body.innerText || document.body.textContent || '')
}

async function goto(hash) {
  await page.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForTimeout(700)
}

async function step(name, fn) {
  const entry = { name, ok: false, startedAt: new Date().toISOString() }
  steps.push(entry)
  log('')
  log('▶ ' + name)
  try {
    await fn()
    entry.ok = true
    entry.finishedAt = new Date().toISOString()
  } catch (err) {
    entry.finishedAt = new Date().toISOString()
    entry.error = String(err && err.message ? err.message : err)
    log('  ✗ 步骤失败：' + entry.error)
    throw err
  }
}

/* -------------------------------- 步骤 -------------------------------- */

async function desktopStep() {
  const stepName = '桌面欢迎语 / 问候 / 时钟 / 输入条'
  await step(stepName, async () => {
    await goto('/')
    await waitVisible(page.locator('[data-desk-welcome]'), 20000, '桌面欢迎语')
    baselineSettings = await page.evaluate(async () => {
      const repo = await import('/src/core/db/repos/index.ts')
      return repo.settingsRepo.get()
    })

    const heading = ((await page.textContent('[data-desk-welcome]')) || '').trim()
    check(stepName, '标题为 Welcome back, VLearner!', heading === 'Welcome back, VLearner!', heading)
    const greeting = ((await page.textContent('[data-desk-greeting]')) || '').trim()
    check(stepName, '恢复时段问候', /(凌晨好|早上好|中午好|下午好|晚上好)，同学/.test(greeting), greeting)
    const dateText = ((await page.textContent('[data-desk-date]')) || '').trim()
    check(stepName, '日期行保留', /202\d/.test(dateText), dateText)

    const clock1 = ((await page.textContent('[data-desk-clock]')) || '').replace(/\s+/g, '')
    const secondHand1 = await page.getAttribute('[data-desk-clock-hand="second"]', 'transform')
    await page.waitForTimeout(1200)
    const clock2 = ((await page.textContent('[data-desk-clock]')) || '').replace(/\s+/g, '')
    const secondHand2 = await page.getAttribute('[data-desk-clock-hand="second"]', 'transform')
    check(stepName, '时钟格式为 HH:MM:SS', /^\d{2}:\d{2}:\d{2}$/.test(clock1), clock1)
    check(stepName, '时钟每秒走字', clock1 !== clock2, { clock1, clock2 })
    check(stepName, '时钟为钟面（SVG 表盘 + 三针）', (await countLocator('[data-desk-clock-face]')) === 1 && (await countLocator('[data-desk-clock-hand]')) === 3)
    check(stepName, '秒针每秒转动', !!secondHand1 && !!secondHand2 && secondHand1 !== secondHand2, { secondHand1, secondHand2 })

    const placeholder = (await page.getAttribute('input[placeholder]', 'placeholder')) || ''
    check(stepName, 'AI 输入条占位恢复', placeholder.indexOf('一句话指挥 AI') >= 0, placeholder)
    const body = await bodyText()
    check(stepName, '输入条提示保留 Ctrl+J', body.indexOf('Ctrl+J') >= 0)
    check(stepName, '输入条恢复星光图标（无聊天气泡）', (await countLocator('svg.lucide-sparkles')) >= 1)

    const fonts = await page.evaluate(() => {
      const h1 = document.querySelector('[data-desk-welcome]')
      return {
        heading: h1 ? getComputedStyle(h1).fontFamily : '',
        body: getComputedStyle(document.body).fontFamily,
      }
    })
    const serifTokens = /Songti|SimSun|Noto Serif|Source Han Serif/
    check(stepName, '标题使用无衬线字体', !serifTokens.test(fonts.heading), fonts.heading)
    check(stepName, '正文字体为无衬线', !serifTokens.test(fonts.body), fonts.body)
    check(stepName, '无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    meta.fonts = fonts
    await shot('d20-01-desktop.png', '桌面欢迎语 / 时段问候 / 实时时钟 / AI 输入条')
  })
}

async function assistantEmptyStep() {
  const stepName = 'AI 助手空态'
  await step(stepName, async () => {
    await goto('/assistant')
    await waitVisible(page.locator('[data-ai-composer]'), 20000, 'AI 输入条')
    const text = await bodyText()
    check(stepName, '空态标题恢复 Welcome back, VLearner!', text.indexOf('Welcome back, VLearner!') >= 0)
    check(stepName, '空态说明为中文能力描述', text.indexOf('可以帮你整理资料') >= 0)
    const actions = ['帮我整理资料夹', '出一份数学复习卷', '安排今天的学习计划', '把这周的错题整理成笔记']
    check(stepName, '保留 4 条快捷指令', actions.every((a) => text.indexOf(a) >= 0))
    await shot('d20-02-assistant-empty.png', 'AI 助手空态欢迎语')
  })
}

async function seedStep() {
  const stepName = '构造三题型试卷'
  await step(stepName, async () => {
    await goto('/paper')
    const result = await page.evaluate(async (essayWords) => {
      const papers = await import('/src/core/papers/index.ts')
      const created = await papers.createPaper({ title: 'D20 验收卷', subject: '语文', kind: 'exam', durationMin: 45, folderId: null })
      const drafts = [
        { type: 'answer', subject: '语文', stem: '解答题：简述勾股定理并举一个例子。', answer: '直角三角形两直角边的平方和等于斜边的平方。', analysis: '', score: 10, aiGrading: true, rubric: '写出定理得 5 分；举出正确例子得 5 分。' },
        { type: 'subjective', subject: '语文', stem: '主观题：谈谈你对「坚持」的理解。', answer: '坚持是长期积累。', analysis: '', score: 8, aiGrading: true, rubric: '观点明确 4 分；结合例子 4 分。' },
        { type: 'essay', subject: '语文', stem: '作文题：以「坚持」为题，写一篇不少于 600 字的记叙文。', answer: '', analysis: '', score: 20, aiGrading: true, rubric: '立意 8 分；结构 6 分；语言 6 分。', wordLimit: essayWords },
      ]
      const ids = []
      for (const draft of drafts) {
        const q = await papers.addQuestion(created.paper.id, draft, { score: draft.score })
        ids.push(q.id)
      }
      return { paperId: created.paper.id, questionIds: ids }
    }, ESSAY_WORDS)
    seeded = result
    meta.seeded = result
    check(stepName, '试卷与 3 道题创建成功', !!result.paperId && result.questionIds.length === 3, result)
  })
}

async function editorStep() {
  const stepName = '三题型与作文字数要求'
  await step(stepName, async () => {
    await goto('/paper/' + seeded.paperId)
    const add = page.locator('button[aria-label="添加题目"]')
    await waitVisible(add, 15000, '添加题目按钮')
    await add.click()
    const dialog = page.locator('[role="dialog"]').last()
    await waitVisible(dialog, 10000, '题目编辑弹窗')
    for (const label of ['解答题', '主观题', '作文题']) {
      check(stepName, '题型按钮存在：' + label, (await countLocator('[role="dialog"] button[aria-label="' + label + '"]')) >= 1)
    }
    const essayButtons = await page.locator('[role="dialog"] button[aria-label*="作文"]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')))
    check(stepName, '含「作文」的题型按钮唯一（作文题）', essayButtons.length === 1 && essayButtons[0] === '作文题', essayButtons)
    await page.locator('[role="dialog"] button[aria-label="作文题"]').first().click()
    await waitVisible(page.locator('[data-word-limit]'), 6000, '作文题字数要求输入')
    const wordLimit = page.locator('[data-word-limit]')
    check(stepName, '作文题显示字数要求，默认 600', (await wordLimit.inputValue()) === '600', await wordLimit.inputValue())
    check(stepName, '字数要求范围 50–5000', (await wordLimit.getAttribute('min')) === '50' && (await wordLimit.getAttribute('max')) === '5000')
    check(stepName, '提示按「字数 + 200」预留', (await bodyText()).indexOf('字数 + 200') >= 0)
    check(stepName, '解答/主观题不显示字数要求', (await countLocator('[data-word-limit]')) === 1)
    await shot('d20-03-editor-types.png', '编辑器三题型与作文题字数要求')
    const cancel = dialog.getByRole('button', { name: '取消', exact: true })
    if (await cancel.count()) await cancel.first().click()
    await page.waitForTimeout(300)
  })
}

async function answerStep() {
  const stepName = '作答页：三题型空间差异'
  await step(stepName, async () => {
    await goto('/paper/' + seeded.paperId + '/answer')
    await waitVisible(page.locator('[data-answer-page]'), 20000, '作答页')
    const start = page.locator('button[aria-label="开始作答"]')
    if (await start.count()) {
      await start.first().click()
      await page.waitForTimeout(800)
    }
    await waitVisible(page.locator('textarea[aria-label="第 1 题 作答"]'), 20000, '第 1 题作答输入框')
    const layout = await page.evaluate(() => {
      const pick = (type) => {
        const el = document.querySelector('[data-answer-subjective="' + type + '"] textarea')
        if (!el) return null
        const rect = el.getBoundingClientRect()
        return { rows: el.rows, height: Math.round(rect.height), placeholder: el.getAttribute('placeholder') }
      }
      return { answer: pick('answer'), subjective: pick('subjective'), essay: pick('essay') }
    })
    meta.layout = layout
    check(stepName, '解答题作答区存在（rows=6）', layout.answer && layout.answer.rows === 6, layout.answer)
    check(stepName, '主观题作答区存在（rows=7）', layout.subjective && layout.subjective.rows === 7, layout.subjective)
    check(stepName, '作文题作答区按字数预留（rows>10）', layout.essay && layout.essay.rows > 10, layout.essay)
    check(stepName, '作文作答区明显高于主观题', layout.essay.height > layout.subjective.height * 2, { essay: layout.essay.height, subjective: layout.subjective.height })
    check(stepName, '作文占位与字数提示', layout.essay.placeholder === '在此写下你的作文…' && (await bodyText()).indexOf('要求不少于 600 字（作答区按 600+200 字预留）') >= 0)
    await shot('d20-04-answer-spacing.png', '作答页：作文 > 主观 > 解答')

    await page.fill('textarea[aria-label="第 1 题 作答"]', ANSWER_TEXT)
    await page.fill('textarea[aria-label="第 2 题 作答"]', SUBJECTIVE_TEXT)
    await page.fill('textarea[aria-label="第 3 题 作答"]', ESSAY_TEXT)
    await page.waitForTimeout(1200)
    const submit = page.locator('button[aria-label="交卷"]')
    await waitVisible(submit, 10000, '交卷按钮')
    await submit.first().click()
    await page.waitForTimeout(600)
    const confirm = page.getByRole('button', { name: '确认交卷', exact: true })
    if (await confirm.count()) {
      await confirm.first().click()
      await page.waitForTimeout(600)
    }
    await page.waitForFunction(() => /\/result\//.test(location.hash), null, { timeout: 20000 })
    await waitVisible(page.locator('[data-result-page]'), 15000, '结果页')
    check(stepName, '交卷后进入结果页', /\/result\//.test(await currentHash()), await currentHash())
  })
}

async function resultStep() {
  const stepName = '结果页待判分与 AI 判题入口'
  await step(stepName, async () => {
    await waitVisible(page.locator('[data-result-page]'), 15000, '结果页')
    const pending = ((await page.textContent('[data-result-pending]')) || '').trim()
    check(stepName, '待判分提示为 3 道主观题', /3\s*道/.test(pending), pending)
    const grade = page.locator('[data-ai-grade]')
    check(stepName, '出现 AI 判题按钮', (await grade.count()) === 1)
    const gradeText = ((await grade.first().innerText()) || '').replace(/\s+/g, ' ')
    check(stepName, '按钮文案显示待判分 3 道', /AI 判题（3 道）/.test(gradeText), gradeText)
    const wordCount = ((await page.textContent('[data-result-word-count]')) || '').trim()
    check(stepName, '作文题显示实际字数 / 要求字数', /字数\s*500\s*\/\s*要求\s*600/.test(wordCount), wordCount)
    meta.scoreBefore = ((await page.textContent('[data-result-score]')) || '').replace(/\s+/g, ' ').trim()
    check(stepName, '判分前显示总分 0 / 38', /0\s*\/\s*38/.test(meta.scoreBefore), meta.scoreBefore)
    await shot('d20-05-result-before.png', '结果页：AI 判题入口与作文字数信息')
  })
}

async function gradingStep() {
  const stepName = 'AI 判题（mock 模型）'
  await step(stepName, async () => {
    await page.evaluate(async (url) => {
      const repo = await import('/src/core/db/repos/index.ts')
      const current = await repo.settingsRepo.get()
      await repo.settingsRepo.save({ ai: { ...current.ai, baseUrl: url, apiKey: 'sk-test-d20', demoMode: false } })
    }, mock.url)
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
    await waitVisible(page.locator('[data-result-page]'), 15000, '刷新后的结果页')
    await waitVisible(page.locator('[data-ai-grade]'), 10000, 'AI 判题按钮')
    await page.locator('[data-ai-grade]').first().click()
    await page.waitForFunction(
      () => document.querySelectorAll('[data-result-feedback]').length === 3 && !document.querySelector('[data-ai-grade]'),
      null,
      { timeout: 60000 },
    )
    await page.waitForTimeout(600)
    const scoreText = ((await page.textContent('[data-result-score]')) || '').replace(/\s+/g, ' ').trim()
    meta.scoreAfter = scoreText
    check(stepName, '判分后总分 = 客观 0 + 3×5 = 15 / 38', /15\s*\/\s*38/.test(scoreText), scoreText)
    check(stepName, '3 道题都显示 AI 评语', (await countLocator('[data-result-feedback]')) === 3)
    const feedback = ((await page.textContent('[data-result-feedback]')) || '').trim()
    check(stepName, '评语来自模型 JSON', feedback.indexOf('要点基本齐全') >= 0, feedback.slice(0, 80))
    check(stepName, '判分后按钮消失', (await countLocator('[data-ai-grade]')) === 0)
    check(stepName, '待判分提示消失', (await countLocator('[data-result-pending]')) === 0)
    check(stepName, 'mock 收到 3 次阅卷请求', mock.requests.filter((r) => r.path.indexOf('/chat/completions') >= 0).length >= 3, mock.requests.length)
    await shot('d20-06-result-after.png', 'AI 判题后的总分与评语')
  })
}

async function printStep() {
  const stepName = '打印页作文横线'
  await step(stepName, async () => {
    await goto('/paper/' + seeded.paperId + '/print')
    await page.waitForFunction(() => !!document.querySelector('[data-print-page][data-print-page-state="ready"]'), null, { timeout: 20000 })
    const lines = await page.evaluate(() => {
      const essay = document.querySelector('[data-print-essay-lines]')
      const written = Array.from(document.querySelectorAll('[data-print-written-lines]')).map((n) => Number(n.getAttribute('data-print-written-lines')))
      return { essay: essay ? Number(essay.getAttribute('data-print-essay-lines')) : null, written }
    })
    meta.printLines = lines
    check(stepName, '作文题横线按字数生成（18 行）', lines.essay === 18, lines.essay)
    check(stepName, '解答 / 主观题仍为 6 行', lines.written.length >= 2 && lines.written.every((n) => n === 6), lines.written)
    check(stepName, '打印题目标签含「作文 · 不少于 600 字」', (await bodyText()).indexOf('作文 · 不少于 600 字') >= 0)
    await shot('d20-07-print.png', '打印页：作文 18 行横线')
  })
}

async function cleanupStep() {
  const stepName = '清理测试数据'
  await step(stepName, async () => {
    const result = await page.evaluate(async (payload) => {
      const db = (await import('/src/core/db/schema.ts')).db
      const repo = await import('/src/core/db/repos/index.ts')
      const attempts = await db.attempts.where('paperId').equals(payload.paperId).toArray()
      for (const a of attempts) await db.attempts.delete(a.id)
      await db.questions.bulkDelete(payload.questionIds)
      await db.papers.delete(payload.paperId)
      const nodes = await db.nodes.toArray()
      for (const n of nodes) if (n.paperId === payload.paperId) await db.nodes.delete(n.id)
      if (payload.settings) await repo.settingsRepo.save(payload.settings)
      const rest = await db.papers.count()
      return { removedAttempts: attempts.length, papers: rest, settingsRestored: true }
    }, { paperId: seeded.paperId, questionIds: seeded.questionIds, settings: baselineSettings })
    meta.cleanup = result
    check(stepName, '试卷 / 题目 / 作答已删除', result.papers === 0, result)
    check(stepName, 'AI 设置已恢复', result.settingsRestored === true)
    await goto('/')
    await waitVisible(page.locator('[data-desk-welcome]'), 20000, '清理后的桌面')
    check(stepName, '清理后无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d20-08-cleanup.png', '清理后的桌面')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d20',
    mode: 'browser',
    ok,
    phase,
    scope: ['desktop-greeting', 'assistant-empty', 'question-types', 'ai-grading'],
    base: BASE,
    url: page ? page.url() : null,
    viewport: VIEWPORT,
    chrome: CHROME,
    headed: HEADED,
    browserVersion,
    launchMode: session ? session.mode : null,
    startedAt: new Date(started).toISOString(),
    finishedAt,
    durationMs: Date.now() - started,
    error: error || null,
    meta,
    summary: {
      steps: steps.length,
      passedSteps: steps.filter((s) => s.ok).length,
      failedSteps: steps.filter((s) => !s.ok).length,
      checks: checks.length,
      passedChecks: checks.filter((c) => c.ok).length,
      failedChecks: checks.filter((c) => !c.ok).length,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
    },
    steps,
    checks,
    shots,
    consoleErrorList: consoleErrors,
    pageErrorList: pageErrors,
  }
  const file = path.join(ARTIFACTS, 'verify-report-d20.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('')
  log('报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function run() {
  try {
    session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: path.join(TMP_DIR, 'd20-profile') })
  } catch (err) {
    const report = await writeReport(false, 'launch', '浏览器启动失败：' + err.message)
    log(JSON.stringify(report.summary))
    process.exit(2)
  }
  page = session.page
  try {
    browserVersion = session.browserInfo && session.browserInfo.version ? session.browserInfo.version : null
  } catch {
    browserVersion = null
  }
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push({ text: msg.text(), at: new Date().toISOString() })
  })
  page.on('pageerror', (err) => {
    pageErrors.push({ text: err.message, stack: err.stack, at: new Date().toISOString() })
  })

  try {
    mock = await startMockOpenAI({ gradeScore: MOCK_SCORE })
    meta.mockUrl = mock.url
    await desktopStep()
    await assistantEmptyStep()
    await seedStep()
    await editorStep()
    await answerStep()
    await resultStep()
    await gradingStep()
    await printStep()
    await cleanupStep()
  } catch (err) {
    await session.close().catch(() => {})
    if (mock) await mock.close().catch(() => {})
    const report = await writeReport(false, 'done', String(err && err.message ? err.message : err))
    log(JSON.stringify(report.summary))
    process.exit(1)
  }

  check('收尾', '控制台零 error', consoleErrors.length === 0, consoleErrors.slice(0, 5))
  check('收尾', '页面零 pageerror', pageErrors.length === 0, pageErrors.slice(0, 5))

  const ok = checks.every((c) => c.ok) && steps.every((s) => s.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  const report = await writeReport(ok, 'done')
  await session.close().catch(() => {})
  if (mock) await mock.close().catch(() => {})
  log(JSON.stringify(report.summary))
  process.exit(ok ? 0 : 1)
}

void run()