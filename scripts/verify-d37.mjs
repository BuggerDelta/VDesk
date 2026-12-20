#!/usr/bin/env node
/**
 * VDesk 0.3.7 浏览器验收脚本
 *
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d37.mjs
 * 输出：artifacts/verify-report-d37.json + artifacts/d37-*.png
 *
 * 覆盖 0.3.7 验收点：
 * A 题库入口（侧栏 /bank、筛选、空态、加入试卷对话框）
 * B 题干配图（编辑页 data-stem-images-section、答题页 / 答题卡 / 结果页 / 打印页容器）
 * C 大题（新增大题、小题、题号连续）
 * D AI 输入条模型 + 思考强度合并触发器与持久化
 * E 权限四档与持久化
 * F 工具包 7 个开关、题库包 bank_* 归属与持久化
 * G 手机端（无底栏 data-mobile-nav、抽屉导航）
 * H AI 出大题的注册表 / 工具定义断言（dev 环境动态 import）
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { launchBrowser, DEFAULT_CHROME } from "./lib/launch.mjs"
import { makeTinyPngBuffer } from "./lib/fixtures.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, "..")
const ARTIFACTS = path.join(ROOT, "artifacts")
const FAILURES = path.join(ARTIFACTS, "failures")
const TMP_DIR = path.join(ARTIFACTS, "tmp")
fs.mkdirSync(ARTIFACTS, { recursive: true })
fs.mkdirSync(FAILURES, { recursive: true })
fs.mkdirSync(TMP_DIR, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const BASE = (process.env.VDESK_URL || "http://127.0.0.1:5174").replace(/\/+$/, "")
const VIEWPORT = { width: 1440, height: 900 }
const MOBILE_VIEWPORT = { width: 390, height: 844 }
const HEADED = process.env.VDESK_HEADED === "1"
const CHROME = process.env.CHROME_PATH || DEFAULT_CHROME
const SHOT_PREFIX = "d37"
const RUN_ID = String(Date.now())

let session = null
let page = null
const steps = []
const checks = []
const shots = []
const consoleErrors = []
const pageErrors = []
const pendingFixes = []
const meta = { seed: null, fixes: [], pendingFixes }
const startedAt = Date.now()
const startedAtISO = new Date().toISOString()

const SCOPE = [
  "A 题库入口与筛选",
  "B 题干配图",
  "C 大题与连续题号",
  "D AI 模型 / 思考强度触发器",
  "E 权限四档",
  "F 工具包开关与 bank_* 归属",
  "G 手机端抽屉导航",
  "H AI 出大题工具定义",
]

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, "/")
}

function log(message) {
  console.log(String(message))
}

function slug(text) {
  return String(text)
    .replace(/[^\w\u4e00-\u9fa5-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "step"
}

function check(stepName, label, ok, detail) {
  const entry = { step: stepName, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() }
  checks.push(entry)
  const suffix = detail === undefined ? "" : "「" + JSON.stringify(detail).slice(0, 300) + "」"
  log("  " + (ok ? "[PASS]" : "[FAIL]") + " " + label + suffix)
  return ok
}

class StepFailure extends Error {}

async function waitVisible(locator, timeout, label) {
  try {
    await locator.first().waitFor({ state: "visible", timeout: timeout || 15000 })
    return true
  } catch {
    log("  WARN 等待可见超时：" + (label || "locator"))
    return false
  }
}

async function countLocator(selector) {
  try {
    return await page.locator(selector).count()
  } catch {
    return 0
  }
}

async function bodyText() {
  return page.evaluate(() => document.body.innerText || "")
}

async function shot(name, note) {
  await page.waitForTimeout(220)
  const file = path.join(ARTIFACTS, SHOT_PREFIX + "-" + name + ".png")
  await page.screenshot({ path: file, fullPage: false })
  let hash = ""
  try {
    hash = await page.evaluate(() => window.location.hash || "")
  } catch {}
  shots.push({ name, note, file: rel(file), hash })
  log("  📸 " + rel(file) + (note ? " — " + note : ""))
  return file
}

async function captureFailure(name) {
  try {
    const file = path.join(FAILURES, SHOT_PREFIX + "-" + slug(name) + ".png")
    await page.screenshot({ path: file, fullPage: true })
    return rel(file)
  } catch {
    return ""
  }
}

async function step(name, fn) {
  const entry = { name, status: "running", startedAt: new Date().toISOString() }
  steps.push(entry)
  log("")
  log("▶ " + name)
  try {
    await fn()
    entry.status = "passed"
    entry.finishedAt = new Date().toISOString()
    log("✔ " + name)
  } catch (error) {
    entry.status = "failed"
    entry.error = error instanceof Error ? (error.stack || error.message) : String(error)
    entry.finishedAt = new Date().toISOString()
    entry.failureShot = await captureFailure(name)
    log("✖ " + name + "：" + (error instanceof Error ? error.message : String(error)))
    if (entry.failureShot) log("  失败截图：" + entry.failureShot)
    throw error
  }
}

async function gotoHash(hash) {
  await page.goto(BASE + "/#" + hash, { waitUntil: "domcontentloaded" })
  await page.waitForTimeout(150)
}

async function waitHash(prefix, timeout) {
  try {
    await page.waitForFunction(
      (value) => (window.location.hash || "").indexOf(value) === 0,
      prefix,
      { timeout: timeout || 15000 },
    )
    return true
  } catch {
    return false
  }
}

async function waitUntil(predicate, label, timeout) {
  const deadline = Date.now() + (timeout || 15000)
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return true
    } catch {}
    await page.waitForTimeout(120)
  }
  log("  WARN 轮询超时：" + label)
  return false
}

async function waitText(text, timeout) {
  try {
    await page.waitForFunction(
      (value) => (document.body.innerText || "").indexOf(value) >= 0,
      text,
      { timeout: timeout || 15000 },
    )
    return true
  } catch {
    return false
  }
}

async function readAiSettings() {
  return page.evaluate(async () => {
    const repos = await import("/src/core/db/repos/index.ts")
    const settings = await repos.settingsRepo.get()
    const ai = settings.ai || {}
    const models = Array.isArray(ai.models) ? ai.models : []
    const active = models.find((model) => model.id === ai.activeModelId) || models[0] || null
    return {
      permissionMode: ai.permissionMode,
      disabledPacks: Array.isArray(ai.disabledPacks) ? ai.disabledPacks : [],
      reasoningEffort: ai.reasoningEffort,
      activeModelId: ai.activeModelId,
      modelName: active ? active.name : ai.model,
    }
  })
}

/* ------------------------------------------------------------------ */
/* 数据准备（page.evaluate 内动态 import 仓库 API，与 verify-d30 一致） */
/* ------------------------------------------------------------------ */

