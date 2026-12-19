#!/usr/bin/env node
/**
 * VDesk D9 验收脚本（AI 独立页面版）—— 演示模式标识 + 会话管理 + AI 操作撤销
 *
 * 适配：AI 助手改为独立页面 #/assistant（页面根 [data-ai-page]）；不再有 [data-ai-drawer] /
 * 打开/收起抽屉。跨模块用 hash 导航（保留 SPA 会话状态），刷新持久化单独验证。
 *
 * 新增/保留断言：
 *   - 演示模式：[data-ai-demo-badge] 可见且文本含「演示模式」；[data-ai-demo-banner] 可见
 *   - 会话管理：发送消息自动建会话 + 新建对话（>=2 个）；重命名会话（input[aria-label="会话标题"] + Enter）；
 *     删除会话（确认弹窗点「删除」）后会话项数量减少且被删项消失
 *   - 保留：无 Key 演示模式整理资料夹（fs_list/fs_mkdir/fs_move）→ 撤销 → 笔记 → 出卷 → 计划 →
 *     设置页操作日志单条撤销 → reload 后会话恢复 → console/pageerror 零错误
 *
 * 不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 产物：artifacts/verify-report-d9.json、artifacts/d9-*.png、失败诊断 artifacts/failures/n-*。
 * 退出码：0 = 全部通过且无 console error/pageerror；1 = 失败/控制台错误；2 = 浏览器启动失败。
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
const DEMO_FILE = 'D9整理素材.txt'
const RENAMED_CHAT_TITLE = 'D9 验收会话'

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const allConsoleErrors = []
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
      window.__d9StepToken = token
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
      return window.__d9StepToken || null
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
  apiKey: function () {
    return page.locator('input[aria-label="AI API Key"]')
  },
  demoMode: function () {
    return page.locator('input[aria-label="AI 演示模式"]')
  },
  save: function () {
    return page.locator('button[aria-label="保存 AI 设置"]')
  },
  assistantPage: function () {
    return page.locator('[data-ai-page]')
  },
  demoBadge: function () {
    return page.locator('[data-ai-demo-badge]')
  },
  demoBanner: function () {
    return page.locator('[data-ai-demo-banner]')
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
  oplist: function () {
    return page.locator('[data-ai-oplist]')
  },
  oplistItems: function () {
    return page.locator('[data-ai-oplist-item]')
  },
  oplogList: function () {
    return page.locator('[data-oplog-list]')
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
          demoBadge: textOf(document.querySelector('[data-ai-demo-badge]')),
          demoBanner: textOf(document.querySelector('[data-ai-demo-banner]')),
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
          oplist: Array.prototype.slice.call(document.querySelectorAll('[data-ai-oplist-item]')).map(function (el) {
            return { id: el.getAttribute('data-oplog-id'), tool: el.getAttribute('data-oplog-tool'), text: textOf(el) }
          }),
          oplogItems: Array.prototype.slice.call(document.querySelectorAll('[data-oplog-item]')).map(function (el) {
            return { id: el.getAttribute('data-oplog-id'), tool: el.getAttribute('data-oplog-tool'), undone: el.getAttribute('data-oplog-undone'), text: textOf(el) }
          }),
          dialog: textOf(document.querySelector('[role="dialog"]')),
          notePage: textOf(document.querySelector('[data-note-page]')),
          fileExplorer: textOf(document.querySelector('[data-file-explorer]')),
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
  const shotPath = await shot('d9-' + index + '-' + slug(name) + '.png', name)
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

/* -------------------------------- 页面小工具 -------------------------------- */

async function createDemoFileInResource() {
  await waitVisible(page.locator('[data-file-explorer]'), 20000, '资料夹 [data-file-explorer]')
  const newTextButton = await waitVisible(page.getByRole('button', { name: '新建文本' }), 15000, '工具栏「新建文本」按钮')
  await newTextButton.click()
  const renameInput = await waitVisible(page.locator('input[aria-label="重命名"]'), 15000, '内联重命名输入框')
  await renameInput.fill(DEMO_FILE)
  await renameInput.press('Enter')
  await page.waitForTimeout(600)
  const created = await page
    .getByText(DEMO_FILE, { exact: true })
    .first()
    .isVisible()
    .catch(function () {
      return false
    })
  check('2', '资料夹中创建演示用文本文件《' + DEMO_FILE + '》（供 AI 整理/移动）', created, created ? null : await bodyText('[data-file-explorer]'))
  if (!created) throw new StepFailure('新建文本文件后未在资料夹中看到「' + DEMO_FILE + '」')
}

