/**
 * verify-d30 —— 0.3.3 体验优化验收
 *
 * 覆盖（对应需求 m05070）：
 *   A. 答题卡模式不显示题干（逐题模式仍显示）
 *   B. 思考强度改为下拉框 Off/Low/High/Max，默认 High，选择持久化
 *   C. AI 现场命题可生成非题目内容（question_generate + material 真实执行）
 *   D. 导航类工具只给「回复下方链接」，不直接跳转界面
 *   E. AI 思考过程面板内部滚动到最下方
 *   F. 「+」可添加上下文：资料 / 试卷 / 错题 / 本机文件（随消息发送）
 *   G. 多模型：设置页配置多个模型、对话内切换、每模型 fs_read 读图开关、温度说明
 *   H. 工具调用不限次数（设置页无「最大工具步数」、提示词无上限）
 *
 * 用法：VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d30.mjs
 * 输出：artifacts/verify-report-d30.json + artifacts/d30-*.png
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser, DEFAULT_CHROME } from "./lib/launch.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ARTIFACTS = path.join(ROOT, "artifacts");
const FAILURES = path.join(ARTIFACTS, "failures");
const TMP_DIR = path.join(ARTIFACTS, "tmp");
for (const dir of [ARTIFACTS, FAILURES, TMP_DIR]) fs.mkdirSync(dir, { recursive: true });
process.env.TMP = TMP_DIR;
process.env.TEMP = TMP_DIR;

const BASE = (process.env.VDESK_URL || "http://127.0.0.1:5174").replace(/\/+$/, "");
const VIEWPORT = { width: 1440, height: 900 };
const HEADED = process.env.VDESK_HEADED === "1";
const CHROME = process.env.CHROME_PATH || DEFAULT_CHROME;
const MOCK_BASE = BASE + "/mock-api/v1";
const LOCAL_FILE = path.join(TMP_DIR, "d30-note.md");
const STEM_MARKER = "验收题干标记 QWERTY-ONLY-IN-LIST";

fs.writeFileSync(LOCAL_FILE, "# 验收本机文件\n\n这是一份用于验收「+ 添加上下文 → 本机文件」的文档。\n", "utf8");

let session = null;
let page = null;
const steps = [];
const checks = [];
const shots = [];
const consoleErrors = [];
const pageErrors = [];
const meta = { mockRequests: [], execResults: {} };
const startedAt = Date.now();
const startedAtISO = new Date().toISOString();

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, "/");
}
function log(message) {
  console.log(message);
}
function check(stepName, label, ok, detail) {
  const entry = {
    step: stepName,
    label,
    ok: !!ok,
    detail: detail === undefined ? null : detail,
    at: new Date().toISOString(),
  };
  checks.push(entry);
  const line = (ok ? "  [PASS] " : "  [FAIL] ") + label + (detail === undefined || detail === null ? "" : "  「" + String(typeof detail === "object" ? JSON.stringify(detail) : detail).slice(0, 300) + "」");
  if (ok) log(line);
  else console.error(line);
  return entry;
}
function slug(text) {
  return String(text).replace(/[^\w\u4e00-\u9fa5-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}
async function waitVisible(locator, timeout, label) {
  try {
    await locator.first().waitFor({ state: "visible", timeout: timeout || 15000 });
    return true;
  } catch (error) {
    log("  [WARN] 等待可见超时: " + (label || String(locator)) + " — " + (error && error.message ? error.message.split("\n")[0] : error));
    return false;
  }
}
async function countLocator(selector) {
  return page.locator(selector).count();
}
async function bodyText() {
  return page.evaluate(() => document.body.innerText || "");
}
class StepFailure extends Error {}
async function step(name, fn) {
  log("\n[STEP] " + name);
  const entry = { name, status: "running", startedAt: new Date().toISOString() };
  steps.push(entry);
  try {
    await fn();
    entry.status = "passed";
    entry.finishedAt = new Date().toISOString();
  } catch (error) {
    entry.status = "failed";
    entry.finishedAt = new Date().toISOString();
    entry.error = error && error.message ? error.message : String(error);
    try {
      const file = path.join(FAILURES, "d30-" + slug(name) + ".png");
      await page.screenshot({ path: file, fullPage: true });
      entry.failureShot = rel(file);
    } catch {
      /* ignore */
    }
    throw error instanceof StepFailure ? error : new StepFailure(error && error.message ? error.message : String(error));
  }
}
async function currentHash() {
  return page.evaluate(() => location.hash || "");
}
async function gotoHash(hash) {
  await page.goto(BASE + "/#" + hash, { waitUntil: "domcontentloaded" });
}
async function waitHash(prefix, timeout) {
  try {
    await page.waitForFunction((value) => (location.hash || "").indexOf(value) === 0, prefix, { timeout: timeout || 15000 });
    return true;
  } catch {
    return false;
  }
}
async function shot(name, note) {
  await page.waitForTimeout(250);
  const file = path.join(ARTIFACTS, "d30-" + name + ".png");
  await page.screenshot({ path: file, fullPage: false });
  shots.push({ name, note: note || "", file: rel(file), hash: await currentHash() });
  return file;
}
function reportSummary() {
  const passedSteps = steps.filter((s) => s.status === "passed").length;
  const failedSteps = steps.filter((s) => s.status === "failed").length;
  const passedChecks = checks.filter((c) => c.ok).length;
  const failedChecks = checks.filter((c) => !c.ok).length;
  return {
    steps: steps.length,
    passedSteps,
    failedSteps,
    checks: checks.length,
    passedChecks,
    failedChecks,
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
  };
}
function writeReport(ok, phase, error) {
  const report = {
    tool: "verify-d30",
    mode: "browser",
    ok,
    phase,
    scope: [
      "答题卡不显示题干",
      "思考强度下拉（默认 High）",
      "AI 现场命题可生成非题目内容",
      "AI 跳转改为回复下方链接",
      "思考过程滚动到底",
      "「+」添加上下文（资料/试卷/错题/本机文件）",
      "多模型配置 + 对话内切换 + 每模型读图开关 + 温度说明",
      "去除工具调用上限",
    ],
    base: BASE,
    url: BASE,
    viewport: VIEWPORT,
    chrome: CHROME,
    headed: HEADED,
    browserVersion: meta.browserVersion || "",
    launchMode: "local-chrome",
    startedAt: startedAtISO,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    error: error || null,
    meta,
    summary: reportSummary(),
    steps,
    checks,
    shots,
    consoleErrorList: consoleErrors,
    pageErrorList: pageErrors,
  };
  const file = path.join(ARTIFACTS, "verify-report-d30.json");
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  log("[REPORT] " + rel(file));
  return report;
}