async function seedFixtures(args) {
  const papers = await import("/src/core/papers/index.ts")
  const attempts = await import("/src/core/attempts/index.ts")
  const schema = await import("/src/core/db/schema.ts")
  const db = schema.db

  const start = Date.now()
  const bin = atob(args.pngBase64)
  const bytes = new Uint8Array(bin.length)
  for (let index = 0; index < bin.length; index += 1) bytes[index] = bin.charCodeAt(index)
  const blobId = "d37-blob-" + args.runId
  await db.blobs.put({
    id: blobId,
    blob: new Blob([bytes], { type: "image/png" }),
    mime: "image/png",
    size: bytes.length,
    createdAt: start,
  })

  const options = [
    { id: "A", content: "甲选项" },
    { id: "B", content: "乙选项" },
    { id: "C", content: "丙选项" },
    { id: "D", content: "丁选项" },
  ]

  // 试卷 A：带配图的普通题 + 带配图的大题（答题卡模式配图只在 group/material 上渲染）
  const paperA = await papers.createPaper({ title: "d37 配图验收卷", subject: "数学", kind: "exam", folderId: null })
  const groupQ = await papers.addQuestion(paperA.paper.id, {
    type: "group",
    subject: "数学",
    stem: "d37 验收大题（题干配图）",
    stemImages: [blobId],
    answer: "",
    score: 0,
    difficulty: 3,
    tags: ["d37"],
  })
  const childQ = await papers.addQuestion(
    paperA.paper.id,
    {
      type: "single",
      subject: "数学",
      stem: "d37 大题第 1 小题：请选择正确答案",
      options,
      answer: "B",
      score: 5,
      difficulty: 2,
      tags: ["d37"],
    },
    { score: 5 },
    groupQ.id,
  )
  const normalQ = await papers.addQuestion(paperA.paper.id, {
    type: "single",
    subject: "数学",
    stem: "d37 普通配图题：题干配图渲染检查",
    stemImages: [blobId],
    options,
    answer: "A",
    score: 5,
    difficulty: 2,
    tags: ["d37"],
  })

  // 试卷 B：空卷，用于验收「新增大题 / 小题 / 题号连续」
  const paperB = await papers.createPaper({ title: "d37 大题验收卷", subject: "数学", kind: "homework", folderId: null })

  // 已交卷记录，用于结果页题干配图容器
  const attempt = await attempts.startAttempt(paperA.paper.id)
  await attempts.saveAnswer(attempt.id, normalQ.id, "A")
  await attempts.submitAttempt(attempt.id)

  return {
    start,
    blobId,
    paperAId: paperA.paper.id,
    paperBId: paperB.paper.id,
    groupId: groupQ.id,
    childId: childQ.id,
    normalId: normalQ.id,
    attemptId: attempt.id,
    nodeId: paperA.node ? paperA.node.id : null,
  }
}

async function seedBankItem(questionId) {
  // 真实走题库服务入库（addQuestionToBank），用于验证「加入题库」链路；失败即验收失败
  return page.evaluate(async (id) => {
    const bank = await import("/src/core/bank/index.ts")
    const schema = await import("/src/core/db/schema.ts")
    const question = await schema.db.questions.get(id)
    if (!question) throw new Error("题库种子题目不存在：" + id)
    const added = await bank.addQuestionToBank(question, { source: "d37 验收脚本" })
    return { bankItemId: added.item.id, duplicate: !!added.duplicate }
  }, questionId)
}

async function readToolRegistry() {
  return page.evaluate(async () => {
    const reg = await import("/src/core/ai/registry.ts")
    const all = reg.ALL_TOOLS || []
    const toolMap = reg.TOOL_MAP
    const riskOf = (name) => {
      if (toolMap && typeof toolMap.get === "function") {
        const found = toolMap.get(name)
        if (found) return found.risk
      }
      const found = all.find((tool) => tool.name === name)
      return found ? found.risk : undefined
    }
    const readonly = reg.openAITools({ permissionMode: "readonly" })
    const readonlyNames = readonly.map((tool) => tool.function.name)
    const full = reg.openAITools({ permissionMode: "full" })
    const fullNames = full.map((tool) => tool.function.name)
    const noBank = reg.openAITools({ disabledPacks: ["bank"] })
    const noBankNames = noBank.map((tool) => tool.function.name)
    const paperTool = (reg.ALL_TOOLS || []).find((tool) => tool.name === "question_create") || null
    const packNames = reg.TOOL_PACK_TOOL_NAMES || {}
    const packIds = Object.keys(packNames)
    const bankPackTools = Array.isArray(packNames.bank) ? packNames.bank.slice() : []

    let sourceText = ""
    try {
      const response = await fetch("/src/core/ai/executors/paper.ts")
      sourceText = await response.text()
    } catch (error) {
      sourceText = ""
    }

    return {
      readonlyCount: readonlyNames.length,
      readonlyAllRead: readonlyNames.length > 0 && readonlyNames.every((name) => riskOf(name) === "read"),
      readonlyNonRead: readonlyNames.filter((name) => riskOf(name) !== "read"),
      fullHasWrite: fullNames.some((name) => riskOf(name) !== "read"),
      noBankHasBank: noBankNames.some((name) => name.indexOf("bank_") === 0),
      noBankCount: noBankNames.length,
      packOfBankList: reg.toolPackOf("bank_list"),
      packOfQuestionGenerate: reg.toolPackOf("question_generate"),
      packIds,
      bankPackTools,
      bankPackHasBankList: bankPackTools.indexOf("bank_list") >= 0,
      bankPackAllBankPrefix: bankPackTools.length > 0 && bankPackTools.every((name) => name.indexOf("bank_") === 0),
      questionCreateHasGroup:
        !!paperTool &&
        !!paperTool.parameters &&
        !!paperTool.parameters.properties &&
        !!paperTool.parameters.properties.type &&
        Array.isArray(paperTool.parameters.properties.type.enum) &&
        paperTool.parameters.properties.type.enum.indexOf("group") >= 0,
      questionCreateHasChildren: !!(paperTool && paperTool.parameters && paperTool.parameters.properties && paperTool.parameters.properties.children),
      questionCreateDescription: paperTool ? String(paperTool.description || "") : "",
      sourceMentionsGroup: sourceText.indexOf("group = 大题") >= 0,
      sourceMentionsGroupEnum: sourceText.indexOf("'group',") >= 0 || sourceText.indexOf('"group",') >= 0,
    }
  })
}

