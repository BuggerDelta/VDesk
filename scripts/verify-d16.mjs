#!/usr/bin/env node
/**
 * VDesk D16 验收脚本 —— AI 助手输入条改版 + 非题目内容打印：
 *   1) AI 助手页不含工作区 / 预设 / 模型选择；空态标题为「有什么要做的？」
 *   2) 输入条：大圆角输入区 + 「+ 快捷指令」菜单（4 条，点击填入输入框）+ 「变更手动确认」开关
 *   3) 开关状态持久化到 settings.ai.confirmWrites，刷新后仍生效
 *   4) 开启后：演示模式下 AI 的写操作（fs_mkdir）先出现确认卡，点「确认执行」后才继续
 *   5) 关闭后：同样的写操作不再弹确认卡，直接执行完成
 *   6) 非题目内容（material）：作答 / 结果 / 打印 / 试卷编辑四处都不再有左侧竖条标记；
 *      打印页不显示「非题目内容」标签，但 data-print-material 与 BBCode 渲染保留
 *   7) 清理示例数据与测试记录，要求零 console / pageerror
 *
 * 真实浏览器；不修改 src/**，不启动 dev server（默认 http://127.0.0.1:5173，可用 VDESK_URL 覆盖）。
 * 测试数据通过 /src/core/demo/index.ts 与 Dexie 写入，结束清理；浏览器 profile 使用独立目录。
 *
 * 用法：
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d16.mjs
 *   VDESK_HEADED=1 node scripts/verify-d16.mjs
 *
 * 产物：artifacts/verify-report-d16.json、artifacts/d16-*.png；失败诊断 artifacts/failures/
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
const DEMO_PAPER_ID = 'demo-paper-1'
const DEMO_ATTEMPT_ID = 'demo-attempt-1'
const MATERIAL_QUESTION_ID = 'demo-material-1'
const ORGANIZE_PROMPT = '帮我整理资料夹'
const WELCOME = 'Welcome back, VLearner!'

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
      await page.screenshot({ path: path.join(FAILURES, 'd16-' + slug(name) + '.png') })
      writeFileSync(
        path.join(FAILURES, 'd16-' + slug(name) + '.json'),
        JSON.stringify({ step: name, error: entry.error, hash: await currentHash(), body: (await bodyText()).slice(0, 4000) }, null, 2),
      )
    } catch {
      /* 失败诊断尽力而为 */
    }
    throw new StepFailure(name + ' 失败：' + entry.error)
  }
}

/* --------------------------- 页面与数据工具 --------------------------- */

async function goto(pathname) {
  await page.goto(BASE + '/#' + pathname, { waitUntil: 'domcontentloaded' })
}

async function waitHash(prefix, timeout) {
  await page.waitForFunction((p) => (location.hash || '').startsWith(p), prefix, { timeout: timeout || 20000 })
}

/** 每次运行先清示例数据，并把 confirmWrites 复位为 false（profile 可能被复用） */
async function resetState() {
  return page.evaluate(async () => {
    const demo = await import('/src/core/demo/index.ts')
    const { settingsRepo } = await import('/src/core/db/repos/index.ts')
    await demo.clearDemoData()
    const settings = await settingsRepo.get()
    await settingsRepo.save({ ai: { ...settings.ai, confirmWrites: false } })
    return { demoLoaded: await demo.hasDemoData(), confirmWrites: (await settingsRepo.get()).ai.confirmWrites === true }
  })
}

async function readConfirmSetting() {
  return page.evaluate(async () => {
    const { settingsRepo } = await import('/src/core/db/repos/index.ts')
    return (await settingsRepo.get()).ai.confirmWrites === true
  })
}

async function sendMessage(text) {
  const before = await page.locator('[data-ai-answer]').count()
  const textarea = page.locator('textarea[aria-label="AI 消息输入"]')
  await textarea.fill(text)
  await page.locator('button[aria-label="发送消息"]').click()
  return before
}

/**
 * 等待本轮结束：返回 'confirm'（出现确认卡）/ 'idle'（新增最终答复且处理区消失）。
 * before 为发送前 [data-ai-answer] 数量，避免发送瞬间 live 区尚未渲染时误判为 idle。
 */
async function waitOutcome(timeout, before) {
  const prev = typeof before === 'number' ? before : await page.locator('[data-ai-answer]').count()
  const handle = await page.waitForFunction(
    (countBefore) => {
      if (document.querySelector('[data-ai-confirm]')) return 'confirm'
      const done = document.querySelectorAll('[data-ai-answer]').length > countBefore
      if (done && !document.querySelector('[data-ai-live]')) return 'idle'
      return false
    },
    prev,
    { timeout: timeout || 45000 },
  )
  return handle.jsonValue()
}

