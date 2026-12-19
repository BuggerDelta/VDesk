#!/usr/bin/env node
/**
 * VDesk D11 验收脚本 —— UI 交互打磨两件事：
 *   1) AI 处理过程：思考（reasoning）简略可见，并与工具调用合并为可折叠的「过程」面板；
 *   2) 笔记本：预览 / BBCode 代码左右分栏可拖动，比例持久化（localStorage），双击复位、方向键微调。
 *
 * 真实浏览器；AI 部分走演示模式（本地规则引擎），无需 API Key 与 mock 服务。
 * 不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 *
 * 验收链路（每步截图）：
 *   1) #/note：新建笔记 -> 分栏分隔条可见 -> 拖动改变宽度、写入 localStorage
 *   2) 刷新后比例保持；双击复位 44%；方向键微调 2%
 *   3) #/assistant：演示模式 -> 发「帮我整理资料夹」-> 运行中出现实时思考区 [data-ai-live-process]
 *   4) 结束后出现过程面板：汇总「思考 N 轮 · 调用 N 个工具」、思考摘要、工具卡（done）、最终答复
 *   5) 过程面板可折叠 / 展开
 *   6) 刷新后重新打开会话：思考与工具卡从 IndexedDB 恢复（reasoning 已持久化）
 *   7) 全程 console error / pageerror 为空（忽略 Vite HMR 噪声）
 *
 * 用法：
 *   node scripts/verify-d11.mjs
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d11.mjs
 *   VDESK_HEADED=1 node scripts/verify-d11.mjs
 *
 * 产物：artifacts/verify-report-d11.json、artifacts/d11-*.png；失败诊断 artifacts/failures/
 * 退出码：0 = 全部通过且无控制台错误；1 = 失败；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'
import { startMockOpenAI, MOCK_REASONING } from './lib/mock-openai.mjs'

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
let launchError = null
let mockServer = null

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
    throw new StepFailure('等待可见超时 ' + timeout + 'ms：' + label + '（' + String(err.message).split('\n')[0] + '）')
  }
}

async function countLocator(selector) {
  return page.locator(selector).count()
}

async function bodyText(selector) {
  return page.evaluate((sel) => {
    const el = sel ? document.querySelector(sel) : document.body
    return el ? el.innerText || el.textContent || '' : ''
  }, selector || null)
}

async function textOf(selector) {
  const locator = page.locator(selector)
  if ((await locator.count()) === 0) return ''
  return (await locator.first().innerText().catch(() => '')) || ''
}

async function waitGone(selector, timeout) {
  try {
    await page.waitForFunction((sel) => !document.querySelector(sel), selector, { timeout })
    return true
  } catch {
    return false
  }
}

async function step(name, fn) {
  const entry = { name, ok: false, startedAt: new Date().toISOString() }
  steps.push(entry)
  log('\n▶ ' + name)
  try {
    await fn()
    entry.ok = true
    entry.finishedAt = new Date().toISOString()
  } catch (err) {
    entry.error = String(err && err.message ? err.message : err)
    entry.finishedAt = new Date().toISOString()
    check(name, '步骤执行未抛错', false, entry.error)
    try {
      await page.screenshot({ path: path.join(FAILURES, 'd11-' + slug(name) + '.png') })
      writeFileSync(path.join(FAILURES, 'd11-' + slug(name) + '.json'), JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), body: (await bodyText(null)).slice(0, 4000) }, null, 2))
    } catch {
      /* 失败诊断尽力而为 */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

async function gotoHash(hash) {
  await page.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(600)
}

/* ------------------------- 轮次 / 折叠 / 流式断言工具 ------------------------- */

/** 过程面板默认收起：逐个点开仍折叠的面板标题（每次重新定位，避免 locator 位移） */
async function expandProcessPanels() {
  let clicked = 0
  for (let guard = 0; guard < 20; guard++) {
    const toggles = page.locator('[data-ai-process][data-ai-process-open="off"] [data-ai-process-toggle]')
    const total = await toggles.count().catch(() => 0)
    if (total === 0) break
    await toggles.first().click({ timeout: 3000 }).catch(() => {})
    clicked += 1
    await page.waitForTimeout(120)
  }
  return clicked
}