async function cleanupFixtures(args) {
  return page.evaluate(async (options) => {
    const repos = await import("/src/core/db/repos/index.ts")
    const schema = await import("/src/core/db/schema.ts")
    const db = schema.db
    const start = options.start || 0

    const questions = await db.questions.toArray()
    const questionIds = questions.filter((row) => (row.createdAt || 0) >= start).map((row) => row.id)
    if (questionIds.length) await db.questions.bulkDelete(questionIds)

    const papers = await db.papers.toArray()
    const paperIds = papers.filter((row) => (row.createdAt || 0) >= start).map((row) => row.id)
    if (paperIds.length) await db.papers.bulkDelete(paperIds)

    const attempts = await db.attempts.toArray()
    const attemptIds = attempts.filter((row) => (row.startedAt || 0) >= start).map((row) => row.id)
    if (attemptIds.length) await db.attempts.bulkDelete(attemptIds)

    const blobs = await db.blobs.toArray()
    const blobIds = blobs.filter((row) => (row.createdAt || 0) >= start).map((row) => row.id)
    if (blobIds.length) await db.blobs.bulkDelete(blobIds)

    const nodes = await db.nodes.toArray()
    const nodeIds = nodes.filter((row) => (row.createdAt || 0) >= start).map((row) => row.id)
    if (nodeIds.length) await db.nodes.bulkDelete(nodeIds)

    if (Array.isArray(options.bankItemIds) && options.bankItemIds.length) {
      await db.bankItems.bulkDelete(options.bankItemIds)
    }

    const settings = await repos.settingsRepo.get()
    await repos.settingsRepo.save({
      ai: { ...settings.ai, permissionMode: "default", confirmWrites: false, reasoningEffort: "high", disabledPacks: [] },
    })
    return { restored: true }
  }, args)
}

/* ------------------------------------------------------------------ */
/* 验收步骤                                                           */
/* ------------------------------------------------------------------ */

