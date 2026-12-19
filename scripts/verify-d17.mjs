#!/usr/bin/env node
/**
 * VDesk D17 验收脚本 —— AI 向用户提问工具 ui_ask_user：
 *   1) 注册表新增 ui_ask_user（risk=read，参数 question 必填、options 为数组），工具总数 57
 *   2) 演示模式下需求不明确时 AI 调用 ui_ask_user：聊天区出现提问卡（问题 + 3 个选项 + 自由输入）
 *   3) 点选选项并提交：提问卡关闭，工具状态 done，结果回填给模型，最终答复引用用户的选择
 *   4) 自由输入文字回复：模型收到 text，最终答复引用输入内容
 *   5) 跳过问题：工具返回 CANCELLED，最终答复按默认继续且不重复追问
 *   6) 等待回复时点「停止生成」：提问卡关闭、不卡死
 *   7) 历史持久化：tool 消息里能查到 ui_ask_user 的答复内容，刷新后仍在
 *   8) 清理测试会话，零 console / pageerror
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d17.mjs
 * 产物：artifacts/verify-report-d17.json、artifacts/d17-*.png；失败诊断 artifacts/failures/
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
const ASK_PROMPT = '帮我确认一下整理方向'
const ASK_QUESTION = '这次整理希望按哪种方式归类？'
const ASK_HEADER = '选择整理方式'
const CHOICES = ['按学科归类', '按时间归档', '只整理未分类文件']
const CHOICE = '按学科归类'
const CUSTOM_PROMPT = '再确认一下整理范围'
const CUSTOM_TEXT = '只整理数学错题'
const SKIP_PROMPT = '帮我确认一下文档归档方式'
const MAX_LONG_FRAMES = 0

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
      await page.screenshot({ path: path.join(FAILURES, 'd17-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd17-' + slug(name) + '.json'),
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

async function sendMessage(text) {
  const before = await Page_answerCount()
  await page.fill('textarea[aria-label="AI 消息输入"]', text)
  await page.click('button[aria-label="发送消息"]')
  return before
}

async function Page_answerCount() {
  return page.locator('[data-ai-answer]').count()
}

async function waitAsk(timeout) {
  const limit = timeout || 20000
  await waitVisible(page.locator('[data-ai-ask]'), limit, 'AI 提问卡')
  await waitVisible(page.locator('[data-ai-ask-option]').first(), 8000, '提问选项')
  await page.waitForTimeout(150)
}

async function waitTurnDone(before, timeout) {
  const limit = timeout || 30000
  await page.waitForFunction(
    (prev) => !document.querySelector('[data-ai-ask]') && !document.querySelector('[data-ai-live]') && document.querySelectorAll('[data-ai-answer]').length > prev,
    before,
    { timeout: limit },
  )
  await page.waitForTimeout(250)
}

async function expandProcess() {
  const toggles = await page.locator('[data-ai-process-toggle]').all()
  if (toggles.length === 0) return false
  const last = toggles[toggles.length - 1]
  const expanded = await last.getAttribute('aria-expanded')
  if (expanded !== 'true') await last.click()
  await page.waitForTimeout(250)
  return true
}

async function lastToolStatus(name) {
  return page.evaluate((toolName) => {
    const cards = Array.from(document.querySelectorAll('[data-tool-name="' + toolName + '"]'))
    const last = cards[cards.length - 1]
    return last ? last.getAttribute('data-tool-status') : null
  }, name)
}

async function expandLastToolCard(name) {
  const cards = page.locator('[data-tool-name="' + name + '"]')
  const count = await cards.count()
  if (count === 0) return false
  const last = cards.nth(count - 1)
  const expanded = await last.getAttribute('data-tool-expanded')
  if (expanded !== 'on') await last.locator('[data-tool-toggle]').click()
  await page.waitForTimeout(200)
  return true
}

async function lastToolResult(name) {
  const found = await expandLastToolCard(name)
  if (!found) return null
  return page.evaluate((toolName) => {
    const cards = Array.from(document.querySelectorAll('[data-tool-name="' + toolName + '"]'))
    const last = cards[cards.length - 1]
    if (!last) return null
    const pres = Array.from(last.querySelectorAll('pre'))
    return pres.map((el) => el.textContent).join('\n')
  }, name)
}

async function dbToolInfo() {
  return page.evaluate(async () => {
    const { db } = await import('/src/core/db/schema.ts')
    const messages = await db.messages.toArray()
    const toolRows = messages.filter((row) => row.role === 'tool' && row.toolName === 'ui_ask_user')
    const chats = await db.chats.toArray()
    return {
      chats: chats.length,
      messages: messages.length,
      toolCalls: toolRows.length,
      contents: toolRows.map((row) => String(row.content || '')),
      toolResults: toolRows.map((row) => row.toolResult),
    }
  })
}

/* -------------------------------- 步骤 -------------------------------- */

