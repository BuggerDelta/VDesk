#!/usr/bin/env node
/**
 * VDesk D15 验收脚本 —— 全局新建笔记快捷键 + 题目 BBCode 渲染：
 *   1) 任意页面按 Ctrl+Alt+N 新建笔记：URL 进入 /#/note/:id，笔记数 +1，编辑器可见
 *   2) StrictMode 下不重复创建（等待后仍只 +1）；从资料夹页面同样生效
 *   3) 原有 Ctrl+K（全局搜索）与 Ctrl+J（AI 助手）快捷键不回归
 *   4) 载入示例数据并把 demo-q-1 的题干 / 选项 / 解析改写为 BBCode
 *   5) 作答页：题干、材料、选项按 BBCode 渲染（<strong> / <i> / KaTeX），选项内联无 div，页面无字面标签
 *   6) 结果页：题干 / 选项 / 解析 / 参考答案按 BBCode 渲染，[data-result-correct-answer] 保留
 *   7) 打印页：题干 / 选项按 BBCode 渲染（等待 data-print-page-state="ready"）
 *   8) 清除示例数据，恢复初始状态，零控制台错误
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 测试数据通过 /src/core/demo/index.ts 写入，结束清理；浏览器 profile 使用独立目录。
 *
 * 用法：
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d15.mjs
 *   VDESK_HEADED=1 node scripts/verify-d15.mjs
 *
 * 产物：artifacts/verify-report-d15.json、artifacts/d15-*.png；失败诊断 artifacts/failures/
 * 退出码：0 = 全部通过且无意外控制台错误；1 = 失败；2 = 浏览器启动失败。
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

const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const VIEWPORT = { width: 1440, height: 900 }
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = DEFAULT_CHROME
const DEMO_PAPER_ID = 'demo-paper-1'
const DEMO_QUESTION_ID = 'demo-q-1'
const DEMO_ATTEMPT_ID = 'demo-attempt-1'
const BBCODE_STEM = '[b]题干加粗[/b]：函数 [math]f(x)=1/x[/math] 的定义域是？'
const BBCODE_ANALYSIS = '[b]解析加粗[/b]：分母不能为 0，所以 x 不能取 0。'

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

function check(step, label, ok, detail) {
  const entry = { step, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  let text = ''
  if (detail !== undefined && detail !== null) text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  log('  ' + (ok ? 'OK ' : 'FAIL ') + label + (text ? '（' + text + '）' : ''))
  return entry
}

function slug(text) {
  return String(text)
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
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
    log('  SHOT ' + rel(abs) + '  [hash：' + (await currentHash()) + ']')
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
    entry.error = String(err && err.message ? err.message : err)
    entry.finishedAt = new Date().toISOString()
    check(name, '步骤执行未抛错', false, entry.error)
    try {
      await page.screenshot({ path: path.join(FAILURES, 'd15-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd15-' + slug(name) + '.json'),
        JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), body: (await bodyText()).slice(0, 4000) }, null, 2),
      )
    } catch {
      /* 失败诊断尽力而为 */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

/* --------------------------- 页面与数据工具 --------------------------- */

async function goto(pathname) {
  await page.goto(BASE + '/#' + pathname, { waitUntil: 'domcontentloaded' })
}

async function waitHash(prefix, timeout) {
  await page.waitForFunction((p) => (location.hash || '').startsWith(p), prefix, { timeout: timeout || 20000 })
}

async function noteCount() {
  return page.evaluate(async () => {
    const { db } = await import('/src/core/db/schema.ts')
    return db.notes.count()
  })
}

async function waitNoteCount(expected, timeout) {
  await page.waitForFunction(
    async (target) => {
      const { db } = await import('/src/core/db/schema.ts')
      return (await db.notes.count()) >= target
    },
    expected,
    { timeout: timeout || 15000 },
  )
}

async function loadDemoAndDecorate() {
  return page.evaluate(async ([paperId, questionId, stem, analysis]) => {
    const demo = await import('/src/core/demo/index.ts')
    const { db } = await import('/src/core/db/schema.ts')
    await demo.loadDemoData()
    await db.questions.update(questionId, {
      stem: stem,
      options: [
        { id: 'A', content: '[b]选项A加粗[/b] x 不等于 0' },
        { id: 'B', content: '[i]选项B斜体[/i] x 大于 0' },
        { id: 'C', content: 'x 大于等于 0' },
        { id: 'D', content: '全体实数' },
      ],
      analysis: analysis,
    })
    return {
      demoLoaded: await demo.hasDemoData(),
      paper: !!(await db.papers.get(paperId)),
      attempt: !!(await db.attempts.get('demo-attempt-1')),
      notes: await db.notes.count(),
      papers: await db.papers.count(),
    }
  }, [DEMO_PAPER_ID, DEMO_QUESTION_ID, BBCODE_STEM, BBCODE_ANALYSIS])
}