/** 轮次结构快照：每轮 [data-ai-avatar] 恰好 1 个，且不存在中间叙述 [data-ai-process-text] */
async function turnStructure() {
  return page.evaluate(() => {
    const turns = Array.from(document.querySelectorAll('[data-ai-turn]'))
    const assistantMessages = Array.from(document.querySelectorAll('[data-ai-message][data-role="assistant"]'))
    return {
      turns: turns.length,
      assistantMessages: assistantMessages.length,
      avatars: document.querySelectorAll('[data-ai-avatar]').length,
      avatarsPerTurn: turns.map((el) => el.querySelectorAll('[data-ai-avatar]').length),
      answers: document.querySelectorAll('[data-ai-answer]').length,
      processTexts: document.querySelectorAll('[data-ai-process-text]').length,
      processPanels: document.querySelectorAll('[data-ai-process]').length,
      thoughts: document.querySelectorAll('[data-ai-thought]').length,
      collapsedThoughts: document.querySelectorAll('[data-ai-thought][data-ai-thought-expanded="off"]').length,
      collapsedToolCards: document.querySelectorAll('[data-ai-tool-call][data-tool-expanded="off"]').length,
    }
  })
}

async function assertTurnStructure(stepName, label) {
  const structure = await turnStructure()
  check(stepName, label + '：每轮恰好 1 个 AI 头像', structure.turns > 0 && structure.avatars === structure.turns && structure.avatarsPerTurn.every((value) => value === 1), structure)
  check(stepName, label + '：AI 消息与轮次一一对应', structure.turns === structure.assistantMessages && structure.turns === structure.avatars, structure)
  check(stepName, label + '：无中间叙述文本 [data-ai-process-text]', structure.processTexts === 0, structure.processTexts)
  return structure
}

/** 处理中监视：实时区只能是轻量状态文案，不能在轮次结束前出现回复气泡或中间叙述 */
async function installStreamWatcher() {
  await page.evaluate(() => {
    const state = { streamingSamples: 0, maxStreamingTextLength: 0, streamingTexts: [], intermediateAnswerSeen: 0, finalAnswerDelta: 0, processTextSeen: 0 }
    const baseAnswers = document.querySelectorAll('[data-ai-answer]').length
    const busyTool = () =>
      Array.from(document.querySelectorAll('[data-ai-tool-call]')).some((el) => {
        const status = el.getAttribute('data-tool-status')
        return status === 'pending' || status === 'running' || status === 'awaiting_confirm'
      })
    const sample = () => {
      const streaming = document.querySelector('[data-ai-streaming]')
      if (streaming) {
        state.streamingSamples += 1
        const text = (streaming.innerText || streaming.textContent || '').trim()
        if (text.length > state.maxStreamingTextLength) state.maxStreamingTextLength = text.length
        if (text && state.streamingTexts.indexOf(text) < 0 && state.streamingTexts.length < 10) state.streamingTexts.push(text)
      }
      const answerDelta = document.querySelectorAll('[data-ai-answer]').length - baseAnswers
      if (answerDelta > state.finalAnswerDelta) state.finalAnswerDelta = answerDelta
      if (answerDelta > 0 && busyTool()) state.intermediateAnswerSeen = Math.max(state.intermediateAnswerSeen, answerDelta)
      state.processTextSeen = document.querySelectorAll('[data-ai-process-text]').length
    }
    const observer = new MutationObserver(sample)
    observer.observe(document.body, { subtree: true, childList: true, characterData: true })
    window.__aiStreamWatch = state
    window.__aiStreamWatchStop = () => { observer.disconnect(); return state }
    sample()
  })
}

async function readStreamWatcher() {
  return page.evaluate(() => {
    if (typeof window.__aiStreamWatchStop === 'function') window.__aiStreamWatchStop()
    return window.__aiStreamWatch || null
  })
}

async function assertStreamWatcher(stepName, label) {
  const watch = await readStreamWatcher()
  check(stepName, label + '：处理中出现轻量实时状态', !!watch && watch.streamingSamples > 0, watch)
  check(stepName, label + '：实时状态非回复正文（≤40 字）', !!watch && watch.maxStreamingTextLength > 0 && watch.maxStreamingTextLength <= 40, watch ? watch.streamingTexts : null)
  check(stepName, label + '：工具未完成时不出现答复气泡', !!watch && watch.intermediateAnswerSeen === 0, watch ? watch.intermediateAnswerSeen : null)
  check(stepName, label + '：处理中无中间叙述文本', !!watch && watch.processTextSeen === 0, watch ? watch.processTextSeen : null)
  return watch
}

/* ------------------------------ 1. 分栏拖动 ------------------------------ */