async function main() {
  log("[verify-d37] 目标 " + BASE)
  session = await launchBrowser({
    chromePath: CHROME,
    headless: !HEADED,
    viewport: VIEWPORT,
    tmpDir: path.join(TMP_DIR, "d37-profile-" + RUN_ID),
  })
  page = session.page
  page.setDefaultTimeout(15000)
  meta.browserVersion = session.version || ""
  log("[verify-d37] 浏览器 " + (meta.browserVersion || "unknown") + " / " + (HEADED ? "headed" : "headless"))

  page.on("console", (message) => {
    if (message.type() !== "error") return
    const text = message.text()
    if (/DevTools|\[vite\]|favicon|WebSocket connection|ERR_NETWORK_IO_SUSPENDED|Download the React DevTools/i.test(text)) return
    consoleErrors.push({ text, location: message.location() })
  })
  page.on("pageerror", (error) => pageErrors.push({ message: error.message, stack: error.stack || "" }))

  // 首屏：确保应用与 IndexedDB 初始化完成
  await page.goto(BASE + "/#/", { waitUntil: "domcontentloaded" })
  await page.waitForTimeout(900)

  const seed = await page.evaluate(seedFixtures, { pngBase64: makeTinyPngBuffer().toString("base64"), runId: RUN_ID })
  meta.seed = seed
  log("[verify-d37] 种子数据 " + JSON.stringify(seed))
  const bankItemIds = []

  // ---------------------------------------------------------------- A
  await step("A 题库入口与筛选", async () => {
    await gotoHash("/")
    await page.waitForTimeout(400)
    const navLinks = page.locator('a[href="#/bank"]')
    const navCount = await navLinks.count()
    const navText = navCount > 0 ? (await navLinks.first().innerText()).trim() : ""
    check("A", "桌面侧栏出现「题库」导航（href /bank）", navCount >= 1 && navText.indexOf("题库") >= 0, { navCount, navText })
    await shot("01-bank-nav", "桌面侧栏「题库」入口")

    await navLinks.first().click()
    const hashOk = await waitHash("#/bank")
    const bankVisible = await waitVisible(page.locator("[data-bank-page]"), 15000, "data-bank-page")
    check("A", "点击「题库」进入 BankPage（route /bank）", hashOk && bankVisible, { hash: await page.evaluate(() => window.location.hash) })

    await waitText("题库还是空的", 8000)
    const emptyText = await bodyText()
    check("A", "空题库展示空状态文案「题库还是空的」", emptyText.indexOf("题库还是空的") >= 0)
    const filterKeyword = await countLocator("[data-bank-filter-keyword]")
    const filterSubject = await countLocator("[data-bank-filter-subject]")
    const filterType = await countLocator("[data-bank-filter-type]")
    check("A", "题库存在学科 / 题型 / 关键词筛选", filterKeyword >= 1 && filterSubject >= 1 && filterType >= 1, { filterKeyword, filterSubject, filterType })
    await shot("02-bank-empty", "题库空状态与筛选")

    // 落一条题库数据（useLiveQuery 自动刷新）
    const bankSeed = await seedBankItem(seed.normalId)
    bankItemIds.push(bankSeed.bankItemId)
    const itemAppeared = await waitUntil(async () => (await countLocator("[data-bank-item]")) >= 1, "题库条目出现", 10000)
    check("A", "题库条目渲染（data-bank-item）", itemAppeared, { bankItemId: bankSeed.bankItemId })
    await shot("03-bank-item", "题库条目")

    // 学科筛选
    const subjectSelect = page.locator("[data-bank-filter-subject]").first()
    const subjectLabels = await subjectSelect.locator("option").allInnerTexts()
    const mathLabel = subjectLabels.find((label) => label.indexOf("数学") >= 0) || ""
    const chineseLabel = subjectLabels.find((label) => label.indexOf("语文") >= 0) || ""
    if (mathLabel) await subjectSelect.selectOption({ label: mathLabel })
    await page.waitForTimeout(500)
    const mathCount = await countLocator("[data-bank-item]")
    if (chineseLabel) await subjectSelect.selectOption({ label: chineseLabel })
    await waitText("没有匹配的题目", 6000)
    const chineseText = await bodyText()
    const chineseCount = await countLocator("[data-bank-item]")
    check("A", "学科筛选生效（数学有结果 / 语文空结果文案「没有匹配的题目」）", mathCount >= 1 && chineseCount === 0 && chineseText.indexOf("没有匹配的题目") >= 0, { mathCount, chineseCount })
    await subjectSelect.selectOption({ index: 0 })
    await page.waitForTimeout(400)

    // 题型筛选
    const typeSelect = page.locator("[data-bank-filter-type]").first()
    const typeLabels = await typeSelect.locator("option").allInnerTexts()
    const groupLabel = typeLabels.find((label) => label.indexOf("大题") >= 0) || ""
    if (groupLabel) await typeSelect.selectOption({ label: groupLabel })
    await waitText("没有匹配的题目", 6000)
    const typeText = await bodyText()
    const typeCount = await countLocator("[data-bank-item]")
    check("A", "题型筛选可切到大题（单选题条目被过滤）", typeCount === 0 && typeText.indexOf("没有匹配的题目") >= 0, { typeCount, groupLabel })
    await typeSelect.selectOption({ index: 0 })
    await page.waitForTimeout(400)

    // 关键词筛选
    const keyword = page.locator("[data-bank-filter-keyword]").first()
    await keyword.fill("d37")
    await page.waitForTimeout(500)
    const keywordHit = await countLocator("[data-bank-item]")
    await keyword.fill("不存在的关键词zzz")
    await waitText("没有匹配的题目", 6000)
    const keywordMiss = await countLocator("[data-bank-item]")
    check("A", "关键词筛选命中 / 空结果", keywordHit >= 1 && keywordMiss === 0, { keywordHit, keywordMiss })
    await page.locator("[data-bank-filter-clear]").first().click()
    await page.waitForTimeout(400)

    // 加入试卷对话框
    const addButton = page.locator("[data-bank-add-to-paper]").first()
    const addVisible = await waitVisible(addButton, 8000, "加入试卷按钮")
    check("A", "题库条目存在「加入试卷」按钮", addVisible)
    if (addVisible) {
      await addButton.click()
      const dialog = page.locator('[data-bank-add-paper]')
      const dialogVisible = await waitVisible(dialog, 8000, "data-bank-add-paper")
      const optionCount = dialogVisible ? await page.locator("[data-bank-add-paper] option").count() : 0
      check("A", "「加入试卷」对话框可打开且列出目标试卷", dialogVisible && optionCount >= 1, { optionCount })
      await shot("04-bank-add-paper-dialog", "加入试卷对话框")
      await page.keyboard.press("Escape")
      await waitUntil(async () => (await countLocator("[data-bank-add-paper]")) === 0, "对话框关闭", 5000)
    }
  })

  // ---------------------------------------------------------------- B
  await step("B 题干配图（编辑页 + 展示页）", async () => {
    await gotoHash("/paper/" + seed.paperAId)
    const editorReady = await waitVisible(page.locator("[data-paper-editor]"), 15000, "data-paper-editor")
    check("B", "试卷编辑页加载", editorReady)

    // 新建题目：题型判断题 + 题干配图上传
    await page.locator('[aria-label="添加题目"]').first().click()
    const dialogVisible = await waitVisible(page.locator('[role="dialog"] [data-stem-images-section]'), 10000, "编辑题目对话框")
    check("B", "新建题目时存在题干配图区 data-stem-images-section", dialogVisible)
    await page.locator('[aria-label="判断题"]').first().click()
    await page.locator('[aria-label="题干"]').first().fill("d37 上传配图的判断题：验收题干")
    const uploadInput = page.locator('[data-stem-image-input="upload"]')
    await uploadInput.setInputFiles({ name: "d37-stem.png", mimeType: "image/png", buffer: makeTinyPngBuffer() })
    const thumbAppeared = await waitUntil(
      async () => (await countLocator("[data-stem-images-section] [data-stem-image]")) >= 1,
      "上传后出现配图缩略图",
      12000,
    )
    const thumbCount = await countLocator("[data-stem-images-section] [data-stem-image]")
    check("B", "上传题干配图后出现缩略图 data-stem-image", thumbAppeared && thumbCount >= 1, { thumbCount })
    await shot("05-editor-stem-upload", "新建题目 + 上传题干配图")
    await page.locator('[aria-label="答案 正确"]').first().click()
    await page.locator('[aria-label="保存题目"]').first().click()
    await waitUntil(async () => (await countLocator('[role="dialog"] [data-stem-images-section]')) === 0, "保存后关闭对话框", 10000)
    const judgeCount = await countLocator("[data-question-type]")
    check("B", "带配图的新题目已保存到试卷", (await bodyText()).indexOf("d37 上传配图的判断题") >= 0, { judgeCount })

    // 编辑已有大题：配图区 + 已有缩略图
    const groupCard = page.locator("[data-question-group]").first()
    const hasGroup = await waitVisible(groupCard, 8000, "大题卡片")
    check("B", "试卷编辑页存在大题卡片", hasGroup)
    if (hasGroup) {
      await groupCard.locator("[data-group-edit]").first().click()
      const editStemSection = await waitVisible(page.locator('[role="dialog"] [data-stem-images-section]'), 10000, "编辑大题配图区")
      const existingThumbShown = await waitUntil(
        async () => (await countLocator('[role="dialog"] [data-stem-images-section] [data-stem-image]')) >= 1,
        "编辑大题时展示已有配图缩略图",
        8000,
      )
      const existingThumbs = await countLocator('[role="dialog"] [data-stem-images-section] [data-stem-image]')
      check("B", "编辑已有题目时题干配图区展示已有缩略图", editStemSection && existingThumbShown && existingThumbs >= 1, { existingThumbs })
      await shot("06-editor-stem-existing", "编辑已有大题：已有题干配图")
      await page.locator('[aria-label="取消"]').last().click()
      await page.waitForTimeout(400)
    }

    // 答题页（逐题模式）
    await gotoHash("/paper/" + seed.paperAId + "/answer")
    const answerReady = await waitVisible(page.locator("[data-answer-page]"), 15000, "data-answer-page")
    const answerStem = await countLocator("[data-answer-stem-image]")
    check("B", "答题页（逐题模式）渲染题干配图容器 data-answer-stem-image", answerReady && answerStem >= 1, { answerStem })
    await shot("07-answer-list", "答题页逐题模式：题干配图")

    // 答题卡模式（配图只在大题 / 材料块上）
    await page.locator("[data-answer-mode-toggle]").first().click()
    const sheetMode = await waitUntil(async () => (await page.locator("[data-answer-page]").first().getAttribute("data-answer-mode")) === "sheet", "切到答题卡模式", 8000)
    const sheetStem = await countLocator("[data-answer-sheet-stem-image]")
    check("B", "答题卡模式渲染大题题干配图容器 data-answer-sheet-stem-image", sheetMode && sheetStem >= 1, { sheetStem })
    await shot("08-answer-sheet", "答题卡模式：大题题干配图")

    // 结果页
    await gotoHash("/paper/" + seed.paperAId + "/result/" + seed.attemptId)
    const resultReady = await waitVisible(page.locator("[data-result-page]"), 15000, "data-result-page")
    await page.waitForTimeout(500)
    const resultStem = await countLocator("[data-result-stem-image]")
    check("B", "结果页渲染题干配图容器 data-result-stem-image", resultReady && resultStem >= 1, { resultStem })
    await shot("09-result", "结果页：题干配图")

    // 打印页
    await gotoHash("/paper/" + seed.paperAId + "/print")
    const printReady = await waitVisible(page.locator('[data-print-page][data-print-page-state="ready"]'), 15000, "打印页 ready")
    const printStem = await countLocator("[data-print-stem-image]")
    check("B", "打印页渲染题干配图容器 data-print-stem-image", printReady && printStem >= 1, { printStem })
    await shot("10-print", "打印页：题干配图")
  })

  // ---------------------------------------------------------------- C
  await step("C 大题与连续题号", async () => {
    await gotoHash("/paper/" + seed.paperBId)
    const editorReady = await waitVisible(page.locator("[data-paper-editor]"), 15000, "data-paper-editor")
    check("C", "空试卷编辑页加载", editorReady)

    // 新增大题
    await page.locator("[data-add-group]").first().click()
    const groupDialog = await waitVisible(page.locator('[role="dialog"] [data-stem-images-section]'), 10000, "添加大题对话框")
    await page.locator('[aria-label="题干"]').first().fill("d37 验收大题：下面两小题的题号应连续")
    await page.locator('[aria-label="保存题目"]').first().click()
    const groupAppeared = await waitUntil(async () => (await countLocator("[data-question-group]")) >= 1, "大题卡片出现", 10000)
    const groupNumber = await page.locator("[data-question-group]").first().getAttribute("data-group-number")
    const childCountAttr = await page.locator("[data-question-group]").first().getAttribute("data-group-child-count")
    check("C", "「新增大题」后出现大题卡片 data-question-group / data-group-number / data-group-child-count", groupDialog && groupAppeared && groupNumber === "1" && childCountAttr === "0", { groupNumber, childCountAttr })
    await shot("11-paperB-group", "新增大题后的卡片")

    // 添加两个小题
    for (const childIndex of [1, 2]) {
      await page.locator("[data-add-group-child]").first().click()
      const childDialog = await waitVisible(page.locator('[role="dialog"] [data-stem-images-section]'), 10000, "添加小题对话框")
      if (!childDialog) throw new StepFailure("添加小题对话框未出现")
      await page.locator('[aria-label="判断题"]').first().click()
      await page.locator('[aria-label="题干"]').first().fill("d37 大题第 " + childIndex + " 小题：判断题")
      await page.locator('[aria-label="答案 正确"]').first().click()
      await page.locator('[aria-label="保存题目"]').first().click()
      const appeared = await waitUntil(
        async () => (await countLocator("[data-question-child]")) >= childIndex,
        "第 " + childIndex + " 个小题出现",
        10000,
      )
      check("C", "大题内添加第 " + childIndex + " 个小题（data-question-child）", appeared, { childCount: await countLocator("[data-question-child]") })
    }

    const childCount = await countLocator("[data-question-child]")
    const afterChildCountAttr = await page.locator("[data-question-group]").first().getAttribute("data-group-child-count")
    check("C", "小题挂在大题卡片下且子题数量更新", childCount === 2 && afterChildCountAttr === "2", { childCount, afterChildCountAttr })

    // 再加一道普通题，验证大题之后题号继续
    await page.locator('[aria-label="添加题目"]').first().click()
    await waitVisible(page.locator('[role="dialog"] [data-stem-images-section]'), 10000, "添加题目对话框")
    await page.locator('[aria-label="题干"]').first().fill("d37 第 3 题：大题之后的普通单选题")
    const optionInputs = page.locator('[aria-label^="选项 "][aria-label$=" 内容"]')
    const optionContents = ["甲", "乙", "丙", "丁"]
    for (let optionIndex = 0; optionIndex < optionContents.length; optionIndex += 1) {
      await optionInputs.nth(optionIndex).fill(optionContents[optionIndex])
    }
    await page.locator('[aria-label="设为正确答案 A"]').first().click()
    await page.locator('[aria-label="保存题目"]').first().click()
    await waitUntil(async () => (await countLocator('[role="dialog"] [data-stem-images-section]')) === 0, "普通题保存关闭", 10000)
    await page.waitForTimeout(500)

    const childIndices = await page.locator("[data-question-child]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-question-index")))
    const childLabels = await page.locator("[data-question-child]").evaluateAll((nodes) => nodes.map((node) => (node.innerText || "").split("\n")[0]))
    const allIndices = await page.locator("[data-question-index]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-question-index")))
    const parentIds = await page.locator("[data-question-child]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-parent-group-id")))
    const groupId = await page.locator("[data-question-group]").first().getAttribute("data-question-id")
    const labelsOk = childLabels.length === 2 && childLabels[0].indexOf("第 1 题") >= 0 && childLabels[1].indexOf("第 2 题") >= 0
    const parentsOk = parentIds.length === 2 && parentIds.every((id) => id === groupId)
    check("C", "大题下小题题号连续（第 1、2 题，不重新编号）", JSON.stringify(childIndices) === JSON.stringify(["1", "2"]) && labelsOk, { childIndices, childLabels })
    check("C", "小题 data-parent-group-id 指向所属大题", parentsOk, { parentIds, groupId })
    check("C", "大题之后普通题题号继续为 3（全卷题号序列 [1,2,3]）", JSON.stringify(allIndices) === JSON.stringify(["1", "2", "3"]), { allIndices })
    await shot("12-paperB-numbering", "大题 + 两小题 + 第 3 题，题号连续")

    // 刷新后保持
    await page.reload({ waitUntil: "domcontentloaded" })
    await waitVisible(page.locator("[data-question-group]"), 15000, "刷新后大题卡片")
    const reloadChildIndices = await page.locator("[data-question-child]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-question-index")))
    check("C", "刷新后大题结构保持（子题题号仍为 1、2）", JSON.stringify(reloadChildIndices) === JSON.stringify(["1", "2"]), { reloadChildIndices })
    await shot("13-paperB-reload", "刷新后大题结构")
  })

  // ---------------------------------------------------------------- D
  await step("D AI 模型 / 思考强度合并触发器", async () => {
    await gotoHash("/assistant")
    const aiPage = await waitVisible(page.locator("[data-ai-page]"), 15000, "data-ai-page")
    check("D", "助手页加载（/assistant）", aiPage)
    const triggerSelector = "[data-ai-model-select][data-ai-thinking-select]"
    const trigger = page.locator(triggerSelector).first()
    const triggerCount = await countLocator(triggerSelector)
    const ai = await readAiSettings()
    const triggerText = triggerCount > 0 ? (await trigger.innerText()).trim() : ""
    check("D", "同一元素同时挂 data-ai-model-select 与 data-ai-thinking-select", triggerCount === 1, { triggerCount })
    check("D", "触发器文案含模型名（" + ai.modelName + "）", triggerText.indexOf(ai.modelName) >= 0, { triggerText })
    await shot("14-ai-trigger", "AI 输入条模型 / 思考强度触发器")

    await trigger.click()
    const panel = page.locator("[data-ai-model-panel]")
    const panelVisible = await waitVisible(panel, 8000, "data-ai-model-panel")
    const thinkingOptions = page.locator("[data-ai-thinking-option]")
    const optionCount = await thinkingOptions.count()
    const optionValues = await thinkingOptions.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-ai-thinking-value")))
    const optionLabels = await thinkingOptions.evaluateAll((nodes) => nodes.map((node) => (node.innerText || "").trim()))
    const hasFour = optionCount === 4 && ["off", "low", "high", "max"].every((value) => optionValues.indexOf(value) >= 0)
    check("D", "面板含 Off / Low / High / Max 四档思考强度", panelVisible && hasFour, { optionCount, optionValues, optionLabels })
    await shot("15-ai-model-panel", "模型 / 思考强度面板")

    await page.locator('[data-ai-thinking-option][data-ai-thinking-value="max"]').first().click()
    const maxApplied = await waitUntil(
      async () => (await page.locator("[data-ai-model-select]").first().getAttribute("data-ai-thinking-value")) === "max",
      "思考强度切到 max",
      8000,
    )
    const maxText = (await page.locator("[data-ai-model-select]").first().innerText()).trim()
    check("D", "选择 Max 后按钮文案变化（含「最高」）", maxApplied && maxText.indexOf("最高") >= 0, { maxText })

    await page.reload({ waitUntil: "domcontentloaded" })
    await waitVisible(page.locator("[data-ai-model-select]"), 15000, "刷新后 AI 触发器")
    const persisted = await page.locator("[data-ai-model-select]").first().getAttribute("data-ai-thinking-value")
    const dbAi = await readAiSettings()
    check("D", "刷新后思考强度保持 max（持久化）", persisted === "max" && dbAi.reasoningEffort === "max", { persisted, effort: dbAi.reasoningEffort })
    await shot("16-ai-thinking-persisted", "刷新后思考强度保持")
  })

  // ---------------------------------------------------------------- E
  await step("E 权限四档", async () => {
    await gotoHash("/settings")
    await page.click('[data-settings-tab="permission"]')
    const section = await waitVisible(page.locator("[data-ai-permission]"), 15000, "data-ai-permission")
    check("E", "设置页存在 AI 权限区块", section)
    const modeButtons = page.locator("[data-ai-permission-mode]")
    const modeCount = await modeButtons.count()
    const modeValues = await modeButtons.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-ai-permission-mode")))
    const modeLabels = await modeButtons.evaluateAll((nodes) => nodes.map((node) => (node.getAttribute("aria-label") || node.innerText || "").trim()))
    const expected = ["readonly", "restricted", "default", "full"]
    const hasFour = modeCount === 4 && expected.every((value) => modeValues.indexOf(value) >= 0)
    const labelOk = ["仅读取", "受限权限", "默认权限", "完全权限"].every((label) => modeLabels.some((text) => text.indexOf(label) >= 0))
    check("E", "权限四档单选存在（仅读取 / 受限权限 / 默认权限 / 完全权限）", hasFour && labelOk, { modeCount, modeValues, modeLabels })
    await shot("17-settings-permission", "权限四档")

    await page.locator('[data-ai-permission-mode="readonly"]').first().click()
    const dbReadonly = await waitUntil(async () => (await readAiSettings()).permissionMode === "readonly", "permissionMode=readonly 落库", 8000)
    check("E", "切到「仅读取」后 settings.ai.permissionMode 落库", dbReadonly, { permissionMode: (await readAiSettings()).permissionMode })

    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForSelector('[data-settings-tab="permission"]', { timeout: 15000 })
    await page.click('[data-settings-tab="permission"]')
    await waitVisible(page.locator("[data-ai-permission]"), 15000, "刷新后权限区块")
    const readonlySelected = await waitUntil(
      async () =>
        (await page.locator('[data-ai-permission-mode="readonly"]').first().getAttribute("data-ai-permission-active")) ===
        "true",
      "刷新后「仅读取」恢复选中",
      8000,
    )
    const activeReadonly = await page.locator('[data-ai-permission-mode="readonly"]').first().getAttribute("data-ai-permission-active")
    const dbAfterReload = (await readAiSettings()).permissionMode
    check("E", "刷新后「仅读取」保持选中（持久化）", readonlySelected && activeReadonly === "true" && dbAfterReload === "readonly", { activeReadonly, permissionMode: dbAfterReload })

    // 还原默认档，避免污染后续验收
    await page.locator('[data-ai-permission-mode="default"]').first().click()
    await waitUntil(async () => (await readAiSettings()).permissionMode === "default", "permissionMode=default 还原", 8000)
  })

  // ---------------------------------------------------------------- F
  await step("F 工具包开关与 bank_* 归属", async () => {
    const toggles = page.locator("[data-ai-pack-toggle]")
    const toggleCount = await toggles.count()
    const packItems = page.locator("[data-ai-pack-item]")
    const packCount = await packItems.count()
    check("F", "设置页存在 7 个工具包开关", toggleCount === 7 && packCount === 7, { toggleCount, packCount })
    const bankPack = page.locator('[data-ai-pack-item][data-ai-pack-id="bank"]').first()
    const bankToolsText = (await bankPack.locator("[data-ai-pack-tools]").first().innerText()).trim()
    const bankToolsList = bankToolsText.split("·").map((name) => name.trim()).filter(Boolean)
    check("F", "「题库」工具包展示 bank_* 工具（含 bank_list）", bankToolsText.indexOf("bank_list") >= 0 && bankToolsList.every((name) => name.indexOf("bank_") === 0), { bankToolsText })
    check("F", "question_* 不被归入「题库」包", bankToolsText.indexOf("question_") < 0, { bankToolsText })
    await shot("18-settings-packs", "工具包开关与题库包")

    const bankToggle = bankPack.locator("[data-ai-pack-toggle]").first()
    await bankToggle.click()
    const disabled = await waitUntil(async () => (await readAiSettings()).disabledPacks.indexOf("bank") >= 0, "disabledPacks 含 bank", 8000)
    const offAttr = await bankPack.getAttribute("data-ai-pack-enabled")
    check("F", "关闭「题库」包后 disabledPacks 落库且开关为 off", disabled && offAttr === "false", { offAttr, disabledPacks: (await readAiSettings()).disabledPacks })

    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForSelector('[data-settings-tab="permission"]', { timeout: 15000 })
    await page.click('[data-settings-tab="permission"]')
    const packAfterReload = page.locator('[data-ai-pack-item][data-ai-pack-id="bank"]').first()
    await waitVisible(packAfterReload, 15000, "刷新后工具包区块")
    const reloadOff = await waitUntil(
      async () => (await packAfterReload.getAttribute("data-ai-pack-enabled")) === "false",
      "刷新后题库包仍为关闭态",
      8000,
    )
    const reloadAttr = await packAfterReload.getAttribute("data-ai-pack-enabled")
    const reloadDisabled = (await readAiSettings()).disabledPacks
    check("F", "刷新后「题库」包保持关闭（持久化）", reloadOff && reloadAttr === "false" && reloadDisabled.indexOf("bank") >= 0, { reloadAttr, reloadDisabled })

    // 还原开启
    await packAfterReload.locator("[data-ai-pack-toggle]").first().click()
    const reopened = await waitUntil(async () => (await readAiSettings()).disabledPacks.indexOf("bank") < 0, "题库包恢复开启", 8000)
    const reopenedAttr = await packAfterReload.getAttribute("data-ai-pack-enabled")
    check("F", "「题库」包可再次开启并落库", reopened && reopenedAttr === "true" && (await readAiSettings()).disabledPacks.indexOf("bank") < 0, { reopenedAttr })
  })

  // ---------------------------------------------------------------- G
  await step("G 手机端抽屉导航", async () => {
    await page.setViewportSize(MOBILE_VIEWPORT)
    await gotoHash("/settings")
    await page.waitForTimeout(500)
    const mobileNavCount = await countLocator("[data-mobile-nav]")
    check("G", "手机端不存在旧底栏 data-mobile-nav", mobileNavCount === 0, { mobileNavCount })
    const toggle = page.locator("[data-mobile-nav-toggle]").first()
    const toggleVisible = await waitVisible(toggle, 10000, "data-mobile-nav-toggle")
    check("G", "手机端存在 data-mobile-nav-toggle 按钮", toggleVisible)
    await shot("19-mobile-settings", "手机端设置页（390x844）")

    await toggle.click()
    const drawerItems = page.locator("[data-mobile-nav-item]")
    const drawerReady = await waitUntil(async () => (await drawerItems.count()) >= 2, "抽屉导航项出现", 8000)
    const drawerCount = await drawerItems.count()
    const itemTabs = await drawerItems.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-mobile-nav-item")))
    const hasBank = itemTabs.indexOf("bank") >= 0
    const hasSettings = itemTabs.indexOf("settings") >= 0
    check("G", "抽屉出现且含 data-mobile-nav-item（题库 / 设置）", drawerReady && drawerCount >= 2 && hasBank && hasSettings, { drawerCount, itemTabs })
    await shot("20-mobile-drawer", "手机端抽屉导航")

    await page.locator('[data-mobile-nav-item="bank"]').first().click()
    const bankJump = await waitHash("#/bank", 10000)
    const bankPageVisible = await waitVisible(page.locator("[data-bank-page]"), 15000, "手机端题库页")
    check("G", "点击抽屉「题库」可跳转 /bank", bankJump && bankPageVisible, { hash: await page.evaluate(() => window.location.hash) })
    await shot("21-mobile-bank", "手机端题库页")
    await page.setViewportSize(VIEWPORT)
    await page.waitForTimeout(300)
  })

  // ---------------------------------------------------------------- H
  await step("H AI 出大题工具定义", async () => {
    const result = await readToolRegistry()
    check("H", "openAITools({permissionMode:'readonly'}) 只含 risk=read 工具", result.readonlyAllRead, { readonlyCount: result.readonlyCount, nonRead: result.readonlyNonRead })
    check("H", "openAITools 全量权限下含写工具（对照）", result.fullHasWrite)
    check("H", "openAITools({disabledPacks:['bank']}) 不含 bank_* 工具", !result.noBankHasBank && result.noBankCount > 0, { noBankCount: result.noBankCount, noBankHasBank: result.noBankHasBank })
    check("H", "toolPackOf('bank_list') === 'bank'", result.packOfBankList === "bank", { packOfBankList: result.packOfBankList })
    check("H", "toolPackOf('question_generate') === 'paper'", result.packOfQuestionGenerate === "paper", { packOfQuestionGenerate: result.packOfQuestionGenerate })
    check("H", "TOOL_PACK_TOOL_NAMES 覆盖 7 个工具包且题库包全部为 bank_*", result.packIds.length === 7 && result.bankPackAllBankPrefix && result.bankPackHasBankList, { packIds: result.packIds, bankPackTools: result.bankPackTools })
    check(
      "H",
      "question_create 的 parameters.type.enum 含 group（AI 可创建大题）",
      result.questionCreateHasGroup && result.questionCreateHasChildren && result.sourceMentionsGroup,
      { description: result.questionCreateDescription, sourceMentionsGroup: result.sourceMentionsGroup },
    )
  })

  // ---------------------------------------------------------------- 清理
  await step("清理验收数据", async () => {
    try {
      const cleaned = await cleanupFixtures({ start: seed.start, bankItemIds })
      check("清理", "验收种子数据已清理、AI 设置已还原", !!cleaned.restored, cleaned)
    } catch (error) {
      log("  WARN 清理失败：" + (error instanceof Error ? error.message : String(error)))
    }
  })
}

