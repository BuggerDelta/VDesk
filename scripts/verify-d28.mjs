#!/usr/bin/env node
/**
 * VDesk D28 验收脚本 —— 化学式渲染（[chem] 标签）+ AI 提示词：
 *   1) 载入示例数据，把 demo-q-1 的题干 / 选项 / 解析改写为含 [chem] 的 BBCode
 *   2) 作答页：化学式渲染为 KaTeX（data-bbcode-math="chem"），H2O 有下标、H+ 有上标，
 *      无 .katex-error、无字面 [chem，且原有 [b] 加粗不回归
 *   3) 结果页：题干 / 选项 / 解析里的化学式渲染，[chem=block] 方程式为独立公式块
 *   4) 打印页：化学式同样按 KaTeX 渲染（等待 data-print-page-state="ready"）
 *   5) 笔记编辑器工具条「化学式」按钮：点击后可插入 [chem]H2O[/chem]
 *   6) AI 系统提示与工具描述提示化学式用 [chem]（prompt.ts / registry.ts 实测）
 *   7) 清理示例数据，零 console / page error
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5174，可用 VDESK_URL 覆盖）。
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d28.mjs
 * 产物：artifacts/verify-report-d28.json、artifacts/d28-*.png；失败诊断 artifacts/failures/
 * 退出码：0 = 全部通过；1 = 失败；2 = 浏览器启动失败。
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

const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5174').replace(/\/+$/, '')
const VIEWPORT = { width: 1440, height: 900 }
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = DEFAULT_CHROME
const PAPER_ID = 'demo-paper-1'
const QUESTION_ID = 'demo-q-1'
const ATTEMPT_ID = 'demo-attempt-1'
const NOTE_ID = 'demo-note-1'

const STEM = '[b]化学式题[/b]：水写作 [chem]H2O[/chem]，氢离子写作 [chem]H+[/chem]，硫酸根写作 [chem]SO4^2-[/chem]。'
const OPTIONS = [
  { id: 'A', content: '[chem]H2O[/chem] 是水' },
  { id: 'B', content: '[i]选项斜体[/i] 与二氧化碳 [chem]CO2[/chem]' },
  { id: 'C', content: '普通文本选项' },
  { id: 'D', content: '另一项' },
]
const ANALYSIS = '[chem=block]2H2 + O2 -> 2H2O[/chem]'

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
    throw new StepFailure('等待可见超时 ' + timeout + 'ms：' + label)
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
      await page.screenshot({ path: path.join(FAILURES, 'd28-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd28-' + slug(name) + '.json'),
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

async function loadDemoAndDecorate() {
  return page.evaluate(async ([paperId, questionId, stem, options, analysis]) => {
    const demo = await import('/src/core/demo/index.ts')
    const { db } = await import('/src/core/db/schema.ts')
    await demo.loadDemoData()
    await db.questions.update(questionId, { stem: stem, options: options, analysis: analysis })
    const saved = await db.questions.get(questionId)
    return {
      demoLoaded: await demo.hasDemoData(),
      paper: !!(await db.papers.get(paperId)),
      attempt: !!(await db.attempts.get('demo-attempt-1')),
      savedStem: saved ? saved.stem : null,
      savedAnalysis: saved ? saved.analysis : null,
    }
  }, [PAPER_ID, QUESTION_ID, STEM, OPTIONS, ANALYSIS])
}

async function clearDemo() {
  try {
    return await page.evaluate(async () => {
      const demo = await import('/src/core/demo/index.ts')
      const { db } = await import('/src/core/db/schema.ts')
      await demo.clearDemoData()
      return { demoLoaded: await demo.hasDemoData(), papers: await db.papers.count() }
    })
  } catch (err) {
    log('  清理示例数据失败：' + err.message)
    return null
  }
}

/** 抓取页面上的化学式 / KaTeX 渲染情况 */
async function chemSnapshot() {
  return page.evaluate(() => {
    const chems = Array.prototype.slice.call(document.querySelectorAll('[data-bbcode-math="chem"]'))
    const text = document.body.innerText || ''
    const withSub = chems.filter((el) => !!el.querySelector('.msupsub')).length
    const withSup = chems.filter((el) => !!el.querySelector('.rlap, .mord.rlap, .vlist')).length
    const inlineChemDivs = document.querySelectorAll('[data-bbcode-view][data-bbcode-inline] [data-bbcode-math="chem"] div').length
    return {
      chem: chems.length,
      chemInViews: document.querySelectorAll('[data-bbcode-view] [data-bbcode-math="chem"]').length,
      math: document.querySelectorAll('[data-bbcode-math="math"]').length,
      katex: document.querySelectorAll('.katex').length,
      katexErrors: document.querySelectorAll('.katex-error').length,
      display: document.querySelectorAll('[data-bbcode-math="chem"] .katex-display').length,
      withSub: withSub,
      withSup: withSup,
      inlineChemDivs: inlineChemDivs,
      literalChem: text.indexOf('[chem') >= 0,
      literalMath: text.indexOf('[math') >= 0,
      strong: Array.prototype.slice.call(document.querySelectorAll('[data-bbcode-view] strong')).map((el) => el.textContent || ''),
      italic: Array.prototype.slice.call(document.querySelectorAll('[data-bbcode-view] i, [data-bbcode-view] em')).map((el) => el.textContent || ''),
      correctAnswer: document.querySelectorAll('[data-result-correct-answer]').length,
      chemSamples: chems.slice(0, 8).map((el) => (el.textContent || '').replace(/[\u200b\u00a0]/g, '')),
    }
  })
}

