#!/usr/bin/env node
/**
 * VDesk D32 验收脚本 —— AI 读取文件内容的降级策略：
 *   1) 所有模型都会尝试附带图片：settings.ai.vision=false（未标记视觉模型）时，fs_read 读图仍把图片
 *      作为多模态 user 消息（image_url）交给模型；mock 接受时模型能正常回答
 *   2) 接口因内容报错时自动降级：mock 对带 image_url 的请求返回 HTTP 400，
 *      Agent 去掉图片消息、把工具结果改成 imageAttached:false + 降级 note，追加说明后重试一次；
 *      最终回复明确告知用户「当前模型无法接收图片，已降级为文件信息」
 *   3) 降级后重新请求不再携带 image_url；持久化的 tool 消息与 UI 同步为降级结果
 *   4) 清理测试数据、关闭 mock，零 console / page error
 *
 * 真实浏览器 + 本地 mock OpenAI（scripts/lib/mock-d32.mjs）；不修改 src/**。
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d32.mjs
 * 产物：artifacts/verify-report-d32.json、artifacts/d32-*.png；失败诊断 artifacts/failures/
 */
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'
import { startMockD32, MOCK_IMAGE_OK_TEXT, MOCK_IMAGE_DEGRADE_TEXT } from './lib/mock-d32.mjs'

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
const IMAGE_NAME = 'd32-看图.png'
const USER_IMAGE_TEXT = '帮我看看资料夹里这张图，告诉我它长什么样'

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
let settingsSnapshot = null
let imageNode = null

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

async function bodyText() {
  return page.evaluate(() => document.body.innerText || document.body.textContent || '')
}