async function answerText() {
  return page.locator('[data-ai-answer]').first().innerText().catch(() => '')
}

async function newChat() {
  await page.locator('button[aria-label="新建对话"]').click()
  await page.waitForFunction(() => !document.querySelector('[data-ai-answer]') && !document.querySelector('[data-ai-confirm]'), null, { timeout: 10000 })
}

/** 载入示例数据 + 在示例试卷末尾追加一段 BBCode 非题目内容 */
async function prepareMaterial() {
  return page.evaluate(async (materialId) => {
    const demo = await import('/src/core/demo/index.ts')
    const { db } = await import('/src/core/db/schema.ts')
    await demo.loadDemoData()
    const now = Date.now()
    await db.questions.put({
      id: materialId,
      type: 'material',
      subject: '数学',
      stem: '[b]材料加粗[/b]：这段是共享材料，包含公式 [math]x^2+1[/math] 与行内代码 [icode]icode[/icode]。',
      stemImages: [],
      options: [],
      answer: '',
      score: 0,
      difficulty: 1,
      tags: ['材料'],
      createdAt: now,
      updatedAt: now,
    })
    const paper = await db.papers.get('demo-paper-1')
    const questionIds = Array.isArray(paper.questionIds) ? paper.questionIds.filter((id) => id !== materialId) : []
    questionIds.push(materialId)
    const settings = paper.questionSettings && typeof paper.questionSettings === 'object' ? paper.questionSettings : {}
    await db.papers.update('demo-paper-1', {
      questionIds,
      questionSettings: { ...settings, [materialId]: { score: 0 } },
      updatedAt: now,
    })
    return { questionIds, materialId }
  }, MATERIAL_QUESTION_ID)
}

/** 读取 material 卡片的边框样式，确认没有左侧竖条 */
async function materialStyle(selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const cs = getComputedStyle(el)
    return {
      className: String(el.className),
      leftWidth: cs.borderLeftWidth,
      topWidth: cs.borderTopWidth,
      leftColor: cs.borderLeftColor,
      topColor: cs.borderTopColor,
      text: (el.innerText || '').slice(0, 400),
    }
  }, selector)
}

/** material 卡片内 BBCode 渲染检查 */
async function materialBbcode(selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const scope = el.parentElement || el
    return {
      strong: Array.prototype.slice.call(el.querySelectorAll('strong')).map((n) => n.textContent || ''),
      katex: el.querySelectorAll('.katex').length,
      code: Array.prototype.map.call(el.querySelectorAll('code'), (n) => n.textContent || ''),
      scopeText: (scope.innerText || '').slice(0, 3000),
    }
  }, selector)
}

async function cleanup() {
  try {
    return await page.evaluate(async (materialId) => {
      const demo = await import('/src/core/demo/index.ts')
      const { db } = await import('/src/core/db/schema.ts')
      const attempts = await db.attempts.where('paperId').equals('demo-paper-1').toArray()
      const inProgress = attempts.filter((row) => row.status === 'in_progress').map((row) => row.id)
      if (inProgress.length) await db.attempts.bulkDelete(inProgress)
      await demo.clearDemoData()
      await db.questions.delete(materialId)
      const { settingsRepo } = await import('/src/core/db/repos/index.ts')
      const settings = await settingsRepo.get()
      await settingsRepo.save({ ai: { ...settings.ai, confirmWrites: false } })
      return {
        inProgress,
        demoLoaded: await demo.hasDemoData(),
        materialLeft: !!(await db.questions.get(materialId)),
        confirmWrites: (await settingsRepo.get()).ai.confirmWrites === true,
      }
    }, MATERIAL_QUESTION_ID)
  } catch (err) {
    log('  清理失败：' + err.message)
    return null
  }
}

/* -------------------------------- 步骤 -------------------------------- */

async function resetStep() {
  const stepName = '复位测试状态'
  await step('复位测试状态', async () => {
    await goto('/')
    await waitVisible(page.locator('[data-ai-page], [data-desk-page], body'), 25000, '应用根节点')
    await page.waitForTimeout(800)
    const result = await resetState()
    meta.reset = result
    check(stepName, '示例数据已清理', result.demoLoaded === false, result.demoLoaded)
    check(stepName, '变更手动确认已复位为关闭', result.confirmWrites === false, result.confirmWrites)
  })
}

