#!/usr/bin/env node
/**
 * VDesk 0.3.9 浏览器验收脚本（D40：内置小模型）
 *
 * 用法：VDESK_URL=http://127.0.0.1:5173 node scripts/verify-d40.mjs （需先 npm run dev，仅对 dev 服务器）
 * 输出：artifacts/verify-report-d40.json + artifacts/d40-*.png
 *
 * 说明：模型权重不真实下载（数百 MB）。本脚本用 Playwright route：
 *   - 拦截 https://hf-mirror.com / https://huggingface.co 的模型文件请求，返回很小的占位文件并记录 URL；
 *   - 拦截 transformers.min.js（dev 下经 vite alias 指向官方预打包单文件），返回桩模块以验证运行时接线与对话流。
 * 覆盖：
 * A 设置页「内置小模型」区块：4 个模型卡片 / 适配等级 / 体积文案 / 硬件与存储信息 / 偏好默认值
 * B 下载 Qwen3 WASM 版（镜像源）：进度条、安装状态、缓存文件、AI 模型页信号
 * C 设为当前模型、AI 模型卡片只读展示（隐藏 BaseURL/API Key）与测试运行 / 测试连接
 * D 配额不足提示、下载 404 失败与部分缓存清理
 * E 取消下载
 * F 切换下载源为官方、强制 WebGPU 回退提示、WebGPU(q4f16) 文件选择、删除缓存
 * G AI 助手本地模型对话（无需 API Key、无演示模式徽标、模板参数、流式回复、停止生成）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const FAILURES = path.join(ARTIFACTS, 'failures')
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
fs.mkdirSync(ARTIFACTS, { recursive: true })
fs.mkdirSync(FAILURES, { recursive: true })
fs.mkdirSync(TMP_DIR, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const VIEWPORT = { width: 1440, height: 900 }
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = process.env.CHROME_PATH || DEFAULT_CHROME
const SHOT_PREFIX = 'd40'
const SCOPE = ['A 设置页内置小模型区块', 'B 下载 Qwen3 WASM（镜像）', 'C 设为当前与只读配置/测试运行', 'D 配额与下载失败', 'E 取消下载', 'F 下载源/设备回退/WebGPU 文件/删除缓存', 'G 助手本地模型对话与停止生成']

let session = null
let page = null
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const startedAt = Date.now()
const startedAtISO = new Date().toISOString()
const meta = {}

let downloadRequests = []
let downloadBehavior = { delayMs: 0, failSuffix: null, holdMs: 0 }
let stubRouteHits = 0
let transformersRequests = []

const STUB_JS = [
  "const calls = [];",
  "const stub = (window.__vdeskStub = { calls, env: null, interrupts: 0, chunkDelay: 0, chunks: null });",
  "export const env = {",
  "  allowRemoteModels: true,",
  "  allowLocalModels: true,",
  "  useBrowserCache: true,",
  "  useFSCache: true,",
  "  useCustomCache: false,",
  "  customCache: null,",
  "  backends: { onnx: { wasm: {} } },",
  "};",
  "stub.env = env;",
  "export class TextStreamer {",
  "  constructor(tokenizer, options) { this.tokenizer = tokenizer; this.options = options; stub.lastStreamer = options; }",
  "}",
  "export class InterruptableStoppingCriteria {",
  "  constructor() { this.interrupted = false; }",
  "  interrupt() { this.interrupted = true; stub.interrupts += 1; }",
  "}",
  "export async function pipeline(task, repo, options) {",
  "  calls.push({",
  "    task, repo,",
  "    options: JSON.parse(JSON.stringify(options || {})),",
  "    env: {",
  "      allowRemoteModels: env.allowRemoteModels,",
  "      allowLocalModels: env.allowLocalModels,",
  "      useBrowserCache: env.useBrowserCache,",
  "      useFSCache: env.useFSCache,",
  "      useCustomCache: env.useCustomCache,",
  "      customCacheHasMatch: !!(env.customCache && typeof env.customCache.match === 'function'),",
  "      customCacheHasPut: !!(env.customCache && typeof env.customCache.put === 'function'),",
  "      wasmPaths: JSON.parse(JSON.stringify(env.backends.onnx.wasm.wasmPaths || null)),",
  "      numThreads: env.backends.onnx.wasm.numThreads || null,",
  "      proxy: env.backends.onnx.wasm.proxy === undefined ? null : env.backends.onnx.wasm.proxy,",
  "    },",
  "  });",
  "  const tokenizer = {",
  "    apply_chat_template(messages, opts) {",
  "      stub.lastTemplate = { messages: JSON.parse(JSON.stringify(messages)), opts: JSON.parse(JSON.stringify(opts || {})) };",
  "      return 'STUB_PROMPT';",
  "    },",
  "  };",
  "  const generator = async (input, genOpts) => {",
  "    const o = genOpts || {};",
  "    stub.lastGen = {",
  "      input,",
  "      keys: Object.keys(o).sort(),",
  "      max_new_tokens: o.max_new_tokens,",
  "      temperature: o.temperature === undefined ? null : o.temperature,",
  "      do_sample: o.do_sample,",
  "      top_p: o.top_p,",
  "      repetition_penalty: o.repetition_penalty,",
  "      return_full_text: o.return_full_text,",
  "      hasStreamer: !!o.streamer,",
  "      hasCriteria: !!o.stopping_criteria,",
  "    };",
  "    const chunks = Array.isArray(stub.chunks) && stub.chunks.length ? stub.chunks : ['你好', '，这是来自本地模型的', '测试回复。'];",
  "    const delay = Number(stub.chunkDelay || 0);",
  "    for (const chunk of chunks) {",
  "      if (o.stopping_criteria && o.stopping_criteria.interrupted) break;",
  "      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));",
  "      if (o.stopping_criteria && o.stopping_criteria.interrupted) break;",
  "      if (o.streamer && o.streamer.options && typeof o.streamer.options.callback_function === 'function') o.streamer.options.callback_function(chunk);",
  "    }",
  "    return [{ generated_text: chunks.join('') }];",
  "  };",
  "  generator.tokenizer = tokenizer;",
  "  return generator;",
  "}",
].join('\n')

function rel(file) { return path.relative(ROOT, file).replace(/\\/g, '/') }
function log(message) { console.log(String(message)) }
function slug(text) { return String(text).replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'step' }
function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  const suffix = detail === undefined ? '' : '「' + JSON.stringify(detail).slice(0, 360) + '」'
  log('  ' + (ok ? '[PASS]' : '[FAIL]') + ' ' + label + suffix)
  return ok
}
async function shot(name, note) {
  await page.waitForTimeout(200)
  const file = path.join(ARTIFACTS, SHOT_PREFIX + '-' + name + '.png')
  await page.screenshot({ path: file, fullPage: false })
  shots.push({ name, note, file: rel(file) })
  log('  shot ' + rel(file) + (note ? ' — ' + note : ''))
}
async function step(name, fn) {
  const entry = { name, status: 'running', startedAt: new Date().toISOString() }
  steps.push(entry)
  log('')
  log('> ' + name)
  try {
    await fn()
    entry.status = 'passed'
    entry.finishedAt = new Date().toISOString()
    log('OK ' + name)
  } catch (error) {
    entry.status = 'failed'
    entry.error = error instanceof Error ? (error.stack || error.message) : String(error)
    entry.finishedAt = new Date().toISOString()
    try {
      const file = path.join(FAILURES, SHOT_PREFIX + '-' + slug(name) + '.png')
      await page.screenshot({ path: file, fullPage: true })
      entry.failureShot = rel(file)
    } catch {}
    log('FAIL ' + name + ': ' + (error instanceof Error ? error.message : String(error)))
    throw error
  }
}
async function gotoHash(hash) {
  await page.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(300)
}
async function bodyText() { return (await page.textContent('body')) || '' }
async function waitBody(text, timeout) {
  try { await page.waitForFunction((value) => (document.body.innerText || '').indexOf(value) >= 0, text, { timeout: timeout || 12000 }); return true } catch { return false }
}
function cardSel(id) { return '[data-builtin-model="' + id + '"]' }
async function waitInstalled(id, timeout) {
  await page.waitForFunction((sel) => { const el = document.querySelector(sel); return !!el && el.getAttribute('data-builtin-installed') === 'true' }, cardSel(id), { timeout: timeout || 20000 })
}
async function waitMissing(id, timeout) {
  await page.waitForFunction((sel) => { const el = document.querySelector(sel); return !!el && el.getAttribute('data-builtin-installed') === 'false' && !el.querySelector('[data-builtin-progress]') }, cardSel(id), { timeout: timeout || 15000 })
}
async function cacheStatus(id) { return page.evaluate(async (modelId) => { const rt = await import('/src/core/local-models/runtime.ts'); return rt.getModelCacheStatus(modelId) }, id) }
async function aiSettings() { return page.evaluate(async () => (await (await import('/src/core/db/repos/index.ts')).settingsRepo.get()).ai) }
async function submitDownload(id) {
  await page.click(cardSel(id) + ' [data-builtin-download]')
}

async function main() {
  session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
  meta.browserVersion = session.browserInfo ? (session.browserInfo.Browser || '') : ''
  page = session.page
  page.setDefaultTimeout(20000)
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const text = m.text()
    if (/favicon|DevTools/i.test(text)) return
    // 预期内的失败：故意模拟的 404 与取消下载导致的 net::ERR_ABORTED
    if (/status of 404/i.test(text)) return
    if (/net::ERR_ABORTED/i.test(text) && downloadBehavior.holdMs > 0) return
    consoleErrors.push({ text, location: m.location() })
  })
  page.on('pageerror', (e) => pageErrors.push({ message: e.message }))
  page.on('request', (r) => { if (/transformers/i.test(r.url())) transformersRequests.push(r.url()) })

  await page.route('**/transformers.min.js*', async (route) => {
    stubRouteHits += 1
    try { await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', headers: { 'access-control-allow-origin': '*' }, body: STUB_JS }) } catch {}
  })
  await page.route(/^https:\/\/(hf-mirror\.com|huggingface\.co)\//, async (route) => {
    const url = route.request().url()
    downloadRequests.push(url)
    const cfg = downloadBehavior
    try {
      if (cfg.holdMs > 0) { await new Promise((resolve) => setTimeout(resolve, cfg.holdMs)) }
      else if (cfg.delayMs > 0) { await new Promise((resolve) => setTimeout(resolve, cfg.delayMs)) }
      if (cfg.failSuffix && url.includes(cfg.failSuffix)) { await route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'not found' }); return }
      const body = url.endsWith('.json') ? '{"stub":true}' : (url.endsWith('.jinja') ? '{% for m in messages %}{{ m.content }}{% endfor %}' : 'stub-model-file')
      await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' }, body })
    } catch {}
  })

  await gotoHash('/settings')
  await page.waitForSelector('[data-settings-tab="model"]', { timeout: 30000 })
  await page.click('[data-settings-tab="model"]')
  await page.waitForSelector('[data-builtin-models]', { timeout: 20000 })
  await page.waitForSelector('[data-builtin-model]', { timeout: 20000 })
  await page.waitForTimeout(600)
  meta.initialAi = await aiSettings()
  meta.initialLocalPrefs = await page.evaluate(() => localStorage.getItem('vdesk.localModels.prefs.v1'))
  meta.initialEstimateExists = await page.evaluate(() => Object.prototype.hasOwnProperty.call(navigator.storage, 'estimate'))

  // ---------------------------------------------------------------- A
  await step('A 设置页内置小模型区块', async () => {
    const info = await page.evaluate(() => {
      const section = document.querySelector('[data-builtin-models]')
      const cards = Array.from(document.querySelectorAll('[data-builtin-model]')).map((el) => ({
        id: el.getAttribute('data-builtin-model'),
        name: (el.querySelector('[data-builtin-model-name]') || {}).textContent || '',
        fit: (el.querySelector('[data-builtin-fit]') || {}).textContent || '',
        fitKind: (el.querySelector('[data-builtin-fit]') || {}).getAttribute('data-builtin-fit'),
        sizes: (el.querySelector('[data-builtin-sizes]') || {}).textContent || '',
        installed: el.getAttribute('data-builtin-installed'),
        downloadDisabled: !!(el.querySelector('[data-builtin-download]') && el.querySelector('[data-builtin-download]').disabled),
        testDisabled: !!(el.querySelector('[data-builtin-test]') && el.querySelector('[data-builtin-test]').disabled),
      }))
      const sel = (s) => document.querySelector(s)
      const wrap = !!section && getComputedStyle(section).display !== 'none' && section.getBoundingClientRect().height > 0
      return {
        wrap,
        heading: section ? section.querySelector('h2') ? section.querySelector('h2').textContent : '' : '',
        cards,
        deviceValue: sel('[data-builtin-device-select]') ? sel('[data-builtin-device-select]').value : null,
        sourceValue: sel('[data-builtin-source-select]') ? sel('[data-builtin-source-select]').value : null,
        effective: sel('[data-builtin-effective-device]') ? sel('[data-builtin-effective-device]').getAttribute('data-builtin-effective-device') : null,
        effectiveText: sel('[data-builtin-effective-device]') ? sel('[data-builtin-effective-device]').textContent : '',
        hardware: sel('[data-builtin-hardware]') ? sel('[data-builtin-hardware]').textContent : '',
        storage: sel('[data-builtin-storage]') ? sel('[data-builtin-storage]').textContent : '',
        aiModelsVisible: !!sel('[data-ai-models]'),
        fallback: !!sel('[data-builtin-webgpu-fallback]'),
      }
    })
    meta.aInfo = info
    check('A', 'AI 模型页签中渲染「内置小模型」区块', info.wrap && info.heading === '内置小模型' && info.aiModelsVisible, { wrap: info.wrap, heading: info.heading, aiModelsVisible: info.aiModelsVisible })
    const ids = info.cards.map((c) => c.id)
    check('A', '展示 6 个内置模型卡片', ids.join(',') === 'qwen3-0.6b,functiongemma-270m,lfm3-1.7b,minicpm5-1b,lfm2.5-2.6b,phi4-mini', ids)
    const names = Object.fromEntries(info.cards.map((c) => [c.id, c.name]))
    check('A', '模型名称正确', names['qwen3-0.6b'] === 'Qwen3 0.6B (Nano)' && names['functiongemma-270m'] === 'FunctionGemma 270M' && names['lfm3-1.7b'] === 'LFM3 1.7B' && names['minicpm5-1b'] === 'MiniCPM5 1B' && names['lfm2.5-2.6b'] === 'LFM2.5 2.6B' && names['phi4-mini'] === 'Phi-4-mini (ONNX)', names)
    const fits = Object.fromEntries(info.cards.map((c) => [c.id, c.fitKind]))
    check('A', '适配等级标注：Qwen/FunctionGemma 推荐、LFM3 进阶、MiniCPM 可用、新增两项进阶', fits['qwen3-0.6b'] === 'recommended' && fits['functiongemma-270m'] === 'recommended' && fits['lfm3-1.7b'] === 'advanced' && fits['minicpm5-1b'] === 'ok' && fits['lfm2.5-2.6b'] === 'advanced' && fits['phi4-mini'] === 'advanced', fits)
    check('A', '每个卡片展示 WebGPU/WASM 体积与上下文长度', info.cards.every((c) => /WebGPU 约 .* · WASM 约 .* · 上下文 \d+ tokens/.test(c.sizes)), info.cards.map((c) => ({ id: c.id, sizes: c.sizes.slice(0, 80) })))
    check('A', '初始全部未下载且「测试运行」禁用', info.cards.every((c) => c.installed === 'false' && c.testDisabled === true), info.cards.map((c) => ({ id: c.id, installed: c.installed, testDisabled: c.testDisabled })))
    check('A', '无 WebGPU 时默认自动选择 WASM（q4）', info.deviceValue === 'auto' && info.sourceValue === 'mirror' && info.effective === 'wasm' && /WASM/.test(info.effectiveText) && /q4/.test(info.effectiveText), { deviceValue: info.deviceValue, sourceValue: info.sourceValue, effective: info.effective, effectiveText: info.effectiveText })
    check('A', '展示硬件探测信息与存储占用', /WebGPU 不可用|WebGPU 可用/.test(info.hardware) && /模型缓存 0 B/.test(info.storage), { hardware: info.hardware, storage: info.storage })
    check('A', '未强制 WebGPU 时不显示回退提示', info.fallback === false, info.fallback)
    const unit = await page.evaluate(async () => {
      const c = await import('/src/core/local-models/cache.ts')
      const cat = await import('/src/core/local-models/catalog.ts')
      return {
        key: c.normalizeCacheKey('https://hf-mirror.com/onnx-community/Qwen3-0.6B-ONNX-OPT/resolve/main/onnx/model_q4.onnx?download=1'),
        sizeWasm: cat.totalBytesForDevice(cat.getBuiltinModel('qwen3-0.6b'), 'wasm'),
        sizeGpu: cat.totalBytesForDevice(cat.getBuiltinModel('qwen3-0.6b'), 'webgpu'),
        defaults: cat.loadLocalModelPrefs(),
      }
    })
    meta.catalogUnit = unit
    check('A', '缓存键归一化为「仓库/路径」', unit.key === 'onnx-community/Qwen3-0.6B-ONNX-OPT/onnx/model_q4.onnx', unit.key)
    check('A', 'WASM 版体积大于 WebGPU 版（Qwen3）', unit.sizeWasm > unit.sizeGpu && unit.sizeGpu > 300 * 1024 * 1024, { wasm: unit.sizeWasm, webgpu: unit.sizeGpu })
    check('A', '偏好默认值 auto + mirror', unit.defaults.device === 'auto' && unit.defaults.source === 'mirror', unit.defaults)
    await shot('settings-builtin', '设置页：内置小模型区块（初始状态）')
  })

  // ---------------------------------------------------------------- B
  await step('B 下载 Qwen3 WASM 版（镜像源）', async () => {
    downloadRequests = []
    downloadBehavior = { delayMs: 420, failSuffix: null, holdMs: 0 }
    await submitDownload('qwen3-0.6b')
    await page.waitForSelector(cardSel('qwen3-0.6b') + ' [data-builtin-progress]', { timeout: 6000 })
    const early = await page.evaluate((sel) => {
      const el = document.querySelector(sel + ' [data-builtin-progress]')
      return el ? { percent: Number(el.getAttribute('data-percent')), text: el.textContent || '', cancel: !!document.querySelector(sel + ' [data-builtin-cancel]') } : null
    }, cardSel('qwen3-0.6b'))
    meta.bProgress = early
    check('B', '下载中显示进度条与「取消下载」按钮', !!early && early.cancel && /正在下载/.test(early.text) && early.percent >= 0 && early.percent < 100, early)
    await page.waitForFunction((sel) => { const el = document.querySelector(sel + ' [data-builtin-progress]'); return !!el && Number(el.getAttribute('data-percent')) > 0 }, cardSel('qwen3-0.6b'), { timeout: 8000 })
    await shot('settings-downloading', '设置页：Qwen3 下载进度')
    await waitInstalled('qwen3-0.6b', 25000)
    check('B', '下载完成后卡片显示 WASM 版本已就绪', (await page.textContent(cardSel('qwen3-0.6b'))).includes('WASM 版本已就绪'), null)
    const requests = downloadRequests.slice()
    meta.bRequests = requests
    check('B', '全部请求走 hf-mirror.com 镜像源', requests.length === 7 && requests.every((u) => u.startsWith('https://hf-mirror.com/onnx-community/Qwen3-0.6B-ONNX-OPT/resolve/main/')), { count: requests.length, first: requests[0], last: requests[requests.length - 1] })
    check('B', 'WASM 版下载 q4 权重（含 model_q4.onnx_data），不含 q4f16', requests.some((u) => u.endsWith('/onnx/model_q4.onnx')) && requests.some((u) => u.endsWith('/onnx/model_q4.onnx_data')) && !requests.some((u) => u.includes('q4f16')), null)
    check('B', '下载完成 Toast 提示', (await bodyText()).includes('已下载「Qwen3 0.6B (Nano)」（WASM）'), null)
    const status = await cacheStatus('qwen3-0.6b')
    meta.bStatus = status
    check('B', '缓存状态：WASM 已安装、WebGPU 未安装、占用 > 0', status.installed.wasm === true && status.installed.webgpu === false && status.bytes > 0, status)
    const files = await page.evaluate(async () => (await import('/src/core/local-models/cache.ts')).listLocalRepoFiles('onnx-community/Qwen3-0.6B-ONNX-OPT'))
    check('B', 'IndexedDB 缓存包含 7 个文件', files.length === 7, files.map((f) => f.path))
    const cardText = await page.textContent(cardSel('qwen3-0.6b'))
    check('B', '卡片显示已缓存体积与刷新后的存储占用', /已缓存 /.test(cardText) && /模型缓存 [1-9]/.test(await page.textContent('[data-builtin-storage]')), { storage: await page.textContent('[data-builtin-storage]') })
    const testDisabled = await page.$eval(cardSel('qwen3-0.6b') + ' [data-builtin-test]', (el) => el.disabled)
    check('B', '下载后「测试运行」可用、「下载」按钮消失', testDisabled === false && (await page.locator(cardSel('qwen3-0.6b') + ' [data-builtin-download]').count()) === 0, { testDisabled })
  })

  // ---------------------------------------------------------------- C
  await step('C 设为当前模型、只读配置与测试运行', async () => {
    await page.click(cardSel('qwen3-0.6b') + ' [data-builtin-activate]')
    await page.waitForFunction((sel) => document.querySelector(sel)?.getAttribute('data-builtin-active') === 'true', cardSel('qwen3-0.6b'), { timeout: 8000 })
    check('C', '卡片标记「当前使用中」，Toast 提示切换成功', (await page.textContent(cardSel('qwen3-0.6b'))).includes('当前使用中') && (await bodyText()).includes('已切换到本地模型：Qwen3 0.6B (Nano)'), null)
    const ai = await aiSettings()
    const active = (ai.models || []).find((m) => m.id === ai.activeModelId)
    meta.cActiveModel = active || null
    check('C', '设置中保存内置模型配置：builtinId / local:// / apiKey=local / 当前激活', !!active && active.builtinId === 'qwen3-0.6b' && active.baseUrl === 'local://qwen3-0.6b' && active.apiKey === 'local' && active.model === 'Qwen3 0.6B (Nano)', active || null)
    const aiCard = await page.evaluate(() => {
      const el = document.querySelector('[data-ai-model-item][data-ai-model-active="true"]')
      if (!el) return null
      return {
        name: (el.querySelector('[data-ai-model-name]') || {}).textContent || '',
        localBadge: !!el.querySelector('[data-ai-model-local]'),
        text: el.textContent || '',
        editing: el.getAttribute('data-ai-model-editing'),
        current: !!el.querySelector('[data-ai-model-current]'),
      }
    })
    meta.cAiCard = aiCard
    check('C', 'AI 模型卡片显示内置模型：本地推理徽标、无需 API Key、当前', !!aiCard && aiCard.localBadge && aiCard.current && /Qwen3 0\.6B \(Nano\)/.test(aiCard.name) && /本地推理 · 无需 API Key/.test(aiCard.text), aiCard)
    // 打开内置模型的编辑表单，检查只读说明与隐藏敏感字段
    await page.click('[data-ai-model-item][data-ai-model-active="true"] [data-ai-model-edit]')
    await page.waitForSelector('[data-ai-model-local-note]', { timeout: 5000 })
    const form = await page.evaluate(() => ({
      note: (document.querySelector('[data-ai-model-local-note]') || {}).textContent || '',
      baseUrl: document.querySelectorAll('input[aria-label="AI BaseURL"]').length,
      apiKey: document.querySelectorAll('input[aria-label="AI API Key"]').length,
      modelName: document.querySelectorAll('input[aria-label="AI 模型名"]').length,
      vision: document.querySelectorAll('[data-ai-vision-toggle]').length,
      demo: document.querySelectorAll('[data-ai-demo-mode]').length,
      name: document.querySelectorAll('input[aria-label="AI 模型名称"]').length,
      temperature: document.querySelectorAll('input[aria-label="AI 温度"]').length,
      save: document.querySelectorAll('button[aria-label="保存 AI 设置"]').length,
    }))
    meta.cForm = form
    check('C', '内置模型编辑表单显示本地模型说明，隐藏 BaseURL/API Key/模型名/视觉/演示开关', form.note.includes('本地') && form.baseUrl === 0 && form.apiKey === 0 && form.modelName === 0 && form.vision === 0 && form.demo === 0, form)
    check('C', '仍保留名称 / 温度 / 保存', form.name === 1 && form.temperature === 1 && form.save === 1, form)
    // 测试运行（卡片按钮）：加载 + 生成短回复
    await page.click(cardSel('qwen3-0.6b') + ' [data-builtin-test]')
    await page.waitForSelector(cardSel('qwen3-0.6b') + ' [data-builtin-test-status]', { timeout: 15000 })
    const testStatus = await page.evaluate((sel) => { const el = document.querySelector(sel + ' [data-builtin-test-status]'); return el ? { kind: el.getAttribute('data-builtin-test-status'), text: el.textContent || '' } : null }, cardSel('qwen3-0.6b'))
    meta.cTestStatus = testStatus
    check('C', '「测试运行」成功且显示延迟与回复', !!testStatus && testStatus.kind === 'ok' && /运行正常 · \d+ms · 回复：/.test(testStatus.text) && /你好/.test(testStatus.text), testStatus)
    check('C', '卡片显示已加载徽标与「卸载」按钮', (await page.locator(cardSel('qwen3-0.6b') + ' [data-builtin-loaded]').count()) === 1 && (await page.locator(cardSel('qwen3-0.6b') + ' [data-builtin-unload]').count()) === 1, null)
    const stub1 = await page.evaluate(() => { const s = window.__vdeskStub; return { calls: s.calls, lastGen: s.lastGen, lastTemplate: s.lastTemplate, lastStreamer: s.lastStreamer, env: s.env ? { allowRemoteModels: s.env.allowRemoteModels, allowLocalModels: s.env.allowLocalModels, useBrowserCache: s.env.useBrowserCache, useFSCache: s.env.useFSCache, useCustomCache: s.env.useCustomCache, backends: s.env.backends } : null } })
    meta.cStub = { calls: stub1.calls, lastGen: stub1.lastGen, env: stub1.env, templateOpts: stub1.lastTemplate ? stub1.lastTemplate.opts : null }
    check('C', '推理桩模块已加载（vite alias / 自定义缓存路径生效）', stubRouteHits > 0 && stub1.calls.length >= 1, { stubRouteHits, calls: stub1.calls.length, reqs: transformersRequests.slice(0, 3) })
    const call0 = stub1.calls[0]
    check('C', 'pipeline 调用：text-generation + Qwen3 仓库 + WASM/q4', !!call0 && call0.task === 'text-generation' && call0.repo === 'onnx-community/Qwen3-0.6B-ONNX-OPT' && call0.options.device === 'wasm' && call0.options.dtype === 'q4', call0 ? { task: call0.task, repo: call0.repo, options: call0.options } : null)
    const cenv = call0 ? call0.env : null
    check('C', '引擎环境：禁用远程/浏览器缓存，启用 customCache，配置 ort wasm 路径与线程数', !!cenv && cenv.allowRemoteModels === false && cenv.allowLocalModels === false && cenv.useBrowserCache === false && cenv.useFSCache === false && cenv.useCustomCache === true && cenv.customCacheHasMatch === true && cenv.customCacheHasPut === true && !!cenv.wasmPaths && /ort-wasm-simd-threaded\.asyncify\.mjs$/.test(cenv.wasmPaths.mjs) && /\.wasm$/.test(cenv.wasmPaths.wasm) && cenv.numThreads === 1 && cenv.proxy === false, cenv)
    check('C', '测试生成参数：关闭采样（temperature=0）、max_new_tokens=32（下限钳制）、使用 streamer 与 stopping_criteria', !!stub1.lastGen && stub1.lastGen.max_new_tokens === 32 && stub1.lastGen.do_sample === false && stub1.lastGen.temperature === null && stub1.lastGen.hasStreamer && stub1.lastGen.hasCriteria && stub1.lastGen.return_full_text === false, stub1.lastGen)
    check('C', 'TextStreamer 配置 skip_prompt / skip_special_tokens', !!stub1.lastStreamer && stub1.lastStreamer.skip_prompt === true && stub1.lastStreamer.skip_special_tokens === true, stub1.lastStreamer ? { skip_prompt: stub1.lastStreamer.skip_prompt, skip_special_tokens: stub1.lastStreamer.skip_special_tokens } : null)
    const topts = stub1.lastTemplate ? stub1.lastTemplate.opts : null
    check('C', '对话模板参数关闭深度思考（enable_thinking=false）', !!topts && topts.enable_thinking === false && topts.add_generation_prompt === true && topts.tokenize === false, topts)
    // AI 模型卡片的「测试连接」
    await page.click('[data-ai-model-item][data-ai-model-active="true"] [data-ai-model-test]')
    await page.waitForSelector('[data-ai-model-item][data-ai-model-active="true"] [data-ai-model-test-status]', { timeout: 15000 })
    const conn = await page.evaluate(() => { const el = document.querySelector('[data-ai-model-item][data-ai-model-active="true"] [data-ai-model-test-status]'); return el ? { kind: el.getAttribute('data-ai-model-test-status'), text: el.textContent || '' } : null })
    check('C', 'AI 模型卡片「测试连接」对本地模型成功（无需 API Key 联网）', !!conn && conn.kind === 'ok' && /连接成功/.test(conn.text), conn)
    await shot('settings-local-active', '设置页：Qwen3 已切换为当前本地模型并测试通过')
  })

  // ---------------------------------------------------------------- D
  await step('D 配额不足与下载 404', async () => {
    // 1) 配额不足：mock navigator.storage.estimate
    await page.evaluate(() => {
      Object.defineProperty(navigator.storage, 'estimate', { configurable: true, value: async () => ({ usage: 8 * 1024 * 1024, quota: 40 * 1024 * 1024 }) })
    })
    downloadRequests = []
    downloadBehavior = { delayMs: 0, failSuffix: null, holdMs: 0 }
    await submitDownload('lfm3-1.7b')
    const quotaShown = await waitBody('浏览器存储空间不足', 6000)
    check('D', '剩余配额不足时提示「浏览器存储空间不足」且不发下载请求', quotaShown && downloadRequests.length === 0 && (await page.locator(cardSel('lfm3-1.7b') + ' [data-builtin-progress]').count()) === 0, { quotaShown, requests: downloadRequests.length })
    await page.evaluate(() => { delete navigator.storage.estimate })
    const restored = await page.evaluate(() => navigator.storage.estimate().then((e) => typeof e.quota === 'number' && e.quota > 40 * 1024 * 1024))
    check('D', '恢复存储估算', restored === true, restored)
    await page.click('[data-builtin-refresh]')
    await page.waitForTimeout(300)

    // 2) 下载中途 404：FunctionGemma 最后一个权重文件失败，保留下来的部分缓存可删除
    downloadRequests = []
    downloadBehavior = { delayMs: 0, failSuffix: 'functiongemma-270m-it-ONNX/resolve/main/onnx/model_q4.onnx_data', holdMs: 0 }
    await submitDownload('functiongemma-270m')
    const failShown = await waitBody('下载源缺少文件（404）', 8000)
    const status = await cacheStatus('functiongemma-270m')
    meta.dFail = { failShown, requests: downloadRequests.slice(), status }
    check('D', '下载 404 提示「下载源缺少文件（404）」且模型未安装', failShown && status.installed.wasm === false, { failShown, status })
    check('D', '失败前已下载的部分缓存保留（体积 > 0）', status.bytes > 0, { bytes: status.bytes, requests: downloadRequestCounts(downloadRequests) })
    await page.waitForTimeout(400)
    page.once('dialog', (d) => d.accept())
    await page.click(cardSel('functiongemma-270m') + ' [data-builtin-delete]')
    await page.waitForFunction((sel) => { const el = document.querySelector(sel); return !!el && !el.querySelector('[data-builtin-progress]') && el.getAttribute('data-builtin-installed') === 'false' && !el.querySelector('[data-builtin-delete]') }, cardSel('functiongemma-270m'), { timeout: 8000 })
    const cleared = await cacheStatus('functiongemma-270m')
    check('D', '删除缓存后 FunctionGemma 字节归零', cleared.bytes === 0 && cleared.installed.wasm === false, cleared)
  })

  // ---------------------------------------------------------------- E
  await step('E 取消下载', async () => {
    downloadRequests = []
    downloadBehavior = { delayMs: 0, failSuffix: null, holdMs: 9000 }
    await submitDownload('functiongemma-270m')
    await page.waitForSelector(cardSel('functiongemma-270m') + ' [data-builtin-progress]', { timeout: 5000 })
    await page.click(cardSel('functiongemma-270m') + ' [data-builtin-cancel]')
    const cancelShown = await waitBody('已取消下载：FunctionGemma 270M', 6000)
    await waitMissing('functiongemma-270m', 8000)
    const status = await cacheStatus('functiongemma-270m')
    meta.eCancel = { cancelShown, status }
    check('E', '下载中点击「取消下载」提示已取消，进度消失', cancelShown && (await page.locator(cardSel('functiongemma-270m') + ' [data-builtin-progress]').count()) === 0, cancelShown)
    check('E', '取消后模型未安装且可重新下载（下载按钮恢复）', status.installed.wasm === false && (await page.locator(cardSel('functiongemma-270m') + ' [data-builtin-download]').count()) === 1, status)
  })

  // ---------------------------------------------------------------- F
  await step('F 下载源 / 设备回退 / WebGPU 文件 / 删除缓存', async () => {
    await page.selectOption('[data-builtin-source-select]', 'hf')
    const pref1 = await page.evaluate(() => JSON.parse(localStorage.getItem('vdesk.localModels.prefs.v1') || 'null'))
    check('F', '下载源切换为 HF 官方并持久化到 localStorage', !!pref1 && pref1.source === 'hf' && pref1.device === 'auto', pref1)
    downloadRequests = []
    downloadBehavior = { delayMs: 0, failSuffix: null, holdMs: 0 }
    await submitDownload('functiongemma-270m')
    await waitInstalled('functiongemma-270m', 20000)
    const fgStatus = await cacheStatus('functiongemma-270m')
    meta.fFunctionGemma = { status: fgStatus, requests: downloadRequests.slice() }
    check('F', '官方源下载 FunctionGemma WASM 版：全部请求走 huggingface.co', downloadRequests.length === 7 && downloadRequests.every((u) => u.startsWith('https://huggingface.co/onnx-community/functiongemma-270m-it-ONNX/resolve/main/')) && fgStatus.installed.wasm === true, { count: downloadRequests.length, first: downloadRequests[0], status: fgStatus })
    check('F', 'FunctionGemma WASM 版下载 q4 权重', downloadRequests.some((u) => u.endsWith('/onnx/model_q4.onnx')) && downloadRequests.some((u) => u.endsWith('/onnx/model_q4.onnx_data')) && !downloadRequests.some((u) => u.includes('q4f16')), null)

    // 强制 WebGPU 但无适配器 → 回退 WASM 并显示提示
    await page.selectOption('[data-builtin-device-select]', 'webgpu')
    await page.waitForSelector('[data-builtin-webgpu-fallback]', { timeout: 6000 })
    const fb = await page.evaluate(() => ({ effective: document.querySelector('[data-builtin-effective-device]')?.getAttribute('data-builtin-effective-device'), text: document.querySelector('[data-builtin-webgpu-fallback]')?.textContent || '', pref: JSON.parse(localStorage.getItem('vdesk.localModels.prefs.v1') || 'null'), qwenInstalled: document.querySelector('[data-builtin-model="qwen3-0.6b"]')?.getAttribute('data-builtin-installed') }))
    meta.fFallback = fb
    check('F', '无 WebGPU 适配器时强制 WebGPU 自动回退 WASM 并显示回退提示', fb.effective === 'wasm' && /回退到 WASM/.test(fb.text) && /q4/.test(fb.text) && fb.pref.device === 'webgpu' && fb.qwenInstalled === 'true', fb)
    await shot('settings-webgpu-fallback', '设置页：强制 WebGPU 但无适配器时回退 WASM 提示')
    await page.selectOption('[data-builtin-device-select]', 'wasm')
    await page.waitForFunction(() => !document.querySelector('[data-builtin-webgpu-fallback]'), null, { timeout: 5000 })
    check('F', '切回 WASM 偏好后回退提示消失', (await page.locator('[data-builtin-webgpu-fallback]').count()) === 0, null)

    // 运行时层面验证 WebGPU (q4f16) 文件选择与缓存标记
    downloadRequests = []
    const gpuResult = await page.evaluate(async () => {
      const rt = await import('/src/core/local-models/runtime.ts')
      await rt.downloadLocalModel('minicpm5-1b', 'webgpu', { source: 'hf' })
      const status = await rt.getModelCacheStatus('minicpm5-1b')
      const files = status.installed
      return { status, files }
    })
    meta.fMiniCpmGpu = { status: gpuResult.status, requests: downloadRequests.slice() }
    check('F', 'WebGPU 版下载 MiniCPM 文件：6 个请求走 huggingface.co、q4f16 权重、不含 q4', downloadRequests.length === 6 && downloadRequests.every((u) => u.startsWith('https://huggingface.co/skjortan/MiniCPM5-1B-ONNX/resolve/main/')) && downloadRequests.some((u) => u.endsWith('/onnx/model_q4f16.onnx')) && downloadRequests.filter((u) => u.includes('/onnx/')).length === 1 && !downloadRequests.some((u) => u.includes('q4.onnx')), { count: downloadRequests.length, requests: downloadRequestCounts(downloadRequests) })
    check('F', 'MiniCPM5 缓存状态：WebGPU 已安装、WASM 未安装', gpuResult.status.installed.webgpu === true && gpuResult.status.installed.wasm === false, gpuResult.status)
    await page.click('[data-builtin-refresh]')
    await page.waitForFunction(() => { const el = document.querySelector('[data-builtin-model="minicpm5-1b"]'); return !!el && (el.textContent || '').includes('WebGPU 已下载') && (el.textContent || '').includes('WASM 未下载') }, null, { timeout: 6000 })
    const miniText = await page.textContent(cardSel('minicpm5-1b'))
    check('F', 'MiniCPM 卡片分别显示 WebGPU 已下载 / WASM 未下载', miniText.includes('WebGPU 已下载') && miniText.includes('WASM 未下载'), null)

    // 删除 FunctionGemma 与 MiniCPM 缓存
    page.once('dialog', (d) => d.accept())
    await page.click(cardSel('functiongemma-270m') + ' [data-builtin-delete]')
    await waitMissing('functiongemma-270m', 8000)
    page.once('dialog', (d) => d.accept())
    await page.click(cardSel('minicpm5-1b') + ' [data-builtin-delete]')
    await page.waitForFunction((sel) => { const el = document.querySelector(sel); return !!el && !el.querySelector('[data-builtin-delete]') }, cardSel('minicpm5-1b'), { timeout: 8000 })
    const after = { fg: await cacheStatus('functiongemma-270m'), mini: await cacheStatus('minicpm5-1b'), qwen: await cacheStatus('qwen3-0.6b') }
    meta.fAfterDelete = after
    check('F', '删除缓存后 FunctionGemma / MiniCPM 字节归零，Qwen3 缓存保留', after.fg.bytes === 0 && after.mini.bytes === 0 && after.qwen.installed.wasm === true, after)
  })

  // ---------------------------------------------------------------- G
  await step('G AI 助手本地模型对话与停止生成', async () => {
    await gotoHash('/assistant')
    await page.waitForSelector('[data-ai-page]', { timeout: 20000 })
    await page.waitForSelector('[data-ai-composer] textarea', { timeout: 20000 })
    await page.waitForTimeout(500)
    const pre = await page.evaluate(() => ({ demoBadge: document.querySelectorAll('[data-ai-demo-badge]').length, demoBanner: document.querySelectorAll('[data-ai-demo-banner]').length, model: document.querySelector('[data-ai-model-select]') ? document.querySelector('[data-ai-model-select]').textContent : '', placeholder: document.querySelector('[data-ai-composer] textarea') ? document.querySelector('[data-ai-composer] textarea').getAttribute('placeholder') : '' }))
    meta.gPre = pre
    check('G', '本地模型为当前模型时助手页无「演示模式」徽标与横幅', pre.demoBadge === 0 && pre.demoBanner === 0 && /Qwen3|本地/.test(pre.model || ''), pre)
    await page.evaluate(() => { const s = window.__vdeskStub; s.chunkDelay = 0; s.chunks = ['你好', '，这是来自本地模型的', '测试回复。']; s.interrupts = 0; s.calls.length = 0 })
    await page.fill('[data-ai-composer] textarea', '你好，请简单介绍一下你自己')
    await page.press('[data-ai-composer] textarea', 'Enter')
    await page.waitForFunction(() => { const els = Array.from(document.querySelectorAll('[data-ai-message][data-role="assistant"]')); return els.length > 0 && els.some((el) => (el.textContent || '').includes('这是来自本地模型的')) }, null, { timeout: 15000 })
    await page.waitForFunction(() => !document.querySelector('[data-ai-streaming]'), null, { timeout: 8000 })
    const reply = await page.evaluate(() => { const els = Array.from(document.querySelectorAll('[data-ai-message][data-role="assistant"]')); const last = els[els.length - 1]; return { count: els.length, answer: last && last.querySelector('[data-ai-answer]') ? last.querySelector('[data-ai-answer]').textContent : (last ? last.textContent : ''), user: document.querySelector('[data-ai-message][data-role="user"]') ? document.querySelector('[data-ai-message][data-role="user"]').textContent : '', errorText: (document.body.innerText || '').includes('本地模型生成失败') } })
    meta.gReply = reply
    check('G', '发送消息后收到本地模型流式回复（无 API Key）', reply.count >= 1 && /你好，这是来自本地模型的测试回复。/.test(reply.answer || '') && /简单介绍/.test(reply.user || '') && reply.errorText === false, reply)
    const gstub = await page.evaluate(() => { const s = window.__vdeskStub; return { calls: s.calls.length, lastGen: s.lastGen, lastTemplate: s.lastTemplate, lastStreamer: s.lastStreamer ? { skip_prompt: s.lastStreamer.skip_prompt, skip_special_tokens: s.lastStreamer.skip_special_tokens } : null } })
    meta.gStub = gstub
    const reuse = await page.evaluate(async () => { const rt = await import('/src/core/local-models/runtime.ts'); const st = rt.getLocalModelState(); return { loadedModelId: st.loadedModelId, loadedDevice: st.loadedDevice, loadingModelId: st.loadingModelId } })
    meta.gReuse = reuse
    const ls = gstub.lastStreamer
    const lt = gstub.lastTemplate
    const lg = gstub.lastGen
    check('G', '复用已加载的本地模型（Qwen3 / WASM，不重复创建 pipeline）', gstub.calls === 0 && reuse.loadedModelId === 'qwen3-0.6b' && reuse.loadedDevice === 'wasm' && reuse.loadingModelId === null, { calls: gstub.calls, reuse })
    check('G', '对话模板参数：关闭深度思考、带生成前缀、非 tokenize', !!lt && lt.opts && lt.opts.enable_thinking === false && lt.opts.add_generation_prompt === true && lt.opts.tokenize === false, lt ? lt.opts : null)
    check('G', '对话消息含紧凑本地系统提示与用户消息（无工具提示）', !!lt && Array.isArray(lt.messages) && lt.messages.length === 2 && lt.messages[0].role === 'system' && /VDesk 学习桌面的本地小模型助手/.test(lt.messages[0].content) && lt.messages[1].role === 'user' && /简单介绍/.test(lt.messages[1].content) && !/file_search|paper_/.test(lt.messages[0].content), lt ? lt.messages.map((m) => ({ role: m.role, len: m.content.length })) : null)
    check('G', '生成参数：max_new_tokens=384、top_p=0.9、repetition_penalty=1.05、采样开启、return_full_text=false', !!lg && lg.input === 'STUB_PROMPT' && lg.max_new_tokens === 384 && lg.do_sample === true && typeof lg.temperature === 'number' && lg.top_p === 0.9 && lg.repetition_penalty === 1.05 && lg.return_full_text === false && lg.hasStreamer === true && lg.hasCriteria === true, lg)
    check('G', '流式输出使用 TextStreamer（skip_prompt / skip_special_tokens）', !!ls && ls.skip_prompt === true && ls.skip_special_tokens === true, ls)
    await shot('assistant-local-reply', 'AI 助手：本地模型回复（桩推理模块）')

    // 停止生成：设置慢速分块后发送并点击停止
    await page.evaluate(() => { const s = window.__vdeskStub; s.chunkDelay = 600; s.chunks = ['ABORT-1', 'ABORT-2', 'ABORT-3', 'ABORT-4', 'ABORT-5', 'ABORT-6'] })
    await page.fill('[data-ai-composer] textarea', '请开始一个较慢的回答')
    await page.press('[data-ai-composer] textarea', 'Enter')
    await page.waitForSelector('[data-ai-streaming]', { timeout: 8000 })
    await page.waitForTimeout(750)
    await page.click('[aria-label="停止生成"]')
    await page.waitForFunction(() => !document.querySelector('[data-ai-streaming]') && !document.querySelector('[aria-label="停止生成"]'), null, { timeout: 10000 })
    const abort = await page.evaluate(() => { const s = window.__vdeskStub; const els = Array.from(document.querySelectorAll('[data-ai-message][data-role="assistant"]')); const last = els[els.length - 1]; return { interrupts: s.interrupts, lastText: last ? (last.querySelector('[data-ai-answer]') ? last.querySelector('[data-ai-answer]').textContent : last.textContent) : '', errorToast: (document.body.innerText || '').includes('本地模型生成失败') || (document.body.innerText || '').includes('已取消生成') } })
    meta.gAbort = abort
    check('G', '生成中点击「停止生成」会中断 StoppingCriteria', abort.interrupts >= 1, { interrupts: abort.interrupts })
    check('G', '停止后保留已生成内容（或显示已停止生成），无错误提示', (/ABORT-/.test(abort.lastText || '') || /已停止生成/.test(abort.lastText || '')) && abort.errorToast === false, { lastText: abort.lastText })
    const composerState = await page.evaluate(() => { const ta = document.querySelector('[data-ai-composer] textarea'); const btn = document.querySelector('[data-ai-composer] button[aria-label="停止生成"]'); return { textareaDisabled: ta ? ta.disabled : null, stopBtn: !!btn } })
    check('G', '停止后输入框恢复可用', composerState.textareaDisabled === false && composerState.stopBtn === false, composerState)
    await page.evaluate(() => { const s = window.__vdeskStub; s.chunkDelay = 0; s.chunks = null })
    await shot('assistant-local-abort', 'AI 助手：停止生成后保留部分回复')
  })

  // ---------------------------------------------------------------- 清理
  await step('清理验收数据', async () => {
    const result = await page.evaluate(async (snapshot) => {
      const { settingsRepo } = await import('/src/core/db/repos/index.ts')
      const cache = await import('/src/core/local-models/cache.ts')
      await settingsRepo.save({ ai: snapshot.initialAi })
      await cache.clearLocalModelCache()
      if (snapshot.initialLocalPrefs === null) localStorage.removeItem('vdesk.localModels.prefs.v1')
      else localStorage.setItem('vdesk.localModels.prefs.v1', snapshot.initialLocalPrefs)
      if (snapshot.initialEstimateExists === false) { try { delete navigator.storage.estimate } catch {} }
      const rt = await import('/src/core/local-models/runtime.ts')
      const statuses = {}
      for (const id of ['qwen3-0.6b', 'functiongemma-270m', 'lfm3-1.7b', 'minicpm5-1b']) statuses[id] = await rt.getModelCacheStatus(id)
      const ai = (await settingsRepo.get()).ai
      return { models: (ai.models || []).length, activeModelId: ai.activeModelId, prefNow: localStorage.getItem('vdesk.localModels.prefs.v1'), statuses }
    }, { initialAi: meta.initialAi, initialLocalPrefs: meta.initialLocalPrefs, initialEstimateExists: meta.initialEstimateExists })
    meta.cleanup = result
    const allEmpty = Object.values(result.statuses).every((s) => s.bytes === 0 && s.installed.webgpu === false && s.installed.wasm === false)
    check('清理', '清理本地模型缓存并还原 AI 设置 / 偏好', allEmpty && result.models === (meta.initialAi.models || []).length && result.activeModelId === meta.initialAi.activeModelId, { models: result.models, activeModelId: result.activeModelId, prefNow: result.prefNow, allEmpty })
  })

  check('全局', '无浏览器控制台错误', consoleErrors.length === 0, consoleErrors.slice(0, 5))
  check('全局', '无页面脚本错误', pageErrors.length === 0, pageErrors.slice(0, 5))
}