/* -------------------------------- 步骤 -------------------------------- */

async function prepareStep() {
  const stepName = '准备示例数据与化学式题目'
  await step(stepName, async () => {
    await goto('/')
    await waitVisible(page.locator('[data-desk-welcome]'), 25000, '桌面欢迎语 [data-desk-welcome]')
    const result = await loadDemoAndDecorate()
    meta.demo = result
    check(stepName, '示例数据已载入（hasDemoData）', result.demoLoaded === true, result.demoLoaded)
    check(stepName, '示例试卷 / 作答存在', result.paper === true && result.attempt === true, { paper: result.paper, attempt: result.attempt })
    check(stepName, '题干已写入 [chem] 原文', typeof result.savedStem === 'string' && result.savedStem.indexOf('[chem]') >= 0, result.savedStem)
    check(stepName, '解析已写入 [chem=block] 方程式', typeof result.savedAnalysis === 'string' && result.savedAnalysis.indexOf('[chem=block]') >= 0, result.savedAnalysis)
  })
}

async function answerStep() {
  const stepName = '作答页化学式渲染'
  await step(stepName, async () => {
    await goto('/paper/' + PAPER_ID + '/answer')
    await waitVisible(page.locator('[data-bbcode-view]').first(), 25000, '作答页 BBCode 视图')
    await page.waitForFunction(() => document.querySelectorAll('[data-bbcode-math="chem"]').length > 0, null, { timeout: 15000 })
    await page.waitForTimeout(400)
    const snap = await chemSnapshot()
    meta.answer = snap
    check(stepName, '题干 / 选项里的化学式渲染为 KaTeX（>= 4 处）', snap.chem >= 4, snap.chem)
    check(stepName, '化学式都渲染在 BBCode 视图内', snap.chemInViews === snap.chem, { chem: snap.chem, inViews: snap.chemInViews })
    check(stepName, '无 KaTeX 渲染错误（.katex-error = 0）', snap.katexErrors === 0, snap.katexErrors)
    check(stepName, '化学式包含下标渲染（H2O / SO4）', snap.withSub >= 3, snap.withSub)
    check(stepName, '离子上标 / 电荷渲染', snap.withSup > 0, snap.withSup)
    check(stepName, '选项内联化学式不产生 div', snap.inlineChemDivs === 0, snap.inlineChemDivs)
    check(stepName, '页面无字面标签 [chem', snap.literalChem === false, snap.literalChem)
    check(stepName, '原有 [b] 加粗不回归', snap.strong.some((t) => t.indexOf('化学式题') >= 0), snap.strong.slice(0, 6))
    check(stepName, '选项斜体 [i] 不回归', snap.italic.some((t) => t.indexOf('选项斜体') >= 0), snap.italic.slice(0, 6))
    await shot('d28-01-answer-chem.png', '作答页：题干 / 选项化学式按 KaTeX 渲染')
  })
}