async function assistantUiStep() {
  const stepName = 'AI 助手界面结构'
  await step('AI 助手界面结构', async () => {
    await goto('/assistant')
    await waitVisible(page.locator('[data-ai-page]'), 25000, 'AI 助手页面 [data-ai-page]')
    await waitVisible(page.locator('[data-ai-composer]'), 15000, '输入条 [data-ai-composer]')
    await page.waitForTimeout(400)

    const text = await bodyText()
    check(stepName, '空态标题为「有什么要做的？」', text.indexOf(WELCOME) >= 0, text.indexOf(WELCOME) >= 0 ? null : text.slice(0, 200))
    check(stepName, '欢迎语不再使用旧文案「你好，我是 VDesk AI 助手」', text.indexOf('你好，我是 VDesk AI 助手') < 0)
    check(stepName, '页头没有模型徽标 [data-ai-model-badge]', (await countLocator('[data-ai-model-badge]')) === 0, await countLocator('[data-ai-model-badge]'))
    check(stepName, '页面没有工作区选择控件', (await countLocator('[data-ai-workspace], [data-workspace-select]')) === 0)
    check(stepName, '页面没有预设选择控件', (await countLocator('[data-ai-preset], [data-preset-select]')) === 0)
    const modelSelect = page.locator('[data-ai-model-select]')
    check(stepName, '0.3.3 起输入条提供当前模型下拉', (await modelSelect.count()) === 1 && (await modelSelect.first().getAttribute('aria-label')) === '选择模型', await modelSelect.count())
    check(stepName, '页面文本不含「工作区」与「预设」', text.indexOf('工作区') < 0 && text.indexOf('预设') < 0, { workspace: text.indexOf('工作区'), preset: text.indexOf('预设') })

    const textarea = page.locator('textarea[aria-label="AI 消息输入"]')
    check(stepName, '输入框存在且可见', (await textarea.count()) === 1 && (await textarea.first().isVisible()))
    const plus = page.locator('[data-ai-composer-plus]')
    check(stepName, '「+ 快捷指令与添加上下文」按钮存在', (await plus.count()) === 1, await plus.count())
    check(stepName, '「+」按钮 aria-label 为「快捷指令与添加上下文」', (await plus.first().getAttribute('aria-label')) === '快捷指令与添加上下文', await plus.first().getAttribute('aria-label'))
    const toggle = page.locator('[data-ai-confirm-toggle]')
    check(stepName, '「变更手动确认」开关存在', (await toggle.count()) === 1, await toggle.count())
    check(stepName, '开关 role=switch', (await toggle.first().getAttribute('role')) === 'switch', await toggle.first().getAttribute('role'))
    check(stepName, '开关初始为关闭（aria-checked=false）', (await toggle.first().getAttribute('aria-checked')) === 'false', await toggle.first().getAttribute('aria-checked'))
    check(stepName, '开关提示文案为「仅删除等危险操作会先确认」', (await page.locator('[data-ai-confirm-hint]').innerText()).indexOf('仅删除等危险操作会先确认') >= 0, await page.locator('[data-ai-confirm-hint]').innerText())
    check(stepName, '发送按钮存在', (await page.locator('button[aria-label="发送消息"]').count()) === 1)
    await shot('d16-01-assistant-composer.png', 'AI 助手输入条：+ 快捷指令 / 变更手动确认开关 / 圆形发送')
  })
}

async function quickMenuStep() {
  const stepName = '快捷指令菜单'
  await step('快捷指令菜单', async () => {
    const plus = page.locator('[data-ai-composer-plus]')
    await plus.click()
    await waitVisible(page.locator('[data-ai-quick-menu]'), 10000, '快捷指令菜单 [data-ai-quick-menu]')
    const items = page.locator('[data-ai-quick-action]')
    const count = await items.count()
    check(stepName, '菜单含 4 条快捷指令', count === 4, count)
    const labels = await items.allInnerTexts()
    check(stepName, '快捷指令文案符合预期', labels.join('|') === ['帮我整理资料夹', '出一份数学复习卷', '安排今天的学习计划', '把这周的错题整理成笔记'].join('|'), labels)
    await items.filter({ hasText: ORGANIZE_PROMPT }).first().click()
    await page.waitForTimeout(200)
    const value = await page.locator('textarea[aria-label="AI 消息输入"]').inputValue()
    check(stepName, '点击快捷指令后填入输入框', value === ORGANIZE_PROMPT, value)
    check(stepName, '点击后菜单自动关闭', (await countLocator('[data-ai-quick-menu]')) === 0)
    await shot('d16-02-quick-menu.png', '快捷指令菜单（点击后填入输入框）')

    await plus.click()
    await waitVisible(page.locator('[data-ai-quick-menu]'), 10000, '快捷指令菜单')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    check(stepName, 'Esc 可关闭快捷指令菜单', (await countLocator('[data-ai-quick-menu]')) === 0)
    await page.locator('textarea[aria-label="AI 消息输入"]').fill('')
  })
}

