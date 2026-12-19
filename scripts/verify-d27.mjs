#!/usr/bin/env node
/**
 * VDesk D27 验收脚本 —— AI 读取资料夹图片 + 工具执行过程可见：
 *   1) 设置页「图片输入（视觉模型）」开关：默认关 → 打开 → 保存后刷新仍开启（settings.ai.vision=true）
 *   2) 资料夹里造一张图片节点，让 AI「看图」：mock 模型第一轮返回 fs_read，第二轮请求里必须带
 *      image_url（data:image/... base64），且 role=tool 的工具结果只有元信息（imageAttached=true，不含 base64）
 *   3) question_generate 过程可见：模型慢速流式返回 JSON 时，工具卡 data-tool-live-text 实时增长
 *   4) 生成结束后题目真实入库；展开「处理过程」后工具卡仍保留过程文本与阶段文案
 *   5) 清理测试数据、关闭 mock，零 console / page error
 *
 * 真实浏览器 + 本地 mock OpenAI（scripts/lib/mock-d27.mjs）；不修改 src/**。
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d27.mjs
 * 产物：artifacts/verify-report-d27.json、artifacts/d27-*.png；失败诊断 artifacts/failures/
 */
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'
import { startMockD27, MOCK_IMAGE_TEXT, MOCK_GENERATE_TEXT } from './lib/mock-d27.mjs'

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
const IMAGE_NAME = 'd27-看图卡片.png'
const USER_IMAGE_TEXT = '帮我看看资料夹里这张图，告诉我它长什么样'
const USER_GENERATE_TEXT = '请命题：给数学出一份关于二次函数图像与性质的卷子'

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const meta = {}

let session = null
let page = null
let mock = null
let browserVersion = null
let launchError = null
let settingsSnapshot = null
let imageNode = null
let questionsBefore = 0
let chatsBefore = 0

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
    log('  SHOT ' + rel(abs))
    return rel(abs)
  } catch (err) {
    log('  SHOT 失败（' + name + '）：' + err.message)
    return null
  }
}

async function countLocator(selector) {
  return page.locator(selector).count()
}

async function bodyText() {
  return page.evaluate(() => document.body.innerText || document.body.textContent || '')
}