async function activeChatId() {
  const active = page.locator('[data-ai-chat-item][data-active="true"]').first()
  if ((await active.count()) > 0) return active.getAttribute('data-chat-id')
  const first = UI.chatItems().first()
  if ((await first.count()) > 0) return first.getAttribute('data-chat-id')
  return null
}

async function findChatItemByTitle(text) {
  const items = UI.chatItems()
  const count = await items.count()
  for (let i = 0; i < count; i++) {
    const item = items.nth(i)
    const content = (await item.innerText().catch(function () {
      return ''
    })) || ''
    if (content.indexOf(text) >= 0) return { index: i, item: item }
  }
  return null
}

/* -------------------------------- 验收链路 -------------------------------- */

function buildScenario() {
  return [
    [
      '1. 设置：清空 API Key + 开启演示模式',
      async function () {
        await gotoWithRetry(BASE + '/#/settings')
        await waitVisible(UI.settings(), 25000, '设置页 [data-ai-settings]')
        await fillInput(UI.apiKey(), '', 'AI API Key')
        const demo = await waitVisible(UI.demoMode(), 15000, '复选框 input[aria-label="AI 演示模式"]')
        if (!(await demo.isChecked())) await demo.check()
        check('1', '演示模式复选框已勾选', await demo.isChecked())
        check('1', '复选框 data-ai-demo-mode=on', (await demo.getAttribute('data-ai-demo-mode')) === 'on')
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
        await page.waitForTimeout(600)
        const apiValue = await UI.apiKey().inputValue()
        check('1', 'API Key 已清空（演示模式无需 Key）', apiValue === '', apiValue)
        check('1', '保存后 data-ai-demo-mode 仍为 on', (await UI.demoMode().getAttribute('data-ai-demo-mode')) === 'on')

        await page.reload({ waitUntil: 'networkidle' })
        await waitVisible(UI.settings(), 25000, '刷新后的设置页')
        const demoAfterReload = await waitVisible(UI.demoMode(), 15000, '刷新后的演示模式复选框')
        check('1', 'page.reload() 后演示模式仍为勾选', await demoAfterReload.isChecked())
        check('1', 'page.reload() 后 data-ai-demo-mode 仍为 on', (await demoAfterReload.getAttribute('data-ai-demo-mode')) === 'on')
        return { apiKeyEmpty: apiValue === '', demoMode: 'on' }
      },
    ],
    [
      '2. 侧栏入口校验 + 演示模式整理资料夹：fs_list -> fs_mkdir -> fs_move',
      async function () {
        await navigate('#/resource', '[data-file-explorer]', '资料夹 [data-file-explorer]', 25000)
        await createDemoFileInResource()
        const navLink = page.locator('a[aria-label="AI 助手"]').first()
        const navCount = await page.locator('a[aria-label="AI 助手"]').count()
        const navHref = navCount > 0 ? await navLink.getAttribute('href') : null
        const navTitle = navCount > 0 ? await navLink.getAttribute('title') : null
        check('2', '侧栏存在「AI 助手」导航链接', navCount > 0, { count: navCount })
        check('2', '侧栏链接 href 含 #/assistant', !!navHref && String(navHref).indexOf('#/assistant') >= 0, navHref)
        check('2', '侧栏链接 title 为「AI 助手」', navTitle === 'AI 助手', navTitle)

        await openAssistantPage()
        await waitVisible(UI.input(), 20000, 'textarea[aria-label="AI 消息输入"]')
        await installStreamWatcher()
        await sendAndAwait('帮我整理资料夹', '已完成', 60000)
        await assertStreamWatcher('2', '处理过程')
        check('2', '结束后无残留实时气泡', (await countLocator('[data-ai-streaming]')) === 0)

        const panel = page.locator('[data-ai-process]').last()
        check('2', '过程面板默认不展开', (await panel.getAttribute('data-ai-process-open')) === 'off')
        const bodyHidden = (await panel.locator('[data-ai-process-body]').count()) === 0 || !(await panel.locator('[data-ai-process-body]').first().isVisible().catch(function () { return false }))
        check('2', '默认收起时过程正文不显示', bodyHidden)
        await expandProcessPanels()
        check('2', '点击 [data-ai-process-toggle] 可展开过程面板', (await panel.getAttribute('data-ai-process-open')) === 'on')
        const structure = await assertTurnStructure('2', '轮次结构')
        check('2', '思考默认收起为一行摘要', structure.collapsedThoughts >= 1, structure.collapsedThoughts)
        const thoughtRow = page.locator('[data-ai-thought]').last()
        const thoughtParagraph = thoughtRow.locator('p').first()
        check('2', '收起态思考带 line-clamp-1', String(await thoughtParagraph.getAttribute('class')).indexOf('line-clamp-1') >= 0)
        await thoughtRow.click()
        await page.waitForTimeout(200)
        check('2', '点击思考可展开完整内容', (await thoughtRow.getAttribute('data-ai-thought-expanded')) === 'on' && String(await thoughtParagraph.getAttribute('class')).indexOf('line-clamp-1') < 0)
        await thoughtRow.click()
        await page.waitForTimeout(200)
        check('2', '再次点击思考可收起', (await thoughtRow.getAttribute('data-ai-thought-expanded')) === 'off')
        check('2', '工具卡默认收起', structure.collapsedToolCards >= 1, structure.collapsedToolCards)
        const lastCard = page.locator('[data-ai-tool-call]').last()
        await lastCard.locator('[data-tool-toggle]').click()
        await page.waitForTimeout(200)
        const cardText = (await lastCard.innerText()) || ''
        check('2', '点击工具卡可展开参数与结果', (await lastCard.getAttribute('data-tool-expanded')) === 'on' && cardText.indexOf('参数') >= 0 && cardText.indexOf('结果') >= 0, cardText.slice(0, 160))
        await lastCard.locator('[data-tool-toggle]').click()
        await page.waitForTimeout(200)
        check('2', '再次点击工具卡可收起', (await lastCard.getAttribute('data-tool-expanded')) === 'off')
        check('2', '最终答复以气泡显示', ((await page.locator('[data-ai-answer]').last().innerText()) || '').indexOf('已完成') >= 0)
        await shot('d9-ai-turn-single-avatar.png', '每轮一个 AI 头像 + 过程面板展开')
        await waitToolStatus('fs_list', 'done', 30000)
        await waitToolStatus('fs_mkdir', 'done', 30000)
        await waitToolStatus('fs_move', 'done', 30000)
        check('2', 'fs_list 工具卡状态 done', true)
        check('2', 'fs_mkdir 工具卡状态 done', true)
        check('2', 'fs_move 工具卡状态 done', true)
        check('2', 'assistant 最终消息含「已完成」', true)

        await navigate('#/resource', '[data-file-explorer]', '资料夹 [data-file-explorer]', 25000)
        const hasFolder = await waitText('[data-file-explorer]', 'AI 整理', true, 20000)
        check('2', '#/resource 文本包含「AI 整理」', hasFolder, await bodyText('[data-file-explorer]'))
        return { navHref: navHref, navTitle: navTitle, hasFolder: hasFolder }
      },
    ],
    [
      '3. 演示模式标识：badge 文本 + banner 可见',
      async function () {
        await openAssistantPage()
        const badge = await waitVisible(UI.demoBadge(), 20000, '演示模式标识 [data-ai-demo-badge]')
        const badgeText = (await badge.textContent()) || ''
        check('3', '[data-ai-demo-badge] 可见', true)
        check('3', '演示模式标识文本含「演示模式」', badgeText.indexOf('演示模式') >= 0, badgeText.trim())
        const banner = await waitVisible(UI.demoBanner(), 20000, '演示模式横幅 [data-ai-demo-banner]')
        const bannerText = (await banner.textContent()) || ''
        check('3', '[data-ai-demo-banner] 可见', true)
        check('3', '演示模式横幅说明含「演示模式 / 规则引擎」', bannerText.indexOf('演示模式') >= 0 || bannerText.indexOf('规则引擎') >= 0, bannerText.trim().slice(0, 160))
        return { badgeText: badgeText.trim(), bannerText: bannerText.trim().slice(0, 200) }
      },
    ],
    [
      '4. 会话管理：新建 / 重命名 / 删除会话',
      async function () {
        await openAssistantPage()
        const initialCount = await countLocator('[data-ai-chat-item]')
        check('4', '发送消息后已自动创建会话', initialCount >= 1, { count: initialCount })
        let createdNew = false
        if (initialCount < 2) {
          const newChatButton = await waitVisible(UI.newChat(), 20000, '「新建对话」按钮')
          await newChatButton.click()
          await page.waitForTimeout(600)
          createdNew = true
        }
        const chatCount = await countLocator('[data-ai-chat-item]')
        check('4', '会话项数量 >= 2（自动建会话 + 新建对话）', chatCount >= 2, { count: chatCount })
        if (createdNew) {
          const emptyAfterNew = await countLocator('[data-ai-message]')
          check('4', '新建对话后消息区为空', emptyAfterNew === 0, { messages: emptyAfterNew })
        }

        const chatId = await activeChatId()
        check('4', '当前存在激活会话', !!chatId, { chatId: chatId })
        if (!chatId) throw new StepFailure('没有可操作的激活会话')
        const item = page.locator('[data-ai-chat-item][data-chat-id="' + chatId + '"]').first()
        await waitVisible(item, 10000, '当前会话项')
        await item.hover()
        const renameButton = item.locator('button[aria-label="重命名会话"]')
        await waitVisible(renameButton, 10000, '「重命名会话」按钮')
        await renameButton.click()
        const titleInput = await waitVisible(page.locator('input[aria-label="会话标题"]'), 10000, 'input[aria-label="会话标题"]')
        await titleInput.fill(RENAMED_CHAT_TITLE)
        await titleInput.press('Enter')
        const renamed = await page
          .waitForFunction(
            function (arg) {
              const row = document.querySelector('[data-ai-chat-item][data-chat-id="' + arg.id + '"]')
              return !!row && ((row.innerText || row.textContent || '').indexOf(arg.title) >= 0)
            },
            { id: chatId, title: RENAMED_CHAT_TITLE },
            { timeout: 20000 },
          )
          .then(function () {
            return true
          })
          .catch(function () {
            return false
          })
        check('4', '重命名后会话项文本包含「' + RENAMED_CHAT_TITLE + '」', renamed)
        const renamedId = await activeChatId()

        const countBeforeDelete = await countLocator('[data-ai-chat-item]')
        const itemToDelete = page.locator('[data-ai-chat-item][data-chat-id="' + renamedId + '"]').first()
        await waitVisible(itemToDelete, 10000, '待删除会话项')
        await itemToDelete.hover()
        const deleteButton = itemToDelete.locator('button[aria-label="删除会话"]')
        await waitVisible(deleteButton, 10000, '「删除会话」按钮')
        await deleteButton.click()
        const dialog = await waitVisible(page.locator('[role="dialog"]'), 15000, '删除会话确认弹窗 [role="dialog"]')
        const dialogText = (await dialog.textContent()) || ''
        check('4', '删除会话弹出确认弹窗（标题「删除会话」）', dialogText.indexOf('删除会话') >= 0, dialogText.trim().slice(0, 120))
        const confirmDelete = page.getByRole('button', { name: '删除', exact: true }).first()
        await waitVisible(confirmDelete, 10000, '确认弹窗「删除」按钮')
        await confirmDelete.click()
        const deleted = await page
          .waitForFunction(
            function (arg) {
              const rows = document.querySelectorAll('[data-ai-chat-item]')
              const target = document.querySelector('[data-ai-chat-item][data-chat-id="' + arg.id + '"]')
              return rows.length < arg.before && !target
            },
            { id: renamedId, before: countBeforeDelete },
            { timeout: 20000 },
          )
          .then(function () {
            return true
          })
          .catch(function () {
            return false
          })
        const countAfterDelete = await countLocator('[data-ai-chat-item]')
        check('4', '确认删除后会话项数量减少', countAfterDelete < countBeforeDelete, { before: countBeforeDelete, after: countAfterDelete })
        check('4', '被删除的会话项已消失', deleted, { deletedChatId: renamedId })

        // 恢复到「帮我整理资料夹」会话，供后续撤销步骤使用
        const organizer = await findChatItemByTitle('帮我整理资料夹')
        if (organizer) {
          await organizer.item.click()
          await page.waitForTimeout(900)
        }
        const restoredMessages = await countLocator('[data-ai-message]')
        check('4', '切回原会话后消息可见', restoredMessages > 0, { messages: restoredMessages })
        return { chatId: chatId, renamedId: renamedId, countBeforeDelete: countBeforeDelete, countAfterDelete: countAfterDelete, deleted: deleted }
      },
    ],
    [
      '5. AI 面板「本次操作」撤销 -> 资料夹恢复',
      async function () {
        await openAssistantPage()
        await waitVisible(UI.oplist(), 25000, '「本次操作」区 [data-ai-oplist]')
        const itemCount = await countLocator('[data-ai-oplist-item]')
        check('5', '「本次操作」可撤销项数量 >= 1', itemCount >= 1, { count: itemCount })
        if (itemCount < 1) throw new StepFailure('「本次操作」列表为空，无法撤销')
        const first = UI.oplistItems().first()
        const firstId = await first.getAttribute('data-oplog-id')
        const firstTool = await first.getAttribute('data-oplog-tool')
        const undoButton = first.locator('button[aria-label="撤销这一步"]')
        await waitVisible(undoButton, 10000, '第一项「撤销这一步」按钮')
        await undoButton.click()
        let removed = false
        try {
          await page.waitForFunction(
            function (arg) {
              return !document.querySelector('[data-ai-oplist-item][data-oplog-id="' + arg.id + '"]')
            },
            { id: firstId },
            { timeout: 20000 },
          )
          removed = true
        } catch (err) {
          removed = false
        }
        check('5', '点击「撤销这一步」后该操作项消失', removed, { id: firstId, tool: firstTool })

        let extraUndo = false
        await navigate('#/resource', '[data-file-explorer]', '资料夹 [data-file-explorer]', 20000)
        let folderGone = await waitText('[data-file-explorer]', 'AI 整理', false, 8000)
        if (!folderGone) {
          extraUndo = true
          log('  [step5] 单步撤销后「AI 整理」仍存在，补充撤销创建文件夹的步骤')
          await openAssistantPage()
          await waitVisible(UI.oplist(), 15000, '「本次操作」区（补充撤销）')
          const mkdirItem = page.locator('[data-ai-oplist-item][data-oplog-tool="fs_mkdir"]').first()
          let target = mkdirItem
          if ((await mkdirItem.count()) === 0) target = UI.oplistItems().first()
          const targetId = await target.getAttribute('data-oplog-id')
          const button = target.locator('button[aria-label="撤销这一步"]')
          await waitVisible(button, 10000, '补充撤销按钮')
          await button.click()
          await page
            .waitForFunction(
              function (arg) {
                return !document.querySelector('[data-ai-oplist-item][data-oplog-id="' + arg.id + '"]')
              },
              { id: targetId },
              { timeout: 20000 },
            )
            .catch(function () {})
          await navigate('#/resource', '[data-file-explorer]', '资料夹 [data-file-explorer]', 20000)
          folderGone = await waitText('[data-file-explorer]', 'AI 整理', false, 15000)
        }
        check('5', '撤销后 #/resource 文本不再包含「AI 整理」', folderGone, {
          extraUndoNeeded: extraUndo,
          note: extraUndo ? '单步撤销只回滚移动，补充撤销了创建文件夹的步骤' : null,
        })
        return { firstId: firstId, firstTool: firstTool, removed: removed, extraUndo: extraUndo, folderGone: folderGone }
      },
    ],
    [
      '6. 演示模式生成笔记：note_create',
      async function () {
        await openAssistantPage()
        await sendAndAwait('把这周的错题整理成笔记', '已完成', 60000)
        await waitToolStatus('note_create', 'done', 30000)
        check('6', 'note_create 工具卡状态 done', true)
        await navigate('#/note', '[data-note-page]', '笔记页 [data-note-page]', 25000)
        const hasNote = await waitText('[data-note-page]', '笔记', true, 20000)
        check('6', '#/note 页面文本包含「笔记」', hasNote, await bodyText('[data-note-page]'))
        return { noteText: (await bodyText('[data-note-page]')).slice(0, 500) }
      },
    ],
    [
      '7. 演示模式出复习卷：paper_create',
      async function () {
        await openAssistantPage()
        await sendMessage('出一份数学复习卷')
        // 演示引擎在 paper_create 之后会调用 ui_navigate 跳到 #/paper/<id>（AI 独立页面会被卸载），
        // 因此先等 URL 跳转，再回到 #/assistant 从会话历史里断言 paper_create 工具卡 done。
        await page
          .waitForFunction(
            function () {
              return location.hash.indexOf('#/paper') === 0
            },
            null,
            { timeout: 45000 },
          )
          .catch(function () {})
        const navigatedHash = await currentHash()
        const navigated = navigatedHash.indexOf('#/paper') === 0
        check('7', '演示引擎组卷后跳转试卷袋（ui_navigate 已执行）', navigated, navigatedHash)
        await openAssistantPage()
        await waitVisible(UI.input(), 20000, 'textarea[aria-label="AI 消息输入"]')
        await waitToolStatus('paper_create', 'done', 45000)
        check('7', 'paper_create 工具卡状态 done', true)
        await navigate('#/paper', null, '试卷袋', 15000)
        const hasPaper = await waitText(null, 'AI 复习卷', true, 20000)
        check('7', '#/paper 页面文本包含「AI 复习卷」', hasPaper, (await bodyText()).slice(0, 500))
        return { navigatedHash: navigatedHash, paperText: (await bodyText()).slice(0, 500) }
      },
    ],
    [
      '8. 演示模式安排计划：plan_add',
      async function () {
        await openAssistantPage()
        await sendAndAwait('安排今天的学习计划', '已完成', 60000)
        await waitToolStatus('plan_add', 'done', 30000)
        check('8', 'plan_add 工具卡状态 done', true)
        await navigate('#/', null, '桌面', 15000)
        const deskText = await bodyText()
        const hasPlan = (await waitText(null, '复习数学错题', true, 15000)) || (await waitText(null, '英语阅读', true, 5000))
        check('8', '桌面「今日计划」出现计划标题', hasPlan, deskText.slice(0, 800))
        return { deskText: deskText.slice(0, 800) }
      },
    ],
    [
      '9. 设置页操作日志：单条撤销',
      async function () {
        await navigate('#/settings', '[data-ai-settings]', '设置页 [data-ai-settings]', 20000)
        await waitVisible(UI.oplogList(), 20000, '操作日志 [data-oplog-list]')
        const logCount = await countLocator('[data-oplog-item]')
        check('9', '操作日志条数 >= 1', logCount >= 1, { count: logCount })
        if (logCount < 1) throw new StepFailure('操作日志为空')
        const rows = await page.evaluate(function () {
          return Array.prototype.slice.call(document.querySelectorAll('[data-oplog-item]')).map(function (el) {
            const button = el.querySelector('button[aria-label="撤销"]')
            return {
              id: el.getAttribute('data-oplog-id'),
              tool: el.getAttribute('data-oplog-tool'),
              undone: el.getAttribute('data-oplog-undone'),
              canUndo: !!button,
            }
          })
        })
        const target = rows.filter(function (row) {
          return row.undone === '0' && row.canUndo
        })[0]
        check('9', '存在可撤销的日志记录', !!target, target || rows.slice(0, 5))
        if (!target) throw new StepFailure('没有可撤销的日志记录')
        const rowLocator = page.locator('[data-oplog-item][data-oplog-id="' + target.id + '"]')
        const undoButton = rowLocator.locator('button[aria-label="撤销"]')
        await undoButton.scrollIntoViewIfNeeded().catch(function () {})
        await undoButton.click()
        await page.waitForTimeout(1400)
        const toastAfterUndo = await page.evaluate(function () {
          const host = document.querySelector('[aria-live="polite"]')
          return host ? host.innerText : ''
        })
        let undone = false
        try {
          await page.waitForFunction(
            function (arg) {
              const row = document.querySelector('[data-oplog-item][data-oplog-id="' + arg.id + '"]')
              return !!row && row.getAttribute('data-oplog-undone') === '1'
            },
            { id: target.id },
            { timeout: 20000 },
          )
          undone = true
        } catch (err) {
          undone = false
        }
        const dbState = await page.evaluate(function (arg) {
          return new Promise(function (resolve) {
            const req = indexedDB.open('vdesk')
            req.onsuccess = function () {
              const db = req.result
              const tx = db.transaction('opLogs', 'readonly')
              const getReq = tx.objectStore('opLogs').get(arg.id)
              getReq.onsuccess = function () {
                const row = getReq.result
                resolve(row ? { found: true, undone: !!row.undone, undoable: !!row.undoable, hasBefore: !!row.before, summary: row.summary || null } : { found: false })
              }
              getReq.onerror = function () {
                resolve({ error: 'get failed' })
              }
            }
            req.onerror = function () {
              resolve({ error: 'open failed' })
            }
          })
        }, { id: target.id })
        check('9', '点击「撤销」后该条 data-oplog-undone=1', undone, { id: target.id, tool: target.tool, toast: toastAfterUndo, db: dbState })
        return { target: target, undone: undone, logCount: logCount, toast: toastAfterUndo, db: dbState }
      },
    ],
    [
      '10. page.reload() 后 AI 页面会话恢复',
      async function () {
        const hashBefore = await currentHash()
        await page.reload({ waitUntil: 'networkidle' })
        await page.waitForTimeout(900)
        await waitVisible(page.locator('#root'), 20000, '#root')
        await openAssistantPage()
        await waitVisible(UI.chatItems().first(), 25000, '会话列表 [data-ai-chat-item]')
        const chatCount = await countLocator('[data-ai-chat-item]')
        check('10', 'reload 后会话项数量 >= 1', chatCount >= 1, { chatItems: chatCount, hashBefore: hashBefore })
        let restored = null
        const items = UI.chatItems()
        const tryCount = Math.min(chatCount, 6)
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
        check('10', '点击历史会话可恢复消息', !!restored, restored)
        return { chatCount: chatCount, restored: restored }
      },
    ],
    [
      '11. 全程无 console error / pageerror',
      async function () {
        check('11', 'console error 数量为 0（已忽略 Vite HMR 等噪音）', consoleErrors.length === 0, { count: consoleErrors.length, sample: consoleErrors.slice(0, 5) })
        check('11', 'pageerror 数量为 0', pageErrors.length === 0, { count: pageErrors.length, sample: pageErrors.slice(0, 5) })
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

  const reportPath = path.join(ARTIFACTS, 'verify-report-d9.json')
  const report = {
    tool: 'verify-d9',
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
    },
    steps: steps,
    checks: checks,
    shots: shots,
    consoleErrors: consoleErrors,
    pageErrors: pageErrors,
    allConsoleErrors: allConsoleErrors,
    launchError: launchError ? { message: launchError.message, stack: String(launchError.stack || '').slice(0, 4000) } : null,
    expectedSelectors: {
      assistantPage: '[data-ai-page]（#/assistant），侧栏链接 a[aria-label="AI 助手"][title="AI 助手"][href*="#/assistant"]',
      demoBadge: '[data-ai-demo-badge]（文本含「演示模式」）',
      demoBanner: '[data-ai-demo-banner]',
      input: 'textarea[aria-label="AI 消息输入"] button[aria-label="发送消息"/"停止生成"]',
      messages: '[data-ai-messages] [data-ai-message][data-role] [data-ai-streaming]',
      toolCards: '[data-ai-tool-call][data-tool-name][data-tool-status="done"]',
      chatList: '[data-ai-chat-list] [data-ai-chat-item][data-chat-id][data-active]',
      chatActions: 'button[aria-label="新建对话"/"重命名会话"/"删除会话"] input[aria-label="会话标题"] [role="dialog"] button（确认「删除」）',
      aiOplist: '[data-ai-oplist] [data-ai-oplist-item][data-oplog-id] button[aria-label="撤销这一步"]',
      settingsOplog: '[data-oplog-list] [data-oplog-item][data-oplog-id][data-oplog-undone] button[aria-label="撤销"]',
    },
  }
  try {
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
  } catch (err) {
    log('报告写入失败：' + err.message)
  }
  report.reportPath = rel(reportPath)

  log('\n===== D9 验收' + (ok ? '通过' : '未通过') + ' =====')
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