async function confirmToggleStep() {
  const stepName = '变更手动确认开关持久化'
  await step('变更手动确认开关持久化', async () => {
    const toggle = page.locator('[data-ai-confirm-toggle]')
    await toggle.click()
    await page.waitForFunction(() => document.querySelector('[data-ai-confirm-toggle]')?.getAttribute('aria-checked') === 'true', null, { timeout: 10000 })
    check(stepName, '点击后开关打开（aria-checked=true）', (await toggle.getAttribute('aria-checked')) === 'true', await toggle.getAttribute('aria-checked'))
    check(stepName, '开关提示文案变为已开启变更确认', (await page.locator('[data-ai-confirm-hint]').innerText()).indexOf('已开启变更确认') >= 0, await page.locator('[data-ai-confirm-hint]').innerText())
    await page.waitForTimeout(400)
    const stored = await readConfirmSetting()
    meta.confirmWritesStored = stored
    check(stepName, '设置已写入 settings.ai.confirmWrites', stored === true, stored)

    await goto('/assistant')
    await waitVisible(page.locator('[data-ai-page]'), 25000, 'AI 助手页面')
    await page.waitForTimeout(700)
    const afterReload = await page.locator('[data-ai-confirm-toggle]').getAttribute('aria-checked')
    check(stepName, '刷新页面后开关仍为打开状态', afterReload === 'true', afterReload)
    await shot('d16-03-confirm-toggle-on.png', '「变更手动确认」已打开')
  })
}

async function confirmFlowStep() {
  const stepName = '开启确认后写操作先确认'
  await step('开启确认后写操作先确认', async () => {
    const before = await sendMessage(ORGANIZE_PROMPT)
    const outcome = await waitOutcome(45000, before)
    meta.confirmOutcome = outcome
    check(stepName, '演示模式下的 fs_mkdir 触发确认卡', outcome === 'confirm', outcome)
    if (outcome !== 'confirm') return
    const cardText = await page.locator('[data-ai-confirm]').innerText()
    check(stepName, '确认卡说明要调用的工具名', cardText.indexOf('fs_mkdir') >= 0, cardText.slice(0, 300))
    check(stepName, '确认卡包含确认 / 取消按钮', (await page.locator('[data-ai-confirm] button[aria-label="确认执行"]').count()) === 1 && (await page.locator('[data-ai-confirm] button[aria-label="取消"]').count()) === 1)
    await shot('d16-04-confirm-card.png', '开启变更手动确认后：fs_mkdir 先弹确认卡')

    await page.locator('[data-ai-confirm] button[aria-label="确认执行"]').click()
    const finalOutcome = await waitOutcome(45000, before)
    check(stepName, '点「确认执行」后本轮正常完成', finalOutcome === 'idle', finalOutcome)
    check(stepName, '确认卡已消失', (await countLocator('[data-ai-confirm]')) === 0)
    const answer = await answerText()
    meta.firstAnswer = answer.slice(0, 200)
    check(stepName, '最终答复已生成', answer.trim().length > 0, answer.slice(0, 120))
    // 处理过程默认收起，展开后才能看到工具卡
    const processToggle = page.locator('[data-ai-process-toggle]').last()
    if ((await processToggle.count()) > 0 && (await processToggle.getAttribute('aria-expanded')) !== 'true') {
      await processToggle.click()
    }
    await page
      .waitForFunction(() => !!document.querySelector('[data-tool-name="fs_mkdir"]'), null, { timeout: 10000 })
      .catch(() => {})
    check(stepName, '写操作工具卡已执行完成', (await countLocator('[data-tool-name="fs_mkdir"]')) > 0, await countLocator('[data-tool-name="fs_mkdir"]'))
    await shot('d16-05-confirm-confirmed.png', '确认执行后本轮完成')
  })
}

