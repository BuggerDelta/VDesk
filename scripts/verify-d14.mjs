#!/usr/bin/env node
/**
 * VDesk D14 验收脚本 —— 示例数据与交付物：
 *   1) 全新浏览器首次打开桌面：出现「第一次使用？先载入一套示例数据」引导条
 *   2) 一键载入：桌面统计立即更新为试卷 1 / 错题 2，引导条消失
 *   3) 示例数据可浏览：试卷页 5 题、错题本 2 道、笔记 2 条示例、资料夹「第三章 函数」
 *   4) 设置页示例入口显示已载入，并从设置页导出「示例备份」artifacts/demo/vdesk-demo.vdesk.json
 *   5) 重复载入幂等：不会重复插入数据
 *   6) 清除示例数据：只删除 demo-* 记录，桌面重新出现引导条，零控制台错误
 *
 * 真实浏览器 + 全新临时 profile（IndexedDB 为空，保证「首次使用」路径）。
 * 不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 *
 * 用法：
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d14.mjs
 *   VDESK_HEADED=1 node scripts/verify-d14.mjs
 *
 * 产物：artifacts/verify-report-d14.json、artifacts/d14-*.png、artifacts/demo/vdesk-demo.vdesk.json
 * 退出码：0 = 全部通过且无意外控制台错误；1 = 失败；2 = 浏览器启动失败。
 */