async function prepareData() {
  return page.evaluate(async (cfg) => {
    const demo = await import("/src/core/demo/index.ts");
    const schema = await import("/src/core/db/schema.ts");
    const repos = await import("/src/core/db/repos/index.ts");
    const db = schema.db;
    if (await demo.hasDemoData()) await demo.clearDemoData();
    const staleAttempts = (await db.attempts.toArray()).filter((a) => a.paperId === "demo-paper-1");
    if (staleAttempts.length) await db.attempts.bulkDelete(staleAttempts.map((a) => a.id));
    await db.chats.clear();
    await db.messages.clear();
    await db.opLogs.clear();
    await demo.loadDemoData();

    const settingsBefore = await repos.settingsRepo.get();
    const originalAi = settingsBefore && settingsBefore.ai ? { ...settingsBefore.ai } : {};
    const now = Date.now();
    const models = [
      {
        id: "verify-model-a",
        name: "验收模型 A",
        baseUrl: cfg.base,
        apiKey: "sk-verify-d30",
        model: "mock-model",
        temperature: 0.3,
        vision: false,
      },
      {
        id: "verify-model-b",
        name: "视觉模型 B",
        baseUrl: cfg.base,
        apiKey: "sk-verify-d30",
        model: "mock-vision",
        temperature: 0.5,
        vision: true,
      },
    ];
    await repos.settingsRepo.save({
      ai: {
        ...originalAi,
        baseUrl: cfg.base,
        apiKey: "sk-verify-d30",
        model: "mock-model",
        temperature: 0.3,
        vision: false,
        demoMode: false,
        confirmWrites: false,
        reasoningEffort: "high",
        models,
        activeModelId: "verify-model-a",
      },
    });

    // 资料夹里放一份可被「+ → 资料」选中的文件
    await db.nodes.put({
      id: "verify-d30-file",
      scope: "resource",
      parentId: null,
      kind: "file",
      name: "验收资料.md",
      createdAt: now,
      updatedAt: now,
      order: 0,
      mime: "text/markdown",
      size: 12,
      text: "# 验收资料",
    });

    // 答题卡验收：给示例单选第 1 题打上唯一题干标记
    await db.questions.update("demo-q-1", { stem: cfg.stemMarker, updatedAt: now });

    // 会话：一条带「思考过程 + 导航链接」的回复
    const reasoning = Array.from({ length: 80 }, (_, i) => "第 " + (i + 1) + " 步思考：核对资料夹里的试卷与错题，确认跳转链接只作为按钮展示，不自动改变界面。").join("\n");
    await db.chats.put({ id: "verify-d30-chat", title: "验收：思考过程与链接", createdAt: now, updatedAt: now });
    await db.messages.bulkPut([
      { id: "verify-d30-msg-u", chatId: "verify-d30-chat", role: "user", content: "帮我找到那张示例试卷", ts: now },
      {
        id: "verify-d30-msg-a",
        chatId: "verify-d30-chat",
        role: "assistant",
        content: "已找到示例试卷，点击下方链接即可打开。",
        reasoning,
        toolCalls: [
          {
            id: "verify-d30-call-1",
            name: "ui_open",
            args: { type: "paper", id: "demo-paper-1" },
            status: "done",
            result: {
              to: "/paper/demo-paper-1",
              type: "paper",
              id: "demo-paper-1",
              title: "第三章 函数单元测验（示例）",
              link: { label: "打开试卷《第三章 函数单元测验（示例）》", to: "/paper/demo-paper-1", kind: "paper", id: "demo-paper-1" },
            },
          },
        ],
        ts: now + 1,
      },
    ]);

    const after = await repos.settingsRepo.get();
    return {
      originalAi,
      savedActiveModelId: after.ai.activeModelId,
      savedModelCount: Array.isArray(after.ai.models) ? after.ai.models.length : 0,
      savedEffort: after.ai.reasoningEffort,
      demoLoaded: await demo.hasDemoData(),
    };
  }, { base: MOCK_BASE, stemMarker: STEM_MARKER });
}