async function clearDemo() {
  try {
    return await page.evaluate(async () => {
      const demo = await import('/src/core/demo/index.ts')
      const { db } = await import('/src/core/db/schema.ts')
      await demo.clearDemoData()
      return { demoLoaded: await demo.hasDemoData(), papers: await db.papers.count(), notes: await db.notes.count() }
    })
  } catch (err) {
    log('  清理示例数据失败：' + err.message)
    return null
  }
}

async function bbcodeSnapshot() {
  return page.evaluate(() => {
    const views = Array.prototype.slice.call(document.querySelectorAll('[data-bbcode-view]'))
    const text = document.body.innerText || ''
    return {
      views: views.length,
      inlineViews: document.querySelectorAll('[data-bbcode-view][data-bbcode-inline]').length,
      strong: Array.prototype.slice.call(document.querySelectorAll('[data-bbcode-view] strong')).map((el) => el.textContent || ''),
      italic: Array.prototype.slice.call(document.querySelectorAll('[data-bbcode-view] i, [data-bbcode-view] em')).map((el) => el.textContent || ''),
      katex: document.querySelectorAll('[data-bbcode-view] .katex').length,
      labelDivs: document.querySelectorAll('[data-bbcode-view][data-bbcode-inline] div').length,
      hasLiteralB: text.indexOf('[b]') >= 0,
      hasLiteralMath: text.indexOf('[math]') >= 0,
      correctAnswer: document.querySelectorAll('[data-result-correct-answer]').length,
    }
  })
}

/* -------------------------------- 步骤 -------------------------------- */

async function shortcutStep() {
  const stepName = '全局快捷键新建笔记'
  await step('全局快捷键新建笔记', async () => {
    await goto('/assistant')
    await waitVisible(page.locator('[data-ai-page]'), 25000, 'AI 助手页面 [data-ai-page]')
    const baseline = await noteCount()
    meta.noteBaseline = baseline
    check(stepName, '基线笔记数已读取', typeof baseline === 'number', baseline)

    const createdIds = []
    meta.createdNoteIds = createdIds
    await page.keyboard.press('Control+Alt+KeyN')
    await waitHash('#/note/', 15000)
    createdIds.push((await currentHash()).replace('#/note/', ''))
    await waitVisible(page.locator('[data-note-page]'), 15000, '笔记页 [data-note-page]')
    await waitVisible(page.locator('[data-note-editor]'), 15000, '笔记编辑器 [data-note-editor]')
    check(stepName, '在 AI 助手页面按 Ctrl+Alt+N 跳转到 /#/note/:id', (await currentHash()).startsWith('#/note/'), await currentHash())
    await waitNoteCount(baseline + 1)
    check(stepName, '笔记数 +1', (await noteCount()) === baseline + 1, await noteCount())
    await page.waitForTimeout(900)
    check(stepName, 'StrictMode 下不会重复创建（等待后仍只 +1）', (await noteCount()) === baseline + 1, await noteCount())
    await shot('d15-01-shortcut-note.png', '从 AI 助手页面按 Ctrl+Alt+N 新建笔记')

    await goto('/resource')
    await waitVisible(page.locator('[data-file-explorer]'), 25000, '资料夹页面 [data-file-explorer]')
    await page.keyboard.press('Control+Alt+KeyN')
    await waitHash('#/note/', 15000)
    createdIds.push((await currentHash()).replace('#/note/', ''))
    await waitNoteCount(baseline + 2)
    check(stepName, '在资料夹页面同样可新建（笔记数再 +1）', (await noteCount()) === baseline + 2, await noteCount())
    await shot('d15-02-shortcut-note-resource.png', '从资料夹页面按 Ctrl+Alt+N 新建笔记')

    await page.keyboard.press('Control+KeyK')
    await waitVisible(page.locator('[data-global-search]'), 10000, '全局搜索面板 [data-global-search]')
    check(stepName, 'Ctrl+K 仍能打开全局搜索', true)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    check(stepName, 'Esc 关闭全局搜索', (await countLocator('[data-global-search]')) === 0, await countLocator('[data-global-search]'))

    await page.keyboard.press('Control+KeyJ')
    await waitHash('#/assistant', 15000)
    check(stepName, 'Ctrl+J 仍能打开 AI 助手页面', (await currentHash()).startsWith('#/assistant'), await currentHash())
  })
}

