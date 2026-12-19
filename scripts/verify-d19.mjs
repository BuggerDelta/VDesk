#!/usr/bin/env node
/**
 * VDesk D19 验收脚本 —— 全界面去 AI 味：
 *   1) 桌面：欢迎语 Welcome back, VLearner! + 时段问候、输入条任务式提示（D20 起恢复）
 *   2) AI 助手空态：欢迎语 + 中文任务说明 + 快捷指令，无大头像
 *   3) 一轮对话：单头像、处理过程默认折叠、思考/工具默认收起且可逐条展开、处理中无中间叙述
 *   4) 题目界面：不再出现「D8/D9 接入」占位文案，无失效「AI 判题」header 按钮
 *   5) 设置页：演示模式说明与保存 toast 去 AI 化
 *   6) 清理测试数据，零 console / pageerror
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d19.mjs
 * 产物：artifacts/verify-report-d19.json、artifacts/d19-*.png；失败诊断 artifacts/failures/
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

function slug(text) {
  return String(text).replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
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
      await page.screenshot({ path: path.join(FAILURES, 'd19-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd19-' + slug(name) + '.json'),
        JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), body: (await bodyText()).slice(0, 4000) }, null, 2),
      )
    } catch {
      /* ignore */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

async function goto(hash) {
  await page.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(500)
}

/* -------------------------------- 步骤 -------------------------------- */

async function desktopStep() {
  const stepName = '桌面去 AI 味'
  await step(stepName, async () => {
    await goto('/')
    await waitVisible(page.locator('[data-desk-welcome]'), 20000, '桌面欢迎语')
    const heading = ((await page.textContent('[data-desk-welcome]')) || '').trim()
    check(stepName, '桌面标题为 Welcome back, VLearner!', heading === 'Welcome back, VLearner!', heading)
    const body = await bodyText()
    check(stepName, '恢复时段问候', /(凌晨好|早上好|中午好|下午好|晚上好)，同学/.test(((await page.textContent('[data-desk-greeting]')) || '').trim()))
    const placeholder = (await page.getAttribute('[data-desk-welcome] ~ * input, main input', 'placeholder')) || ''
    check(stepName, '桌面输入条为任务式提示（一句话指挥 AI）', placeholder.indexOf('一句话指挥 AI') >= 0, placeholder)
    check(stepName, '输入条提示保留 Ctrl+J 快捷键', body.indexOf('Ctrl+J') >= 0)
    check(stepName, '无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d19-01-desktop.png', '去 AI 味后的桌面欢迎语与输入条')
  })
}

async function assistantEmptyStep() {
  const stepName = 'AI 助手空态'
  await step(stepName, async () => {
    await goto('/assistant')
    await waitVisible(page.locator('[data-ai-composer]'), 20000, 'AI 输入条')
    const body = await bodyText()
    check(stepName, '空态标题为 Welcome back, VLearner!', body.indexOf('Welcome back, VLearner!') >= 0)
    check(stepName, '空态说明为中文任务描述', body.indexOf('可以帮你整理资料') >= 0)
    const actions = ['帮我整理资料夹', '出一份数学复习卷', '安排今天的学习计划', '把这周的错题整理成笔记']
    const missing = actions.filter((text) => body.indexOf(text) < 0)
    check(stepName, '保留 4 条快捷指令', missing.length === 0, missing)
    check(stepName, '空态没有大头像', (await countLocator('[data-ai-avatar]')) === 0)
    check(stepName, '无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d19-02-assistant-empty.png', '去 AI 味后的 AI 助手空态')
  })
}

async function assistantTurnStep() {
  const stepName = '一轮对话结构'
  await step(stepName, async () => {
    await page.fill('textarea[aria-label="AI 消息输入"]', '帮我整理资料夹')
    await page.press('textarea[aria-label="AI 消息输入"]', 'Enter')
    await page.waitForFunction(
      () => document.querySelectorAll('[data-ai-answer]').length >= 1 && !document.querySelector('[data-ai-live]'),
      null,
      { timeout: 60000 },
    )
    await page.waitForTimeout(400)
    check(stepName, '恰好一轮 AI 消息', (await countLocator('[data-ai-turn]')) === 1, await countLocator('[data-ai-turn]'))
    check(stepName, '一轮只有一个 AI 头像', (await countLocator('[data-ai-turn] [data-ai-avatar]')) === 1, await countLocator('[data-ai-turn] [data-ai-avatar]'))
    check(stepName, '最终答复在面板外可见', (await countLocator('[data-ai-turn] [data-ai-answer]')) === 1)
    const openBefore = await page.getAttribute('[data-ai-process]', 'data-ai-process-open')
    check(stepName, '处理过程默认折叠', openBefore === 'off', openBefore)
    check(stepName, '折叠时不渲染处理正文', (await countLocator('[data-ai-process-body]')) === 0)
    const toast = await page.locator('div[aria-live="polite"]', { hasText: '已完成' }).first().waitFor({ state: 'visible', timeout: 6000 }).then(() => true).catch(() => false)
    check(stepName, '完成 toast 去 AI 化（已完成 N 项修改）', toast && (await bodyText()).indexOf('AI 已完成') < 0)
    await shot('d19-03-assistant-collapsed.png', '单头像 + 处理过程默认折叠')
    await page.click('[data-ai-process-toggle]')
    await page.waitForFunction(() => document.querySelector('[data-ai-process]') && document.querySelector('[data-ai-process]').getAttribute('data-ai-process-open') === 'on', null, { timeout: 5000 })
    await page.waitForTimeout(300)
    check(stepName, '点击后展开处理过程', (await page.getAttribute('[data-ai-process]', 'data-ai-process-open')) === 'on')
    const thoughts = await page.locator('[data-ai-thought]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-ai-thought-expanded')))
    check(stepName, '思考条目存在且默认收起', thoughts.length >= 1 && thoughts.every((v) => v === 'off'), thoughts)
    const tools = await page.locator('[data-ai-tool-call]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-tool-expanded')))
    check(stepName, '工具卡片存在且默认收起', tools.length >= 1 && tools.every((v) => v === 'off'), tools)
    check(stepName, '面板内没有中间叙述回复', (await countLocator('[data-ai-process-text]')) === 0)
    await page.locator('[data-ai-thought]').first().click()
    await page.waitForTimeout(250)
    check(stepName, '思考条目可手动展开', (await page.locator('[data-ai-thought]').first().getAttribute('data-ai-thought-expanded')) === 'on')
    await page.locator('[data-tool-toggle]').first().click()
    await page.waitForTimeout(250)
    check(stepName, '工具卡片可手动展开', (await page.locator('[data-ai-tool-call]').first().getAttribute('data-tool-expanded')) === 'on')
    await shot('d19-04-assistant-expanded.png', '思考与工具默认收起、可逐条展开')
  })
}