async function cleanupData(originalAi, createdQuestionIds) {
  return page.evaluate(async (payload) => {
    const demo = await import("/src/core/demo/index.ts");
    const schema = await import("/src/core/db/schema.ts");
    const repos = await import("/src/core/db/repos/index.ts");
    const db = schema.db;
    const attempts = (await db.attempts.toArray()).filter((a) => a.paperId === "demo-paper-1");
    if (attempts.length) await db.attempts.bulkDelete(attempts.map((a) => a.id));
    for (const id of payload.questionIds || []) await db.questions.delete(id);
    await db.chats.clear();
    await db.messages.clear();
    const ops = await db.opLogs.toArray();
    const stale = ops.filter((op) => String(op.id).indexOf("verify-d30") === 0 || (op.args && String(JSON.stringify(op.args)).indexOf("验收") >= 0));
    if (stale.length) await db.opLogs.bulkDelete(stale.map((op) => op.id));
    const nodes = await db.nodes.toArray();
    const seeded = nodes.filter((node) => node.id === "verify-d30-file" || node.name === "d30-note.md");
    if (seeded.length) {
      for (const node of seeded) {
        if (node.blobId) await db.blobs.delete(node.blobId);
        await db.nodes.delete(node.id);
      }
    }
    await demo.clearDemoData();
    const current = await repos.settingsRepo.get();
    const ai = { ...(current.ai || {}), ...(payload.originalAi || {}) };
    await repos.settingsRepo.save({ ai });
    const after = await repos.settingsRepo.get();
    return {
      demoLoaded: await demo.hasDemoData(),
      activeModelId: after.ai.activeModelId,
      effort: after.ai.reasoningEffort,
      chats: await db.chats.count(),
      logs: (await db.opLogs.toArray()).filter((op) => String(op.id).indexOf("verify-d30") === 0).length,
    };
  }, { originalAi, questionIds: createdQuestionIds });
}

function sse(content) {
  return [
    "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content } }] }),
    "",
    "data: " + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
    "",
    "data: [DONE]",
    "",
    "",
  ].join("\n");
}
async function waitForRequests(target, timeout) {
  const deadline = Date.now() + (timeout || 20000);
  while (Date.now() < deadline) {
    if (meta.mockRequests.length >= target) return true;
    await page.waitForTimeout(100);
  }
  return false;
}
async function sendMessage(text) {
  const textarea = page.locator('textarea[aria-label="AI 消息输入"]');
  await textarea.waitFor({ state: "visible", timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="停止生成"]').length === 0, null, { timeout: 20000 }).catch(() => {});
  const before = await page.locator('[data-ai-message][data-role="assistant"]').count();
  const target = meta.mockRequests.length + 1;
  await textarea.fill(text);
  await textarea.press("Enter");
  await waitForRequests(target, 20000);
  await page
    .waitForFunction((n) => document.querySelectorAll('[data-ai-message][data-role="assistant"]').length > n, before, { timeout: 30000 })
    .catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="停止生成"]').length === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(400);
}

/* ------------------------------- 验收步骤 -------------------------------- */

async function settingsAi() {
  return page.evaluate(async () => {
    const repos = await import("/src/core/db/repos/index.ts");
    const settings = await repos.settingsRepo.get();
    return settings.ai || {};
  });
}

async function setActiveModel(id) {
  return page.evaluate(async (modelId) => {
    const repos = await import("/src/core/db/repos/index.ts");
    const settings = await repos.settingsRepo.get();
    const ai = settings.ai || {};
    await repos.settingsRepo.save({ ai: { ...ai, activeModelId: modelId } });
    const after = await repos.settingsRepo.get();
    return after.ai.activeModelId;
  }, id);
}