import path from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { launchBrowser, DEFAULT_CHROME } from './lib/launch.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const FAILURES = path.join(ARTIFACTS, 'failures')
const TMP_DIR = path.join(ARTIFACTS, 'tmp')
const DEMO_DIR = path.join(ARTIFACTS, 'demo')
for (const dir of [ARTIFACTS, FAILURES, TMP_DIR, DEMO_DIR]) mkdirSync(dir, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const VIEWPORT = { width: 1440, height: 900 }
const HEADED = process.env.VDESK_HEADED === '1'
const CHROME = DEFAULT_CHROME
const DEMO_BACKUP = path.join(DEMO_DIR, 'vdesk-demo.vdesk.json')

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

async function bodyText() {
  return page.evaluate(() => document.body.innerText || document.body.textContent || '')
}

/** 正文 + 输入框/文本域的值（试卷标题等常常只存在于 input.value） */
async function pageText() {
  return page.evaluate(() => {
    const values = [...document.querySelectorAll('input, textarea, select')]
      .map((el) => (typeof el.value === 'string' ? el.value : ''))
      .filter(Boolean)
    return (document.body.innerText || '') + '\n' + values.join('\n')
  })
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
      await page.screenshot({ path: path.join(FAILURES, 'd14-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd14-' + slug(name) + '.json'),
        JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), body: (await bodyText()).slice(0, 4000) }, null, 2),
      )
    } catch {
      /* 失败诊断尽力而为 */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

/* --------------------------- 数据工具 --------------------------- */

/** 读取与本功能相关的表计数 + 示例记录是否在库 */
async function dbCounts() {
  return page.evaluate(async () => {
    const { db } = await import('/src/core/db/schema.ts')
    const [papers, questions, wrong, notes, plans, attempts] = await Promise.all([
      db.papers.count(),
      db.questions.count(),
      db.wrongItems.count(),
      db.notes.count(),
      db.plans.count(),
      db.attempts.count(),
    ])
    const demoPaper = await db.papers.get('demo-paper-1')
    const demoNotes = await db.notes.bulkGet(['demo-note-1', 'demo-note-2'])
    const demoFolder = await db.nodes.get('demo-folder-ch3')
    const recent = (await db.kv.get('recentOpened'))?.value ?? []
    return {
      papers,
      questions,
      wrong,
      notes,
      plans,
      attempts,
      demoPaper: !!demoPaper,
      demoNotes: demoNotes.filter(Boolean).length,
      demoFolder: !!demoFolder,
      recentIds: Array.isArray(recent) ? recent.map((item) => item.id) : [],
    }
  })
}

async function loadDemoViaApi() {
  return page.evaluate(async () => {
    const mod = await import('/src/core/demo/index.ts')
    const result = await mod.loadDemoData()
    return result
  })
}

async function clearDemoViaApi() {
  return page.evaluate(async () => {
    const mod = await import('/src/core/demo/index.ts')
    await mod.clearDemoData()
    return true
  })
}

/** 读取桌面 6 个统计磁贴：{ '试卷袋': '1', ... } */
async function deskTiles() {
  return page.evaluate(() => {
    const labels = ['资料夹', '试卷袋', '错题本', '笔记本', '今日计划', '学习概览']
    const out = {}
    document.querySelectorAll('section button').forEach((button) => {
      const statEl = button.querySelector('.text-2xl')
      if (!statEl) return
      const label = labels.find((name) => (button.innerText || '').includes(name))
      if (!label) return
      out[label] = (statEl.textContent || '').trim()
    })
    return out
  })
}

async function gotoDesktop() {
  await page.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(900)
}

/* ------------------------------- 步骤 ------------------------------- */

let baseline = null

async function firstUseBanner(stepName) {
  await step('首次打开：出现示例数据引导条', async () => {
    await gotoDesktop()
    await waitVisible(page.locator('[data-demo-banner]'), 20000, '桌面示例数据引导条')
    const text = await bodyText()
    check(stepName, '引导条文案正确', text.includes('第一次使用？先载入一套示例数据'), text.slice(0, 60))
    check(stepName, '引导条含一键载入按钮', (await page.locator('[data-demo-desktop-load]').count()) === 1)
    baseline = await dbCounts()
    meta.baseline = baseline
    check(stepName, '全新 profile 中还没有示例试卷', baseline.demoPaper === false, baseline.demoPaper)
    check(stepName, '初始试卷数为 0', baseline.papers === 0, baseline.papers)
    check(stepName, '无错误兜底页', (await page.locator('[data-crash-fallback]').count()) === 0)
    await shot('d14-01-first-use.png', '首次打开：示例数据引导条')
  })
}

async function loadFromDesktop(stepName) {
  await step('一键载入示例数据（桌面）', async () => {
    await page.locator('[data-demo-desktop-load]').click()
    await page.waitForFunction(() => !document.querySelector('[data-demo-banner]'), null, { timeout: 20000 })
    // liveQuery 刷新与 toast 渲染都晚于引导条消失，分别等待目标文案出现
    let toastOk = true
    try {
      await page.waitForFunction(
        () => (document.body.innerText || '').includes('示例数据已载入'),
        null,
        { timeout: 10000 },
      )
    } catch {
      toastOk = false
    }
    const toastText = await page.evaluate(() => document.body.innerText || '')
    check(stepName, '出现载入成功提示', toastOk, toastText.slice(0, 80))
    let tiles = {}
    for (let attempt = 0; attempt < 40; attempt += 1) {
      tiles = await deskTiles()
      if (tiles['试卷袋'] === '1' && tiles['错题本'] === '2') break
      await page.waitForTimeout(200)
    }

    const after = await dbCounts()
    meta.afterLoad = after
    check(stepName, '试卷数 = 基线 + 1', after.papers === baseline.papers + 1, after.papers + ' vs ' + (baseline.papers + 1))
    check(stepName, '题目数 = 基线 + 5', after.questions === baseline.questions + 5, after.questions + ' vs ' + (baseline.questions + 5))
    check(stepName, '错题数 = 基线 + 2', after.wrong === baseline.wrong + 2, after.wrong + ' vs ' + (baseline.wrong + 2))
    check(stepName, '笔记数 = 基线 + 2', after.notes === baseline.notes + 2, after.notes + ' vs ' + (baseline.notes + 2))
    check(stepName, '计划数 = 基线 + 2', after.plans === baseline.plans + 2, after.plans + ' vs ' + (baseline.plans + 2))
    check(stepName, '作答记录 = 基线 + 1', after.attempts === baseline.attempts + 1, after.attempts + ' vs ' + (baseline.attempts + 1))
    check(stepName, '示例试卷与笔记到位', after.demoPaper === true && after.demoNotes === 2, { paper: after.demoPaper, notes: after.demoNotes })
    check(stepName, '示例资料夹到位', after.demoFolder === true)

    check(stepName, '桌面统计更新：试卷 1 份', tiles['试卷袋'] === '1', tiles['试卷袋'])
    check(stepName, '桌面统计更新：错题 2 道', tiles['错题本'] === '2', tiles['错题本'])
    check(stepName, '引导条已消失', (await page.locator('[data-demo-banner]').count()) === 0)
    await shot('d14-02-desktop-loaded.png', '一键载入后：桌面统计已更新')
  })
}

async function browseDemoContent(stepName) {
  await step('示例内容可浏览：试卷 / 错题 / 笔记 / 资料夹', async () => {
    await page.goto(BASE + '/#/paper/demo-paper-1', { waitUntil: 'domcontentloaded' })
    await waitVisible(page.locator('[data-paper-stats]'), 20000, '试卷编辑页题目统计')
    const paperText = await pageText()
    check(stepName, '试卷页显示示例试卷标题', paperText.includes('第三章 函数单元测验（示例）'), '')
    check(stepName, '试卷页统计为 5 题', (await page.locator('[data-paper-stats]').innerText()).includes('5'), await page.locator('[data-paper-stats]').innerText())
    check(stepName, '试卷页无错误兜底', (await page.locator('[data-crash-fallback]').count()) === 0)
    await shot('d14-03-paper-demo.png', '示例试卷：5 道题')

    await page.goto(BASE + '/#/wrong', { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1000)
    const wrongText = await pageText()
    check(stepName, '错题本显示示例错题（函数）', wrongText.includes('函数'), wrongText.slice(0, 120))
    check(stepName, '错题本有统计数字', (await page.locator('[data-wrong-stat]').count()) > 0)
    await shot('d14-04-wrong-demo.png', '示例错题：2 道')

    await page.goto(BASE + '/#/note', { waitUntil: 'domcontentloaded' })
    await waitVisible(page.locator('[data-note-id]'), 20000, '笔记列表')
    await page.waitForTimeout(600)
    const noteCount = await page.locator('[data-note-id]').count()
    check(stepName, '笔记列表包含示例笔记', noteCount >= 3, noteCount + ' 条')
    const noteText = await pageText()
    check(stepName, '示例笔记标题可见', noteText.includes('函数与导数复习（示例）'), '')
    await shot('d14-05-note-demo.png', '示例笔记：BBCode 公式 / 表格 / 引用')

    await page.goto(BASE + '/#/resource?folder=demo-folder-ch3', { waitUntil: 'domcontentloaded' })
    await waitVisible(page.locator('[data-file-explorer]'), 20000, '资料夹页面')
    await page.waitForTimeout(800)
    const resText = await pageText()
    check(stepName, '资料夹显示「第三章 函数」与示例文本', resText.includes('第三章 函数') && resText.includes('函数速记.txt'), resText.slice(0, 120))
    await shot('d14-06-resource-demo.png', '示例资料：数学 / 第三章 函数 / 函数速记.txt')
  })
}

async function settingsAndBackup(stepName) {
  await step('设置页示例入口与示例备份导出', async () => {
    await page.goto(BASE + '/#/settings', { waitUntil: 'domcontentloaded' })
    await waitVisible(page.locator('[data-backup-section="main"]'), 20000, '数据与备份区块')
    await waitVisible(page.locator('[data-demo-section="settings"]'), 20000, '示例数据区块')
    await page.locator('[data-demo-section="settings"]').scrollIntoViewIfNeeded()
    await page.waitForTimeout(400)
    check(stepName, '示例入口显示已载入', (await page.locator('[data-demo-state]').getAttribute('data-demo-state')) === 'loaded')
    const demoBtn = page.locator('[data-demo-load="settings"]')
    check(stepName, '已载入后按钮禁用', await demoBtn.isDisabled())
    check(stepName, '按钮文案变为已载入', (await demoBtn.innerText()).includes('已载入'), await demoBtn.innerText())
    check(stepName, '已载入后出现清除示例数据入口', (await page.locator('[data-demo-clear="settings"]').count()) === 1)
    await shot('d14-07-settings-demo.png', '设置页：示例数据已载入 + 备份入口')

    await waitVisible(page.locator('[data-backup-stats="ready"]'), 20000, '备份统计就绪')
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      page.locator('button[aria-label="导出 JSON 备份"]').click(),
    ])
    await download.saveAs(DEMO_BACKUP)
    const parsed = JSON.parse(readFileSync(DEMO_BACKUP, 'utf8'))
    meta.demoBackup = {
      file: rel(DEMO_BACKUP),
      format: parsed.format,
      version: parsed.version,
      counts: parsed.counts,
      size: readFileSync(DEMO_BACKUP).length,
    }
    check(stepName, '示例备份已生成', readFileSync(DEMO_BACKUP).length > 1000, rel(DEMO_BACKUP))
    check(stepName, '备份格式为 vdesk-backup', parsed.format === 'vdesk-backup', parsed.format)
    check(stepName, '备份含示例试卷 1 份', parsed.counts.papers === 1, parsed.counts.papers)
    check(stepName, '备份含示例题目 5 道', parsed.counts.questions === 5, parsed.counts.questions)
    check(stepName, '备份含示例笔记', (parsed.data.notes || []).some((n) => n.id === 'demo-note-1'), parsed.counts.notes)
    check(stepName, '备份含示例错题 2 道', parsed.counts.wrongItems === 2, parsed.counts.wrongItems)
    await shot('d14-08-export-demo-backup.png', '导出示例备份（artifacts/demo/vdesk-demo.vdesk.json）')
  })
}