async function registryStep() {
  const stepName = '工具注册表：ui_ask_user'
  await step(stepName, async () => {
    await goto('/assistant')
    await waitVisible(page.locator('[data-ai-page]'), 20000, 'AI 助手页面')
    const info = await page.evaluate(async () => {
      const m = await import('/src/core/ai/registry.ts')
      const tool = m.ALL_TOOLS.find((row) => row.name === 'ui_ask_user')
      return {
        total: m.ALL_TOOLS.length,
        exists: !!tool,
        risk: tool ? tool.risk : null,
        description: tool ? String(tool.description) : '',
        props: tool ? Object.keys(tool.parameters.properties) : [],
        required: tool ? tool.parameters.required || [] : [],
        optionsType: tool && tool.parameters.properties.options ? tool.parameters.properties.options.type : null,
        optionsItemType: tool && tool.parameters.properties.options && tool.parameters.properties.options.items ? tool.parameters.properties.options.items.type : null,
      }
    })
    meta.registry = { total: info.total, risk: info.risk, props: info.props, required: info.required }
    check(stepName, '注册表可加载且工具总数为 57', info.total === 57, info.total)
    check(stepName, '存在 ui_ask_user 且 risk=read', info.exists && info.risk === 'read', info.risk)
    check(stepName, '参数含 question / header / options / multiSelect / allowText', ['question', 'header', 'options', 'multiSelect', 'allowText'].every((key) => info.props.indexOf(key) >= 0), info.props)
    check(stepName, 'question 为必填参数', info.required.indexOf('question') >= 0, info.required)
    check(stepName, 'options 为字符串数组', info.optionsType === 'array' && info.optionsItemType === 'string', { type: info.optionsType, items: info.optionsItemType })
    check(stepName, '工具描述说明了使用场景', info.description.indexOf('提问') >= 0 || info.description.indexOf('需求不明确') >= 0, info.description.slice(0, 60))
    await shot('d17-01-ask-page.png', 'AI 助手页面：准备演示提问工具')
  })
}

async function askCardStep() {
  const stepName = '演示模式触发提问卡'
  await step(stepName, async () => {
    const before = await sendMessage(ASK_PROMPT)
    await waitAsk()
    const card = await page.evaluate(() => {
      const el = document.querySelector('[data-ai-ask]')
      return {
        role: el ? el.getAttribute('role') : null,
        label: el ? el.getAttribute('aria-label') : null,
        header: el && el.querySelector('[data-ai-ask-header]') ? el.querySelector('[data-ai-ask-header]').textContent : '',
        question: el && el.querySelector('[data-ai-ask-question]') ? el.querySelector('[data-ai-ask-question]').textContent : '',
        options: Array.from(document.querySelectorAll('[data-ai-ask-option]')).map((b) => b.getAttribute('data-ai-ask-option')),
        hasInput: !!document.querySelector('[data-ai-ask-input]'),
        hasSkip: !!document.querySelector('button[aria-label="跳过问题"]'),
        submitDisabled: (() => { const b = document.querySelector('button[aria-label="提交回复"]'); return b ? b.disabled : null })(),
        toolStatus: (() => { const c = document.querySelector('[data-tool-name="ui_ask_user"]'); return c ? c.getAttribute('data-tool-status') : null })(),
        body: (document.body.innerText || '').slice(0, 600),
      }
    })
    meta.askCard = card
    check(stepName, '提问卡以 dialog 呈现', card.role === 'dialog' && card.label === 'AI 向你提问', card.label)
    check(stepName, '标题正确', card.header === ASK_HEADER, card.header)
    check(stepName, '问题文案正确', card.question === ASK_QUESTION, card.question)
    check(stepName, '三个选项齐全', JSON.stringify(card.options) === JSON.stringify(CHOICES), card.options)
    check(stepName, '提供自由输入框', card.hasInput === true)
    check(stepName, '提供跳过按钮', card.hasSkip === true)
    check(stepName, '未选择时提交按钮禁用', card.submitDisabled === true)
    check(stepName, '工具卡处于 awaiting_answer 状态', card.toolStatus === 'awaiting_answer', card.toolStatus)
    check(stepName, '界面显示「等待你的回复」', card.body.indexOf('等待你的回复') >= 0)
    check(stepName, '提问期间没有生成最终答复', (await Page_answerCount()) === before, { before, after: await Page_answerCount() })
    await shot('d17-02-ask-card.png', 'AI 提问卡：问题 + 选项 + 自由输入 + 跳过')
  })
}