function downloadRequestCounts(requests) { return { count: requests.length, first: requests[0], last: requests[requests.length - 1] } }

function reportSummary() {
  return {
    steps: steps.length, passedSteps: steps.filter((s) => s.status === 'passed').length, failedSteps: steps.filter((s) => s.status === 'failed').length,
    checks: checks.length, passedChecks: checks.filter((c) => c.ok).length, failedChecks: checks.filter((c) => !c.ok).length,
    shots: shots.length, consoleErrors: consoleErrors.length, pageErrors: pageErrors.length,
  }
}
function writeReport(ok, phase, error) {
  const finishedAt = Date.now()
  const report = { tool: 'verify-d40', mode: 'browser', ok, phase, scope: SCOPE, base: BASE, viewport: VIEWPORT, chrome: CHROME, headed: HEADED, browserVersion: meta.browserVersion || '', startedAt: startedAtISO, finishedAt: new Date(finishedAt).toISOString(), durationMs: finishedAt - startedAt, error: error ? String(error) : null, meta, summary: reportSummary(), steps, checks, shots, consoleErrorList: consoleErrors, pageErrorList: pageErrors }
  const file = path.join(ARTIFACTS, 'verify-report-d40.json')
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', 'utf8')
  log('')
  log('[verify-d40] 报告：' + rel(file))
}

async function run() {
  let failed = false
  try { await main() } catch (error) { failed = true; log(''); log('[verify-d40] 运行中断：' + (error instanceof Error ? (error.stack || error.message) : String(error))) }
  const summary = reportSummary()
  const ok = !failed && checks.length > 0 && checks.every((c) => c.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  writeReport(ok, failed ? 'run' : 'all', failed ? '运行过程中断，详见 steps 中的 failed 项' : null)
  log('')
  log('[verify-d40] RESULT ' + (ok ? 'PASS' : 'FAIL') + ' steps=' + summary.passedSteps + '/' + summary.steps + ' checks=' + summary.passedChecks + '/' + summary.checks + ' failedChecks=' + summary.failedChecks + ' consoleErrors=' + summary.consoleErrors + ' pageErrors=' + summary.pageErrors + ' shots=' + summary.shots + ' duration=' + Math.round((Date.now() - startedAt) / 1000) + 's')
  if (session) { try { await session.close() } catch {} }
  process.exit(ok ? 0 : 1)
}
run().catch((error) => { console.error('[verify-d40] 启动失败：' + (error instanceof Error ? (error.stack || error.message) : String(error))); process.exit(1) })