async function resultStep() {
  const stepName = '结果页化学式渲染'
  await step(stepName, async () => {
    await goto('/paper/' + PAPER_ID + '/result/' + ATTEMPT_ID)
    await waitVisible(page.locator('[data-bbcode-view]').first(), 25000, '结果页 BBCode 视图')
    await page.waitForFunction(() => document.querySelectorAll('[data-bbcode-math="chem"]').length > 0, null, { timeout: 15000 })
    await page.waitForTimeout(400)
    const snap = await chemSnapshot()
    meta.result = snap
    check(stepName, '结果页化学式渲染为 KaTeX（>= 4 处）', snap.chem >= 4, snap.chem)
    check(stepName, '[chem=block] 方程式渲染为独立公式块', snap.display >= 1, snap.display)
    check(stepName, '无 KaTeX 渲染错误', snap.katexErrors === 0, snap.katexErrors)
    check(stepName, '页面无字面标签 [chem', snap.literalChem === false, snap.literalChem)
    check(stepName, '参考答案标记 [data-result-correct-answer] 保留', snap.correctAnswer > 0, snap.correctAnswer)
    await shot('d28-02-result-chem.png', '结果页：题干 / 选项 / 解析化学式按 KaTeX 渲染')
  })
}

async function printStep() {
  const stepName = '打印页化学式渲染'
  await step(stepName, async () => {
    await goto('/paper/' + PAPER_ID + '/print')
    await waitVisible(page.locator('[data-print-page][data-print-page-state="ready"]'), 25000, '打印页就绪')
    await page.waitForFunction(() => document.querySelectorAll('[data-bbcode-math="chem"]').length > 0, null, { timeout: 15000 })
    await page.waitForTimeout(400)
    const snap = await chemSnapshot()
    meta.print = snap
    check(stepName, '打印页化学式渲染为 KaTeX（>= 4 处）', snap.chem >= 4, snap.chem)
    check(stepName, '打印页无 KaTeX 渲染错误', snap.katexErrors === 0, snap.katexErrors)
    check(stepName, '打印页无字面标签 [chem', snap.literalChem === false, snap.literalChem)
    check(stepName, '打印页题干加粗不回归', snap.strong.some((t) => t.indexOf('化学式题') >= 0), snap.strong.slice(0, 6))
    await shot('d28-03-print-chem.png', '打印页：化学式按 KaTeX 渲染')
  })
}

async function editorStep() {
  const stepName = '笔记编辑器化学式按钮'
  await step(stepName, async () => {
    await goto('/note/' + NOTE_ID)
    await waitVisible(page.locator('[data-note-editor]'), 25000, '笔记编辑器 [data-note-editor]')
    const btn = page.locator('[aria-label="化学式"]')
    await waitVisible(btn, 15000, '工具条「化学式」按钮')
    check(stepName, '笔记编辑器工具条有「化学式」按钮', (await btn.count()) === 1, await btn.count())
    const textarea = page.locator('[data-note-code-pane] textarea').first()
    await waitVisible(textarea, 15000, 'BBCode 代码编辑框')
    const before = await textarea.inputValue()
    check(stepName, '插入前代码里没有 [chem]', before.indexOf('[chem]') < 0, before.length)
    page.once('dialog', (dialog) => dialog.accept('H2O'))
    await btn.click()
    await page.waitForTimeout(700)
    const after = await textarea.inputValue()
    meta.editor = { beforeLen: before.length, afterLen: after.length, hasChemTag: after.indexOf('[chem]H2O[/chem]') >= 0 }
    check(stepName, '点击后插入 [chem]H2O[/chem]', meta.editor.hasChemTag, after.slice(Math.max(0, after.indexOf('[chem]') - 20), after.indexOf('[chem]') + 40))
    check(stepName, '代码长度增加（内容确实写入）', after.length > before.length, { before: before.length, after: after.length })
    await shot('d28-04-note-chem-button.png', '笔记编辑器：工具条「化学式」按钮插入 [chem]H2O[/chem]')
  })
}