/* ------------------------------------------------------------------ */
/* 报告                                                               */
/* ------------------------------------------------------------------ */

function reportSummary() {
  const passedSteps = steps.filter((entry) => entry.status === "passed").length
  const failedSteps = steps.filter((entry) => entry.status === "failed").length
  const passedChecks = checks.filter((entry) => entry.ok).length
  const failedChecks = checks.filter((entry) => !entry.ok).length
  return {
    steps: steps.length,
    passedSteps,
    failedSteps,
    checks: checks.length,
    passedChecks,
    failedChecks,
    shots: shots.length,
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
  }
}

function writeReport(ok, phase, error) {
  const finishedAt = Date.now()
  const report = {
    tool: "verify-d37",
    mode: "browser",
    ok,
    phase,
    scope: SCOPE,
    base: BASE,
    url: BASE + "/#/",
    viewport: VIEWPORT,
    chrome: CHROME,
    headed: HEADED,
    browserVersion: meta.browserVersion || "",
    launchMode: "local-chrome",
    startedAt: startedAtISO,
    finishedAt: new Date(finishedAt).toISOString(),
    durationMs: finishedAt - startedAt,
    error: error ? String(error instanceof Error ? error.stack || error.message : error) : null,
    meta,
    summary: reportSummary(),
    steps,
    checks,
    shots,
    consoleErrorList: consoleErrors,
    pageErrorList: pageErrors,
  }
  const file = path.join(ARTIFACTS, "verify-report-d37.json")
  fs.writeFileSync(file, JSON.stringify(report, null, 2) + "\n", "utf8")
  log("")
  log("[verify-d37] 报告：" + rel(file))
  return report
}