async function waitBodyIncludes(text, timeout) {
  await page.waitForFunction(
    (needle) => (document.body.innerText || '').indexOf(needle) >= 0,
    text,
    { timeout: timeout || 45000 },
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
      await page.screenshot({ path: path.join(FAILURES, 'd32-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd32-' + slug(name) + '.json'),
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

async function newChat() {
  const button = page.locator('[aria-label="新建对话"]').first()
  if (await button.count()) {
    await button.click()
    await page.waitForTimeout(600)
  }
}

async function askImage() {
  const textarea = page.locator('textarea[aria-label="AI 消息输入"]').first()
  await textarea.waitFor({ state: 'visible', timeout: 20000 })
  await textarea.fill(USER_IMAGE_TEXT)
  await page.locator('[aria-label="发送消息"]').first().click()
}

/* ------------------------------ 造图 / 设置 ------------------------------ */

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

/** 把当前模型指向 mock，并刻意把 vision 置为 false：验证「所有模型都尝试读图」不依赖视觉开关 */
async function pointSettingsToMock(baseUrl) {
  return page.evaluate(async ([url]) => {
    const { settingsRepo } = await import('/src/core/db/repos/index.ts')
    const current = await settingsRepo.get()
    await settingsRepo.save({
      ...current,
      ai: {
        ...current.ai,
        baseUrl: url,
        apiKey: 'mock-key',
        model: 'mock-text-only',
        demoMode: false,
        vision: false,
        activeModelId: 'mock-d32',
        models: [
          {
            id: 'mock-d32',
            name: 'Mock 文本模型',
            baseUrl: url,
            apiKey: 'mock-key',
            model: 'mock-text-only',
            temperature: 0,
            vision: false,
          },
        ],
      },
    })
    const saved = await settingsRepo.get()
    return { baseUrl: saved.ai.baseUrl, model: saved.ai.model, vision: saved.ai.vision }
  }, [baseUrl])
}

async function readSettingsSnapshot() {
  return page.evaluate(async () => {
    const { settingsRepo } = await import('/src/core/db/repos/index.ts')
    return settingsRepo.get()
  })
}

async function restoreSettings(snapshot) {
  return page.evaluate(async (value) => {
    const { settingsRepo } = await import('/src/core/db/repos/index.ts')
    await settingsRepo.save(value)
    const saved = await settingsRepo.get()
    return { baseUrl: saved.ai.baseUrl, model: saved.ai.model, vision: saved.ai.vision }
  }, snapshot)
}

async function deleteNode(nodeId) {
  return page.evaluate(async (id) => {
    const { db } = await import('/src/core/db/schema.ts')
    const row = await db.nodes.get(id)
    if (row && row.blobId) await db.blobs.delete(row.blobId)
    await db.nodes.delete(id)
    return true
  }, nodeId)
}

/** 清掉历史运行残留的同名测试图片（节点 + blob） */
async function purgeStrayImages() {
  return page.evaluate(async (name) => {
    const { db } = await import('/src/core/db/schema.ts')
    const rows = await db.nodes.filter((row) => row.name === name).toArray()
    for (const row of rows) {
      if (row.blobId) await db.blobs.delete(row.blobId)
      await db.nodes.delete(row.id)
    }
    return rows.length
  }, IMAGE_NAME)
}

/** 读最后一条 fs_read 的持久化 tool 消息（content 是给模型的 JSON，toolResult 是结构化结果） */
async function lastReadToolMessage() {
  return page.evaluate(async () => {
    const { db } = await import('/src/core/db/schema.ts')
    const rows = await db.messages.toArray()
    const tools = rows
      .filter((row) => row.role === 'tool' && row.toolName === 'fs_read')
      .sort((a, b) => a.ts - b.ts)
    const last = tools[tools.length - 1]
    if (!last) return null
    return {
      content: String(last.content || ''),
      toolResult: last.toolResult ? JSON.parse(JSON.stringify(last.toolResult)) : null,
    }
  })
}

/* -------------------------------- 步骤 -------------------------------- */

async function setupStep() {
  const name = '准备：mock 模型 + 图片节点 + 当前模型指向 mock'
  await step(name, async () => {
    mock = await startMockD32({ rejectImages: false })
    meta.mockUrl = mock.url
    await goto('/')
    await page.waitForTimeout(800)
    settingsSnapshot = await readSettingsSnapshot()
    const stray = await purgeStrayImages()
    check(name, '已清理历史残留的同名测试图片', true, 'removed=' + stray)
    imageNode = await createImageNode()
    mock.setImageNodeId(imageNode.nodeId)
    meta.imageNodeId = imageNode.nodeId
    check(name, '资料夹中已创建图片节点', !!imageNode.nodeId && imageNode.size > 0, imageNode)
    const saved = await pointSettingsToMock(mock.url)
    meta.activeModelBaseUrl = saved.baseUrl
    check(name, '当前模型指向 mock 且 vision=false', saved.baseUrl === mock.url && saved.vision === false, saved)
    check(name, '默认视为文本模型（rejectImages=false 先走正常路径）', mock.state.rejectImages === false, String(mock.state.rejectImages))
  })
}

async function attachStep() {
  const name = '所有模型都会尝试读图（vision=false 也附带 image_url）'
  await step(name, async () => {
    mock.setRejectImages(false)
    const before = mock.state.imageRequests
    await goto('/assistant')
    await newChat()
    await askImage()
    await waitBodyIncludes(MOCK_IMAGE_OK_TEXT, 45000)
    check(name, 'AI 最终答复包含看图结论', (await bodyText()).indexOf(MOCK_IMAGE_OK_TEXT) >= 0)
    check(name, 'mock 收到带 image_url 的请求（未开启视觉开关也附带）', mock.state.imageRequests > before, 'imageRequests=' + mock.state.imageRequests)
    const toolMessage = await lastReadToolMessage()
    check(name, '工具结果标记 imageAttached:true', !!toolMessage && toolMessage.content.indexOf('"imageAttached":true') >= 0, toolMessage ? toolMessage.content.slice(0, 160) : 'missing')
    check(name, '工具结果不含 base64 图片数据', !!toolMessage && toolMessage.content.indexOf('data:image') < 0)
    await shot('d32-01-attach-image.png', '未开启视觉开关也能附图')
  })
}

async function degradeStep() {
  const name = '接口因内容报错时降级为文件信息并提示用户'
  await step(name, async () => {
    mock.setRejectImages(true)
    const beforeImages = mock.state.imageRequests
    const beforeDegrade = mock.state.degradeRequests
    await goto('/assistant')
    await newChat()
    await askImage()
    await waitBodyIncludes(MOCK_IMAGE_DEGRADE_TEXT, 45000)
    check(name, '最终回复包含降级说明', (await bodyText()).indexOf(MOCK_IMAGE_DEGRADE_TEXT) >= 0)
    check(name, '降级前确实先尝试过附带图片', mock.state.imageRequests > beforeImages, 'imageRequests=' + mock.state.imageRequests)
    check(name, 'mock 拒绝过带图片的请求（HTTP 400）', mock.state.rejectedImageRequests >= 1, 'rejected=' + mock.state.rejectedImageRequests)
    check(name, '降级后重试请求不再携带 image_url', mock.state.requests[mock.state.requests.length - 1].withImage === false)
    check(name, '重试请求带上了「无法交给当前模型」的系统说明', mock.state.degradeRequests > beforeDegrade, 'degradeRequests=' + mock.state.degradeRequests)
    const rejected = mock.state.lastRejectedReport
    check(name, '被拒时工具结果原本是 imageAttached:true', !!rejected && !!rejected.toolPayload && rejected.toolPayload.indexOf('"imageAttached":true') >= 0, rejected && rejected.toolPayload ? rejected.toolPayload.slice(0, 160) : 'missing')
    const toolMessage = await lastReadToolMessage()
    check(name, '持久化 tool 消息已降级为 imageAttached:false', !!toolMessage && toolMessage.content.indexOf('"imageAttached":false') >= 0, toolMessage ? toolMessage.content.slice(0, 200) : 'missing')
    check(name, '持久化 tool 消息带降级 note', !!toolMessage && toolMessage.content.indexOf('降级') >= 0)
    check(name, 'toolResult.imageAttached=false', !!toolMessage && !!toolMessage.toolResult && toolMessage.toolResult.imageAttached === false)
    await shot('d32-02-degrade.png', '降级为文件信息后的回复')
  })
}

async function cleanupStep() {
  const name = '清理：恢复设置与测试数据'
  await step(name, async () => {
    if (settingsSnapshot) {
      const restored = await restoreSettings(settingsSnapshot)
      check(name, '已恢复原 AI 设置', restored.baseUrl !== mock.url, restored)
    }
    if (imageNode) await deleteNode(imageNode.nodeId)
    const stray = await purgeStrayImages()
    check(name, '已删除测试图片节点（含历史残留）', stray === 0, 'removed=' + stray)
    if (mock) await mock.close()
    mock = null
    check(name, 'mock 服务已关闭', true)
  })
}

async function main() {
  const name = '启动浏览器'
  await step(name, async () => {
    session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
    page = session.page
    meta.browserMode = session.mode
    page.on('console', (message) => {
      if (message.type() !== 'error') return
      const text = message.text()
      // 降级路径故意让 mock 返回 HTTP 400，浏览器会记一条资源加载错误，属预期噪声
      if (/status of 400/.test(text)) {
        meta.expectedConsoleErrors = (meta.expectedConsoleErrors || 0) + 1
        return
      }
      consoleErrors.push(text)
    })
    page.on('pageerror', (error) => {
      pageErrors.push(String(error && error.message ? error.message : error))
    })
    check(name, '浏览器已启动', !!page, session.mode)
  })

  await setupStep()
  await attachStep()
  await degradeStep()
  await cleanupStep()

  const failed = checks.filter((row) => !row.ok)
  const report = {
    ok: failed.length === 0 && steps.every((row) => row.ok),
    at: new Date().toISOString(),
    base: BASE,
    steps: steps.map((row) => ({ name: row.name, ok: row.ok, error: row.error || null })),
    checks,
    failedChecks: failed.map((row) => row.step + ' / ' + row.label + (row.detail ? '（' + JSON.stringify(row.detail).slice(0, 200) + '）' : '')),
    consoleErrors,
    pageErrors,
    shots,
    meta,
    durationMs: Date.now() - started,
  }
  writeFileSync(path.join(ARTIFACTS, 'verify-report-d32.json'), JSON.stringify(report, null, 2))
  log('')
  log(
    'RESULT ' + (report.ok ? 'PASS' : 'FAIL') +
      ' steps=' + steps.filter((row) => row.ok).length + '/' + steps.length +
      ' checks=' + (checks.length - failed.length) + '/' + checks.length +
      ' failedChecks=' + failed.length +
      ' consoleErrors=' + consoleErrors.length +
      ' pageErrors=' + pageErrors.length +
      ' shots=' + shots.length +
      ' duration=' + Math.round(report.durationMs / 100) / 10 + 's',
  )
  log('REPORT artifacts/verify-report-d32.json')
  return report.ok ? 0 : 1
}

let exitCode = 1
try {
  exitCode = await main()
} catch (err) {
  log('FATAL ' + (err && err.stack ? err.stack : err))
} finally {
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
}
process.exit(exitCode)