async function aiPromptStep() {
  const stepName = 'AI 提示词要求化学式用 [chem]'
  await step(stepName, async () => {
    const result = await page.evaluate(async () => {
      const promptMod = await import('/src/core/ai/prompt.ts')
      const repos = await import('/src/core/db/repos/index.ts')
      const settings = await repos.settingsRepo.get()
      const systemPrompt = await promptMod.buildSystemPrompt(settings)
      const registry = await import('/src/core/ai/registry.ts')
      const get = (name) => {
        const tool = registry.TOOL_MAP.get(name)
        return tool ? tool.description || '' : ''
      }
      return {
        isString: typeof systemPrompt === 'string',
        promptLen: systemPrompt.length,
        promptHasChemTag: systemPrompt.indexOf('[chem]') >= 0,
        promptHasChemWord: systemPrompt.indexOf('化学式') >= 0,
        promptHasMhchem: systemPrompt.indexOf('mhchem') >= 0,
        promptSnippet: systemPrompt.slice(Math.max(0, systemPrompt.indexOf('化学式') - 30), systemPrompt.indexOf('化学式') + 160),
        generateDesc: get('question_generate'),
        createDesc: get('question_create'),
        updateDesc: get('question_update'),
      }
    })
    meta.ai = result
    check(stepName, 'buildSystemPrompt 返回字符串', result.isString === true, result.promptLen)
    check(stepName, '系统提示包含 [chem] 标签说明', result.promptHasChemTag === true)
    check(stepName, '系统提示说明「化学式」与 mhchem 语法', result.promptHasChemWord === true && result.promptHasMhchem === true, { word: result.promptHasChemWord, mhchem: result.promptHasMhchem })
    check(stepName, 'question_generate 工具描述提示 [chem]', result.generateDesc.indexOf('[chem]') >= 0, result.generateDesc.slice(0, 140))
    check(stepName, 'question_create / question_update 工具描述提示 [chem]', result.createDesc.indexOf('[chem]') >= 0 && result.updateDesc.indexOf('[chem]') >= 0)
    await goto('/settings')
    await page.waitForTimeout(600)
    await shot('d28-05-settings.png', '设置页（AI 模型区）')
  })
}

async function cleanupStep() {
  const stepName = '清理示例数据'
  await step(stepName, async () => {
    const result = await clearDemo()
    meta.cleanup = result
    check(stepName, '示例数据已清除', result && result.demoLoaded === false, result)
    await goto('/')
    await page.waitForFunction(() => !!document.querySelector('[data-demo-banner="on"]'), null, { timeout: 15000 })
    check(stepName, '首次使用引导条重新出现', (await countLocator('[data-demo-banner="on"]')) === 1, await countLocator('[data-demo-banner="on"]'))
    check(stepName, '无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d28-06-cleanup.png', '清理示例数据后回到桌面')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const report = {
    tool: 'verify-d28',
    mode: 'browser',
    ok,
    phase,
    scope: ['chem-bbcode', 'ai-prompt', 'note-editor'],
    base: BASE,
    url: page ? page.url() : null,
    viewport: VIEWPORT,
    chrome: CHROME,
    headed: HEADED,
    browserVersion,
    launchMode: session ? session.mode : null,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date().toISOString(),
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
  const file = path.join(ARTIFACTS, 'verify-report-d28.json')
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
      tmpDir: path.join(TMP_DIR, 'd28-profile'),
    })
    page = session.page
    browserVersion = session.browserInfo ? session.browserInfo.version : null
    meta.launchMode = session.mode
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
    await prepareStep()
    await answerStep()
    await resultStep()
    await printStep()
    await editorStep()
    await aiPromptStep()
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