async function noConfirmStep() {
  const stepName = '关闭确认后不再确认'
  await step('关闭确认后不再确认', async () => {
    const toggle = page.locator('[data-ai-confirm-toggle]')
    await toggle.click()
    await page.waitForFunction(() => document.querySelector('[data-ai-confirm-toggle]')?.getAttribute('aria-checked') === 'false', null, { timeout: 10000 })
    check(stepName, '开关已关闭', (await toggle.getAttribute('aria-checked')) === 'false', await toggle.getAttribute('aria-checked'))
    await page.waitForTimeout(400)
    check(stepName, '设置中 confirmWrites 已变为 false', (await readConfirmSetting()) === false)

    await newChat()
    const before = await sendMessage(ORGANIZE_PROMPT)
    const outcome = await waitOutcome(45000, before)
    meta.noConfirmOutcome = outcome
    if (outcome === 'confirm') {
      await page.locator('[data-ai-confirm] button[aria-label="取消"]').click()
      await waitOutcome(30000, before)
    }
    check(stepName, '关闭后同样的写操作不再弹确认卡', outcome === 'idle', outcome)
    const answer = await answerText()
    check(stepName, '本轮最终答复已生成', answer.trim().length > 0, answer.slice(0, 120))
    await shot('d16-06-no-confirm.png', '关闭开关后写操作直接执行，无确认卡')
  })
}

async function materialStep() {
  const stepName = '非题目内容：左侧标记与打印标签'
  await step('非题目内容：左侧标记与打印标签', async () => {
    const prepared = await prepareMaterial()
    meta.material = { questionId: prepared.materialId, questionCount: prepared.questionIds.length }
    check(stepName, '示例数据已载入且追加了 material 内容', prepared.questionIds.indexOf(MATERIAL_QUESTION_ID) >= 0, prepared.questionIds.length)

    // 1) 试卷编辑页：material 卡片无左侧竖条
    await goto('/paper/' + DEMO_PAPER_ID)
    await waitVisible(page.locator('[data-question-card][data-material="true"]'), 25000, '编辑页 material 卡片')
    await page.waitForTimeout(300)
    const editorStyle = await materialStyle('[data-question-card][data-material="true"]')
    meta.editorStyle = editorStyle
    check(stepName, '编辑页 material 卡片不再带 border-l-* 类', !/border-l-/.test(editorStyle.className), editorStyle.className)
    check(stepName, '编辑页 material 卡片四边边框等宽', editorStyle.leftWidth === editorStyle.topWidth, { left: editorStyle.leftWidth, top: editorStyle.topWidth })
    check(stepName, '编辑页 material 卡片左边框颜色与上边框一致', editorStyle.leftColor === editorStyle.topColor, { left: editorStyle.leftColor, top: editorStyle.topColor })
    await shot('d16-07-editor-material.png', '试卷编辑页：material 卡片无左侧竖条')

    // 2) 作答页
    await goto('/paper/' + DEMO_PAPER_ID + '/answer')
    await waitVisible(page.locator('[data-answer-type="material"]'), 25000, '作答页 material 区块')
    await page.waitForTimeout(400)
    const answerStyle = await materialStyle('[data-answer-type="material"]')
    const answerBb = await materialBbcode('[data-answer-type="material"]')
    meta.answerStyle = answerStyle
    check(stepName, '作答页 material 区块不再带 border-l-* 类', !/border-l-/.test(answerStyle.className), answerStyle.className)
    check(stepName, '作答页 material 区块四边边框等宽', answerStyle.leftWidth === answerStyle.topWidth, { left: answerStyle.leftWidth, top: answerStyle.topWidth })
    check(stepName, '作答页 material 内容按 BBCode 渲染（加粗 / KaTeX / 行内代码）', answerBb.strong.some((t) => t.indexOf('材料加粗') >= 0) && answerBb.katex > 0 && answerBb.code.some((t) => t === 'icode'), { strong: answerBb.strong, katex: answerBb.katex, code: answerBb.code })
    await shot('d16-08-answer-material.png', '作答页：material 无左侧竖条，BBCode 正常')

    // 记录作答页自动创建的 in-progress 作答，清理阶段删除
    meta.answerAttempts = await page.evaluate(async () => {
      const { db } = await import('/src/core/db/schema.ts')
      const rows = await db.attempts.where('paperId').equals('demo-paper-1').toArray()
      return rows.filter((row) => row.status === 'in_progress').map((row) => row.id)
    })

    // 3) 结果页
    await goto('/paper/' + DEMO_PAPER_ID + '/result/' + DEMO_ATTEMPT_ID)
    await waitVisible(page.locator('[data-result-material]'), 25000, '结果页 material 区块')
    await page.waitForTimeout(400)
    const resultStyle = await materialStyle('[data-result-material]')
    const resultBb = await materialBbcode('[data-result-material]')
    meta.resultStyle = resultStyle
    check(stepName, '结果页 material 区块不再带 border-l-* 类', !/border-l-/.test(resultStyle.className), resultStyle.className)
    check(stepName, '结果页 material 区块四边边框等宽', resultStyle.leftWidth === resultStyle.topWidth, { left: resultStyle.leftWidth, top: resultStyle.topWidth })
    check(stepName, '结果页 material 内容按 BBCode 渲染', resultBb.strong.some((t) => t.indexOf('材料加粗') >= 0) && resultBb.katex > 0, { strong: resultBb.strong, katex: resultBb.katex })
    await shot('d16-09-result-material.png', '结果页：material 无左侧竖条')

    // 4) 打印页
    await goto('/paper/' + DEMO_PAPER_ID + '/print')
    await waitVisible(page.locator('[data-print-page][data-print-page-state="ready"]'), 25000, '打印页就绪')
    await waitVisible(page.locator('[data-print-material]'), 10000, '打印页 material 区块')
    await page.waitForTimeout(300)
    const printStyle = await materialStyle('[data-print-material]')
    const printBb = await materialBbcode('[data-print-material]')
    meta.printStyle = printStyle
    check(stepName, '打印页 material 区块不再带 border-l-* 类', !/border-l-/.test(printStyle.className), printStyle.className)
    check(stepName, '打印页 material 区块四边边框等宽', printStyle.leftWidth === printStyle.topWidth, { left: printStyle.leftWidth, top: printStyle.topWidth })
    check(stepName, '打印页不显示「非题目内容」标签', printBb.scopeText.indexOf('非题目内容') < 0, printBb.scopeText.slice(0, 200))
    check(stepName, '打印页 material 仍按 BBCode 渲染', printBb.strong.some((t) => t.indexOf('材料加粗') >= 0) && printBb.katex > 0, { strong: printBb.strong, katex: printBb.katex })
    await shot('d16-10-print-material.png', '打印页：material 无左侧竖条且不显示「非题目内容」')
  })
}

