#!/usr/bin/env node
/**
 * VDesk D8 验收脚本（AI 独立页面版）—— 设置/测试连接、多工具任务、危险确认、多会话持久化
 *
 * 适配：AI 助手已从右侧抽屉改为独立页面 #/assistant（页面根 [data-ai-page]）；
 * 侧栏导航「AI 助手」链接（aria-label/title「AI 助手」，href 含 #/assistant）。
 * 不再使用 [data-ai-drawer] / 打开/收起 AI 助手；跨模块用 hash 导航（保留 SPA 会话状态）。
 *
 * 真实浏览器 + 本地 mock OpenAI 兼容服务（scripts/lib/mock-openai.mjs）。
 * 不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 *
 * 验收链路（每步截图）：
 *   1) #/settings：填 BaseURL/API Key/模型名（并关闭演示模式）-> 保存 -> 测试连接 -> data-ai-test-status=ok
 *   2) #/assistant：发送「帮我把本周错题整理成笔记」-> assistant 消息含「已完成」，
 *      fs_list / ui_toast / note_create 三张工具卡 done，mock 请求数 >= 4
 *   3) #/note：笔记列表出现「本周错题整理」
 *   4) 危险确认：#/assistant 发送「删除刚才那个笔记」-> 取消（rejected，笔记仍在）-> 再发 -> 确认执行
 *      （note_delete done，笔记从列表消失）
 *   5) 多会话：#/assistant 新建对话 -> 消息为空、会话项 >= 2；page.reload() 后会话项仍 >= 2 且可恢复历史消息
 *   6) 全程 console error / pageerror 为空（忽略 Vite HMR 噪声）
 *
 * 用法：
 *   node scripts/verify-d8.mjs
 *   VDESK_URL=http://127.0.0.1:5181 node scripts/verify-d8.mjs
 *   VDESK_HEADED=1 node scripts/verify-d8.mjs
 *
 * 产物（均在 artifacts/ 下）：
 *   verify-report-d8.json、d8-*.png；失败诊断 failures/n-*.png + failures/n-*.json
 *
 * 退出码：0 = 全部通过且无 console error/pageerror；1 = 失败/控制台错误；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'
import { startMockOpenAI, MOCK_MULTI_TEXT, MOCK_NOTE_CREATE_TEXT } from './lib/mock-openai.mjs'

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
const NOTE_TITLE = '本周错题整理'

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const allConsoleErrors = []
const meta = {}

let mockServer = null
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

function slug(text) {
  return String(text)
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

function check(step, label, ok, detail) {
  const entry = { step: step, label: label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  let text = ''
  if (detail !== undefined && detail !== null) text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  log('  ' + (ok ? 'OK ' : 'FAIL ') + label + (text ? '（' + text + '）' : ''))
  return entry
}

/* -------------------------------- 通用辅助 -------------------------------- */

async function currentHash() {
  return page.evaluate(function () {
    return location.hash || ''
  })
}

async function shot(name, note) {
  if (!page) return null
  try {
    await page.waitForTimeout(250)
    const abs = path.join(ARTIFACTS, name)
    await page.screenshot({ path: abs, fullPage: false })
    const entry = { name: name, path: rel(abs), note: note || null, url: page.url(), hash: await currentHash(), at: new Date().toISOString() }
    shots.push(entry)
    log('  SHOT ' + rel(abs) + '  [hash：' + entry.hash + ']')
    return rel(abs)
  } catch (err) {
    log('  SHOT 失败（' + name + '）：' + err.message)
    return null
  }
}

async function waitVisible(locator, timeout, label) {
  const target = locator.first ? locator.first() : locator
  try {
    await target.waitFor({ state: 'visible', timeout: timeout })
    return target
  } catch (err) {
    throw new StepFailure('等待可见超时 ' + timeout + 'ms：' + label + '（' + String(err.message).split('\n')[0] + '）')
  }
}

async function fillInput(locator, value, label) {
  const el = await waitVisible(locator, 20000, label)
  await el.click()
  await el.fill(value)
  return el
}

async function bodyText(selector) {
  return page.evaluate(function (sel) {
    const el = sel ? document.querySelector(sel) : document.body
    return el ? el.innerText || el.textContent || '' : ''
  }, selector || null)
}

async function waitText(selector, text, present, timeout) {
  try {
    await page.waitForFunction(
      function (arg) {
        const el = arg.selector ? document.querySelector(arg.selector) : document.body
        if (!el) return false
        const content = el.innerText || el.textContent || ''
        const has = content.indexOf(arg.text) >= 0
        return arg.present ? has : !has
      },
      { selector: selector, text: text, present: present },
      { timeout: timeout },
    )
    return true
  } catch (err) {
    return false
  }
}