async function main() {
  await step("准备：写入验收数据", async () => {
    await page.route("**/chat/completions", async (route) => {
      let payload = {};
      try {
        payload = route.request().postDataJSON() || {};
      } catch {
        payload = {};
      }
      const blob = JSON.stringify(payload.messages || []);
      const isGeneration = blob.indexOf("命题器") >= 0;
      meta.mockRequests.push({
        model: payload.model || "",
        stream: payload.stream === true,
        hasReasoningField: payload.reasoning_effort !== undefined,
        reasoningEffort: payload.reasoning_effort || "",
        isGeneration,
      });
      if (isGeneration) {
        const item = {
          type: "material",
          subject: "化学",
          stem: "[b]验收材料[/b]：化学方程式与离子反应知识点梳理。",
          answer: "",
          analysis: "",
          score: 0,
          difficulty: 2,
          tags: ["验收"],
          source: "verify-d30",
        };
        await route.fulfill({
          status: 200,
          headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
          body: sse(JSON.stringify([item])),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body: sse("验收模拟回复：已收到。"),
      });
    });

    await gotoHash("/");
    await waitVisible(page.locator("[data-desk-welcome]"), 20000, "桌面首页");
    meta.prepared = await prepareData();
    check("准备", "示例数据已加载", meta.prepared.demoLoaded === true, meta.prepared.demoLoaded);
    check("准备", "设置页已写入两个模型", meta.prepared.savedModelCount === 2, meta.prepared.savedModelCount);
    check("准备", "复制模型为当前模型（verify-model-a）", meta.prepared.savedActiveModelId === "verify-model-a", meta.prepared.savedActiveModelId);
    check("准备", "思考强度已初始化为 high", meta.prepared.savedEffort === "high", meta.prepared.savedEffort);
    await shot("01-prepared", "准备完成：桌面首页");
  });

  await step("答题卡模式不显示题干", async () => {
    await gotoHash("/paper/demo-paper-1/answer");
    await waitVisible(page.locator("[data-answer-page]"), 25000, "作答页");
    const listText = await page.locator("[data-answer-content]").innerText();
    check("答题卡", "逐题模式显示题干", listText.indexOf(STEM_MARKER) >= 0, listText.slice(0, 80));

    await page.locator("[data-answer-mode-toggle]").click();
    await page.waitForFunction(() => {
      const root = document.querySelector("[data-answer-page]");
      return !!(root && root.getAttribute("data-answer-mode") === "sheet");
    }, null, { timeout: 10000 });
    const mode = await page.locator("[data-answer-page]").getAttribute("data-answer-mode");
    check("答题卡", "切换到答题卡模式（data-answer-mode=sheet）", mode === "sheet", mode);
    const sheetCount = await countLocator("[data-answer-sheet-question]");
    check("答题卡", "答题卡渲染全部题目", sheetCount >= 5, sheetCount);
    const sheetText = await page.locator("[data-answer-sheet]").innerText();
    check("答题卡", "答题卡不显示题干", sheetText.indexOf(STEM_MARKER) < 0, sheetText.slice(0, 120));
    check("答题卡", "答题卡保留选项控件", (await countLocator("[data-answer-sheet-option]")) >= 4, await countLocator("[data-answer-sheet-option]"));
    check("答题卡", "答题卡保留填空输入", (await countLocator("[data-answer-sheet-textarea], [data-answer-sheet] input")) > 0, "");
    await shot("02-answer-sheet", "答题卡模式：只有题号与作答控件，不显示题干");

    await page.locator("[data-answer-mode-toggle]").click();
    await page.waitForFunction(() => {
      const root = document.querySelector("[data-answer-page]");
      return !!(root && root.getAttribute("data-answer-mode") === "list");
    }, null, { timeout: 10000 });
    const listAgain = await page.locator("[data-answer-content]").innerText();
    check("答题卡", "切回逐题模式后重新显示题干", listAgain.indexOf(STEM_MARKER) >= 0, "");
  });

  await step("模型与思考强度面板（默认 High）", async () => {
    await gotoHash("/assistant");
    const trigger = page.locator("[data-ai-thinking-select]");
    await waitVisible(trigger, 20000, "思考强度触发器");
    check("思考强度", "存在思考强度触发器", (await trigger.count()) === 1, await trigger.count());
    const ariaLabel = (await trigger.getAttribute("aria-label")) || "";
    check("思考强度", "触发器 aria-label 说明模型与思考强度", ariaLabel.indexOf("模型") >= 0 && ariaLabel.indexOf("思考强度") >= 0, ariaLabel);
    check("思考强度", "旧的四档按钮已移除", (await countLocator('[role="radiogroup"][aria-label="思考强度"]')) === 0, await countLocator('[role="radiogroup"][aria-label="思考强度"]'));
    check("思考强度", "默认为 high", (await trigger.getAttribute("data-ai-thinking-value")) === "high", await trigger.getAttribute("data-ai-thinking-value"));
    const initialAi = await settingsAi();
    check("思考强度", "默认值持久化为 reasoningEffort=high", initialAi.reasoningEffort === "high", initialAi.reasoningEffort);

    await trigger.click();
    await waitVisible(page.locator("[data-ai-model-panel]"), 10000, "模型与思考强度面板");
    const options = await page.locator("[data-ai-thinking-option]").evaluateAll((els) => els.map((el) => ({ value: el.getAttribute("data-ai-thinking-value") || "", text: (el.textContent || "").trim() })));
    check("思考强度", "四档选项值为 off/low/high/max", JSON.stringify(options.map((o) => o.value)) === JSON.stringify(["off", "low", "high", "max"]), JSON.stringify(options.map((o) => o.value)));
    check("思考强度", "四档文案为 关闭/低/高/最高", JSON.stringify(options.map((o) => o.text)) === JSON.stringify(["关闭", "低", "高", "最高"]), JSON.stringify(options.map((o) => o.text)));

    await page.locator('[data-ai-thinking-option][data-ai-thinking-value="max"]').click();
    await page.waitForTimeout(250);
    check("思考强度", "切换到 max 后触发器值更新", (await trigger.getAttribute("data-ai-thinking-value")) === "max", await trigger.getAttribute("data-ai-thinking-value"));
    const maxAi = await settingsAi();
    check("思考强度", "max 持久化到设置", maxAi.reasoningEffort === "max", maxAi.reasoningEffort);
    await shot("03-thinking-select", "模型 / 思考强度面板：Off/Low/High/Max");

    await trigger.click();
    await waitVisible(page.locator("[data-ai-model-panel]"), 10000, "模型与思考强度面板");
    await page.locator('[data-ai-thinking-option][data-ai-thinking-value="high"]').click();
    await page.waitForTimeout(250);
    const backAi = await settingsAi();
    check("思考强度", "切回 high 并持久化", backAi.reasoningEffort === "high", backAi.reasoningEffort);
  });

  await step("多模型：设置页配置 / 读图开关 / 温度说明", async () => {
    await gotoHash("/settings");
    await waitVisible(page.locator("[data-ai-models]"), 20000, "模型设置区");
    check("多模型", "模型列表渲染", (await countLocator("[data-ai-model-item]")) === 2, await countLocator("[data-ai-model-item]"));
    const countText = await page.locator("[data-ai-model-count]").innerText();
    check("多模型", "模型数量展示为 2", /(^|\D)2(\D|$)/.test((countText || "").trim()), countText);
    const activeItem = page.locator('[data-ai-model-item][data-ai-model-id="verify-model-a"]');
    check("多模型", "当前模型为 verify-model-a", (await activeItem.getAttribute("data-ai-model-active")) === "true", await activeItem.getAttribute("data-ai-model-active"));

    const itemB = page.locator('[data-ai-model-item][data-ai-model-id="verify-model-b"]');
    await itemB.locator("[data-ai-model-edit]").click();
    await waitVisible(page.locator("[data-ai-model-form]"), 10000, "模型编辑表单");
    const vision = await page.locator("[data-ai-model-form] [data-ai-model-vision]").getAttribute("data-ai-model-vision");
    check("多模型", "视觉模型 B 的读图开关为开启", vision === "true", vision);
    const nameInput = page.locator('[data-ai-model-form] input[aria-label="AI 模型名"]');
    check("多模型", "旧字段仍可用（AI 模型名=mock-vision）", (await nameInput.inputValue()) === "mock-vision", await nameInput.inputValue());
    const hint = page.locator("[data-ai-model-temperature-hint]");
    const hintText = (await hint.count()) > 0 ? (await hint.innerText()) : "";
    check("多模型", "温度参数有说明文字", hintText.indexOf("稳定") >= 0 && hintText.indexOf("发散") >= 0, hintText);
    check("多模型", "说明包含学习场景建议区间", hintText.indexOf("0.2") >= 0 && hintText.indexOf("0.5") >= 0, hintText);
    for (const label of ["AI BaseURL", "AI API Key", "AI 模型名", "AI 温度"]) {
      check("多模型", "设置字段可访问：" + label, (await countLocator('input[aria-label="' + label + '"]')) > 0, "");
    }
    const body = await bodyText();
    check("多模型", "设置页不再出现「最大工具步数」", body.indexOf("最大工具步数") < 0, "");
    check("多模型", "无 maxToolSteps 输入框", (await countLocator('input[aria-label*="工具步数"]')) === 0, "");
    await shot("04-ai-models", "设置页：多模型列表 + 读图开关 + 温度说明");

    const canRead = await page.evaluate(async () => {
      const models = await import("/src/core/ai/models.ts");
      const repos = await import("/src/core/db/repos/index.ts");
      const settings = await repos.settingsRepo.get();
      const ai = models.normalizeAiSettings(settings.ai || {});
      const a = (ai.models || []).find((m) => m.id === "verify-model-a");
      const b = (ai.models || []).find((m) => m.id === "verify-model-b");
      return { a: models.canReadImages(a), b: models.canReadImages(b) };
    });
    check("多模型", "canReadImages(A)=false", canRead.a === false, canRead.a);
    check("多模型", "canReadImages(B)=true", canRead.b === true, canRead.b);

    const activateB = await page.locator('[data-ai-model-item][data-ai-model-id="verify-model-b"] [data-ai-model-activate]').count();
    const activateA = await page.locator('[data-ai-model-item][data-ai-model-id="verify-model-a"] [data-ai-model-activate]').count();
    check("多模型", "非当前模型提供启用按钮", activateB === 1 && activateA === 0, JSON.stringify({ b: activateB, a: activateA }));
    check("多模型", "当前模型展示使用中标记", (await page.locator('[data-ai-model-item][data-ai-model-id="verify-model-a"] [data-ai-model-current]').count()) === 1, await page.locator('[data-ai-model-item][data-ai-model-id="verify-model-a"] [data-ai-model-current]').count());
    const back = await page.evaluate(async () => {
      const models = await import("/src/core/ai/models.ts");
      const repos = await import("/src/core/db/repos/index.ts");
      return models.normalizeAiSettings((await repos.settingsRepo.get()).ai || {});
    });
    check("多模型", "归一化后保留两个模型", (back.models || []).length === 2, (back.models || []).length);
  });

  await step("模型面板 + 回复链接 + 思考过程滚动到底", async () => {
    await gotoHash("/assistant");
    const trigger = page.locator("[data-ai-model-select]");
    await waitVisible(trigger, 20000, "模型触发器");
    check("对话内模型", "输入条提供模型选择触发器", (await trigger.count()) === 1, await trigger.count());
    check("对话内模型", "当前模型为 verify-model-a", (await trigger.getAttribute("data-ai-model-id")) === "verify-model-a", await trigger.getAttribute("data-ai-model-id"));
    await trigger.click();
    await waitVisible(page.locator("[data-ai-model-panel]"), 10000, "模型选择面板");
    const modelOptions = await page.locator("[data-ai-model-option]").evaluateAll((els) => els.map((el) => el.getAttribute("data-ai-model-id") || ""));
    check("对话内模型", "面板包含两个模型", modelOptions.length === 2, JSON.stringify(modelOptions));
    await page.locator('[data-ai-model-option][data-ai-model-id="verify-model-b"]').click();
    await page.waitForTimeout(250);
    const switched = await settingsAi();
    check("对话内模型", "切换模型持久化 activeModelId", switched.activeModelId === "verify-model-b", switched.activeModelId);
    await trigger.click();
    await waitVisible(page.locator("[data-ai-model-panel]"), 10000, "模型选择面板");
    await page.locator('[data-ai-model-option][data-ai-model-id="verify-model-a"]').click();
    await page.waitForTimeout(250);

    const chatItem = page.locator('[data-ai-chat-item][data-chat-id="verify-d30-chat"]');
    await waitVisible(chatItem, 20000, "验收会话");
    await chatItem.locator("button").first().click();
    const link = page.locator('[data-ai-reply-link-to="/paper/demo-paper-1"]');
    await waitVisible(link, 20000, "回复下方链接");
    check("回复链接", "回复下方渲染跳转链接按钮", (await link.count()) >= 1, await link.count());

    const toggle = page.locator("[data-ai-process-toggle]").first();
    await waitVisible(toggle, 10000, "思考过程折叠按钮");
    await toggle.click();
    await waitVisible(page.locator("[data-ai-process-scroll]"), 10000, "思考过程滚动区");
    // 完整思考默认收起为一行摘要，逐条展开让内容真实超出面板高度
    const thoughtButtons = page.locator("[data-ai-thought] p[role=button]");
    const thoughtCount = await thoughtButtons.count();
    for (let index = 0; index < thoughtCount; index += 1) {
      await thoughtButtons.nth(index).click();
    }
    await page.waitForTimeout(400);
    const expandedCount = await countLocator('[data-ai-thought-expanded="on"]');
    check("思考过程", "完整思考可逐条展开", thoughtCount > 0 && expandedCount === thoughtCount, JSON.stringify({ total: thoughtCount, expanded: expandedCount }));
    const scroll = await page.locator("[data-ai-process-scroll]").first().evaluate((el) => ({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    check("思考过程", "思考过程区域可滚动（内容超出高度）", scroll.scrollHeight > scroll.clientHeight + 20, scroll);
    check("思考过程", "思考过程自动滚动到最下方", scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 4, scroll);
    await shot("05-ai-reply-link-process", "回复下方链接 + 思考过程滚到底");

    const hashBefore = await currentHash();
    check("回复链接", "打开会话时链接不会自动跳转", hashBefore.indexOf("/assistant") >= 0, hashBefore);
    await link.first().click();
    await waitHash("/paper/demo-paper-1", 15000);
    const hashAfter = await currentHash();
    check("回复链接", "点击链接后跳转到目标页面", hashAfter.indexOf("/paper/demo-paper-1") >= 0, hashBefore + " -> " + hashAfter);
  });

  await step("「+」添加上下文：资料 / 试卷 / 错题 / 本机文件", async () => {
    await gotoHash("/assistant");
    await waitVisible(page.locator('[aria-label="新建对话"]'), 20000, "新建对话按钮");
    await page.locator('[aria-label="新建对话"]').click();
    await waitVisible(page.locator("[data-ai-composer]"), 10000, "输入条");

    const plus = page.locator("[data-ai-composer-plus]");
    await plus.click();
    await waitVisible(page.locator("[data-ai-quick-menu]"), 10000, "快捷指令菜单");
    const actions = await page.locator("[data-ai-quick-menu] [data-ai-attach-action]").evaluateAll((els) => els.map((el) => el.getAttribute("data-ai-attach-action")));
    check("上下文", "菜单提供四种上下文入口", JSON.stringify(actions) === JSON.stringify(["resource", "paper", "wrong", "local"]), JSON.stringify(actions));

    async function ensureMenu() {
      if ((await page.locator("[data-ai-quick-menu]").count()) === 0) {
        await plus.click();
        await waitVisible(page.locator("[data-ai-quick-menu]"), 10000, "快捷指令菜单");
      }
    }

    async function pickAttachment(mode) {
      await ensureMenu();
      await page.locator('[data-ai-quick-menu] [data-ai-attach-action="' + mode + '"]').click();
      const option = page.locator('[data-ai-attachment-option][data-ai-attachment-kind="' + mode + '"]').first();
      await waitVisible(option, 15000, "上下文选项 " + mode);
      await option.click();
      await page.waitForTimeout(250);
    }

    await pickAttachment("resource");
    check("上下文", "选择资料后生成附件 chip", (await countLocator("[data-ai-attachment-chip]")) === 1, await countLocator("[data-ai-attachment-chip]"));
    await pickAttachment("paper");
    check("上下文", "添加试卷后共 2 个附件", (await countLocator("[data-ai-attachment-chip]")) === 2, await countLocator("[data-ai-attachment-chip]"));
    await pickAttachment("wrong");
    check("上下文", "添加错题后共 3 个附件", (await countLocator("[data-ai-attachment-chip]")) === 3, await countLocator("[data-ai-attachment-chip]"));

    const chooserPromise = page.waitForEvent("filechooser", { timeout: 10000 });
    await ensureMenu();
    await page.locator('[data-ai-quick-menu] [data-ai-attach-action="local"]').click();
    const chooser = await chooserPromise;
    await chooser.setFiles(LOCAL_FILE);
    await page.waitForFunction(() => document.querySelectorAll("[data-ai-attachment-chip]").length >= 4, null, { timeout: 15000 });
    check("上下文", "选择本机文件后共 4 个附件", (await countLocator("[data-ai-attachment-chip]")) === 4, await countLocator("[data-ai-attachment-chip]"));
    const kinds = await page.locator("[data-ai-attachment-chip]").evaluateAll((els) => els.map((el) => el.getAttribute("data-ai-attachment-kind")));
    const chipText = await page.locator("[data-ai-attachments]").innerText();
    check("上下文", "附件覆盖 资料/试卷/错题", ["resource", "paper", "wrong"].every((kind) => kinds.indexOf(kind) >= 0) && kinds.length === 4, JSON.stringify(kinds));
    check("上下文", "本机文件以附件形式加入", chipText.indexOf("d30-note.md") >= 0, chipText.slice(0, 200));
    await shot("06-attachments", "「+」添加上下文：资料/试卷/错题/本机文件");

    await sendMessage("验收：带上这四份上下文继续聊");
    const lastUser = page.locator('[data-ai-message][data-role="user"]').last();
    const bubbleAttachments = await lastUser.locator("[data-ai-message-attachment]").count();
    check("上下文", "用户消息气泡展示 4 个附件", bubbleAttachments === 4, bubbleAttachments);
    const persisted = await page.evaluate(async () => {
      const schema = await import("/src/core/db/schema.ts");
      const rows = (await schema.db.messages.toArray()).filter((row) => row.role === "user");
      return rows.map((row) => ({ count: (row.attachments || []).length, kinds: (row.attachments || []).map((a) => a.kind) }));
    });
    const matched = persisted.find((row) => row.count === 4);
    check("上下文", "附件随消息持久化到数据库", !!matched, JSON.stringify(persisted));
    if (matched) {
      check("上下文", "持久化的附件类型正确", matched.kinds.indexOf("resource") >= 0 && matched.kinds.indexOf("paper") >= 0 && matched.kinds.indexOf("wrong") >= 0, JSON.stringify(matched.kinds));
    }
  });

  await step("AI 现场命题可生成非题目内容（material）", async () => {
    const result = await page.evaluate(async () => {
      const paper = await import("/src/core/ai/executors/paper.ts");
      const schema = await import("/src/core/db/schema.ts");
      const tool = paper.paperTools.find((item) => item.name === "question_generate");
      const outcome = await tool.run(
        { subject: "化学", topic: "知识点梳理", count: 1, types: ["material"] },
        { chatId: "verify-d30-chat" },
      );
      const ids = outcome.ok && outcome.data && Array.isArray(outcome.data.ids) ? outcome.data.ids : [];
      const rows = [];
      for (const id of ids) {
        const row = await schema.db.questions.get(id);
        if (row) rows.push({ id: row.id, type: row.type, score: row.score, stem: row.stem });
      }
      return {
        ok: outcome.ok === true,
        message: outcome.ok ? "" : outcome.message || "",
        items: outcome.ok && outcome.data ? outcome.data.items || [] : [],
        ids,
        rows,
      };
    });
    meta.execResults.questionGenerate = result;
    meta.createdQuestionIds = result.ids || [];
    check("现场命题", "question_generate 执行成功", result.ok === true, result.ok ? result.ids.join(",") : result.message);
    check("现场命题", "生成结果类型为 material", result.items.length === 1 && result.items[0].type === "material", JSON.stringify(result.items));
    check("现场命题", "material 已入库且类型正确", result.rows.length === 1 && result.rows[0].type === "material", JSON.stringify(result.rows));
    check("现场命题", "material 不参与计分（score=0）", result.rows.length === 1 && result.rows[0].score === 0, result.rows.length ? result.rows[0].score : null);
    check("现场命题", "material 内容来自模型返回", result.rows.length === 1 && result.rows[0].stem.indexOf("验收材料") >= 0, result.rows.length ? result.rows[0].stem.slice(0, 60) : "");
    check("现场命题", "命题内部请求提示词为命题器", meta.mockRequests.some((request) => request.isGeneration === true), JSON.stringify(meta.mockRequests));
  });

  await step("契约：导航不自动跳转 / 工具调用无上限 / 提示词更新", async () => {
    const sources = await page.evaluate(async () => {
      const read = async (url) => {
        const response = await fetch(url);
        return { ok: response.ok, text: await response.text() };
      };
      const agent = await read("/src/core/ai/agent.ts");
      const ui = await read("/src/core/ai/executors/ui.ts");
      const prompt = await read("/src/core/ai/prompt.ts");
      const repos = await import("/src/core/db/repos/index.ts");
      const settings = await repos.settingsRepo.get();
      const promptApi = await import("/src/core/ai/prompt.ts");
      const systemPrompt = await promptApi.buildSystemPrompt(settings);
      return {
        agent: agent.text,
        ui: ui.text,
        prompt: prompt.text,
        systemPrompt,
        fetchOk: agent.ok && ui.ok && prompt.ok,
      };
    });
    check("契约", "提示词模块可加载", sources.fetchOk === true, sources.fetchOk);
    check("契约", "Agent 源码不再引用 maxToolSteps", sources.agent.indexOf("maxToolSteps") < 0, sources.agent.indexOf("maxToolSteps"));
    check("契约", "导航工具不再直接改 location.hash", !/location\.hash\s*=/.test(sources.ui), /location\.hash\s*=/.test(sources.ui));
    check("契约", "系统提示词说明链接由界面展示", sources.systemPrompt.indexOf("链接") >= 0, sources.systemPrompt.length);
    check("契约", "系统提示词声明不会自动跳转", sources.systemPrompt.indexOf("自动跳转") >= 0 || sources.systemPrompt.indexOf("不会跳转") >= 0, "");
    check("契约", "系统提示词保留 ui_navigate 用法", sources.systemPrompt.indexOf("ui_navigate") >= 0, "");
  });

  await step("清理：还原设置与演示数据", async () => {
    const cleanup = await cleanupData(meta.prepared.originalAi, meta.createdQuestionIds || []);
    meta.cleanup = cleanup;
    check("清理", "演示数据已清理", cleanup.demoLoaded === false, cleanup.demoLoaded);
    check("清理", "会话已清理", cleanup.chats === 0, cleanup.chats);
    check("清理", "验收操作日志已清理", cleanup.logs === 0, cleanup.logs);
    check("清理", "设置已还原（模型 / 思考强度）", cleanup.activeModelId === meta.prepared.originalAi.activeModelId && cleanup.effort === meta.prepared.originalAi.reasoningEffort, JSON.stringify({ active: cleanup.activeModelId, effort: cleanup.effort }));
  });
}

async function run() {
  log("[verify-d30] base=" + BASE + " chrome=" + CHROME + " headed=" + HEADED);
  session = await launchBrowser({
    chromePath: CHROME,
    headless: !HEADED,
    viewport: VIEWPORT,
    tmpDir: path.join(TMP_DIR, "d30-profile"),
  });
  page = session.page;
  meta.browserVersion = session.version || "";
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (/DevTools|vite|favicon|WebSocket connection|ERR_NETWORK_IO_SUSPENDED/i.test(text)) return;
    consoleErrors.push({ text, location: message.location() });
  });
  page.on("pageerror", (error) => {
    pageErrors.push({ message: error.message, stack: error.stack || "" });
  });

  let failed = null;
  try {
    await main();
  } catch (error) {
    failed = error && error.message ? error.message : String(error);
    log("[verify-d30] 验收失败: " + failed);
    try {
      if (meta.prepared) {
        await cleanupData(meta.prepared.originalAi, meta.createdQuestionIds || []);
        log("[verify-d30] 失败后已尝试清理数据");
      }
    } catch (cleanupError) {
      log("[verify-d30] 失败后清理数据失败: " + (cleanupError && cleanupError.message ? cleanupError.message : cleanupError));
    }
  }

  const ok = !failed && checks.every((item) => item.ok) && consoleErrors.length === 0 && pageErrors.length === 0;
  const report = writeReport(ok, failed ? "run" : "all", failed);
  const summary = report.summary;
  log("");
  log("[verify-d30] RESULT " + (ok ? "PASS" : "FAIL") + " steps=" + summary.steps + " checks=" + summary.checks + " failed=" + summary.failedChecks + " console=" + summary.consoleErrors + " page=" + summary.pageErrors);
  await session.close();
  process.exit(ok ? 0 : 1);
}

run().catch(async (error) => {
  log("[verify-d30] 启动失败: " + (error && error.stack ? error.stack : error));
  if (session) {
    try {
      await session.close();
    } catch {
      /* ignore */
    }
  }
  process.exit(1);
});