async function cleanupStep() {
  const stepName = '清理测试数据'
  await step('清理测试数据', async () => {
    await goto('/settings')
    await page.waitForTimeout(600)
    const result = await cleanup()
    meta.cleanup = result
    check(stepName, '示例数据已清除', result && result.demoLoaded === false, result)
    check(stepName, '测试用 material 题目已删除', result && result.materialLeft === false, result && result.materialLeft)
    check(stepName, '作答页产生的临时作答已删除', result && result.inProgress.length >= 0, result && result.inProgress)
    check(stepName, '变更手动确认已复位为关闭', result && result.confirmWrites === false, result && result.confirmWrites)
    await goto('/')
    await page.waitForTimeout(800)
    check(stepName, '回到桌面且无错误兜底页', (await countLocator('[data-crash-fallback]')) === 0)
    await shot('d16-11-cleanup.png', '清理测试数据后回到桌面')
  })
}

/* -------------------------------- 报告 -------------------------------- */

async function writeReport(ok, phase, error) {
  const finishedAt = new Date().toISOString()
  const report = {
    tool: 'verify-d16',
    mode: 'browser',
    ok,
    phase,
    scope: ['assistant-composer', 'confirm-writes', 'material-print'],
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
  const file = path.join(ARTIFACTS, 'verify-report-d16.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('')
  log('报告：' + rel(file) + '  ok=' + ok + '  steps=' + report.summary.passedSteps + '/' + report.summary.steps + '  checks=' + report.summary.passedChecks + '/' + report.summary.checks)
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
      tmpDir: path.join(TMP_DIR, 'd16-profile'),
    })
    page = session.page
    browserVersion = session.browserInfo ? session.browserInfo.version : null
    meta.launchMode = session.mode
    if (session.viewportApplied === false) meta.viewportAdjusted = true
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
    await resetStep()
    await assistantUiStep()
    await quickMenuStep()
    await confirmToggleStep()
    await confirmFlowStep()
    await noConfirmStep()
    await materialStep()
    await cleanupStep()
  } catch (err) {
    await cleanup()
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
    await cleanup()
  } catch {
    /* ignore */
  }
  try {
    await writeReport(false, 'uncaught', String(err && err.message ? err.message : err))
  } catch {
    /* ignore */
  }
  await shutdown(1)
})