async function questionCopyStep() {
  const stepName = '题目界面文案'
  await step(stepName, async () => {
    await page.evaluate(async () => {
      const mod = await import('/src/core/demo/index.ts')
      await mod.loadDemoData()
    })
    await goto('/paper/demo-paper-1/answer')
    await page.waitForTimeout(1200)
    let body = await bodyText()
    check(stepName, '作答页不再出现 D8/D9 占位文案', body.indexOf('D8') < 0 && body.indexOf('D9') < 0)
    check(stepName, '作答页题干 BBCode 正常渲染', (await countLocator('[data-bbcode-view]')) >= 1)
    await shot('d19-05-answer-page.png', '作答页（无 D8/D9 占位文案）')
    await goto('/paper/demo-paper-1')
    await page.waitForTimeout(1200)
    body = await bodyText()
    check(stepName, '试卷编辑器不再出现 D8/D9 占位文案', body.indexOf('D8') < 0 && body.indexOf('D9') < 0)
    check(stepName, '试卷头部没有失效的「AI 判题」按钮', (await countLocator('button[aria-label="AI 判题"]')) === 0)
    check(stepName, '题目卡片无错误兜底', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d19-06-paper-page.png', '试卷编辑器（无 D8/D9 占位文案）')
  })
}

async function settingsStep() {
  const stepName = '设置页去 AI 味'
  await step(stepName, async () => {
    await goto('/settings')
    await waitVisible(page.locator('[data-ai-settings]'), 20000, '设置页 AI 模型区')
    const body = await bodyText()
    const banned = ['适合快速体验', 'AI 设置已保存', 'AI 在 D8/D9 接入', 'AI 已完成']
    const found = banned.filter((word) => body.indexOf(word) >= 0)
    check(stepName, '设置页无残留 AI 化文案', found.length === 0, found)
    check(stepName, '设置页保留演示模式说明（中性措辞）', body.indexOf('演示模式') >= 0)
    check(stepName, '设置页副标题说明 API Key 仅保存在本机', body.indexOf('API Key 只保存在本机浏览器中') >= 0)
    check(stepName, '无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d19-07-settings.png', '设置页（中性 AI 说明与保存文案）')
  })
}

async function cleanupStep() {
  const stepName = '清理测试数据'
  await step(stepName, async () => {
    const result = await page.evaluate(async () => {
      const demo = await import('/src/core/demo/index.ts')
      await demo.clearDemoData()
      const mod = await import('/src/core/db/schema.ts')
      const chats = await mod.db.chats.count()
      const messages = await mod.db.messages.count()
      await mod.db.messages.clear()
      await mod.db.chats.clear()
      return { chats, messages, demoLoaded: await demo.hasDemoData() }
    })
    meta.cleanup = result
    check(stepName, '示例数据已清除', result.demoLoaded === false, result)
    await goto('/')
    await waitVisible(page.locator('[data-desk-welcome]'), 20000, '清理后的桌面欢迎语')
    await page.waitForFunction(() => !!document.querySelector('[data-demo-banner="on"]'), null, { timeout: 15000 })
    check(stepName, '清理后回到首次使用引导条', (await countLocator('[data-demo-banner="on"]')) === 1)
    check(stepName, '清理后无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d19-08-cleanup.png', '清理测试数据后的桌面')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d19',
    mode: 'browser',
    ok,
    phase,
    scope: ['deai-desktop', 'deai-assistant', 'deai-question', 'deai-settings'],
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
  const file = path.join(ARTIFACTS, 'verify-report-d19.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('')
  log('报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function run() {
  try {
    session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: path.join(TMP_DIR, 'd19-profile') })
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
    await desktopStep()
    await assistantEmptyStep()
    await assistantTurnStep()
    await questionCopyStep()
    await settingsStep()
    await cleanupStep()
  } catch (err) {
    await session.close().catch(() => {})
    const report = await writeReport(false, 'done', String(err && err.message ? err.message : err))
    log(JSON.stringify(report.summary))
    process.exit(1)
  }

  check('收尾', '控制台零 error', consoleErrors.length === 0, consoleErrors.slice(0, 5))
  check('收尾', '页面零 pageerror', pageErrors.length === 0, pageErrors.slice(0, 5))

  const ok = checks.every((c) => c.ok) && steps.every((s) => s.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  const report = await writeReport(ok, 'done')
  await session.close().catch(() => {})
  log(JSON.stringify(report.summary))
  process.exit(ok ? 0 : 1)
}

run()