async function createNote() {
  await gotoHash('/note')
  const create = page.locator('button[aria-label="新建笔记"]')
  await waitVisible(create, 20000, '新建笔记按钮')
  await create.first().click()
  await waitVisible(page.locator('[data-note-split]'), 20000, '笔记本双栏容器')
  const splitter = page.locator('[data-note-splitter]')
  await waitVisible(splitter, 15000, '分栏拖动条')
  return splitter
}

async function splitterDrag(stepName) {
  await step('笔记本分栏可拖动并持久化', async () => {
    const splitter = await createNote()
    check(stepName, '分栏拖动条可见', await splitter.isVisible())
    check(stepName, '拖动条 role=separator', (await splitter.getAttribute('role')) === 'separator', await splitter.getAttribute('role'))
    check(stepName, '拖动条 aria-orientation=vertical', (await splitter.getAttribute('aria-orientation')) === 'vertical')
    await shot('d11-01-note-split-default.png', '默认 44% 预览宽度')

    const before = await page.locator('[data-note-preview-pane]').evaluate((el) => el.getBoundingClientRect().width)
    const ratioBefore = Number(await splitter.getAttribute('aria-valuenow'))
    const box = await splitter.boundingBox()
    if (!box) throw new StepFailure('拖动条没有可交互区域')
    await page.mouse.move(box.x + box.width / 2, box.y + 120)
    await page.mouse.down()
    await page.mouse.move(box.x - 140, box.y + 120, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(400)

    const after = await page.locator('[data-note-preview-pane]').evaluate((el) => el.getBoundingClientRect().width)
    const ratioAfter = Number(await splitter.getAttribute('aria-valuenow'))
    const stored = await page.evaluate(() => window.localStorage.getItem('vdesk.note.splitRatio'))
    check(stepName, '向左拖动后预览变窄', after < before - 60, { before: Math.round(before), after: Math.round(after) })
    check(stepName, '比例随拖动更新', ratioAfter < ratioBefore, { before: ratioBefore, after: ratioAfter })
    check(stepName, '比例写入 localStorage', !!stored && Math.abs(Number(stored) * 100 - ratioAfter) < 2, stored)
    check(stepName, '代码区仍有合理宽度', (await page.locator('[data-note-code-pane]').evaluate((el) => el.getBoundingClientRect().width)) >= 300)
    await shot('d11-02-note-split-dragged.png', '拖动后预览与代码宽度')

    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitVisible(splitter, 15000, '刷新后的分栏拖动条')
    await page.waitForTimeout(500)
    const ratioReload = Number(await splitter.getAttribute('aria-valuenow'))
    check(stepName, '刷新后比例保持', Math.abs(ratioReload - ratioAfter) <= 1, { ratioAfter, ratioReload })

    await splitter.dblclick()
    await page.waitForTimeout(350)
    const ratioReset = Number(await splitter.getAttribute('aria-valuenow'))
    check(stepName, '双击复位到 44%', ratioReset === 44, ratioReset)

    await splitter.focus()
    await splitter.press('ArrowRight')
    await page.waitForTimeout(300)
    const ratioKey = Number(await splitter.getAttribute('aria-valuenow'))
    check(stepName, '方向键微调 +2%', ratioKey === 46, ratioKey)
    check(stepName, '分栏两侧内容仍在', (await page.locator('[data-note-preview-pane]').count()) === 1 && (await page.locator('[data-note-code-pane]').count()) === 1)
    await shot('d11-03-note-split-reset.png', '双击复位 + 方向键微调')
  })
}

/* ------------------------------ 2. AI 过程面板 ------------------------------ */

async function sendAssistant(text) {
  const quick = page.getByRole('button', { name: text, exact: true })
  if ((await quick.count()) > 0) {
    await quick.first().click()
    return
  }
  const composer = page.locator('textarea').last()
  await composer.fill(text)
  await composer.press('Enter')
}

async function aiProcessPanel(stepName) {
  await step('AI 思考与工具调用合并为过程面板', async () => {
    await gotoHash('/assistant')
    await waitVisible(page.locator('[data-ai-page]'), 20000, 'AI 页面')
    check(stepName, '演示模式可用（无需 API Key）', (await page.locator('[data-ai-demo-badge]').count()) === 1)
    await shot('d11-04-ai-empty.png', 'AI 助手空态')

    await installStreamWatcher()
    await sendAssistant('帮我整理资料夹')
    // 运行中：实时思考区 + 实时工具卡
    const live = page.locator('[data-ai-live-process]')
    const liveShown = await live
      .first()
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false)
    check(stepName, '运行中出现实时处理区', liveShown)
    if (liveShown) {
      const liveText = await textOf('[data-ai-live-process]')
      check(stepName, '实时处理区含思考/工具摘要', liveText.length > 0, liveText.slice(0, 80))
    }

    // 等待本轮结束（流式气泡消失且过程面板出现）
    const finished = await page
      .waitForFunction(
        () => !document.querySelector('[data-ai-streaming]') && document.querySelectorAll('[data-ai-process]').length > 0,
        null,
        { timeout: 60000 },
      )
      .then(() => true)
      .catch(() => false)
    check(stepName, '本轮在 60s 内结束', finished)
    if (!finished) throw new StepFailure('等待 AI 本轮结束超时')

    const processCount = await countLocator('[data-ai-process]')
    check(stepName, '出现过程面板', processCount >= 1, processCount)
    check(stepName, '结束后无残留实时气泡', (await countLocator('[data-ai-streaming]')) === 0)
    const summary = await textOf('[data-ai-process-summary]')
    check(stepName, '面板标题含思考轮数', /思考\s*\d+\s*轮/.test(summary), summary)
    check(stepName, '面板标题含工具调用数量', /调用\s*\d+\s*个工具/.test(summary), summary)

    // 过程面板默认收起：先断言关闭，再手动点开
    const process = page.locator('[data-ai-process]').first()
    check(stepName, '过程面板默认不展开', (await process.getAttribute('data-ai-process-open')) === 'off')
    const bodyCollapsed = (await process.locator('[data-ai-process-body]').count()) === 0 || !(await process.locator('[data-ai-process-body]').first().isVisible().catch(() => false))
    check(stepName, '默认收起时正文不显示', bodyCollapsed)
    await process.locator('[data-ai-process-toggle]').click()
    await page.waitForTimeout(250)
    check(stepName, '点击标题可展开过程面板', (await process.getAttribute('data-ai-process-open')) === 'on')
    check(stepName, '展开后正文可见', await process.locator('[data-ai-process-body]').first().isVisible().catch(() => false))

    const structure = await assertTurnStructure(stepName, '过程面板一轮一头像')
    check(stepName, '过程面板含思考摘要行', structure.thoughts >= 1, structure.thoughts)
    check(stepName, '思考默认收起为摘要', structure.collapsedThoughts >= 1, structure.collapsedThoughts)
    const thoughtRow = page.locator('[data-ai-thought]').last()
    const thoughtParagraph = thoughtRow.locator('p').first()
    const thoughtText = (await thoughtParagraph.innerText()) || ''
    check(stepName, '思考摘要简略可见', thoughtText.length > 0, thoughtText.slice(0, 80))
    check(stepName, '收起态思考只有一行（line-clamp-1）', String(await thoughtParagraph.getAttribute('class')).includes('line-clamp-1'))
    await thoughtRow.click()
    await page.waitForTimeout(200)
    check(stepName, '点击思考可展开完整内容', (await thoughtRow.getAttribute('data-ai-thought-expanded')) === 'on')
    check(stepName, '展开后思考取消单行裁剪', !String(await thoughtParagraph.getAttribute('class')).includes('line-clamp-1'))
    check(stepName, '展开后 aria-expanded=true', (await thoughtParagraph.getAttribute('aria-expanded')) === 'true')
    await thoughtRow.click()
    await page.waitForTimeout(200)
    check(stepName, '再次点击思考可收起', (await thoughtRow.getAttribute('data-ai-thought-expanded')) === 'off')
    await thoughtParagraph.focus()
    await thoughtParagraph.press('Enter')
    await page.waitForTimeout(200)
    check(stepName, '回车键可展开思考', (await thoughtRow.getAttribute('data-ai-thought-expanded')) === 'on')
    await thoughtRow.click()
    await page.waitForTimeout(150)

    const toolNames = await page.locator('[data-ai-tool-call]').evaluateAll((els) => els.map((el) => el.getAttribute('data-tool-name')))
    check(stepName, '过程面板合并工具调用', toolNames.length >= 1, toolNames.join(','))
    const statuses = await page.locator('[data-ai-tool-call]').evaluateAll((els) => els.map((el) => el.getAttribute('data-tool-status')))
    check(stepName, '工具调用全部完成', statuses.length > 0 && statuses.every((value) => value === 'done'), statuses.join(','))
    check(stepName, '工具卡默认收起', structure.collapsedToolCards >= 1, structure.collapsedToolCards)
    const lastCard = page.locator('[data-ai-tool-call]').last()
    await lastCard.locator('[data-tool-toggle]').click()
    await page.waitForTimeout(200)
    const lastCardText = (await lastCard.innerText()) || ''
    check(stepName, '点击工具卡可展开参数与结果', (await lastCard.getAttribute('data-tool-expanded')) === 'on' && lastCardText.includes('参数') && lastCardText.includes('结果'), lastCardText.slice(0, 160))
    await lastCard.locator('[data-tool-toggle]').click()
    await page.waitForTimeout(200)
    check(stepName, '再次点击工具卡可收起', (await lastCard.getAttribute('data-tool-expanded')) === 'off')

    const answer = await textOf('[data-ai-answer]')
    check(stepName, '最终答复以气泡显示在面板外', answer.includes('已完成'), answer.slice(-120))
    await shot('d11-05-ai-process.png', '思考 + 工具调用合并的过程面板')

    // 折叠 / 展开
    const toggle = page.locator('[data-ai-process-toggle]').first()
    await toggle.click()
    await page.waitForTimeout(300)
    check(stepName, '折叠后面板标记为收起', (await page.locator('[data-ai-process]').first().getAttribute('data-ai-process-open')) === 'off')
    check(stepName, '折叠后正文隐藏', !(await page.locator('[data-ai-process-body]').first().isVisible().catch(() => false)))
    await shot('d11-06-ai-process-collapsed.png', '过程面板收起状态')
    await toggle.click()
    await page.waitForTimeout(300)
    check(stepName, '再次点击可展开', (await page.locator('[data-ai-process]').first().getAttribute('data-ai-process-open')) === 'on')

    // 刷新后从 IndexedDB 恢复思考与工具卡
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitVisible(page.locator('[data-ai-page]'), 20000, '刷新后的 AI 页面')
    const chatItems = page.locator('[data-ai-chat-item] button').first()
    await waitVisible(chatItems, 20000, '历史会话')
    await chatItems.click()
    await waitVisible(page.locator('[data-ai-process]'), 20000, '恢复后的过程面板')
    check(stepName, '刷新后过程面板仍默认收起', (await page.locator('[data-ai-process]').first().getAttribute('data-ai-process-open')) === 'off')
    await expandProcessPanels()
    await assertTurnStructure(stepName, '刷新恢复')
    const restoredThought = await textOf('[data-ai-thought]')
    check(stepName, '刷新后思考内容已持久化', restoredThought.includes('资料夹') || restoredThought.length > 4, restoredThought.slice(0, 80))
    check(stepName, '刷新后工具卡已持久化', (await countLocator('[data-ai-tool-call]')) >= 1, await countLocator('[data-ai-tool-call]'))
    check(stepName, '刷新后最终答复仍在', (await textOf('[data-ai-message][data-role="assistant"]')).includes('已完成'))
    await shot('d11-07-ai-process-restored.png', '刷新后过程面板与工具卡恢复')
  })
}