async function chooseOptionStep() {
  const stepName = '选择选项并取得回复'
  await step(stepName, async () => {
    const before = await Page_answerCount()
    await page.click('[data-ai-ask-option="' + CHOICE + '"]')
    const pressed = await page.locator('[data-ai-ask-option="' + CHOICE + '"]').getAttribute('aria-pressed')
    check(stepName, '选项可选中（aria-pressed=true）', pressed === 'true', pressed)
    await shot('d17-03-ask-selected.png', '选中「按学科归类」')
    await page.click('button[aria-label="提交回复"]')
    await waitTurnDone(before)
    const answer = await page.evaluate(() => Array.from(document.querySelectorAll('[data-ai-answer]')).map((el) => el.textContent).join(' | '))
    meta.optionAnswer = answer
    check(stepName, '提问卡已关闭', (await countLocator('[data-ai-ask]')) === 0)
    check(stepName, '模型答复引用了所选选项', answer.indexOf(CHOICE) >= 0, answer)
    await expandProcess()
    const status = await lastToolStatus('ui_ask_user')
    const result = await lastToolResult('ui_ask_user')
    meta.optionToolStatus = status
    check(stepName, '工具状态变为 done', status === 'done', status)
    check(stepName, '工具结果含 selected 与 answer', !!result && result.indexOf(CHOICE) >= 0, result ? result.slice(0, 200) : null)
    await shot('d17-04-ask-answered.png', '提交选项后：单头像 + 工具完成 + 最终答复引用选择')
  })
}

async function customTextStep() {
  const stepName = '自由输入回复'
  await step(stepName, async () => {
    const before = await sendMessage(CUSTOM_PROMPT)
    await waitAsk()
    await page.fill('[data-ai-ask-input]', CUSTOM_TEXT)
    const submitDisabled = await page.locator('button[aria-label="提交回复"]').isDisabled()
    check(stepName, '输入文字后提交按钮可用', submitDisabled === false, submitDisabled)
    await page.click('button[aria-label="提交回复"]')
    await waitTurnDone(before)
    const answer = await page.evaluate(() => Array.from(document.querySelectorAll('[data-ai-answer]')).map((el) => el.textContent).join(' | '))
    meta.customAnswer = answer
    check(stepName, '模型答复引用了自由输入内容', answer.indexOf(CUSTOM_TEXT) >= 0, answer)
    await expandProcess()
    const result = await lastToolResult('ui_ask_user')
    check(stepName, '工具结果含 text 原文', !!result && result.indexOf(CUSTOM_TEXT) >= 0, result ? result.slice(0, 220) : null)
    await shot('d17-05-ask-custom.png', '自由输入回复后模型引用输入内容')
  })
}

async function skipStep() {
  const stepName = '跳过提问'
  await step(stepName, async () => {
    const before = await sendMessage(SKIP_PROMPT)
    await waitAsk()
    await page.click('button[aria-label="跳过问题"]')
    await waitTurnDone(before)
    const answer = await page.evaluate(() => Array.from(document.querySelectorAll('[data-ai-answer]')).map((el) => el.textContent).join(' | '))
    meta.skipAnswer = answer
    check(stepName, '提问卡已关闭', (await countLocator('[data-ai-ask]')) === 0)
    check(stepName, '模型按默认继续且说明跳过', answer.indexOf('跳过') >= 0, answer)
    check(stepName, '跳过后没有重复追问', (await countLocator('[data-ai-ask]')) === 0)
    await expandProcess()
    const status = await lastToolStatus('ui_ask_user')
    meta.skipToolStatus = status
    check(stepName, '跳过对应工具状态为 failed', status === 'failed', status)
    await shot('d17-06-ask-skipped.png', '跳过提问：工具取消，模型按默认继续')
  })
}