async function waitToolStatus(name, status, timeout) {
  const selector = '[data-ai-tool-call][data-tool-name="' + name + '"][data-tool-status="' + status + '"]'
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    await expandProcessPanels()
    const locator = page.locator(selector)
    const total = await locator.count().catch(function () {
      return 0
    })
    for (let index = 0; index < total; index++) {
      const visible = await locator
        .nth(index)
        .isVisible()
        .catch(function () {
          return false
        })
      if (visible) return locator.nth(index)
    }
    await page.waitForTimeout(200)
  }
  throw new StepFailure('等待可见超时 ' + timeout + 'ms：工具卡 ' + name + ' 状态 ' + status)
}

/** 过程面板默认收起：逐个点开仍折叠的面板标题（每次重新定位，避免 locator 位移） */
async function expandProcessPanels() {
  let clicked = 0
  for (let guard = 0; guard < 20; guard++) {
    const toggles = page.locator('[data-ai-process][data-ai-process-open="off"] [data-ai-process-toggle]')
    const total = await toggles.count().catch(function () {
      return 0
    })
    if (total === 0) break
    await toggles.first().click({ timeout: 3000 }).catch(function () {})
    clicked += 1
    await page.waitForTimeout(120)
  }
  return clicked
}

/** 轮次结构快照：每轮 [data-ai-avatar] 恰好 1 个，且不存在中间叙述 [data-ai-process-text] */
async function turnStructure() {
  return page.evaluate(function () {
    const turns = Array.prototype.slice.call(document.querySelectorAll('[data-ai-turn]'))
    const assistantMessages = Array.prototype.slice.call(document.querySelectorAll('[data-ai-message][data-role="assistant"]'))
    return {
      turns: turns.length,
      assistantMessages: assistantMessages.length,
      avatars: document.querySelectorAll('[data-ai-avatar]').length,
      avatarsPerTurn: turns.map(function (el) {
        return el.querySelectorAll('[data-ai-avatar]').length
      }),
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
  check(stepName, label + '：每轮恰好 1 个 AI 头像', structure.turns > 0 && structure.avatars === structure.turns && structure.avatarsPerTurn.every(function (value) { return value === 1 }), structure)
  check(stepName, label + '：AI 消息与轮次一一对应', structure.turns === structure.assistantMessages && structure.turns === structure.avatars, structure)
  check(stepName, label + '：无中间叙述文本 [data-ai-process-text]', structure.processTexts === 0, structure.processTexts)
  return structure
}

/** 处理中监视：实时区只能是轻量状态文案，工具未完成前不得出现答复气泡或中间叙述 */
async function installStreamWatcher() {
  await page.evaluate(function () {
    const state = { streamingSamples: 0, maxStreamingTextLength: 0, streamingTexts: [], intermediateAnswerSeen: 0, finalAnswerDelta: 0, processTextSeen: 0 }
    const baseAnswers = document.querySelectorAll('[data-ai-answer]').length
    const busyTool = function () {
      return Array.prototype.slice.call(document.querySelectorAll('[data-ai-tool-call]')).some(function (el) {
        const status = el.getAttribute('data-tool-status')
        return status === 'pending' || status === 'running' || status === 'awaiting_confirm'
      })
    }
    const sample = function () {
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
    window.__aiStreamWatchStop = function () {
      observer.disconnect()
      return state
    }
    sample()
  })
}

async function readStreamWatcher() {
  return page.evaluate(function () {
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

async function countLocator(selector) {
  try {
    return await page.locator(selector).count()
  } catch (err) {
    return -1
  }
}

/** hash 导航（保留 SPA 状态）：目标 hash 不变则跳过；随后等待指定选择器可见 */
async function navigate(hash, selector, label, timeout) {
  const current = await currentHash()
  if (current !== hash) {
    await page.evaluate(function (value) {
      location.hash = value
    }, hash)
    await page.waitForTimeout(400)
  }
  if (selector) await waitVisible(page.locator(selector), timeout || 25000, label || hash)
}

async function openAssistantPage() {
  await navigate('#/assistant', '[data-ai-page]', 'AI 独立页面 [data-ai-page]', 25000)
}

async function gotoWithRetry(url, attempts) {
  const total = attempts === undefined ? 3 : attempts
  let lastError = null
  for (let attempt = 1; attempt <= total; attempt++) {
    log('[goto] 第 ' + attempt + '/' + total + ' 次打开 ' + url)
    try {
      const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 })
      await page.waitForTimeout(400)
      if (response && response.status() >= 400) throw new Error('导航返回 HTTP ' + response.status())
      await page.waitForFunction(
        function () {
          return (document.querySelector('#root')?.childElementCount ?? 0) > 0
        },
        null,
        { timeout: 12000 },
      )
      const textLength = await page.evaluate(function () {
        return (document.body?.innerText || '').trim().length
      })
      if (textLength < 10) throw new Error('页面疑似白屏（body 文本长度 ' + textLength + '）')
      return { response: response, attempt: attempt }
    } catch (err) {
      lastError = err
      log('[goto] 失败：' + err.message)
      if (attempt < total) await page.waitForTimeout(1500)
    }
  }
  throw new StepFailure('打开页面失败（已重试 ' + total + ' 次）：' + (lastError ? lastError.message : lastError))
}

async function setStepToken() {
  if (!page) return null
  try {
    return await page.evaluate(function () {
      const token = String(Date.now()) + '-' + Math.random().toString(16).slice(2)
      window.__d8StepToken = token
      return token
    })
  } catch (err) {
    return null
  }
}

async function stepTokenChanged(token) {
  if (!page || token === null) return false
  try {
    const current = await page.evaluate(function () {
      return window.__d8StepToken || null
    })
    return current !== token
  } catch (err) {
    return true
  }
}

/* -------------------------------- 页面选择器 -------------------------------- */

const UI = {
  settings: function () {
    return page.locator('[data-ai-settings]')
  },
  baseUrl: function () {
    return page.locator('input[aria-label="AI BaseURL"]')
  },
  apiKey: function () {
    return page.locator('input[aria-label="AI API Key"]')
  },
  model: function () {
    return page.locator('input[aria-label="AI 模型名"]')
  },
  demoMode: function () {
    return page.locator('input[aria-label="AI 演示模式"]')
  },
  save: function () {
    return page.locator('button[aria-label="保存 AI 设置"]')
  },
  test: function () {
    return page.locator('button[aria-label="测试连接"]')
  },
  testOk: function () {
    return page.locator('[data-ai-test-status="ok"]')
  },
  assistantPage: function () {
    return page.locator('[data-ai-page]')
  },
  messages: function () {
    return page.locator('[data-ai-messages]')
  },
  assistantMessages: function () {
    return page.locator('[data-ai-message][data-role="assistant"]')
  },
  input: function () {
    return page.locator('textarea[aria-label="AI 消息输入"]')
  },
  send: function () {
    return page.locator('button[aria-label="发送消息"], button[aria-label="发送"]')
  },
  newChat: function () {
    return page.locator('button[aria-label="新建对话"]')
  },
  chatItems: function () {
    return page.locator('[data-ai-chat-item]')
  },
  confirm: function () {
    return page.locator('[data-ai-confirm]')
  },
  notePage: function () {
    return page.locator('[data-note-page]')
  },
}

async function waitInputIdle(timeout) {
  try {
    await page.waitForFunction(
      function () {
        const ta = document.querySelector('textarea[aria-label="AI 消息输入"]')
        const stop = document.querySelector('button[aria-label="停止生成"]')
        return !!ta && !stop
      },
      null,
      { timeout: timeout || 60000 },
    )
    return true
  } catch (err) {
    return false
  }
}

async function sendMessage(text) {
  const idle = await waitInputIdle(60000)
  if (!idle) throw new StepFailure('AI 仍在生成，输入框未就绪，无法发送：' + text)
  const input = await waitVisible(UI.input(), 20000, 'textarea[aria-label="AI 消息输入"]')
  await input.click()
  await input.fill(text)
  await page.waitForTimeout(150)
  // Enter 发送（AIComposer：Enter 发送 / Shift+Enter 换行）。发送后页面可能被 AI 的
  // ui_navigate 跳到其它模块（textarea 会卸载），因此后续不再对该 locator 做 press/inputValue 等阻塞操作。
  await input.press('Enter')
  await page.waitForTimeout(350)
  let value = null
  try {
    value = await input.inputValue()
  } catch (err) {
    value = null
  }
  if (value === text) {
    const sendLocator = UI.send()
    const visible = (await sendLocator.count()) > 0 && (await sendLocator.first().isVisible().catch(function () { return false }))
    if (visible) {
      await sendLocator.first().click().catch(function () {})
    } else {
      await input.press('Enter').catch(function () {})
    }
  }
  log('  SEND ' + text)
}

async function sendAndAwait(text, expectedText, timeout) {
  const before = await countLocator('[data-ai-message][data-role="assistant"]')
  await sendMessage(text)
  try {
    await page.waitForFunction(
      function (arg) {
        const rows = Array.prototype.slice.call(document.querySelectorAll('[data-ai-message][data-role="assistant"]'))
        if (rows.length <= arg.before) return false
        if (document.querySelector('[data-ai-streaming]')) return false
        const last = rows[rows.length - 1]
        return (last.innerText || last.textContent || '').indexOf(arg.text) >= 0
      },
      { before: before, text: expectedText },
      { timeout: timeout },
    )
  } catch (err) {
    throw new StepFailure('等待 assistant 最终消息（含「' + expectedText + '」）超时 ' + timeout + 'ms（发送前消息数 ' + before + '）')
  }
  return before
}

/* -------------------------------- 失败诊断 -------------------------------- */

async function dumpDiagnostics(stepName, fallbackShot) {
  const index = String(steps.length + 1).padStart(2, '0')
  const base = 'n-' + index + '-' + slug(stepName) + '-' + Date.now()
  let screenshot = fallbackShot || null
  if (page) {
    try {
      await page.waitForTimeout(200)
      const abs = path.join(FAILURES, base + '.png')
      await page.screenshot({ path: abs, fullPage: true })
      screenshot = rel(abs)
      shots.push({
        name: base + '.png',
        path: screenshot,
        note: '失败诊断：' + stepName,
        url: page.url(),
        hash: await currentHash(),
        at: new Date().toISOString(),
        failure: true,
      })
    } catch (err) {
      log('  失败诊断截图失败：' + err.message)
    }
  }
  let dom = null
  if (page) {
    try {
      dom = await page.evaluate(function () {
        const textOf = function (el) {
          return el ? (el.innerText || el.textContent || '').slice(0, 500) : null
        }
        const input = document.querySelector('textarea[aria-label="AI 消息输入"]')
        return {
          url: location.href,
          hash: location.hash,
          bodyText: (document.body?.innerText || '').slice(0, 5000),
          aiPage: !!document.querySelector('[data-ai-page]'),
          aiInputPresent: !!input,
          messages: Array.prototype.slice.call(document.querySelectorAll('[data-ai-message]')).map(function (el) {
            return { role: el.getAttribute('data-role'), text: textOf(el) }
          }),
          toolCalls: Array.prototype.slice.call(document.querySelectorAll('[data-ai-tool-call]')).map(function (el) {
            return { name: el.getAttribute('data-tool-name'), status: el.getAttribute('data-tool-status'), text: textOf(el) }
          }),
          chatItems: Array.prototype.slice.call(document.querySelectorAll('[data-ai-chat-item]')).map(function (el) {
            return { id: el.getAttribute('data-chat-id'), active: el.getAttribute('data-active'), text: textOf(el) }
          }),
          confirmCard: document.querySelector('[data-ai-confirm]') ? textOf(document.querySelector('[data-ai-confirm]')) : null,
          notePage: textOf(document.querySelector('[data-note-page]')),
        }
      })
    } catch (err) {
      dom = { error: err.message }
    }
  }
  const info = { step: stepName, at: new Date().toISOString(), url: page ? page.url() : null, screenshot: screenshot, dom: dom }
  try {
    writeFileSync(path.join(FAILURES, base + '.json'), JSON.stringify(info, null, 2), 'utf8')
  } catch (err) {
    log('  失败诊断 JSON 写入失败：' + err.message)
  }
  log('  失败诊断：' + (screenshot || '(截图失败)'))
  return screenshot
}

/* -------------------------------- 步骤执行 -------------------------------- */

async function runStep(name, fn) {
  const t = Date.now()
  const checksBefore = checks.length
  log('\n[STEP] ' + name)
  let error = null
  let detail = null
  const tokenBefore = await setStepToken()
  try {
    detail = await fn()
  } catch (err) {
    error = err === null || err === undefined ? String(err) : err.message || String(err)
  }
  const reloaded = await stepTokenChanged(tokenBefore)
  if (reloaded && error) {
    error = error + '（检测到步骤执行期间页面 reload，可能是 Vite HMR 热更新；请等源码编辑结束后重跑）'
  }
  const index = String(steps.length + 1).padStart(2, '0')
  const shotPath = await shot('d8-' + index + '-' + slug(name) + '.png', name)
  const stepChecks = checks.slice(checksBefore)
  const stepFailed = stepChecks.filter(function (c) {
    return !c.ok
  })
  const ok = !error && stepFailed.length === 0
  const entry = {
    name: name,
    ok: ok,
    error: error,
    reloaded: reloaded,
    ms: Date.now() - t,
    checks: stepChecks.length,
    failedChecks: stepFailed.length,
    shot: shotPath,
    detail: detail === undefined ? null : detail,
  }
  if (!ok) entry.diagnostics = await dumpDiagnostics(name, shotPath)
  steps.push(entry)
  log('[' + (ok ? 'PASS' : 'FAIL') + '] ' + name + '（' + (Date.now() - t) + 'ms）' + (error ? '：' + error : ''))
  return entry
}

/* -------------------------------- 预检 -------------------------------- */

async function preflight() {
  const deadline = Date.now() + 20000
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + '/', { signal: AbortSignal.timeout(4000) })
      if (res.ok) {
        const html = await res.text()
        meta.server = { url: BASE, reachable: true, status: res.status, htmlLength: html.length, looksLikeApp: /vite|module|#root/i.test(html) }
        return true
      }
      lastError = new Error('HTTP ' + res.status)
    } catch (err) {
      lastError = err
    }
    await new Promise(function (resolve) {
      setTimeout(resolve, 700)
    })
  }
  meta.server = { url: BASE, reachable: false, error: lastError ? lastError.message : String(lastError) }
  throw new StepFailure('dev server 不可达：' + BASE + '。请先在项目根目录运行 npm run dev -- --port 5173 --strictPort')
}

/* -------------------------------- 验收链路 -------------------------------- */

function buildScenario() {
  return [
    [
      '1. AI 设置保存 + 测试连接（mock OpenAI）',
      async function () {
        await gotoWithRetry(BASE + '/#/settings')
        await waitVisible(UI.settings(), 25000, '设置页 [data-ai-settings]')
        await fillInput(UI.baseUrl(), mockServer.url, 'AI BaseURL')
        await fillInput(UI.apiKey(), 'test-key', 'AI API Key')
        await fillInput(UI.model(), 'mock-model', 'AI 模型名')
        const demo = UI.demoMode()
        if (await demo.isChecked()) await demo.uncheck()
        check('1', '已关闭演示模式（走真实模型 / mock）', !(await demo.isChecked()))
        const saveButton = await waitVisible(UI.save(), 15000, '「保存 AI 设置」按钮')
        await saveButton.click()
        await page
          .waitForFunction(
            function () {
              const button = document.querySelector('button[aria-label="保存 AI 设置"]')
              return !!button && !button.disabled
            },
            null,
            { timeout: 15000 },
          )
          .catch(function () {})
        const testButton = await waitVisible(UI.test(), 15000, '「测试连接」按钮')
        await testButton.click()
        const okStatus = await waitVisible(UI.testOk(), 30000, '[data-ai-test-status="ok"]')
        const statusText = (await okStatus.textContent()) || ''
        check('1', '测试连接状态 data-ai-test-status=ok', true)
        check('1', '状态文案含「连接成功」', statusText.indexOf('连接成功') >= 0, statusText.trim())
        check('1', 'mock 至少收到 1 次测试连接请求', mockServer.requests.length >= 1, { requests: mockServer.requests.length })
        return { mockUrl: mockServer.url, statusText: statusText.trim(), requests: mockServer.requests.length }
      },
    ],
    [
      '2. 多工具任务：fs_list + ui_toast + note_create',
      async function () {
        await openAssistantPage()
        await waitVisible(UI.input(), 20000, 'textarea[aria-label="AI 消息输入"]')
        check('2', 'AI 独立页面 [data-ai-page] 可见', true)
        await installStreamWatcher()
        await sendAndAwait('帮我把本周错题整理成笔记', '已完成', 45000)
        await assertStreamWatcher('2', '处理过程')
        check('2', '结束后无残留实时气泡', (await countLocator('[data-ai-streaming]')) === 0)
        const pageText = await bodyText()
        check('2', '页面不再显示中间叙述文本（MOCK_MULTI_TEXT / MOCK_NOTE_CREATE_TEXT）', pageText.indexOf(MOCK_MULTI_TEXT) < 0 && pageText.indexOf(MOCK_NOTE_CREATE_TEXT) < 0, { multi: pageText.indexOf(MOCK_MULTI_TEXT), note: pageText.indexOf(MOCK_NOTE_CREATE_TEXT) })

        const panel = page.locator('[data-ai-process]').last()
        check('2', '过程面板默认不展开', (await panel.getAttribute('data-ai-process-open')) === 'off')
        const bodyHidden = (await panel.locator('[data-ai-process-body]').count()) === 0 || !(await panel.locator('[data-ai-process-body]').first().isVisible().catch(function () { return false }))
        check('2', '默认收起时过程正文不显示', bodyHidden)
        await expandProcessPanels()
        check('2', '点击 [data-ai-process-toggle] 可展开过程面板', (await panel.getAttribute('data-ai-process-open')) === 'on')
        const structure = await assertTurnStructure('2', '轮次结构')
        check('2', '过程面板内工具卡默认收起', structure.collapsedToolCards >= 1, structure.collapsedToolCards)
        check('2', '最终答复以气泡显示', ((await page.locator('[data-ai-answer]').last().innerText()) || '').indexOf('已完成') >= 0)
        const lastCard = page.locator('[data-ai-tool-call]').last()
        await lastCard.locator('[data-tool-toggle]').click()
        await page.waitForTimeout(200)
        const cardText = (await lastCard.innerText()) || ''
        check('2', '点击工具卡可展开参数与结果', (await lastCard.getAttribute('data-tool-expanded')) === 'on' && cardText.indexOf('参数') >= 0 && cardText.indexOf('结果') >= 0, cardText.slice(0, 160))
        await lastCard.locator('[data-tool-toggle]').click()
        await page.waitForTimeout(200)
        check('2', '再次点击工具卡可收起', (await lastCard.getAttribute('data-tool-expanded')) === 'off')
        await shot('d8-ai-turn-single-avatar.png', '每轮一个 AI 头像 + 过程面板展开')
        await waitToolStatus('fs_list', 'done', 30000)
        await waitToolStatus('ui_toast', 'done', 30000)
        await waitToolStatus('note_create', 'done', 30000)
        check('2', 'assistant 最终消息包含「已完成」', true)
        check('2', 'fs_list 工具卡状态 done', true)
        check('2', 'ui_toast 工具卡状态 done', true)
        check('2', 'note_create 工具卡状态 done', true)
        const requestCount = mockServer.requests.length
        check('2', 'mock 收到请求数 >= 4（含测试连接 + 3 轮 Agent 循环）', requestCount >= 4, { requests: requestCount })
        const toolCards = await page.evaluate(function () {
          return Array.prototype.slice.call(document.querySelectorAll('[data-ai-tool-call]')).map(function (el) {
            return { name: el.getAttribute('data-tool-name'), status: el.getAttribute('data-tool-status') }
          })
        })
        return { requestCount: requestCount, toolCards: toolCards }
      },
    ],
    [
      '3. 笔记写入：#/note 出现《本周错题整理》',
      async function () {
        await navigate('#/note', '[data-note-page]', '笔记页 [data-note-page]', 25000)
        const found = await waitText('[data-note-page]', NOTE_TITLE, true, 25000)
        check('3', '[data-note-page] 文本包含《本周错题整理》', found, await bodyText('[data-note-page]'))
        return { found: found }
      },
    ],
    [
      '4. 危险操作确认：取消不删除 / 确认后删除',
      async function () {
        await openAssistantPage()
        await sendMessage('删除刚才那个笔记')
        await waitVisible(UI.confirm(), 45000, '危险确认卡 [data-ai-confirm]')
        check('4', '删除笔记弹出危险确认卡 [data-ai-confirm]', true)
        const cancelButton = await waitVisible(page.locator('[data-ai-confirm] button[aria-label="取消"]'), 15000, '确认卡「取消」按钮')
        await cancelButton.click()
        await waitToolStatus('note_delete', 'rejected', 30000)
        check('4', '取消后 note_delete 工具卡状态 rejected', true)
        await page.waitForTimeout(500)

        await navigate('#/note', '[data-note-page]', '笔记页 [data-note-page]', 25000)
        const stillThere = await waitText('[data-note-page]', NOTE_TITLE, true, 20000)
        check('4', '取消后笔记仍在列表', stillThere)

        await openAssistantPage()
        await sendMessage('删除刚才那个笔记')
        await waitVisible(UI.confirm(), 45000, '第二次危险确认卡 [data-ai-confirm]')
        check('4', '再次删除重新弹出确认卡', true)
        const confirmButton = await waitVisible(page.locator('[data-ai-confirm] button[aria-label="确认执行"]'), 15000, '确认卡「确认执行」按钮')
        await confirmButton.click()
        await waitToolStatus('note_delete', 'done', 35000)
        check('4', '确认后 note_delete 工具卡状态 done', true)

        await navigate('#/note', '[data-note-page]', '笔记页 [data-note-page]', 25000)
        const removed = await waitText('[data-note-page]', NOTE_TITLE, false, 25000)
        check('4', '确认后笔记从列表消失', removed)
        return { stillThere: stillThere, removed: removed }
      },
    ],
    [
      '5. 多会话与刷新持久化',
      async function () {
        await openAssistantPage()
        const newChatButton = await waitVisible(UI.newChat(), 20000, '「新建对话」按钮')
        await newChatButton.click()
        await page
          .waitForFunction(
            function () {
              return document.querySelectorAll('[data-ai-message]').length === 0
            },
            null,
            { timeout: 20000 },
          )
          .catch(function () {})
        const emptyMessages = await countLocator('[data-ai-message]')
        check('5', '新建对话后消息容器为空', emptyMessages === 0, { messages: emptyMessages })
        const chatCountBefore = await countLocator('[data-ai-chat-item]')
        check('5', '会话项数量 >= 2', chatCountBefore >= 2, { chatItems: chatCountBefore })

        await page.reload({ waitUntil: 'networkidle' })
        await page.waitForTimeout(900)
        await waitVisible(UI.assistantPage(), 25000, 'reload 后 AI 独立页面 [data-ai-page]')
        await waitVisible(UI.chatItems().first(), 25000, '会话列表 [data-ai-chat-item]')
        const chatCountAfter = await countLocator('[data-ai-chat-item]')
        check('5', 'page.reload() 后会话项仍 >= 2', chatCountAfter >= 2, { chatItems: chatCountAfter })

        let restored = null
        const items = UI.chatItems()
        const tryCount = Math.min(chatCountAfter, 6)
        for (let i = 0; i < tryCount; i++) {
          try {
            await items.nth(i).click()
            await page.waitForTimeout(800)
            const messageCount = await countLocator('[data-ai-message]')
            if (messageCount > 0) {
              restored = { index: i, messages: messageCount }
              break
            }
          } catch (err) {
            log('  点击第 ' + i + ' 个会话失败：' + err.message)
          }
        }
        check('5', '点击历史会话可恢复消息', !!restored, restored)
        return { chatCountBefore: chatCountBefore, chatCountAfter: chatCountAfter, restored: restored }
      },
    ],
    [
      '6. 全程无 console error / pageerror',
      async function () {
        check('6', 'console error 数量为 0（已忽略 Vite HMR 等噪音）', consoleErrors.length === 0, { count: consoleErrors.length, sample: consoleErrors.slice(0, 5) })
        check('6', 'pageerror 数量为 0', pageErrors.length === 0, { count: pageErrors.length, sample: pageErrors.slice(0, 5) })
        return { consoleErrors: consoleErrors.length, pageErrors: pageErrors.length }
      },
    ],
  ]
}

/* -------------------------------- 报告 -------------------------------- */

function finish() {
  const failedSteps = steps.filter(function (s) {
    return !s.ok
  })
  const failedChecks = checks.filter(function (c) {
    return !c.ok
  })
  const ok = !launchError && failedSteps.length === 0 && failedChecks.length === 0 && consoleErrors.length === 0 && pageErrors.length === 0
  let phase = 'done'
  if (launchError) phase = 'browser-launch'
  else if (meta.server && meta.server.reachable === false) phase = 'preflight'
  else if (!ok) phase = 'steps'

  const reportPath = path.join(ARTIFACTS, 'verify-report-d8.json')
  const report = {
    tool: 'verify-d8',
    mode: 'e2e',
    ok: ok,
    phase: phase,
    base: BASE,
    viewport: VIEWPORT,
    chrome: CHROME,
    headed: HEADED,
    browserVersion: browserVersion,
    launchMode: session ? session.mode : null,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    meta: meta,
    summary: {
      steps: steps.length,
      passedSteps: steps.filter(function (s) {
        return s.ok
      }).length,
      failedSteps: failedSteps.map(function (s) {
        return { name: s.name, error: s.error, failedChecks: s.failedChecks }
      }),
      checks: checks.length,
      passedChecks: checks.filter(function (c) {
        return c.ok
      }).length,
      failedChecks: failedChecks.map(function (c) {
        return { step: c.step, label: c.label, detail: c.detail }
      }),
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      mockRequests: mockServer ? mockServer.requests.length : 0,
    },
    steps: steps,
    checks: checks,
    shots: shots,
    consoleErrors: consoleErrors,
    pageErrors: pageErrors,
    allConsoleErrors: allConsoleErrors,
    mockRequests: mockServer
      ? mockServer.requests.map(function (req, index) {
          const body = req.body || {}
          const messages = Array.isArray(body.messages) ? body.messages : []
          const last = messages.length > 0 ? messages[messages.length - 1] : null
          return {
            index: index + 1,
            path: req.path,
            at: req.at,
            model: body.model || null,
            stream: body.stream === true,
            messageCount: messages.length,
            lastRole: last ? last.role : null,
          }
        })
      : [],
    mock: mockServer ? { url: mockServer.url, origin: mockServer.origin, port: mockServer.port } : null,
    launchError: launchError ? { message: launchError.message, stack: String(launchError.stack || '').slice(0, 4000) } : null,
    expectedSelectors: {
      settings: '[data-ai-settings] input[aria-label="AI BaseURL"/"AI API Key"/"AI 模型名"/"AI 演示模式"] button[aria-label="保存 AI 设置"/"测试连接"] [data-ai-test-status="ok"]',
      assistantPage: '[data-ai-page]（#/assistant），侧栏链接 aria-label/title=「AI 助手」',
      input: 'textarea[aria-label="AI 消息输入"] button[aria-label="发送消息"/"停止生成"]',
      messages: '[data-ai-messages] [data-ai-message][data-role="assistant"] [data-ai-streaming]',
      toolCards: '[data-ai-tool-call][data-tool-name][data-tool-status="done|rejected"]',
      confirm: '[data-ai-confirm] button[aria-label="取消"/"确认执行"]',
      session: '[data-ai-chat-item][data-chat-id] button[aria-label="新建对话"]',
      notePage: '[data-note-page]',
    },
  }
  try {
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
  } catch (err) {
    log('报告写入失败：' + err.message)
  }
  report.reportPath = rel(reportPath)

  log('\n===== D8 验收' + (ok ? '通过' : '未通过') + ' =====')
  log('步骤通过 ' + report.summary.passedSteps + '/' + report.summary.steps + '，检查通过 ' + report.summary.passedChecks + '/' + report.summary.checks)
  log('console errors: ' + consoleErrors.length + '，pageerror: ' + pageErrors.length + '，截图 ' + shots.length + ' 张')
  log('报告：' + rel(reportPath))

  console.log(
    JSON.stringify(
      {
        mode: 'e2e',
        ok: ok,
        phase: phase,
        reportPath: report.reportPath,
        steps: steps.map(function (s) {
          return { name: s.name, ok: s.ok, error: s.error, failedChecks: s.failedChecks, reloaded: s.reloaded, detail: s.detail }
        }),
        summary: report.summary,
      },
      null,
      2,
    ),
  )

  let exitCode = 0
  if (!ok) exitCode = launchError ? 2 : 1
  process.exitCode = exitCode
  return report
}

async function closeResources() {
  if (session) {
    try {
      await session.close()
    } catch (err) {
      // ignore
    }
  }
  if (mockServer) {
    try {
      await mockServer.close()
    } catch (err) {
      // ignore
    }
  }
}

function isBenignConsoleError(text) {
  const value = String(text || '')
  return (
    /\[vite\]/i.test(value) ||
    /vite:hmr/i.test(value) ||
    /hmr (update|reload|connected)/i.test(value) ||
    /favicon\.ico/i.test(value) ||
    /Download the React DevTools/i.test(value) ||
    /WebSocket connection to .* failed/i.test(value)
  )
}

function attachPageListeners() {
  meta.viteLog = []
  meta.navigations = 0
  page.on('framenavigated', function (frame) {
    if (frame === page.mainFrame()) meta.navigations += 1
  })
  page.on('console', function (msg) {
    const rawText = msg.text()
    if (/\[vite\]|vite:hmr|hmr/i.test(rawText)) {
      meta.viteLog.push({ type: msg.type(), text: rawText.slice(0, 300), at: new Date().toISOString() })
      if (meta.viteLog.length > 30) meta.viteLog.shift()
    }
    if (msg.type() !== 'error') return
    const entry = { text: rawText, location: msg.location(), url: page.url(), at: new Date().toISOString() }
    allConsoleErrors.push(entry)
    if (!isBenignConsoleError(rawText)) consoleErrors.push(entry)
  })
  page.on('pageerror', function (err) {
    pageErrors.push({
      message: err && err.message ? err.message : String(err),
      stack: String((err && err.stack) || '').slice(0, 3000),
      url: page.url(),
      at: new Date().toISOString(),
    })
  })
}

/* -------------------------------- 主流程 -------------------------------- */

async function main() {
  mockServer = await startMockOpenAI()
  meta.mock = { url: mockServer.url, origin: mockServer.origin, port: mockServer.port }
  log('mock OpenAI: ' + mockServer.url)
  log('模式：完整 E2E（BaseURL ' + BASE + '）')

  let serverOk = false
  try {
    serverOk = await preflight()
  } catch (err) {
    steps.push({ name: '0. 预检 dev server', ok: false, error: err.message, ms: 0, checks: 0, failedChecks: 0, shot: null })
  }
  if (!serverOk) {
    await closeResources()
    return finish()
  }

  try {
    session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
    page = session.page
    browserVersion = session.browser && session.browser.version ? session.browser.version() : null
    meta.browser = { mode: session.mode, version: browserVersion, viewportApplied: !!session.viewportApplied, devtoolsPort: session.devtoolsPort || null }
    log('浏览器：' + (browserVersion || 'unknown') + '（' + session.mode + '）')
  } catch (err) {
    launchError = err
    meta.browser = { launchFailed: true, message: err.message }
    await closeResources()
    return finish()
  }

  attachPageListeners()
  try {
    for (const entry of buildScenario()) await runStep(entry[0], entry[1])
  } finally {
    await closeResources()
  }
  return finish()
}

main().catch(async function (err) {
  log('脚本异常：' + (err && err.stack ? err.stack : String(err)))
  if (!launchError) launchError = err
  try {
    await closeResources()
  } catch (closeErr) {
    // ignore
  }
  finish()
})