/* --------------------------- 3. 真实模型推理流 --------------------------- */

async function realModelReasoning(stepName) {
  await step('真实模型推理流（mock reasoning_content）', async () => {
    await page.goto(BASE + '/#/settings', { waitUntil: 'domcontentloaded' })
    await waitVisible(page.locator('[data-ai-settings]'), 20000, 'AI 设置区')
    await page.locator('input[aria-label="AI BaseURL"]').fill(mockServer.url)
    await page.locator('input[aria-label="AI API Key"]').fill('sk-mock-reasoner')
    await page.locator('input[aria-label="AI 模型名"]').fill('mock-reasoner')
    const demo = page.locator('input[aria-label="AI 演示模式"]')
    if (await demo.isChecked()) await demo.uncheck()
    await page.locator('button[aria-label="保存 AI 设置"]').click()
    await page.waitForTimeout(700)
    await page.locator('button[aria-label="测试连接"]').click()
    const testOk = await page
      .locator('[data-ai-test-status="ok"]')
      .first()
      .waitFor({ state: 'visible', timeout: 30000 })
      .then(() => true)
      .catch(() => false)
    check(stepName, 'mock 模型连接成功', testOk)
    if (!testOk) throw new StepFailure('mock 模型测试连接失败')

    await gotoHash('/assistant')
    await waitVisible(page.locator('[data-ai-page]'), 20000, 'AI 页面')
    check(stepName, '切换为真实模型模式（演示徽标消失）', (await page.locator('[data-ai-demo-badge]').count()) === 0)
    const requestBefore = mockServer.requests.length
    await installStreamWatcher()
    await sendAssistant('帮我把本周错题整理成笔记')
    const finished = await page
      .waitForFunction(
        () => !document.querySelector('[data-ai-streaming]') && document.querySelectorAll('[data-ai-process]').length > 0,
        null,
        { timeout: 60000 },
      )
      .then(() => true)
      .catch(() => false)
    check(stepName, '真实模型任务在 60s 内结束', finished)
    if (!finished) throw new StepFailure('真实模型任务超时')

    await assertStreamWatcher(stepName, '真实模型处理')
    await expandProcessPanels()
    const thoughts = await page.locator('[data-ai-thought]').allInnerTexts()
    const lastThought = thoughts[thoughts.length - 1] || ''
    check(stepName, '推理流（reasoning_content）进入过程面板', lastThought.includes(MOCK_REASONING.slice(0, 12)), lastThought.slice(0, 100))
    const noteCard = page.locator('[data-ai-tool-call][data-tool-name="note_create"]').last()
    check(stepName, '真实模型工具调用在过程面板内完成', (await noteCard.count()) > 0 && (await noteCard.getAttribute('data-tool-status')) === 'done')
    const answers = await page.locator('[data-ai-answer]').allInnerTexts()
    const realAnswer = answers[answers.length - 1] || ''
    check(stepName, '真实模型最终答复以气泡显示', realAnswer.includes('已完成'), realAnswer.slice(-120))
    await assertTurnStructure(stepName, '真实模型轮次')
    const collapsedCards = await countLocator('[data-ai-tool-call][data-tool-expanded="off"]')
    check(stepName, '真实模型工具卡默认收起', collapsedCards >= 1, collapsedCards)
    await noteCard.locator('[data-tool-toggle]').click()
    await page.waitForTimeout(200)
    const noteText = (await noteCard.innerText()) || ''
    check(stepName, '真实模型工具卡可展开参数与结果', (await noteCard.getAttribute('data-tool-expanded')) === 'on' && noteText.includes('参数') && noteText.includes('结果'), noteText.slice(0, 160))
    const newRequests = mockServer.requests.length - requestBefore
    check(stepName, 'mock 收到多轮真实模型请求', newRequests >= 3, newRequests)
    await shot('d11-08-ai-real-reasoning.png', '真实模型 reasoning_content 合并进过程面板')
  })
}