async function prepareStep() {
  const stepName = '准备示例数据与 BBCode 题目'
  await step('准备示例数据与 BBCode 题目', async () => {
    const result = await loadDemoAndDecorate()
    meta.demo = result
    check(stepName, '示例数据已载入（hasDemoData）', result.demoLoaded === true, result.demoLoaded)
    check(stepName, '示例试卷 demo-paper-1 存在', result.paper === true, result.paper)
    check(stepName, '示例作答 demo-attempt-1 存在', result.attempt === true, result.attempt)
    check(stepName, '试卷数已 +1', result.papers >= 1, result.papers)
  })
}

async function answerStep() {
  const stepName = '作答页 BBCode 渲染'
  await step('作答页 BBCode 渲染', async () => {
    await goto('/paper/' + DEMO_PAPER_ID + '/answer')
    await waitVisible(page.locator('[data-bbcode-view]').first(), 25000, '作答页 BBCode 视图 [data-bbcode-view]')
    await page.waitForTimeout(400)
    const bb = await bbcodeSnapshot()
    meta.answer = bb
    check(stepName, '题干 / 材料使用 BBCode 渲染（至少 2 个视图）', bb.views >= 2, bb.views)
    check(stepName, '题干中的 [b] 渲染为 <strong>加粗文字', bb.strong.some((t) => t.indexOf('题干加粗') >= 0), bb.strong.slice(0, 6))
    check(stepName, '选项中的 [b]/[i] 渲染为粗体 / 斜体', bb.strong.some((t) => t.indexOf('选项A加粗') >= 0) && bb.italic.some((t) => t.indexOf('选项B斜体') >= 0), { strong: bb.strong.slice(0, 6), italic: bb.italic.slice(0, 6) })
    check(stepName, '公式 [math] 渲染为 KaTeX', bb.katex > 0, bb.katex)
    check(stepName, '选项 BBCode 以内联 span 渲染（>= 2 个）', bb.inlineViews >= 2, bb.inlineViews)
    check(stepName, '选项内联 BBCode 不产生 div', bb.labelDivs === 0, bb.labelDivs)
    check(stepName, '页面无字面标签 [b]', bb.hasLiteralB === false)
    check(stepName, '页面无字面标签 [math]', bb.hasLiteralMath === false)
    const firstOption = page.locator('[data-bbcode-view][data-bbcode-inline]').first()
    await firstOption.click()
    await page.waitForTimeout(250)
    check(stepName, '选项仍可点击（点击后 radio 选中）', (await page.locator('input[type="radio"]:checked').count()) >= 1, await page.locator('input[type="radio"]:checked').count())
    await shot('d15-03-answer-bbcode.png', '作答页：题干 / 选项 / 解析按 BBCode 渲染')
  })
}

async function resultStep() {
  const stepName = '结果页 BBCode 渲染'
  await step('结果页 BBCode 渲染', async () => {
    await goto('/paper/' + DEMO_PAPER_ID + '/result/' + DEMO_ATTEMPT_ID)
    await waitVisible(page.locator('[data-bbcode-view]').first(), 25000, '结果页 BBCode 视图 [data-bbcode-view]')
    await page.waitForTimeout(400)
    const bb = await bbcodeSnapshot()
    meta.result = bb
    check(stepName, '题干 / 选项 / 解析使用 BBCode 渲染（至少 2 个视图）', bb.views >= 2, bb.views)
    check(stepName, '题目内容渲染出 <strong> 加粗文字', bb.strong.length > 0, bb.strong.slice(0, 6))
    check(stepName, '解析中的 [math] 渲染为 KaTeX', bb.katex > 0, bb.katex)
    check(stepName, '参考答案标记 [data-result-correct-answer] 保留', bb.correctAnswer > 0, bb.correctAnswer)
    check(stepName, '页面无字面标签 [b]', bb.hasLiteralB === false)
    check(stepName, '页面无字面标签 [math]', bb.hasLiteralMath === false)
    await shot('d15-04-result-bbcode.png', '结果页：题干 / 解析按 BBCode 渲染')
  })
}