async function waitBodyIncludes(text, timeout) {
  await page.waitForFunction(
    (needle) => (document.body.innerText || '').indexOf(needle) >= 0,
    text,
    { timeout: timeout || 30000 },
  )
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
      await page.screenshot({ path: path.join(FAILURES, 'd27-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd27-' + slug(name) + '.json'),
        JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), body: (await bodyText()).slice(0, 4000) }, null, 2),
      )
    } catch {
      /* ignore */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

async function goto(hashPath) {
  await page.goto(BASE + '/#' + hashPath, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-mobile-nav], aside', { timeout: 20000 })
}

/* ------------------------------ 造图 / 数据 ------------------------------ */

async function createImageNode() {
  return page.evaluate(async (name) => {
    const { nodesRepo } = await import('/src/core/db/repos/nodes.ts')
    const fs = await import('/src/core/fs/index.ts')
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 200
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#C2571F'
    ctx.fillRect(0, 0, 320, 200)
    ctx.fillStyle = '#FAF8F3'
    ctx.font = 'bold 120px Georgia'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('V', 160, 108)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    const blobId = await nodesRepo.saveBlob(blob, 'image/png')
    const node = await nodesRepo.createFile({
      scope: 'resource',
      parentId: fs.rootId('resource'),
      name: name,
      mime: 'image/png',
      size: blob.size,
      blobId: blobId,
    })
    return { nodeId: node.id, blobId: blobId, size: blob.size }
  }, IMAGE_NAME)
}

async function readSettings() {
  return page.evaluate(async () => {
    const { settingsRepo } = await import('/src/core/db/repos/index.ts')
    const settings = await settingsRepo.get()
    return { ai: settings.ai }
  })
}

async function saveSettingsAi(ai) {
  return page.evaluate(async (patch) => {
    const { settingsRepo } = await import('/src/core/db/repos/index.ts')
    const current = await settingsRepo.get()
    const merged = { ...current.ai, ...patch }
    // D31 起 ai.baseUrl / model / vision 是「当前模型」的镜像，真正生效的是 models + activeModelId，
    // 只改旧字段会被 normalizeAiSettings 覆盖，所以这里同步一份单模型配置。
    if (patch.baseUrl !== undefined || patch.model !== undefined || patch.apiKey !== undefined || patch.vision !== undefined) {
      merged.models = [
        {
          id: 'mock-d27',
          name: 'Mock D27',
          baseUrl: merged.baseUrl,
          apiKey: merged.apiKey,
          model: merged.model,
          temperature: typeof merged.temperature === 'number' ? merged.temperature : 0.2,
          vision: merged.vision === true,
        },
      ]
      merged.activeModelId = 'mock-d27'
    }
    await settingsRepo.save({ ...current, ai: merged })
    const next = await settingsRepo.get()
    return next.ai
  }, ai)
}

/* -------------------------------- 步骤 -------------------------------- */

async function setupStep() {
  const name = '准备：mock 模型 + 基线数据'
  await step(name, async () => {
    mock = await startMockD27({})
    meta.mockUrl = mock.url
    await goto('/')
    await page.waitForTimeout(600)
    const snapshot = await readSettings()
    settingsSnapshot = snapshot.ai
    meta.settingsBefore = {
      baseUrl: snapshot.ai.baseUrl,
      model: snapshot.ai.model,
      demoMode: snapshot.ai.demoMode,
      vision: snapshot.ai.vision === true,
    }
    const saved = await saveSettingsAi({
      baseUrl: mock.url,
      apiKey: 'sk-test-d27',
      model: 'gpt-4o',
      temperature: 0.2,
      maxToolSteps: 8,
      demoMode: false,
      vision: false,
      confirmWrites: false,
    })
    check(name, 'mock 服务已启动', /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(mock.url), mock.url)
    check(name, 'AI 设置指向本地 mock 模型', saved.baseUrl === mock.url && saved.model === 'gpt-4o', saved.baseUrl)
    check(name, '图片输入默认关闭（vision=false）', saved.vision === false, String(saved.vision))
    const counts = await page.evaluate(async () => {
      const { db } = await import('/src/core/db/schema.ts')
      return { questions: await db.questions.count(), chats: await db.chats.count() }
    })
    questionsBefore = counts.questions
    chatsBefore = counts.chats
    meta.baseline = counts
    await shot('d27-01-setup.png', '准备阶段：桌面')
  })
}

async function visionToggleStep() {
  const name = '设置页：图片输入开关'
  await step(name, async () => {
    await goto('/settings')
    const toggle = page.locator('[data-ai-vision-toggle]').first()
    await toggle.waitFor({ state: 'visible', timeout: 20000 })
    check(name, '设置页出现「图片输入」开关', (await countLocator('[data-ai-vision-toggle]')) === 1)
    check(name, '开关默认关闭（aria-checked=false）', (await toggle.getAttribute('aria-checked')) === 'false')
    await toggle.click()
    await page.waitForTimeout(200)
    check(name, '点击后开关打开', (await toggle.getAttribute('aria-checked')) === 'true')
    await page.locator('[aria-label="保存 AI 设置"]').first().click()
    await page.waitForTimeout(600)
    const saved = await readSettings()
    check(name, '保存后 settings.ai.vision=true', saved.ai.vision === true, String(saved.ai.vision))
    await page.reload({ waitUntil: 'domcontentloaded' })
    const after = page.locator('[data-ai-vision-toggle]').first()
    await after.waitFor({ state: 'visible', timeout: 20000 })
    check(name, '刷新后开关仍为开启（持久化）', (await after.getAttribute('aria-checked')) === 'true')
    await shot('d27-02-vision-toggle.png', '设置页：图片输入开关已开启')
  })
}

async function imageReadStep() {
  const name = '读图：AI 通过 fs_read 看到图片'
  await step(name, async () => {
    imageNode = await createImageNode()
    mock.setImageNodeId(imageNode.nodeId)
    meta.imageNodeId = imageNode.nodeId
    check(name, '资料夹中已创建图片节点', !!imageNode.nodeId && imageNode.size > 0, imageNode)
    await goto('/assistant')
    await page.locator('textarea[aria-label="AI 消息输入"]').first().waitFor({ state: 'visible', timeout: 20000 })
    await page.locator('textarea[aria-label="AI 消息输入"]').first().fill(USER_IMAGE_TEXT)
    await page.locator('[aria-label="发送消息"]').first().click()
    await waitBodyIncludes(MOCK_IMAGE_TEXT, 40000)
    check(name, 'AI 最终答复包含看图结论', (await bodyText()).indexOf(MOCK_IMAGE_TEXT) >= 0)
    const chat = mock.requests.filter((row) => row.body && Array.isArray(row.body.messages))
    const readCall = chat.find((row) =>
      (row.body.messages || []).some((m) => Array.isArray(m.tool_calls) && m.tool_calls.some((c) => c.function && c.function.name === 'fs_read')),
    )
    check(name, 'mock 收到 fs_read 工具调用请求', !!readCall)
    const withImage = chat.find((row) =>
      (row.body.messages || []).some(
        (m) =>
          m.role === 'user' &&
          Array.isArray(m.content) &&
          m.content.some((part) => part && part.type === 'image_url' && /^data:image\//.test(String(part.image_url && part.image_url.url))),
      ),
    )
    check(name, '后续请求带 image_url（data:image/...）', !!withImage, withImage ? 'yes' : 'missing')
    const toolPayloads = chat
      .flatMap((row) => row.body.messages || [])
      .filter((m) => m.role === 'tool')
      .map((m) => String(m.content || ''))
    const readPayload = toolPayloads.find((text) => text.indexOf('imageAttached') >= 0)
    check(name, '工具结果标记 imageAttached:true', !!readPayload && readPayload.indexOf('"imageAttached":true') >= 0, readPayload ? readPayload.slice(0, 160) : 'missing')
    check(name, '工具结果不含 base64 图片数据', !toolPayloads.some((text) => text.indexOf('data:image') >= 0))
    await shot('d27-03-image-answer.png', 'AI 看完图片后的答复')
  })
}

async function generateProgressStep() {
  const name = '命题：执行过程实时可见'
  await step(name, async () => {
    await goto('/assistant')
    const newChat = page.locator('[aria-label="新建对话"]').first()
    if (await newChat.count()) {
      await newChat.click()
      await page.waitForTimeout(500)
    }
    await page.locator('textarea[aria-label="AI 消息输入"]').first().waitFor({ state: 'visible', timeout: 20000 })
    await page.locator('textarea[aria-label="AI 消息输入"]').first().fill(USER_GENERATE_TEXT)
    await page.locator('[aria-label="发送消息"]').first().click()
    await page.waitForSelector('[data-tool-live]', { timeout: 30000 })
    const samples = []
    let liveShotTaken = false
    for (let i = 0; i < 16; i++) {
      const info = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('[data-tool-live]'))
        const last = nodes[nodes.length - 1]
        if (!last) return null
        const text = last.querySelector('[data-tool-live-text]')
        const stage = last.querySelector('[data-tool-stage]')
        return {
          tool: last.closest('[data-ai-tool-call]') ? last.closest('[data-ai-tool-call]').getAttribute('data-tool-name') : null,
          textLength: text ? (text.textContent || '').length : 0,
          stage: stage ? (stage.textContent || '').trim() : '',
        }
      })
      if (info) samples.push(info)
      if (!liveShotTaken && info && info.textLength > 60) {
        liveShotTaken = true
        await shot('d27-04-question-live.png', '命题工具运行中：过程文本实时输出')
      }
      await page.waitForTimeout(240)
    }
    const lengths = samples.map((s) => s.textLength)
    const grows = lengths.length >= 2 && Math.max(...lengths) - Math.min(...lengths.filter((n) => n > 0).concat([0])) >= 20
    meta.liveSamples = samples.slice(0, 6).concat(samples.slice(-3))
    check(name, '运行中出现工具过程区 [data-tool-live]', samples.length > 0, samples.length)
    check(name, '过程区属于 question_generate 工具卡', samples.some((s) => s.tool === 'question_generate'), samples.map((s) => s.tool).filter(Boolean).slice(0, 3))
    check(name, '过程区显示阶段文案', samples.some((s) => s.stage.length > 0), samples.map((s) => s.stage).filter(Boolean).slice(0, 2))
    check(name, '过程文本随流式输出增长', grows, lengths.join(','))
    await waitBodyIncludes(MOCK_GENERATE_TEXT, 60000)
    const after = await page.evaluate(async () => {
      const { db } = await import('/src/core/db/schema.ts')
      return db.questions.count()
    })
    meta.questionsBefore = questionsBefore
    meta.questionsAfter = after
    check(name, 'AI 命题后题库新增 2 道题', after - questionsBefore === 2, questionsBefore + ' → ' + after)
    const collapsedBody = await countLocator('[data-ai-process-body]')
    check(name, '完成后处理过程默认折叠', collapsedBody === 0, String(collapsedBody))
    const toggle = page.locator('[data-ai-process-toggle]').last()
    await toggle.click()
    await page.waitForTimeout(400)
    const retained = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('[data-ai-tool-call]'))
      const card = cards.filter((el) => el.getAttribute('data-tool-name') === 'question_generate').pop()
      if (!card) return null
      const text = card.querySelector('[data-tool-live-text]')
      const stage = card.querySelector('[data-tool-stage]')
      return {
        textLength: text ? (text.textContent || '').length : 0,
        stage: stage ? (stage.textContent || '').trim() : '',
        snippet: text ? (text.textContent || '').slice(0, 80) : '',
      }
    })
    meta.processCard = retained
    check(name, '展开处理过程后可见 question_generate 工具卡', !!retained)
    check(name, '工具卡保留过程文本（>40 字）', !!retained && retained.textLength > 40, retained ? retained.textLength : 0)
    check(name, '工具卡过程文本包含 BBCode 题目内容', !!retained && retained.snippet.indexOf('[b]') >= 0, retained ? retained.snippet : '')
    await shot('d27-05-question-process.png', '展开处理过程：命题工具的过程文本已保留')
  })
}

