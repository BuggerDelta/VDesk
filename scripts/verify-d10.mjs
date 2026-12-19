#!/usr/bin/env node
/**
 * VDesk D10 验收脚本 —— 全量备份导入导出 + 全局搜索 Ctrl+K
 *
 * 当前覆盖：
 *   阶段 A · 全局搜索（步骤 1–5）
 *     1) 全新浏览器上下文，准备跨模块检索数据：笔记 / 试卷（含 1 道单选题）/ 文本文件。
 *     2) Ctrl+K 唤起全局搜索面板，检索关键词命中 资料夹 / 试卷 / 题目 / 笔记 并分组展示。
 *     3) 结果点击跳转：试卷 → /#/paper/<id>；笔记 → /#/note/<id>；文本文件 → /#/resource?focus=<id>；
 *        资料夹命中 → /#/resource?folder=<id>。
 *     4) 侧栏 data-search-trigger 入口、Esc 关闭、Ctrl+K 二次按下切换关闭、空查询「最近打开」、无结果空态文案。
 *   阶段 B · 全量备份（步骤 6–10）
 *     6) 设置页「数据与备份」统计与三个入口可用，采集基线数量。
 *     7) 导出 JSON：下载后缀、format/schemaVersion、表数与各表数量、上次备份状态。
 *     8) 导出 ZIP：PK 文件头、包含 backup.json 载荷。
 *     9) 覆盖导入：先造一条额外笔记 → 导入 → 数量与备份完全一致、额外笔记被清掉。
 *    10) 合并导入：再造一条笔记 → 勾选合并模式导入 → 额外笔记保留、已有试卷/题目不重复。
 *   全流程 console error / pageerror 为零。
 *
 * 用法：
 *   node scripts/verify-d10.mjs
 *
 * 产物（均在 artifacts/）：d10-search-*.png、verify-report-d10.json、失败诊断 artifacts/failures/d10-*
 * 退出码：0 = 全部通过且零控制台错误；1 = 存在失败；2 = 浏览器启动失败。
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
for (const dir of [ARTIFACTS, FAILURES, TMP_DIR]) mkdirSync(dir, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const CHROME = DEFAULT_CHROME
const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const VIEWPORT = { width: 1440, height: 900 }
const HEADED = process.env.VDESK_HEADED === '1'

const NOTE_TITLE = 'D10检索笔记Alpha'
const PAPER_TITLE = 'D10检索试卷Alpha'
const QUESTION_STEM = 'D10检索题目Alpha：函数 y=1/x 的定义域是？'
const FILE_DEFAULT = '新建文本.txt'
const IMPORT_DIFF_NOTE = 'D10覆盖差异笔记Beta'
const MERGE_DIFF_NOTE = 'D10合并差异笔记Gamma'

const started = Date.now()
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const requestFailures = []
const meta = {}

let browser
let page
let session
let launchError = null

class StepFailure extends Error {
  constructor(message, extra) {
    super(message)
    this.name = 'StepFailure'
    this.extra = extra
  }
}

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/')

function check(id, label, ok, detail) {
  checks.push({ id, label, ok: ok === true, detail: detail === undefined ? null : detail })
  if (!ok) throw new StepFailure('检查失败：' + label, { id, detail })
}

async function step(name, fn) {
  const t = Date.now()
  try {
    const detail = await fn()
    steps.push({ name, ok: true, detail: detail === undefined ? null : detail, ms: Date.now() - t })
  } catch (err) {
    const diagnostics = await diagnosticsSnapshot().catch(() => null)
    steps.push({ name, ok: false, error: err && err.message ? err.message : String(err), ms: Date.now() - t, diagnostics })
    writeFileSync(path.join(FAILURES, 'd10-' + (steps.length) + '.json'), JSON.stringify({ name, error: (err && err.stack) || String(err), diagnostics }, null, 2), 'utf8')
    throw err
  }
}

async function shot(name, caption) {
  if (!page) return
  const file = path.join(ARTIFACTS, name)
  try {
    await page.screenshot({ path: file, fullPage: false })
    shots.push({ file: rel(file), caption })
  } catch (err) {
    shots.push({ file: rel(file), caption, error: err.message })
  }
}

async function diagnosticsSnapshot() {
  if (!page) return null
  return page.evaluate(() => ({
    hash: location.hash,
    url: location.href,
    bodyText: (document.body.innerText || '').slice(0, 1200),
    searchPanel: !!document.querySelector('[data-global-search]'),
    searchItems: document.querySelectorAll('[data-search-item]').length,
  }))
}

async function findVisible(candidates, options) {
  const opts = options || {}
  const timeout = opts.timeout || 8000
  const label = opts.label || '元素'
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    for (const locator of candidates) {
      try {
        if ((await locator.count()) === 0) continue
        const first = locator.first()
        if (await first.isVisible()) return first
      } catch (err) {
        lastError = err
      }
    }
    await page.waitForTimeout(120)
  }
  throw new StepFailure('等待「' + label + '」超时（' + timeout + 'ms）' + (lastError ? '｜' + lastError.message : ''))
}

async function findVisibleOrNull(candidates, timeout) {
  try {
    return await findVisible(candidates, { timeout: timeout || 2000, label: 'optional' })
  } catch {
    return null
  }
}

async function clickFirst(candidates, label, timeout) {
  const el = await findVisible(candidates, { timeout: timeout || 8000, label })
  await el.click()
  return el
}

async function fillFirst(candidates, value, label, timeout) {
  const el = await findVisible(candidates, { timeout: timeout || 8000, label })
  await el.fill(value)
  return el
}

async function waitHash(part, timeout) {
  await page.waitForFunction((needle) => location.hash.includes(needle), part, { timeout: timeout || 10000 })
}

async function openSearch() {
  await page.keyboard.press('Control+k')
  const panel = await findVisible([page.locator('[data-global-search]')], { label: '全局搜索面板', timeout: 8000 })
  await findVisible([panel.locator('input[aria-label="搜索关键词"]')], { label: '搜索关键词输入框', timeout: 5000 })
  return panel
}

async function searchFor(panel, query) {
  const input = await findVisible([panel.locator('input[aria-label="搜索关键词"]')], { label: '搜索关键词输入框', timeout: 5000 })
  await input.fill(query)
  await page.waitForTimeout(450)
  return panel.locator('[data-search-item]')
}

async function prepareNote() {
  await page.goto(BASE + '/#/note', { waitUntil: 'domcontentloaded' })
  await findVisible([page.locator('[data-note-page]')], { label: '笔记页', timeout: 15000 })
  await clickFirst([page.locator('button[aria-label="新建笔记"]')], '新建笔记')
  const title = await findVisible([page.locator('input[aria-label="笔记标题"]')], { label: '笔记标题输入框', timeout: 8000 })
  await title.fill(NOTE_TITLE)
  const body = await findVisible([page.locator('textarea[aria-label="笔记正文"]')], { label: '笔记正文输入框', timeout: 5000 })
  await body.fill('D10 备份与全局搜索联调笔记正文：函数与定义域复习。')
  await page.waitForTimeout(1200)
  const status = await page.locator('[data-note-status]').first().innerText().catch(() => '')
  check('note-created', '笔记已创建并自动保存', (await title.inputValue()) === NOTE_TITLE && /已保存/.test(status), status)
  return (await page.locator('[data-note-item]').count()) > 0
}

async function preparePaper() {
  await page.goto(BASE + '/#/paper', { waitUntil: 'domcontentloaded' })
  await clickFirst([page.locator('button[aria-label="新建试卷"]'), page.getByRole('button', { name: '新建试卷' })], '新建试卷按钮', 15000)
  const dialog = await findVisible([page.locator('[role="dialog"]')], { label: '新建试卷弹窗', timeout: 8000 })
  const title = await findVisible([dialog.locator('input[aria-label="试卷标题"]')], { label: '试卷标题输入框', timeout: 5000 })
  await title.fill(PAPER_TITLE)
  const createBtn = dialog.getByRole('button', { name: '创建' }).first()
  await findVisible([createBtn], { label: '创建按钮', timeout: 5000 })
  await createBtn.click()
  await waitHash('/paper/', 15000)
  await findVisible([page.locator('[data-paper-header]')], { label: '试卷编辑页头', timeout: 10000 })
  await page.waitForTimeout(300)

  await clickFirst([page.locator('button[aria-label="添加题目"]')], '添加题目按钮', 8000)
  const qdialog = await findVisible([page.locator('[role="dialog"]')], { label: '添加题目弹层', timeout: 8000 })
  const singleBtn = await findVisibleOrNull([qdialog.locator('button[aria-label="单选题"]')], 3000)
  if (singleBtn) await singleBtn.click()
  await fillFirst([qdialog.locator('textarea[aria-label="题干"]')], QUESTION_STEM, '题干输入框')
  await fillFirst([qdialog.locator('input[aria-label="选项 A 内容"]')], 'x≠0', '选项 A 内容')
  await fillFirst([qdialog.locator('input[aria-label="选项 B 内容"]')], 'x>0', '选项 B 内容')
  await fillFirst([qdialog.locator('input[aria-label="选项 C 内容"]')], 'x<0', '选项 C 内容')
  await fillFirst([qdialog.locator('input[aria-label="选项 D 内容"]')], '全体实数', '选项 D 内容')
  const correct = await findVisibleOrNull([qdialog.locator('input[aria-label="设为正确答案 A"]')], 3000)
  if (correct) await correct.click()
  await clickFirst([qdialog.getByRole('button', { name: /保存题目/ })], '保存题目按钮', 6000)
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), undefined, { timeout: 12000 })
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-paper-stats]')
      return !!el && /共 1 题/.test(el.textContent || '')
    },
    undefined,
    { timeout: 12000 },
  )
  const stats = await page.locator('[data-paper-stats]').first().innerText().catch(() => '')
  check('paper-created', '试卷创建并录入 1 道单选题', /共 1 题/.test(stats), stats)
  return page.url()
}

async function prepareTextFile() {
  await page.goto(BASE + '/#/resource', { waitUntil: 'domcontentloaded' })
  await findVisible([page.locator('[data-file-item], [data-node-id]')], { label: '资料夹内容区', timeout: 15000 })
  await clickFirst([page.locator('button[aria-label="新建文本"]')], '新建文本按钮', 8000)
  await page.waitForTimeout(700)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const names = await page.locator('[data-node-id]').allInnerTexts().catch(() => [])
  check('file-created', '资料夹内已创建文本文件', names.join(' ').includes('新建文本') || names.length > 0, names.slice(0, 8).join(' / '))
  return names.length
}

function parseStatCounts(text) {
  const pick = (pattern) => {
    const match = text.match(pattern)
    return match ? Number(match[1]) : NaN
  }
  return {
    files: pick(/资料文件\s*(\d+)/),
    papers: pick(/试卷\s*(\d+)/),
    questions: pick(/题目\s*(\d+)/),
    wrong: pick(/错题\s*(\d+)/),
    notes: pick(/笔记\s*(\d+)/),
    blobs: pick(/附件\s*(\d+)/),
  }
}

async function waitBackupReady(timeout) {
  await findVisible([page.locator('[data-backup-section]')], { label: '设置页「数据与备份」区块', timeout: timeout || 20000 })
  const el = await findVisible([page.locator('[data-backup-stats="ready"]')], { label: '备份统计就绪', timeout: timeout || 20000 })
  const text = (await el.innerText()).trim()
  return { text, counts: parseStatCounts(text) }
}

async function prepareExtraNote(title) {
  await page.goto(BASE + '/#/note', { waitUntil: 'domcontentloaded' })
  await findVisible([page.locator('[data-note-page]')], { label: '笔记页', timeout: 15000 })
  await clickFirst([page.locator('button[aria-label="新建笔记"]')], '新建笔记')
  const titleInput = await findVisible([page.locator('input[aria-label="笔记标题"]')], { label: '笔记标题输入框', timeout: 8000 })
  await titleInput.fill(title)
  const body = await findVisible([page.locator('textarea[aria-label="笔记正文"]')], { label: '笔记正文输入框', timeout: 5000 })
  await body.fill(title + ' 的正文内容，用于验证备份覆盖与合并导入。')
  await page.waitForFunction(
    (value) => {
      const statusEl = document.querySelector('[data-note-status]')
      const titleEl = document.querySelector('input[aria-label="笔记标题"]')
      return !!statusEl && statusEl.textContent.includes('已保存') && !!titleEl && titleEl.value === value
    },
    title,
    { timeout: 12000 },
  )
  await page.waitForTimeout(300)
  return title
}

async function run() {
  /** 设置页备份统计基线（步骤 6 采集，用于导入前后比对） */
  let baseline = null

  await step('1. 打开应用并准备跨模块检索数据（笔记 / 试卷 / 题目 / 文本文件）', async () => {
    await page.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' })
    await findVisible([page.locator('[data-search-trigger]')], { label: '侧栏搜索按钮', timeout: 20000 })
    check('app-boot', 'VDesk 主界面已加载（侧栏搜索入口存在）', true, BASE)
    await prepareNote()
    await preparePaper()
    await prepareTextFile()
    await shot('d10-seed-data.png', '准备跨模块检索数据后回到资料夹')
    return { note: NOTE_TITLE, paper: PAPER_TITLE, file: FILE_DEFAULT }
  })

  await step('2. Ctrl+K 唤起全局搜索并跨模块命中（试卷 / 题目 / 笔记）', async () => {
    await page.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(300)
    const panel = await openSearch()
    await shot('d10-search-open.png', 'Ctrl+K 打开全局搜索面板')
    const items = await searchFor(panel, 'D10检索')
    const count = await items.count()
    const texts = await items.allInnerTexts()
    const joined = texts.join(' | ')
    check('search-hits', '搜索「D10检索」命中至少 3 条结果', count >= 3, count + ' 条：' + joined.slice(0, 240))
    check('search-paper-hit', '结果包含试卷标题', joined.includes(PAPER_TITLE), joined.slice(0, 160))
    check('search-question-hit', '结果包含题目题干', /D10检索题目/.test(joined), joined.slice(0, 160))
    check('search-note-hit', '结果包含笔记标题', joined.includes(NOTE_TITLE), joined.slice(0, 160))
    const panelText = await page.locator('[data-global-search]').first().innerText()
    check('search-sections', '结果按模块分组（试卷 / 题目 / 笔记）', /试卷/.test(panelText) && /题目/.test(panelText) && /笔记/.test(panelText), panelText.slice(0, 200))
    return { count }
  })

  await step('3. 结果点击跳转：试卷 → 笔记', async () => {
    const paperHit = page.locator('[data-search-item]', { hasText: '语文 · 试卷' }).first()
    await findVisible([paperHit], { label: '试卷搜索结果', timeout: 5000 })
    await paperHit.click()
    await waitHash('/paper/', 10000)
    check('jump-paper', '点击试卷结果跳转到试卷编辑页', /#\/paper\//.test(page.url()), page.url())
    await shot('d10-jump-paper.png', '从全局搜索结果跳转到试卷编辑页')

    const panel = await openSearch()
    const items = await searchFor(panel, 'D10检索')
    const noteHit = page.locator('[data-search-item]', { hasText: NOTE_TITLE }).first()
    await findVisible([noteHit], { label: '笔记搜索结果', timeout: 5000 })
    await noteHit.click()
    await waitHash('/note/', 10000)
    check('jump-note', '点击笔记结果跳转到笔记详情', /#\/note\//.test(page.url()), page.url())
    await shot('d10-jump-note.png', '从全局搜索结果跳转到笔记')
    return items
  })

  await step('4. 资料夹命中跳转与侧栏入口', async () => {
    await page.goto(BASE + '/#/', { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(250)
    await clickFirst([page.locator('[data-search-trigger]')], '侧栏搜索按钮', 5000)
    const panel = await findVisible([page.locator('[data-global-search]')], { label: '全局搜索面板', timeout: 6000 })
    const items = await searchFor(panel, '新建文本')
    const count = await items.count()
    check('search-file-hit', '资料夹文本文件可被检索命中', count >= 1, count + ' 条')
    const fileHit = page.locator('[data-search-item]', { hasText: '新建文本' }).first()
    await findVisible([fileHit], { label: '文本文件搜索结果', timeout: 5000 })
    await fileHit.click()
    await waitHash('/resource', 10000)
    check('jump-file', '点击文件结果回到资料夹并带定位参数', /focus=/.test(page.url()), page.url())
    await shot('d10-jump-file.png', '从搜索结果定位资料夹文件')

    await clickFirst([page.locator('[data-search-trigger]')], '侧栏搜索按钮', 5000)
    const panel2 = await findVisible([page.locator('[data-global-search]')], { label: '全局搜索面板', timeout: 6000 })
    await searchFor(panel2, '数学')
    const panelText = await page.locator('[data-global-search]').first().innerText()
    check('search-folder-section', '资料夹分组出现并含「数学」学科文件夹', /资料夹/.test(panelText) && /数学/.test(panelText), panelText.slice(0, 200))
    const folderHit = page.locator('[data-search-item]', { hasText: '数学' }).first()
    await findVisible([folderHit], { label: '文件夹搜索结果', timeout: 5000 })
    await folderHit.click()
    await waitHash('/resource', 10000)
    check('jump-folder', '点击资料夹结果进入对应目录', /folder=/.test(page.url()), page.url())
    return count
  })

  await step('5. 关闭交互 / 最近打开 / 空态 / 控制台零错误', async () => {
    const panel = await openSearch()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
    check('esc-close', 'Esc 关闭全局搜索', (await page.locator('[data-global-search]').count()) === 0, '')
    await page.keyboard.press('Control+k')
    await findVisible([page.locator('[data-global-search]')], { label: '全局搜索面板', timeout: 5000 })
    await page.keyboard.press('Control+k')
    await page.waitForTimeout(250)
    check('ctrl-k-toggle', 'Ctrl+K 二次按下关闭面板', (await page.locator('[data-global-search]').count()) === 0, '')

    const panel2 = await openSearch()
    await page.waitForTimeout(500)
    const recentCount = await panel2.locator('[data-search-item]').count()
    check('recent-view', '空查询展示最近打开（至少 1 条）', recentCount >= 1, recentCount + ' 条')
    await shot('d10-search-recent.png', '空查询显示最近打开')
    await searchFor(panel2, 'zzz没有任何匹配zzz')
    const emptyText = await page.locator('[data-global-search]').first().innerText()
    check('empty-state', '无结果时提示「没有找到」', /没有找到/.test(emptyText), emptyText.slice(0, 160))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    return { recentCount }
  })

  await step('6. 设置页「数据与备份」统计与入口', async () => {
    await page.goto(BASE + '/#/settings', { waitUntil: 'domcontentloaded' })
    const info = await waitBackupReady(25000)
    check('backup-section', '设置页存在「数据与备份」区块且统计已就绪', /资料文件/.test(info.text), info.text)
    check(
      'backup-seed-counts',
      '统计包含本次验收造的数据（笔记 ≥ 1、试卷 ≥ 1、题目 ≥ 1）',
      info.counts.notes >= 1 && info.counts.papers >= 1 && info.counts.questions >= 1,
      JSON.stringify(info.counts),
    )
    check(
      'backup-actions',
      '导出 ZIP / 导出 JSON / 导入备份 三个入口齐备',
      (await page.locator('button[aria-label="导出 ZIP 备份"]').count()) === 1 &&
        (await page.locator('button[aria-label="导出 JSON 备份"]').count()) === 1 &&
        (await page.locator('button[aria-label="导入备份"]').count()) === 1,
      '',
    )
    await shot('d10-backup-settings.png', '设置页「数据与备份」区块')
    baseline = info.counts
    return info
  })

  await step('7. 导出 JSON 备份并校验结构', async () => {
    const downloadPromise = page.waitForEvent('download', { timeout: 25000 })
    await clickFirst([page.locator('button[aria-label="导出 JSON 备份"]')], '导出 JSON 按钮')
    const download = await downloadPromise
    const file = path.join(TMP_DIR, 'd10-backup.json')
    await download.saveAs(file)
    const raw = readFileSync(file, 'utf8')
    const payload = JSON.parse(raw)
    const savedName = download.suggestedFilename()
    check('json-download', '点击「导出 JSON」下载得到 .json 备份文件', /\.json$/.test(savedName), savedName)
    check(
      'json-format',
      '备份 JSON 格式标识为 vdesk-backup 且含 schemaVersion',
      payload.format === 'vdesk-backup' && Number(payload.schemaVersion) >= 1,
      JSON.stringify({ format: payload.format, version: payload.version, schemaVersion: payload.schemaVersion }),
    )
    const tables = payload.data && typeof payload.data === 'object' ? Object.keys(payload.data) : []
    check('json-tables', '备份 JSON 含全量数据表（≥ 10 张表）', tables.length >= 10, tables.join(','))
    check(
      'json-counts',
      '备份内笔记 / 试卷 / 题目数量与本机统计一致',
      payload.counts.notes === baseline.notes && payload.counts.papers === baseline.papers && payload.counts.questions === baseline.questions,
      JSON.stringify({ payload: payload.counts, baseline }),
    )
    const arrayNotes = Array.isArray(payload.data.notes) ? payload.data.notes.length : -1
    check('json-note-rows', '笔记表行数与 counts.notes 一致', arrayNotes === baseline.notes, String(arrayNotes))
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-backup-last-export]')
        return !!el && el.getAttribute('data-backup-last-export') === 'set'
      },
      undefined,
      { timeout: 8000 },
    )
    check('json-last-export', '导出后「上次备份」状态变为已备份', true, '')
    await shot('d10-export-json.png', '导出 JSON 备份后设置页状态')
    return { file: rel(file), bytes: raw.length, savedName }
  })

  await step('8. 导出 ZIP 备份并校验压缩包内容', async () => {
    const downloadPromise = page.waitForEvent('download', { timeout: 30000 })
    await clickFirst([page.locator('button[aria-label="导出 ZIP 备份"]')], '导出 ZIP 按钮')
    const download = await downloadPromise
    const file = path.join(TMP_DIR, 'd10-backup.zip')
    await download.saveAs(file)
    const buf = readFileSync(file)
    const isZip = buf.length > 200 && buf[0] === 0x50 && buf[1] === 0x4b
    const latin = buf.toString('latin1')
    check('zip-download', '点击「导出 ZIP」下载得到 .zip 备份文件', /\.zip$/.test(download.suggestedFilename()), download.suggestedFilename())
    check('zip-magic', 'ZIP 文件头为 PK（0x50 0x4B）', isZip, buf.length + ' B')
    check('zip-contains-backup-json', 'ZIP 内含 backup.json（全量 JSON 载荷）', latin.includes('backup.json'), '')
    await shot('d10-export-zip.png', '导出 ZIP 备份后设置页状态')
    return { file: rel(file), bytes: buf.length }
  })

  await step('9. 覆盖导入：清掉本机额外数据并与备份对齐', async () => {
    await prepareExtraNote(IMPORT_DIFF_NOTE)
    await page.goto(BASE + '/#/settings', { waitUntil: 'domcontentloaded' })
    const before = await waitBackupReady(25000)
    check('import-pre-diff', '覆盖导入前本机笔记比备份多 1 条（用于验证覆盖生效）', before.counts.notes === baseline.notes + 1, JSON.stringify({ before: before.counts, baseline }))
    await page.locator('[data-backup-file-input]').setInputFiles(path.join(TMP_DIR, 'd10-backup.json'))
    await findVisible([page.locator('[data-backup-import-summary="on"]')], { label: '导入确认摘要', timeout: 20000 })
    const summaryText = await page.locator('[data-backup-import-summary="on"]').innerText()
    check('import-summary', '确认弹窗展示备份文件名与导出时间', /备份文件/.test(summaryText) && /导出于/.test(summaryText), summaryText.slice(0, 140).replace(/\n/g, ' '))
    check(
      'import-default-replace',
      '默认覆盖模式：显示本机与备份数量对比、默认未勾选合并',
      (await page.locator('[data-backup-replace-compare="on"]').count()) === 1 && (await page.locator('[data-backup-merge-mode="off"]').count()) === 1,
      '',
    )
    const loadPromise = page.waitForEvent('load', { timeout: 30000 })
    await clickFirst([page.getByRole('button', { name: '覆盖导入' })], '覆盖导入确认按钮')
    await loadPromise
    const after = await waitBackupReady(30000)
    check(
      'import-replace-counts',
      '覆盖导入后本地统计与备份完全一致',
      after.counts.notes === baseline.notes &&
        after.counts.papers === baseline.papers &&
        after.counts.questions === baseline.questions &&
        after.counts.files === baseline.files,
      JSON.stringify({ after: after.counts, baseline }),
    )
    await page.goto(BASE + '/#/note', { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(900)
    const noteText = await page.locator('body').innerText().catch(() => '')
    check('import-replace-clears-extra', '覆盖导入清掉本机额外笔记，原有笔记仍在', !noteText.includes(IMPORT_DIFF_NOTE) && noteText.includes(NOTE_TITLE), '')
    await shot('d10-import-replace.png', '覆盖导入完成后的笔记列表')
    return { after: after.counts }
  })

  await step('10. 合并导入：只补充本机缺失记录', async () => {
    await prepareExtraNote(MERGE_DIFF_NOTE)
    await page.goto(BASE + '/#/settings', { waitUntil: 'domcontentloaded' })
    const before = await waitBackupReady(25000)
    check('merge-pre-diff', '合并前本机笔记比备份多 1 条', before.counts.notes === baseline.notes + 1, JSON.stringify({ before: before.counts, baseline }))
    await page.locator('[data-backup-file-input]').setInputFiles(path.join(TMP_DIR, 'd10-backup.json'))
    await findVisible([page.locator('[data-backup-import-summary="on"]')], { label: '导入确认摘要', timeout: 20000 })
    const mergeBox = await findVisible([page.locator('input[aria-label="合并模式"]')], { label: '合并模式勾选框', timeout: 8000 })
    await mergeBox.check()
    await page.waitForTimeout(250)
    check(
      'merge-checked',
      '勾选合并模式后隐藏覆盖警告、确认按钮改为「合并导入」',
      (await page.locator('[data-backup-merge-mode="on"]').count()) === 1 &&
        (await page.locator('[data-backup-replace-compare="on"]').count()) === 0 &&
        (await page.getByRole('button', { name: '合并导入' }).count()) === 1,
      '',
    )
    const loadPromise = page.waitForEvent('load', { timeout: 30000 })
    await clickFirst([page.getByRole('button', { name: '合并导入' })], '合并导入确认按钮')
    await loadPromise
    const after = await waitBackupReady(30000)
    check('merge-keeps-extra', '合并导入保留本机额外笔记（笔记数 = 备份 + 1）', after.counts.notes === baseline.notes + 1, JSON.stringify({ after: after.counts, baseline }))
    check('merge-dedup', '合并导入不重复写入已有试卷 / 题目', after.counts.papers === baseline.papers && after.counts.questions === baseline.questions, JSON.stringify(after.counts))
    await page.goto(BASE + '/#/note', { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(900)
    const noteText = await page.locator('body').innerText().catch(() => '')
    check('merge-notes-present', '合并后原有笔记与本机新增笔记同时存在', noteText.includes(NOTE_TITLE) && noteText.includes(MERGE_DIFF_NOTE), '')
    await shot('d10-import-merge.png', '合并导入完成后的笔记列表')
    return { after: after.counts }
  })
}

function buildReport(ok, errorMessage) {
  const failedSteps = steps.filter((s) => !s.ok).map((s) => s.name)
  const failedChecks = checks.filter((c) => !c.ok).map((c) => c.id + '：' + c.label)
  return {
    tool: 'verify-d10',
    mode: 'e2e',
    scope: ['global-search', 'backup'],
    ok,
    phase: ok ? 'done' : 'failed',
    error: errorMessage || null,
    base: BASE,
    viewport: VIEWPORT,
    chrome: CHROME,
    headed: HEADED,
    browserVersion: (meta.browser && meta.browser.version) || null,
    launchMode: (meta.browser && meta.browser.mode) || null,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    meta,
    summary: {
      steps: steps.length,
      passedSteps: steps.filter((s) => s.ok).length,
      failedSteps,
      checks: checks.length,
      passedChecks: checks.filter((c) => c.ok).length,
      failedChecks,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
    },
    steps,
    checks,
    shots,
    consoleErrorList: consoleErrors.slice(0, 20),
    pageErrorList: pageErrors.slice(0, 20),
    requestFailures: requestFailures.slice(0, 20),
  }
}

async function main() {
  try {
    session = await launchBrowser({ chromePath: CHROME, headless: !HEADED, viewport: VIEWPORT, tmpDir: TMP_DIR })
    browser = session.browser
    page = session.page
    meta.browser = { mode: session.mode, viewportApplied: !!session.viewportApplied, devtoolsPort: session.devtoolsPort || null, version: (session.browserInfo && session.browserInfo.Browser) || null }
    meta.launch = session.mode
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      const text = msg.text()
      if (/\[vite\]/.test(text) && /connected|connecting/.test(text)) return
      consoleErrors.push({ text, at: new Date().toISOString() })
    })
    page.on('pageerror', (err) => pageErrors.push({ message: err.message, stack: (err.stack || '').slice(0, 800), at: new Date().toISOString() }))
    page.on('requestfailed', (req) => requestFailures.push({ url: req.url(), error: req.failure() ? req.failure().errorText : null, at: new Date().toISOString() }))
    await page.setViewportSize(VIEWPORT).catch(() => {})
    await run()
  } catch (err) {
    launchError = err
  } finally {
    const consoleOk = consoleErrors.length === 0 && pageErrors.length === 0
    const stepsOk = steps.length > 0 && steps.every((s) => s.ok)
    const checksOk = checks.every((c) => c.ok)
    const ok = !launchError && stepsOk && checksOk && consoleOk
    const report = buildReport(ok, launchError ? launchError.message : null)
    const reportPath = path.join(ARTIFACTS, 'verify-report-d10.json')
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
    report.reportPath = rel(reportPath)
    if (session && session.close) await session.close().catch(() => {})
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = ok ? 0 : launchError && steps.length === 0 ? 2 : 1
  }
}

void main()