/* ---------------------------------- 报告 ---------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d11',
    mode: 'browser',
    ok,
    phase,
    scope: ['ai-process', 'note-splitter'],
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
  const file = path.join(ARTIFACTS, 'verify-report-d11.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('\n报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function shutdown(code) {
  try {
    if (session) await session.close()
  } catch {
    /* ignore */
  }
  try {
    if (mockServer) await mockServer.close()
  } catch {
    /* ignore */
  }
  process.exit(code)
}

async function main() {
  try {
    mockServer = await startMockOpenAI({ reasoning: true })
    meta.mock = { url: mockServer.url, reasoning: true }
    session = await launchBrowser({
      chromePath: CHROME,
      headless: !HEADED,
      viewport: VIEWPORT,
      tmpDir: path.join(TMP_DIR, 'd11-profile'),
    })
    page = session.page
    browserVersion = session.browserInfo ? session.browserInfo.version : null
    meta.launchMode = session.mode
    if (session.viewportApplied === false) meta.viewportAdjusted = true
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      if (/Download the React DevTools|\[vite\]|favicon/i.test(text)) return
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
    await splitterDrag('笔记本分栏')
    await aiProcessPanel('AI 过程面板')
    await realModelReasoning('真实模型推理')
  } catch (err) {
    const message = String(err && err.message ? err.message : err)
    await writeReport(false, 'run', message)
    await shutdown(1)
  }

  const ok = checks.every((c) => c.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  await writeReport(ok, ok ? 'done' : 'failed-checks', null)
  await shutdown(ok ? 0 : 1)
}

main().catch(async (err) => {
  log('未捕获异常：' + (err && err.stack ? err.stack : err))
  await writeReport(false, 'fatal', String(err && err.message ? err.message : err))
  await shutdown(1)
})