async function cleanupStep() {
  const name = '清理'
  await step(name, async () => {
    const cleaned = await page.evaluate(
      async ([nodeId, blobId, since, vision]) => {
        const { db } = await import('/src/core/db/schema.ts')
        const { settingsRepo } = await import('/src/core/db/repos/index.ts')
        const extra = await db.questions.filter((q) => (q.createdAt || 0) >= since).toArray()
        for (const q of extra) await db.questions.delete(q.id)
        const chats = await db.chats.filter((c) => (c.createdAt || 0) >= since).toArray()
        for (const chat of chats) {
          const rows = await db.messages.where('chatId').equals(chat.id).toArray()
          for (const row of rows) await db.messages.delete(row.id)
          await db.chats.delete(chat.id)
        }
        if (nodeId) await db.nodes.delete(nodeId)
        if (blobId) await db.blobs.delete(blobId)
        const current = await settingsRepo.get()
        // 完整还原准备阶段的 ai 快照（含 models / activeModelId），只写旧字段会被 normalizeAiSettings 覆盖
        await settingsRepo.save({ ...current, ai: vision })
        return {
          removedQuestions: extra.length,
          removedChats: chats.length,
          questions: await db.questions.count(),
          node: nodeId ? !!(await db.nodes.get(nodeId)) : false,
          vision: (await settingsRepo.get()).ai.vision === true,
        }
      },
      [imageNode ? imageNode.nodeId : null, imageNode ? imageNode.blobId : null, started, settingsSnapshot],
    )
    meta.cleanup = cleaned
    check(name, '删除测试生成的题目', cleaned.removedQuestions >= 2, cleaned.removedQuestions)
    check(name, '删除测试图片节点', cleaned.node === false)
    check(name, '恢复设置页 AI 配置（含图片输入）', cleaned.vision === (settingsSnapshot.vision === true), String(cleaned.vision))
    await goto('/')
    await shot('d27-06-cleanup.png', '清理后回到桌面')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const report = {
    tool: 'verify-d27',
    mode: 'browser',
    ok,
    phase,
    scope: ['ai-image-read', 'tool-progress'],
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
  const file = path.join(ARTIFACTS, 'verify-report-d27.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('')
  log('报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
  return report
}

async function shutdown(code) {
  try {
    if (mock) await mock.close()
  } catch {
    /* ignore */
  }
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
      tmpDir: path.join(TMP_DIR, 'd27-profile'),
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
    await setupStep()
    await visionToggleStep()
    await imageReadStep()
    await generateProgressStep()
    await cleanupStep()
  } catch (err) {
    try {
      if (mock) await mock.close()
      mock = null
    } catch {
      /* ignore */
    }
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
    await writeReport(false, 'uncaught', String(err && err.message ? err.message : err))
  } catch {
    /* ignore */
  }
  await shutdown(1)
})