async function idempotent(stepName) {
  await step('重复载入示例数据幂等', async () => {
    const before = await dbCounts()
    const result = await loadDemoViaApi()
    const after = await dbCounts()
    meta.idempotent = { before, after, result }
    check(stepName, '重复载入后试卷数不变', after.papers === before.papers, after.papers + ' vs ' + before.papers)
    check(stepName, '重复载入后题目数不变', after.questions === before.questions, after.questions + ' vs ' + before.questions)
    check(stepName, '重复载入后笔记数不变', after.notes === before.notes, after.notes + ' vs ' + before.notes)
    check(stepName, '重复载入后错题数不变', after.wrong === before.wrong, after.wrong + ' vs ' + before.wrong)
    check(stepName, '重复载入后计划数不变', after.plans === before.plans, after.plans + ' vs ' + before.plans)
    check(stepName, 'loadDemoData 返回统计', result && result.questions === 5, result)
  })
}

async function cleanupDemo(stepName) {
  await step('清除示例数据并恢复初始状态', async () => {
    await page.goto(BASE + '/#/settings', { waitUntil: 'domcontentloaded' })
    await waitVisible(page.locator('[data-demo-clear="settings"]'), 20000, '清除示例数据按钮')
    await page.locator('[data-demo-clear="settings"]').click()
    const dialog = page.locator('[role="dialog"]').first()
    await waitVisible(dialog, 8000, '清除示例数据确认框')
    await dialog.getByRole('button', { name: '清除示例数据' }).click()
    await page.waitForFunction(
      () => document.querySelector('[data-demo-state]')?.getAttribute('data-demo-state') === 'none',
      null,
      { timeout: 20000 },
    )
    const after = await dbCounts()
    meta.afterClear = after
    check(stepName, '示例试卷已删除', after.demoPaper === false)
    check(stepName, '试卷数回到基线', after.papers === baseline.papers, after.papers + ' vs ' + baseline.papers)
    check(stepName, '题目数回到基线', after.questions === baseline.questions, after.questions + ' vs ' + baseline.questions)
    check(stepName, '错题数回到基线', after.wrong === baseline.wrong, after.wrong + ' vs ' + baseline.wrong)
    check(stepName, '笔记数回到基线', after.notes === baseline.notes, after.notes + ' vs ' + baseline.notes)
    check(stepName, '计划数回到基线', after.plans === baseline.plans, after.plans + ' vs ' + baseline.plans)
    check(stepName, '最近打开不再包含示例记录', !after.recentIds.includes('demo-paper-1'), after.recentIds)

    await gotoDesktop()
    await waitVisible(page.locator('[data-demo-banner]'), 20000, '清除后重新出现的示例数据引导条')
    check(stepName, '清除后桌面重新出现引导条', (await page.locator('[data-demo-banner]').count()) === 1)
    check(stepName, '无错误兜底页', (await page.locator('[data-crash-fallback]').count()) === 0)
    await shot('d14-09-cleared.png', '清除示例数据后：恢复首次使用引导条')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d14',
    mode: 'browser',
    ok,
    phase,
    scope: ['demo-data', 'demo-backup', 'first-use-guide', 'idempotent', 'cleanup'],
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
  const file = path.join(ARTIFACTS, 'verify-report-d14.json')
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
  process.exit(code)
}

async function main() {
  try {
    session = await launchBrowser({
      chromePath: CHROME,
      headless: !HEADED,
      viewport: VIEWPORT,
      tmpDir: path.join(TMP_DIR, 'd14-profile'),
    })
    page = session.page
    browserVersion = session.browserInfo ? session.browserInfo.version : null
    meta.launchMode = session.mode
    meta.demoBackupFile = rel(DEMO_BACKUP)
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
    const launchError = String(err && err.message ? err.message : err)
    log('浏览器启动失败：' + launchError)
    await writeReport(false, 'launch', launchError)
    await shutdown(2)
  }

  try {
    await firstUseBanner('首次使用引导')
    await loadFromDesktop('一键载入示例数据')
    await browseDemoContent('示例内容浏览')
    await settingsAndBackup('设置页与示例备份')
    await idempotent('重复载入幂等')
    await cleanupDemo('清除示例数据')
  } catch (err) {
    try {
      await clearDemoViaApi()
    } catch {
      /* 清理尽力而为 */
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
    await clearDemoViaApi()
  } catch {
    /* ignore */
  }
  await writeReport(false, 'fatal', String(err && err.message ? err.message : err))
  await shutdown(1)
})