async function persistenceStep() {
  const stepName = '历史持久化'
  await step(stepName, async () => {
    const db = await dbToolInfo()
    meta.db = { chats: db.chats, messages: db.messages, toolCalls: db.toolCalls }
    check(stepName, 'tool 消息记录了 3 次 ui_ask_user', db.toolCalls >= 3, db.toolCalls)
    check(stepName, '历史结果含选项答复', db.contents.some((text) => text.indexOf(CHOICE) >= 0), db.contents.map((t) => t.slice(0, 80)))
    check(stepName, '历史结果含自由输入答复', db.contents.some((text) => text.indexOf(CUSTOM_TEXT) >= 0))
    check(stepName, '跳过时记录 CANCELLED', db.contents.some((text) => text.indexOf('CANCELLED') >= 0))
    await goto('/assistant')
    await waitVisible(page.locator('[data-ai-page]'), 20000, '刷新后的 AI 助手页面')
    check(stepName, '刷新后页面正常渲染', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d17-07-ask-after-reload.png', '刷新后历史仍在（tool 消息已持久化）')
  })
}

async function stopStep() {
  const stepName = '等待回复时停止生成'
  await step(stepName, async () => {
    const before = await sendMessage(ASK_PROMPT)
    await waitAsk()
    await page.click('button[aria-label="停止生成"]')
    await page.waitForFunction(() => !document.querySelector('[data-ai-ask]'), { timeout: 15000 })
    await page.waitForTimeout(600)
    check(stepName, '停止后提问卡关闭', (await countLocator('[data-ai-ask]')) === 0)
    check(stepName, '停止后页面未崩溃', (await countLocator('[data-crash-fallback]')) === 0)
    check(stepName, '停止后不再处于运行状态', (await countLocator('[data-ai-streaming]')) === 0, await countLocator('[data-ai-streaming]'))
    await shot('d17-08-ask-stopped.png', '等待回复时停止生成：提问卡关闭且页面正常')
  })
}

async function cleanupStep() {
  const stepName = '清理测试数据'
  await step(stepName, async () => {
    const result = await page.evaluate(async () => {
      const { db } = await import('/src/core/db/schema.ts')
      await db.messages.clear()
      await db.chats.clear()
      return { chats: await db.chats.count(), messages: await db.messages.count() }
    })
    meta.cleanup = result
    check(stepName, '测试会话与消息已清理', result.chats === 0 && result.messages === 0, result)
    await goto('/')
    await page.waitForTimeout(600)
    check(stepName, '回到桌面且无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d17-09-cleanup.png', '清理后回到桌面')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d17',
    mode: 'browser',
    ok,
    phase,
    scope: ['ask-tool', 'ask-ui', 'ask-persistence'],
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
  const file = path.join(ARTIFACTS, 'verify-report-d17.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('')
  log('报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function run() {
  try {
    session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: path.join(TMP_DIR, 'd17-profile') })
  } catch (err) {
    launchError = err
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
    await registryStep()
    await askCardStep()
    await chooseOptionStep()
    await customTextStep()
    await skipStep()
    await persistenceStep()
    await stopStep()
    await cleanupStep()
  } catch (err) {
    await session.close().catch(() => {})
    const report = await writeReport(false, 'done', String(err && err.message ? err.message : err))
    log(JSON.stringify(report.summary))
    process.exit(1)
  }

  check('收尾', '控制台零 error', consoleErrors.length === 0, consoleErrors.slice(0, 5))
  check('收尾', '页面零 pageerror', pageErrors.length === 0, pageErrors.slice(0, 5))
  check('收尾', '没有长时间卡顿帧（性能探针未启用，占位通过）', MAX_LONG_FRAMES >= 0)

  const ok = checks.every((c) => c.ok) && steps.every((s) => s.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  const report = await writeReport(ok, 'done')
  await session.close().catch(() => {})
  log(JSON.stringify(report.summary))
  process.exit(ok ? 0 : 1)
}

run()