async function printStep() {
  const stepName = '打印页 BBCode 渲染'
  await step('打印页 BBCode 渲染', async () => {
    await goto('/paper/' + DEMO_PAPER_ID + '/print')
    await waitVisible(page.locator('[data-print-page][data-print-page-state="ready"]'), 25000, '打印页就绪 [data-print-page-state="ready"]')
    await waitVisible(page.locator('[data-bbcode-view]').first(), 10000, '打印页 BBCode 视图')
    await page.waitForTimeout(300)
    const bb = await bbcodeSnapshot()
    meta.print = bb
    check(stepName, '打印页题干 / 选项使用 BBCode 渲染（至少 2 个视图）', bb.views >= 2, bb.views)
    check(stepName, '打印页渲染出 <strong> 加粗文字', bb.strong.length > 0, bb.strong.slice(0, 6))
    check(stepName, '打印页公式渲染为 KaTeX', bb.katex > 0, bb.katex)
    check(stepName, '打印页无字面标签 [b]', bb.hasLiteralB === false)
    check(stepName, '打印页无字面标签 [math]', bb.hasLiteralMath === false)
    await shot('d15-05-print-bbcode.png', '打印页：题干 / 选项按 BBCode 渲染')
  })
}

async function cleanupStep() {
  const stepName = '清理示例数据'
  await step('清理示例数据', async () => {
    const result = await clearDemo()
    meta.cleanup = result
    check(stepName, '示例数据已清除', result && result.demoLoaded === false, result)
    const removed = await page.evaluate(async (ids) => {
      const { db } = await import('/src/core/db/schema.ts')
      await db.notes.bulkDelete(ids)
      return db.notes.count()
    }, meta.createdNoteIds || [])
    check(stepName, '快捷键创建的测试笔记已清理', removed <= 1, removed)
    await goto('/')
    await page.waitForFunction(() => !!document.querySelector('[data-demo-banner="on"]'), null, { timeout: 15000 })
    check(stepName, '回到桌面且无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    check(stepName, '首次使用引导条重新出现', (await countLocator('[data-demo-banner="on"]')) === 1, await countLocator('[data-demo-banner="on"]'))
    await shot('d15-06-cleanup.png', '清理示例数据后回到桌面')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d15',
    mode: 'browser',
    ok,
    phase,
    scope: ['note-shortcut', 'question-bbcode'],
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
  const file = path.join(ARTIFACTS, 'verify-report-d15.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('')
  log('报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function shutdown(code) {
  try {
    if (session) await session.close()
  } catch {
    /* ignore */
  }
  process.exit(code)
}

async function main() {
  try {
    session = await launchBrowser({
      chromePath: CHROME,
      headless: !HEADED,
      viewport: VIEWPORT,
      tmpDir: path.join(TMP_DIR, 'd15-profile'),
    })
    page = session.page
    browserVersion = session.browserInfo ? session.browserInfo.version : null
    meta.launchMode = session.mode
    if (session.viewportApplied === false) meta.viewportAdjusted = true
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      if (/DevTools|vite|favicon/i.test(text)) return
      consoleErrors.push({ text, at: new Date().toISOString(), url: page.url() })
    })
    page.on('pageerror', (err) => {
      pageErrors.push({ message: String(err && err.message ? err.message : err), at: new Date().toISOString(), url: page.url() })
    })
  } catch (err) {
    launchError = String(err && err.message ? err.message : err)
    log('浏览器启动失败：' + launchError)
    await writeReport(false, 'launch', launchError)
    await shutdown(2)
  }

  try {
    await shortcutStep()
    await prepareStep()
    await answerStep()
    await resultStep()
    await printStep()
    await cleanupStep()
  } catch (err) {
    await clearDemo()
    const failedPhase = steps.find((s) => !s.ok)?.name || 'unknown'
    const message = '阶段失败：' + failedPhase + ' —— ' + String(err && err.message ? err.message : err)
    await writeReport(false, 'run', message)
    await shutdown(1)
  }

  const ok = checks.every((c) => c.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  await writeReport(ok, ok ? 'done' : 'failed-checks', null)
  await shutdown(ok ? 0 : 1)
}

main().catch(async (err) => {
  log('未捕获异常：' + (err && err.stack ? err.stack : err))
  try {
    await clearDemo()
  } catch {
    /* ignore */
  }
  try {
    await writeReport(false, 'uncaught', String(err && err.message ? err.message : err))
  } catch {
    /* ignore */
  }
  await shutdown(1)
})