async function run() {
  let failed = false
  try {
    await main()
  } catch (error) {
    failed = true
    log("")
    log("[verify-d37] 运行中断：" + (error instanceof Error ? error.message : String(error)))
    if (error instanceof Error && error.stack) log(error.stack)
  }

  if (consoleErrors.length > 0) {
    log("")
    log("[verify-d37] console 错误 " + consoleErrors.length + " 条：")
    for (const entry of consoleErrors) log("  - " + entry.text + " @ " + JSON.stringify(entry.location || {}))
  }
  if (pageErrors.length > 0) {
    log("")
    log("[verify-d37] pageerror " + pageErrors.length + " 条：")
    for (const entry of pageErrors) log("  - " + entry.message)
  }

  const summary = reportSummary()
  const ok = !failed && checks.length > 0 && checks.every((entry) => entry.ok) && consoleErrors.length === 0 && pageErrors.length === 0
  writeReport(ok, failed ? "run" : "all", failed ? "运行过程中断，详见 steps 中的 failed 项" : null)
  log("")
  log(
    "[verify-d37] RESULT " + (ok ? "PASS" : "FAIL") +
      " steps=" + summary.steps + "/" + summary.passedSteps + " checks=" + summary.checks + "/" + summary.passedChecks +
      " failedChecks=" + summary.failedChecks + " consoleErrors=" + summary.consoleErrors + " pageErrors=" + summary.pageErrors +
      " shots=" + summary.shots + " duration=" + Math.round((Date.now() - startedAt) / 1000) + "s",
  )

  if (session) {
    try {
      await session.close()
    } catch {}
  }
  process.exit(ok ? 0 : 1)
}

run().catch(async (error) => {
  log("[verify-d37] 启动失败：" + (error instanceof Error ? error.message : String(error)))
  if (error instanceof Error && error.stack) log(error.stack)
  if (session) {
    try {
      await session.close()
    } catch {}
  }
  process.exit(1)
})
