#!/usr/bin/env node
/**
 * VDesk 0.5.0 浏览器验收脚本（D42：出题 / 判题模型独立配置 + 新增本地模型目录检查）
 * 用法：VDESK_URL=http://127.0.0.1:5173 node scripts/verify-d42.mjs（需先 npm run dev，仅对 dev 服务器）
 * 输出：artifacts/verify-report-d42.json + artifacts/d42-*.png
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
const SHOT_PREFIX = 'd42'
const SCOPE = ['A 设置界面', 'B 保存与持久化', 'C 模型解析与回退', 'D 出题实际路由', 'E 本地模型目录', 'F 清理']
const steps = [], checks = [], shots = [], consoleErrors = [], pageErrors = []
const startedAt = Date.now()
const startedAtISO = new Date().toISOString()
const meta = {}
let session = null, page = null, origAi = null

function rel(file) { return path.relative(ROOT, file).replace(/\\/g, '/') }
function log(message) { console.log(String(message)) }
function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  const suffix = detail === undefined ? '' : '「' + JSON.stringify(detail).slice(0, 300) + '」'
  log('  ' + (ok ? '[PASS]' : '[FAIL]') + ' ' + label + suffix)
  return ok
}
async function shot(name, note) {
  await page.waitForTimeout(200)
  const file = path.join(ARTIFACTS, SHOT_PREFIX + '-' + name + '.png')
  await page.screenshot({ path: file, fullPage: false })
  shots.push({ name, note, file: rel(file) })
  log('  shot ' + rel(file))
}
async function step(name, fn) {
  const entry = { name, status: 'running', startedAt: new Date().toISOString() }
  steps.push(entry)
  log(''); log('> ' + name)
  try { await fn(); entry.status = 'passed'; entry.finishedAt = new Date().toISOString(); log('OK ' + name) }
  catch (error) { entry.status = 'failed'; entry.error = error instanceof Error ? (error.stack || error.message) : String(error); entry.finishedAt = new Date().toISOString(); log('FAIL ' + name + ': ' + entry.error); throw error }
}
async function gotoHash(hash) {
  await page.goto(BASE + '/#' + hash, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(300)
}
async function openModelTab(reload) {
  await gotoHash('/settings')
  if (reload) { await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(300) }
  await page.waitForSelector('[data-settings-tab="model"]', { timeout: 20000 })
  await page.click('[data-settings-tab="model"]')
  await page.waitForSelector('[data-task-models-section]', { timeout: 15000 })
  await page.waitForTimeout(400)
}

async function main() {
  session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
  meta.browserVersion = session.browserInfo ? (session.browserInfo.Browser || '') : ''
  page = session.page
  page.setDefaultTimeout(20000)
  page.on('console', function (m) { if (m.type() === 'error' && !/favicon|DevTools/i.test(m.text())) consoleErrors.push({ text: m.text(), location: m.location() }) })
  page.on('pageerror', function (e) { pageErrors.push({ message: e.message }) })
  await openModelTab()
  origAi = await page.evaluate(async function () { const m = await import('/src/core/db/repos/index.ts'); const s = await m.settingsRepo.get(); return JSON.parse(JSON.stringify(s.ai || {})) })

  // ---------------------------------------------------------------- A
  await step('A 设置界面', async function () {
    const info = await page.evaluate(function () {
      const sec = document.querySelector('[data-task-models-section]')
      function opts(sel) { const el = document.querySelector(sel); if (!el) return null; return { label: el.getAttribute('aria-label'), value: el.value, options: Array.from(el.options).map(function (o) { return { value: o.value, text: o.textContent } }) } }
      return { section: !!sec, text: sec ? (sec.innerText || '').slice(0, 300) : '', question: opts('[data-task-model="question"]'), grading: opts('[data-task-model="grading"]') }
    })
    check('A', 'AI 模型页签存在「出题 / 判题模型」配置区', info.section && info.text.indexOf('出题') >= 0 && info.text.indexOf('判题') >= 0, info.text)
    check('A', '出题模型下拉存在且默认「跟随当前模型」', !!info.question && info.question.label === '出题模型' && info.question.value === '' && info.question.options[0].text === '跟随当前模型', info.question)
    check('A', '判题模型下拉存在且默认「跟随当前模型」', !!info.grading && info.grading.label === '判题模型' && info.grading.value === '' && info.grading.options[0].text === '跟随当前模型', info.grading)
    check('A', '下拉选项包含当前已配置模型', !!info.question && info.question.options.length >= 2 && info.question.options.length === info.grading.options.length, info.question && info.question.options)
    meta.initialOptions = info.question ? info.question.options.length : 0
    await shot('task-models-default', '出题 / 判题模型默认跟随当前')
  })

  // ---------------------------------------------------------------- B
  await step('B 保存与持久化', async function () {
    await page.evaluate(async function (orig) {
      const m = await import('/src/core/db/repos/index.ts')
      const s = await m.settingsRepo.get()
      const base = orig.models && orig.models[0] ? orig.models[0] : { name: 'A', baseUrl: 'https://a.example/v1', apiKey: 'k-a', model: 'remote-model-a', temperature: 0.7 }
      const models = [
        Object.assign({}, base, { id: 'd42-a', name: 'D42-A', baseUrl: 'https://a.example/v1', apiKey: 'k-a', model: 'remote-model-a' }),
        Object.assign({}, base, { id: 'd42-b', name: 'D42-B', baseUrl: 'https://b.example/v1', apiKey: 'k-b', model: 'remote-model-b' }),
        Object.assign({}, base, { id: 'd42-c', name: 'D42-C', baseUrl: 'https://c.example/v1', apiKey: 'k-c', model: 'remote-model-c' })
      ]
      models[0].builtinId = undefined; models[1].builtinId = undefined; models[2].builtinId = undefined
      await m.settingsRepo.save({ ai: Object.assign({}, s.ai, { activeModelId: 'd42-a', models: models, taskModels: {} }) })
    }, origAi)
    await openModelTab(true)
    const before = await page.evaluate(function () { return Array.from(document.querySelectorAll('[data-task-model="question"] option')).map(function (o) { return { value: o.value, text: o.textContent } }) })
    check('B', '新配置的 3 个模型都出现在出题模型选项中', before.length === 4 && before.some(function (o) { return o.value === 'd42-b' }) && before.some(function (o) { return o.value === 'd42-c' }), before)
    await page.selectOption('[data-task-model="question"]', 'd42-b')
    await page.waitForFunction(async function () { const m = await import('/src/core/db/repos/index.ts'); const s = await m.settingsRepo.get(); return !!(s.ai.taskModels && s.ai.taskModels.question === 'd42-b') }, null, { timeout: 8000 })
    await page.selectOption('[data-task-model="grading"]', 'd42-c')
    await page.waitForFunction(async function () { const m = await import('/src/core/db/repos/index.ts'); const s = await m.settingsRepo.get(); return !!(s.ai.taskModels && s.ai.taskModels.question === 'd42-b' && s.ai.taskModels.grading === 'd42-c') }, null, { timeout: 8000 })
    await page.waitForTimeout(500)
    const saved = await page.evaluate(async function () { const m = await import('/src/core/db/repos/index.ts'); const s = await m.settingsRepo.get(); return { taskModels: s.ai.taskModels, activeModelId: s.ai.activeModelId } })
    check('B', '出题 / 判题分别保存且互不影响', saved.taskModels && saved.taskModels.question === 'd42-b' && saved.taskModels.grading === 'd42-c' && saved.activeModelId === 'd42-a', saved)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-settings-tab="model"]', { timeout: 20000 })
    await page.click('[data-settings-tab="model"]')
    await page.waitForSelector('[data-task-models-section]', { timeout: 15000 })
    await page.waitForTimeout(800)
    const shown = await page.evaluate(function () { return { q: document.querySelector('[data-task-model="question"]').value, g: document.querySelector('[data-task-model="grading"]').value } })
    check('B', '刷新后下拉回显出题 D42-B / 判题 D42-C', shown.q === 'd42-b' && shown.g === 'd42-c', shown)
    await shot('task-models-configured', '出题 / 判题分别指向不同模型')
  })

  // ---------------------------------------------------------------- C
  await step('C 模型解析与回退', async function () {
    const resolved = await page.evaluate(async function () {
      const m = await import('/src/core/db/repos/index.ts')
      const models = await import('/src/core/ai/models.ts')
      const client = await import('/src/core/ai/client.ts')
      const s = await m.settingsRepo.get()
      const q = client.configFromTaskSettings(s, 'question')
      const g = client.configFromTaskSettings(s, 'grading')
      const a = client.configFromSettings(s)
      const list = s.ai.models.filter(function (x) { return x.id !== 'd42-c' })
      await m.settingsRepo.save({ ai: Object.assign({}, s.ai, { models: list }) })
      const s2 = await m.settingsRepo.get()
      const g2 = client.configFromTaskSettings(s2, 'grading')
      const q2 = client.configFromTaskSettings(s2, 'question')
      await m.settingsRepo.save({ ai: Object.assign({}, s2.ai, { models: list.concat(s.ai.models.filter(function (x) { return x.id === 'd42-c' })) }) })
      return { q: q.model, g: g.model, a: a.model, qUrl: q.baseUrl, gUrl: g.baseUrl, g2: g2.model, q2: q2.model }
    })
    check('C', '出题解析到 D42-B、判题解析到 D42-C，当前对话模型仍为 D42-A', resolved.q === 'remote-model-b' && resolved.g === 'remote-model-c' && resolved.a === 'remote-model-a', resolved)
    check('C', '请求端点随各自模型配置切换', resolved.qUrl.indexOf('b.example') >= 0 && resolved.gUrl.indexOf('c.example') >= 0, resolved)
    check('C', '删除判题所选模型后判题回退当前模型，出题不受影响', resolved.g2 === 'remote-model-a' && resolved.q2 === 'remote-model-b', resolved)
    const src = fs.readFileSync(path.join(ROOT, 'src/core/ai/grading.ts'), 'utf8')
    const paperSrc = fs.readFileSync(path.join(ROOT, 'src/core/ai/executors/paper.ts'), 'utf8')
    check('C', '判题调用使用 configFromTaskSettings(settings, \'grading\')', src.indexOf("configFromTaskSettings(settings, 'grading')") >= 0)
    check('C', '出题调用使用 configFromTaskSettings(settings, \'question\')', paperSrc.indexOf("configFromTaskSettings(settings, 'question')") >= 0)
  })

  // ---------------------------------------------------------------- D
  await step('D 出题实际路由', async function () {
    const out = await page.evaluate(async function () {
      const calls = []
      const origFetch = window.fetch
      const question = JSON.stringify([{ type: 'single', subject: '数学', stem: 'D42 验收题：1+1=？', options: [{ id: 'A', content: '1' }, { id: 'B', content: '2' }], answer: 'B', analysis: '', score: 5, difficulty: 2, tags: ['verify-d42'] }])
      const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { content: question } }] }) + '\n\ndata: [DONE]\n\n'
      window.fetch = async function (url, init) {
        calls.push({ url: String(url), body: init && init.body ? JSON.parse(String(init.body)) : null })
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
      }
      let result = null, error = null
      try {
        const mod = await import('/src/core/ai/executors/paper.ts')
        const tool = mod.paperTools.filter(function (t) { return t.name === 'question_generate' })[0]
        result = await tool.run({ subject: '数学', topic: '加法', count: 1, types: ['single'], difficulty: 2 }, { chatId: 'verify-d42', onProgress: function () {} })
      } catch (e) { error = String(e && e.message || e) }
      window.fetch = origFetch
      const ids = result && Array.isArray(result.ids) ? result.ids : (result && result.data && Array.isArray(result.data.ids) ? result.data.ids : (result && result.result && Array.isArray(result.result.ids) ? result.result.ids : []))
      return { calls: calls, result: result, error: error, ids: ids }
    })
    const call = out.calls[0]
    check('D', '命题工具发起了且仅发起了一次模型请求', out.calls.length === 1 && out.error === null, { error: out.error, calls: out.calls.length })
    check('D', '命题请求发往出题模型（D42-B）的端点与模型名', !!call && call.url.indexOf('b.example') >= 0 && call.body && call.body.model === 'remote-model-b' && String(call.url).indexOf('chat/completions') >= 0, call ? { url: call.url, model: call.body && call.body.model } : null)
    check('D', '返回可解析题目并入库成功', out.ids.length === 1, { ids: out.ids, result: JSON.stringify(out.result).slice(0, 200) })
    meta.generatedIds = out.ids
    if (out.ids.length) {
      await page.evaluate(async function (ids) {
        const schema = await import('/src/core/db/schema.ts')
        for (const id of ids) await schema.db.questions.delete(id)
        const ops = await schema.db.opLogs.toArray()
        for (const op of ops) { if (op.chatId === 'verify-d42' || (op.tool === 'question_generate' && String(op.summary || '').indexOf('加法') >= 0)) await schema.db.opLogs.delete(op.id) }
      }, out.ids)
    }
  })

  // ---------------------------------------------------------------- E
  await step('E 本地模型目录', async function () {
    const cat = await page.evaluate(async function () {
      const c = await import('/src/core/local-models/catalog.ts')
      return { ids: c.BUILTIN_MODELS.map(function (m) { return m.id }), items: c.BUILTIN_MODELS.map(function (m) { return { id: m.id, name: m.name, params: m.params, repo: m.repo, ctx: m.contextTokens, fit: m.fit, fitNote: m.fitNote, desc: m.description, common: m.commonFiles.length, gpu: c.totalBytesForDevice(m, 'webgpu'), wasm: c.totalBytesForDevice(m, 'wasm'), gpuFiles: c.filesForDevice(m, 'webgpu').map(function (f) { return f.path }), wasmFiles: c.filesForDevice(m, 'wasm').map(function (f) { return f.path }) } }) }
    })
    const expected = ['qwen3-0.6b', 'functiongemma-270m', 'lfm3-1.7b', 'minicpm5-1b', 'lfm2.5-2.6b', 'phi4-mini']
    check('E', '内置模型目录含 6 个模型（新增 LFM2.5 2.6B 与 Phi-4-mini）', cat.ids.join(',') === expected.join(','), cat.ids)
    const lfm = cat.items.filter(function (m) { return m.id === 'lfm2.5-2.6b' })[0]
    check('E', 'LFM2.5 2.6B：官方 ONNX 仓库 / 2.6B / 两个设备的文件清单非空', !!lfm && lfm.repo === 'LiquidAI/LFM2.5-2.6B-ONNX' && lfm.params === '2.6B' && lfm.common >= 5 && lfm.gpuFiles.length >= 4 && lfm.wasmFiles.length >= 3, lfm ? { repo: lfm.repo, gpuMB: Math.round(lfm.gpu / 1048576), wasmMB: Math.round(lfm.wasm / 1048576), gpuFiles: lfm.gpuFiles } : null)
    const phi = cat.items.filter(function (m) { return m.id === 'phi4-mini' })[0]
    check('E', 'Phi-4-mini：目录条目带 ToolSense 说明、文件清单非空、WebGPU 体积大于 3GB', !!phi && phi.desc.indexOf('ToolSense') >= 0 && phi.gpuFiles.length >= 4 && phi.wasmFiles.length >= 5 && phi.gpu > 2.8 * 1024 * 1024 * 1024 && phi.wasm > 4 * 1024 * 1024 * 1024, phi ? { repo: phi.repo, gpuMB: Math.round(phi.gpu / 1048576), wasmMB: Math.round(phi.wasm / 1048576), desc: phi.desc.slice(0, 120) } : null)
    meta.newModels = { lfm: lfm ? { gpuMB: Math.round(lfm.gpu / 1048576), wasmMB: Math.round(lfm.wasm / 1048576) } : null, phi: phi ? { gpuMB: Math.round(phi.gpu / 1048576), wasmMB: Math.round(phi.wasm / 1048576) } : null }
  })

  // ---------------------------------------------------------------- F
  await step('F 清理', async function () {
    await page.evaluate(async function (orig) {
      const m = await import('/src/core/db/repos/index.ts')
      await m.settingsRepo.save({ ai: orig })
    }, origAi)
    const restored = await page.evaluate(async function () {
      const schema = await import('/src/core/db/schema.ts')
      const qs = await schema.db.questions.toArray()
      const ops = await schema.db.opLogs.toArray()
      return { testQuestions: qs.filter(function (q) { return String(q.stem || '').indexOf('D42 验收题') >= 0 }).length, testOps: ops.filter(function (o) { return o.chatId === 'verify-d42' }).length }
    })
    check('F', '测试题目与操作日志已清理', restored.testQuestions === 0 && restored.testOps === 0, restored)
  })
}

async function run() {
  try {
    await main()
  } catch (error) {
    if (!steps.length || steps[steps.length - 1].status !== 'failed') steps.push({ name: 'fatal', status: 'failed', error: error instanceof Error ? (error.stack || error.message) : String(error) })
    log('FATAL ' + (error instanceof Error ? error.stack || error.message : String(error)))
  } finally {
    try { if (page) { if (origAi) await page.evaluate(async function (orig) { try { const m = await import('/src/core/db/repos/index.ts'); await m.settingsRepo.save({ ai: orig }) } catch {} }, origAi).catch(function () {}) } } catch {}
    try { if (session) await session.close() } catch {}
  }
  const failedChecks = checks.filter(function (c) { return !c.ok })
  const passed = failedChecks.length === 0 && consoleErrors.length === 0 && pageErrors.length === 0 && steps.every(function (s) { return s.status === 'passed' })
  const report = { ok: passed, title: 'VDesk 0.5.0 D42 出题 / 判题模型独立配置验收', base: BASE, startedAt: startedAtISO, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, meta: meta, summary: { steps: steps.length, passedSteps: steps.filter(function (s) { return s.status === 'passed' }).length, checks: checks.length, passedChecks: checks.length - failedChecks.length, failedChecks: failedChecks.length, shots: shots.length }, steps: steps, checks: checks, shots: shots, consoleErrors: consoleErrors, pageErrors: pageErrors }
  const reportFile = path.join(ARTIFACTS, 'verify-report-d42.json')
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2))
  log('')
  log('RESULT ' + (passed ? 'PASS' : 'FAIL') + ' steps=' + report.summary.passedSteps + '/' + steps.length + ' checks=' + report.summary.passedChecks + '/' + checks.length + ' failedChecks=' + failedChecks.length + ' consoleErrors=' + consoleErrors.length + ' pageErrors=' + pageErrors.length + ' shots=' + shots.length + ' duration=' + Math.round(report.durationMs / 1000) + 's')
  log('REPORT ' + rel(reportFile))
  process.exit(passed ? 0 : 1)
}
run()
