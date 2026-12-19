#!/usr/bin/env node
/**
 * verify-d29 —— 0.3.2 三项更新验收（AI 思考强度 / 答题卡与图片作答 / 中途退出三选一 / 手机侧栏抽屉）
 *
 * 运行：VDESK_URL=http://127.0.0.1:5174 npm run verify:d29
 * 报告：artifacts/verify-report-d29.json；截图：artifacts/d29-*.png；失败截图：artifacts/failures/d29-*.png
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
const MOCK_BASE = BASE + "/mock-api/v1";
const VIEWPORT = { width: 1440, height: 900 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };
const HEADED = process.env.VDESK_HEADED === "1";
const CHROME = process.env.CHROME_PATH || DEFAULT_CHROME;
const PNG = path.join(TMP_DIR, "d29-answer.png");
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const startedAt = Date.now();
const startedAtISO = new Date(startedAt).toISOString();
const steps = [];
const checks = [];
const shots = [];
const consoleErrors = [];
const pageErrors = [];
const meta = { mockRequests: [], originalAi: null, prep: null, chatId: null, browserVersion: null };

let currentStepName = "setup";
let session = null;
let page = null;

class StepFailure extends Error {}

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join("/");
}

function log(...args) {
  console.log(...args);
}

function slug(s) {
  const out = String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return out || "step";
}

function check(label, ok, detail) {
  const entry = { step: currentStepName, label, ok: !!ok };
  if (detail !== undefined) {
    entry.detail = typeof detail === "string" ? detail : JSON.stringify(detail);
  }
  checks.push(entry);
  log((entry.ok ? "[PASS] " : "[FAIL] ") + currentStepName + " | " + label + (entry.detail ? " | " + entry.detail : ""));
  return entry.ok;
}

async function step(name, fn) {
  currentStepName = name;
  const started = Date.now();
  const failedBefore = checks.filter((c) => !c.ok).length;
  const entry = { name, ok: true, startedAt: new Date(started).toISOString(), checks: [] };
  log("");
  log("=== " + name + " ===");
  try {
    await fn();
  } catch (error) {
    entry.ok = false;
    entry.error = error && error.message ? error.message : String(error);
    console.error("[STEP ERROR] " + entry.error);
    try {
      await page.screenshot({ path: path.join(FAILURES, "d29-" + slug(name) + ".png"), fullPage: false });
    } catch {
      /* ignore */
    }
  }
  const failedAfter = checks.filter((c) => !c.ok).length;
  entry.failedChecks = failedAfter - failedBefore;
  if (entry.failedChecks > 0) entry.ok = false;
  entry.durationMs = Date.now() - started;
  entry.checkCount = checks.filter((c) => c.step === name).length;
  steps.push(entry);
  return entry;
}

async function waitVisible(locator, timeout, label) {
  try {
    await locator.first().waitFor({ state: "visible", timeout: timeout || 15000 });
    return true;
  } catch (error) {
    if (label) log("[WARN] 等待可见超时: " + label);
    return false;
  }
}

async function bodyText() {
  return page.locator("body").innerText();
}

async function currentHash() {
  return page.evaluate(() => location.hash);
}

async function gotoHash(hash) {
  await page.goto(BASE + "/#" + hash, { waitUntil: "domcontentloaded" });
}

function waitHashExact(hash, timeout) {
  return page
    .waitForFunction((want) => location.hash === want, hash, { timeout: timeout || 15000 })
    .then(() => true)
    .catch(() => false);
}

function waitHashPrefix(prefix, timeout) {
  return page
    .waitForFunction((want) => location.hash.startsWith(want), prefix, { timeout: timeout || 15000 })
    .then(() => true)
    .catch(() => false);
}

async function progressText() {
  return page.evaluate(() => {
    const el = document.querySelector("[data-answer-progress]");
    return el ? el.textContent || "" : "";
  });
}

async function answerMode() {
  return page.evaluate(() => {
    const el = document.querySelector("[data-answer-page]");
    return el ? el.getAttribute("data-answer-mode") : null;
  });
}

async function waitForMode(mode, timeout) {
  try {
    await page.waitForFunction(
      (want) => {
        const el = document.querySelector("[data-answer-page]");
        return !!el && el.getAttribute("data-answer-mode") === want;
      },
      mode,
      { timeout: timeout || 10000 },
    );
    return true;
  } catch {
    return false;
  }
}

/** 点切换按钮直到进入目标模式（偶发单击未生效时重试；每次点击前先读当前模式，避免来回翻转） */
async function setAnswerMode(target, attempts) {
  const toggle = page.locator("[data-answer-mode-toggle]");
  for (let i = 0; i < (attempts || 4); i += 1) {
    if ((await answerMode()) === target) return true;
    await toggle.click({ timeout: 5000 }).catch(() => {});
    if (await waitForMode(target, 3000)) return true;
    await page.waitForTimeout(300);
  }
  return (await answerMode()) === target;
}

async function waitForQuestionCount(count, timeout) {
  try {
    await page.waitForFunction(
      (want) => document.querySelectorAll("[data-answer-question]").length >= want,
      count,
      { timeout: timeout || 20000 },
    );
    return true;
  } catch {
    return false;
  }
}

async function shot(name, note) {
  await page.waitForTimeout(250);
  const file = path.join(ARTIFACTS, "d29-" + name + ".png");
  await page.screenshot({ path: file, fullPage: false });
  const entry = { name, note: note || "", file: rel(file), hash: await currentHash(), at: new Date().toISOString() };
  shots.push(entry);
  log("[SHOT] " + entry.file + (note ? " | " + note : ""));
  return entry.file;
}

function reportSummary() {
  const passedChecks = checks.filter((c) => c.ok).length;
  const passedSteps = steps.filter((s) => s.ok).length;
  return {
    steps: steps.length,
    passedSteps,
    failedSteps: steps.length - passedSteps,
    checks: checks.length,
    passedChecks,
    failedChecks: checks.length - passedChecks,
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
  };
}

function writeReport(ok, phase, error) {
  const report = {
    tool: "verify-d29",
    mode: "browser",
    ok,
    phase,
    scope: ["ai-thinking", "ai-operation-panel", "answer-sheet", "answer-images", "exit-draft", "mobile-drawers"],
    base: BASE,
    url: page ? page.url() : BASE,
    viewport: VIEWPORT,
    chrome: CHROME,
    headed: HEADED,
    browserVersion: meta.browserVersion,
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
  const file = path.join(ARTIFACTS, "verify-report-d29.json");
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  log("[REPORT] " + rel(file));
  return report;
}

async function prepareData(mockBase) {
  return page.evaluate(async (base) => {
    const demo = await import("/src/core/demo/index.ts");
    const schema = await import("/src/core/db/schema.ts");
    const repos = await import("/src/core/db/repos/index.ts");
    const db = schema.db;
    const hadDemo = await demo.hasDemoData();
    if (hadDemo) await demo.clearDemoData();
    const staleAttempts = (await db.attempts.toArray()).filter((a) => a.paperId === "demo-paper-1");
    if (staleAttempts.length) await db.attempts.bulkDelete(staleAttempts.map((a) => a.id));
    await db.chats.clear();
    await db.messages.clear();
    await db.opLogs.clear();
    await demo.loadDemoData();
    const settingsBefore = await repos.settingsRepo.get();
    const originalAi = settingsBefore && settingsBefore.ai ? { ...settingsBefore.ai } : {};
    const ai = {
      ...originalAi,
      baseUrl: base,
      apiKey: "sk-verify-d29",
      model: "mock-model",
      demoMode: false,
      confirmWrites: false,
      reasoningEffort: "high",
      models: [
        {
          id: "verify-d29-model",
          name: "验收模型",
          baseUrl: base,
          apiKey: "sk-verify-d29",
          model: "mock-model",
          temperature: 0.3,
          vision: false,
        },
      ],
      activeModelId: "verify-d29-model",
    };
    await repos.settingsRepo.save({ ai });
    const after = await repos.settingsRepo.get();
    const paper = await db.papers.get("demo-paper-1");
    const questions = (await db.questions.toArray()).filter((q) => String(q.id).indexOf("demo-q-") === 0);
    return {
      hadDemo,
      demoLoaded: await demo.hasDemoData(),
      hasPaper: !!paper,
      questionCount: questions.length,
      originalAi,
      savedBaseUrl: after.ai.baseUrl,
      savedEffort: after.ai.reasoningEffort,
      savedDemoMode: after.ai.demoMode,
    };
  }, mockBase);
}

async function cleanupData(originalAi) {
  return page.evaluate(async (orig) => {
    const demo = await import("/src/core/demo/index.ts");
    const schema = await import("/src/core/db/schema.ts");
    const repos = await import("/src/core/db/repos/index.ts");
    const db = schema.db;
    const attempts = (await db.attempts.toArray()).filter((a) => a.paperId === "demo-paper-1");
    if (attempts.length) await db.attempts.bulkDelete(attempts.map((a) => a.id));
    await db.opLogs.delete("verify-op-d29");
    await db.chats.clear();
    await db.messages.clear();
    await demo.clearDemoData();
    const current = await repos.settingsRepo.get();
    const ai = { ...(current.ai || {}), ...(orig || {}) };
    await repos.settingsRepo.save({ ai });
    const after = await repos.settingsRepo.get();
    return {
      demoLoaded: await demo.hasDemoData(),
      apiKey: after.ai.apiKey,
      baseUrl: after.ai.baseUrl,
      effort: after.ai.reasoningEffort,
      chats: await db.chats.count(),
      logs: await db.opLogs.count(),
    };
  }, originalAi);
}

async function waitForRequestCount(target, timeout) {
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
  const beforeAssistant = await page.locator('[data-ai-message][data-role="assistant"]').count();
  const requestTarget = meta.mockRequests.length + 1;
  await textarea.fill(text);
  await textarea.press("Enter");
  await waitForRequestCount(requestTarget, 20000);
  try {
    await page.waitForFunction((n) => document.querySelectorAll('[data-ai-message][data-role="assistant"]').length > n, beforeAssistant, { timeout: 30000 });
  } catch {
    /* 允许超时后在断言里暴露 */
  }
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="停止生成"]').length === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(400);
}

async function main() {
  fs.writeFileSync(PNG, Buffer.from(PNG_B64, "base64"));

  session = await launchBrowser({
    chromePath: CHROME,
    headless: !HEADED,
    viewport: VIEWPORT,
    tmpDir: path.join(TMP_DIR, "d29-profile"),
  });
  page = session.page;
  meta.browserVersion = await page.evaluate(() => navigator.userAgent);

  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    // page.reload 会打断 Vite HMR 的 WebSocket，属 dev-only 噪声（生产无 HMR）
    if (/DevTools|vite|favicon|WebSocket connection|ERR_NETWORK_IO_SUSPENDED/i.test(text)) return;
    consoleErrors.push({ text, at: new Date().toISOString() });
  });
  page.on("pageerror", (error) => {
    pageErrors.push({ message: error.message, at: new Date().toISOString() });
  });

  await page.route("**/chat/completions", async (route) => {
    const request = route.request();
    let payload = null;
    try {
      payload = JSON.parse(request.postData() || "{}");
    } catch {
      payload = null;
    }
    meta.mockRequests.push({
      at: new Date().toISOString(),
      url: request.url(),
      model: payload ? payload.model : null,
      stream: payload ? payload.stream : null,
      hasReasoningField: payload ? Object.prototype.hasOwnProperty.call(payload, "reasoning_effort") : false,
      reasoningEffort: payload ? payload.reasoning_effort : null,
      messageCount: payload && Array.isArray(payload.messages) ? payload.messages.length : null,
    });
    const sse = [
      "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: "验收模拟回复：已收到。" } }] }),
      "",
      "data: " + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
      "",
      "data: [DONE]",
      "",
      "",
    ].join("\n");
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
      body: sse,
    });
  });

  await step("准备：示例数据与本地模型配置", async () => {
    await gotoHash("/");
    check("桌面首页已渲染", await waitVisible(page.locator("[data-desk-welcome]"), 20000, "vdesk home"));
    const prep = await prepareData(MOCK_BASE);
    meta.prep = prep;
    meta.originalAi = prep.originalAi;
    check("示例试卷已载入", prep.hasPaper, { hasPaper: prep.hasPaper });
    check("示例题目共 5 道", prep.questionCount === 5, prep.questionCount);
    check("模型请求指向本地拦截地址", prep.savedBaseUrl === MOCK_BASE, prep.savedBaseUrl);
    check("初始思考强度为 high（0.3.3 默认档）", prep.savedEffort === "high", prep.savedEffort);
    check("demoMode 关闭（走真实调用链路）", prep.savedDemoMode === false, String(prep.savedDemoMode));
  });

  await step("AI 思考强度：四档控件与持久化", async () => {
    await gotoHash("/assistant");
    check("AI 助手页面已打开", await waitVisible(page.locator("[data-ai-page]"), 20000, "ai page"));
    const thinkingSelect = page.locator('[data-ai-thinking-select]');
    check("输入框下方存在思考强度下拉框", (await thinkingSelect.count()) === 1, await thinkingSelect.count());
    check(
      "下拉框 aria-label 为「思考强度」",
      (await thinkingSelect.first().getAttribute("aria-label")) === "思考强度",
      await thinkingSelect.first().getAttribute("aria-label"),
    );
    const options = await thinkingSelect
      .locator("option")
      .evaluateAll((els) => els.map((el) => ({ value: el.value, label: (el.textContent || "").trim() })));
    check(
      "四档顺序为 off / low / high / max",
      JSON.stringify(options.map((o) => o.value)) === JSON.stringify(["off", "low", "high", "max"]),
      options.map((o) => o.value).join(","),
    );
    check(
      "四档文案为 关闭 / 低 / 高 / 最高",
      JSON.stringify(options.map((o) => o.label)) === JSON.stringify(["关闭", "低", "高", "最高"]),
      options.map((o) => o.label).join(","),
    );
    check("默认选中 high（0.3.3 默认档）", (await thinkingSelect.inputValue()) === "high", await thinkingSelect.inputValue());
    const blockText = await page.evaluate(() => {
      const el = document.querySelector("[data-ai-thinking]");
      return el ? (el.innerText || "").replace(/\s+/g, " ").trim() : "";
    });
    check("显示「思考强度」标题", /思考强度/.test(blockText), blockText);
    const box = await thinkingSelect.boundingBox();
    check("下拉框为紧凑高度（20-48px）", !!box && box.height >= 20 && box.height <= 48, box ? Math.round(box.height) : null);

    await thinkingSelect.selectOption("max");
    await page.waitForTimeout(250);
    check("切换为 max 后下拉值更新", (await thinkingSelect.inputValue()) === "max", await thinkingSelect.inputValue());

    await thinkingSelect.selectOption("high");
    await page.waitForTimeout(250);
    check("切换「高」后下拉值更新", (await thinkingSelect.inputValue()) === "high", await thinkingSelect.inputValue());
    const persistedHigh = await page.evaluate(async () => {
      const repos = await import("/src/core/db/repos/index.ts");
      const settings = await repos.settingsRepo.get();
      return settings.ai ? settings.ai.reasoningEffort : null;
    });
    check("思考强度写入本地设置", persistedHigh === "high", persistedHigh);

    await thinkingSelect.selectOption("off");
    await page.waitForTimeout(200);
    const persistedOff = await page.evaluate(async () => {
      const repos = await import("/src/core/db/repos/index.ts");
      const settings = await repos.settingsRepo.get();
      return settings.ai ? settings.ai.reasoningEffort : null;
    });
    check("可切回 off", persistedOff === "off", persistedOff);
    check("已配置 API Key 时不显示演示横幅", (await page.locator("[data-ai-demo-banner]").count()) === 0);
    await shot("01-ai-thinking", "AI 输入框下方四档思考强度");
  });

  await step("AI 思考强度：请求参数 reasoning_effort", async () => {
    await page.locator('[data-ai-thinking-select]').selectOption("high");
    await page.waitForTimeout(150);
    let start = meta.mockRequests.length;
    await sendMessage("验收：high 档");
    check("一次发送只触发一次模型调用", meta.mockRequests.length === start + 1, meta.mockRequests.length - start);
    check("high 档请求携带 reasoning_effort=high", meta.mockRequests[start] && meta.mockRequests[start].reasoningEffort === "high", meta.mockRequests[start] && meta.mockRequests[start].reasoningEffort);
    check("请求使用流式模式与当前模型", meta.mockRequests[start] && meta.mockRequests[start].stream === true && meta.mockRequests[start].model === "mock-model", meta.mockRequests[start] ? JSON.stringify({ stream: meta.mockRequests[start].stream, model: meta.mockRequests[start].model }) : "no-request");
    const lastAssistant = page.locator('[data-ai-message][data-role="assistant"]').last();
    const replyText = await lastAssistant.innerText().catch(() => "");
    check("模拟流式回复已渲染到对话中", /验收模拟回复/.test(replyText), replyText.replace(/\s+/g, " ").slice(0, 60));

    await page.locator('[data-ai-thinking-select]').selectOption("max");
    await page.waitForTimeout(150);
    start = meta.mockRequests.length;
    await sendMessage("验收：max 档");
    check("max 档请求携带 reasoning_effort=max", meta.mockRequests[start] && meta.mockRequests[start].reasoningEffort === "max", meta.mockRequests[start] && meta.mockRequests[start].reasoningEffort);

    await page.locator('[data-ai-thinking-select]').selectOption("off");
    await page.waitForTimeout(150);
    start = meta.mockRequests.length;
    await sendMessage("验收：off 档");
    check("off 档请求不带 reasoning_effort 字段", meta.mockRequests[start] && meta.mockRequests[start].hasReasoningField === false, meta.mockRequests[start] ? JSON.stringify(meta.mockRequests[start]) : "no-request");
    check("三次调用均已被本地拦截", meta.mockRequests.length === 3, meta.mockRequests.length);
  });

  await step("本次操作：面板与输入框同宽", async () => {
    const inserted = await page.evaluate(async () => {
      const schema = await import("/src/core/db/schema.ts");
      const db = schema.db;
      const chats = await db.chats.toArray();
      if (!chats.length) return null;
      chats.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const chat = chats[0];
      await db.opLogs.put({
        id: "verify-op-d29",
        ts: Date.now(),
        tool: "note_create",
        args: { title: "验收笔记" },
        before: { undoPlan: { actions: [{ kind: "delete", table: "notes", ids: ["verify-note-d29"] }] } },
        affectedIds: [],
        risk: "write",
        undoable: true,
        chatId: chat.id,
        summary: "新建笔记：验收笔记",
      });
      return { chatId: chat.id, title: chat.title || "" };
    });
    check("已写入一条可撤销操作记录", !!inserted, inserted ? JSON.stringify(inserted) : "no-chat");
    if (inserted) {
      meta.chatId = inserted.chatId;
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitVisible(page.locator("[data-ai-page]"), 20000, "ai page after reload");
      const item = page.locator('[data-ai-chat-item][data-chat-id="' + inserted.chatId + '"]');
      await item.waitFor({ state: "visible", timeout: 15000 });
      const oplist = page.locator("[data-ai-oplist]");
      let oplistReady = await waitVisible(oplist, 4000, "oplist on mount");
      if (!oplistReady) {
        await item.locator("button").first().click();
        oplistReady = await waitVisible(oplist, 10000, "oplist after select");
      }
      check("会话挂载后「本次操作」面板出现", oplistReady);
      const oplistText = await oplist.innerText().catch(() => "");
      check("面板显示本次操作计数", /本次操作/.test(oplistText) && /1/.test(oplistText), oplistText.replace(/\s+/g, " ").slice(0, 60));

      const geometry = await page.evaluate(() => {
        const rect = (el) => {
          const r = el.getBoundingClientRect();
          return { left: +r.left.toFixed(1), width: +r.width.toFixed(1), right: +r.right.toFixed(1) };
        };
        const op = document.querySelector("[data-ai-oplist]");
        const composer = document.querySelector("[data-ai-composer]");
        const inner = composer ? composer.querySelector(".mx-auto") : null;
        if (!op || !composer || !inner) return null;
        return { op: rect(op), composer: rect(composer), inner: rect(inner) };
      });
      check("面板与输入框内层容器均存在", !!geometry, geometry ? JSON.stringify(geometry) : "missing");
      if (geometry) {
        check("面板宽度与输入框一致（差值不超过 1px）", Math.abs(geometry.op.width - geometry.inner.width) <= 1, JSON.stringify({ op: geometry.op.width, input: geometry.inner.width }));
        check("面板左边与输入框对齐（差值不超过 1px）", Math.abs(geometry.op.left - geometry.inner.left) <= 1, JSON.stringify({ op: geometry.op.left, input: geometry.inner.left }));
        check("输入卡仍保持 860px 上限", geometry.inner.width <= 861 && geometry.inner.width >= 700, geometry.inner.width);
      }
      await shot("02-ai-operation-panel", "「本次操作」面板与输入框同宽");
    }
  });

  await step("答题卡模式：切换、作答与状态保留", async () => {
    await gotoHash("/paper/demo-paper-1/answer");
    check("作答页已打开", await waitVisible(page.locator("[data-answer-page]"), 20000, "answer page"));
    await waitForQuestionCount(5, 20000);
    check("默认逐题模式", (await answerMode()) === "list", await answerMode());
    check("逐题模式渲染 5 道题", (await page.locator("[data-answer-question]").count()) === 5);

    const toggle = page.locator("[data-answer-mode-toggle]");
    check("顶部有答题卡模式切换按钮", (await toggle.count()) === 1);
    check("切换按钮初始文案为「切换到答题卡模式」", (await toggle.getAttribute("aria-label")) === "切换到答题卡模式");

    check("切换进入答题卡模式", await setAnswerMode("sheet"), await answerMode());
    check("答题卡渲染 5 道题", (await page.locator("[data-answer-sheet-question]").count()) === 5);
    check("答题卡模式下不再渲染逐题卡片", (await page.locator("[data-answer-question]").count()) === 0);
    check("按钮变为「切换到逐题模式」且 aria-pressed=true", (await toggle.getAttribute("aria-label")) === "切换到逐题模式" && (await toggle.getAttribute("aria-pressed")) === "true");
    const sheetText = await page.locator("[data-answer-sheet]").innerText().catch(() => "");
    check("答题卡模式有紧凑排列提示", /答题卡模式/.test(sheetText), sheetText.replace(/\s+/g, " ").slice(0, 40));

    const q1 = page.locator('[data-answer-sheet-question][data-answer-question-id="demo-q-1"]');
    const q2 = page.locator('[data-answer-sheet-question][data-answer-question-id="demo-q-2"]');
    const q3 = page.locator('[data-answer-sheet-question][data-answer-question-id="demo-q-3"]');
    const q5 = page.locator('[data-answer-sheet-question][data-answer-question-id="demo-q-5"]');
    await q1.locator('[data-answer-sheet-option="A"]').click();
    check("答题卡内单选 A 选中", (await q1.locator('[data-answer-sheet-option="A"]').getAttribute("aria-pressed")) === "true");
    await q2.locator('[aria-label="第 2 题 答案 正确"]').click();
    check("答题卡内判断题选中「正确」", (await q2.locator('[aria-label="第 2 题 答案 正确"]').getAttribute("aria-pressed")) === "true");
    await q3.getByLabel("第 3 题 第 1 空").fill("5");
    await q5.locator('[data-answer-sheet-textarea="answer"]').fill("由 f(x)=2x+1 得 f(3)=7，故答案为 7。");
    await page.waitForTimeout(500);
    check("进度更新为已答 4 / 5", /已答\s*4\s*\/\s*5/.test(await progressText()), await progressText());
    check("答题卡内非选择题显示图片作答区", (await q3.locator("[data-answer-images]").count()) === 1);
    check("答题卡内选择题不显示图片作答区", (await q1.locator("[data-answer-images]").count()) === 0);

    await q3.locator('[data-answer-image-input="upload"]').setInputFiles(PNG);
    try {
      await page.waitForFunction(() => document.querySelectorAll('[data-answer-question-id="demo-q-3"] [data-answer-image]').length >= 1, null, { timeout: 20000 });
    } catch {
      /* 断言会暴露 */
    }
    check("答题卡内可上传作答图片", (await q3.locator("[data-answer-image]").count()) === 1);
    const countText = await q3.locator("[data-answer-image-count]").innerText().catch(() => "");
    check("显示已上传图片数量", /已上传\s*1\s*张/.test(countText), countText);
    await page.waitForTimeout(700);
    await shot("03-answer-sheet", "答题卡模式：紧凑题目与图片作答");

    check("切回逐题模式", await setAnswerMode("list"), await answerMode());
    await waitForQuestionCount(5, 10000);
    check("切回逐题模式后进度仍为 4 / 5", /已答\s*4\s*\/\s*5/.test(await progressText()), await progressText());

    check("再次进入答题卡模式", await setAnswerMode("sheet"), await answerMode());
    const sheetQ1A = page.locator('[data-answer-sheet-question][data-answer-question-id="demo-q-1"] [data-answer-sheet-option="A"]');
    const sheetQ1ACount = await sheetQ1A.count();
    check("再次进入答题卡后第 1 题选择仍是 A", sheetQ1ACount === 1 && (await sheetQ1A.first().getAttribute("aria-pressed")) === "true", "count=" + sheetQ1ACount);
    check("再次进入答题卡后第 3 题图片仍在", (await page.locator('[data-answer-sheet-question][data-answer-question-id="demo-q-3"] [data-answer-image]').count()) === 1);
    check("可回到逐题模式（本步收尾）", await setAnswerMode("list"), await answerMode());
    await waitForQuestionCount(5, 10000);
  });

  await step("作答图片：逐题模式入口、预览与删除", async () => {
    const q1 = page.locator('[data-answer-question][data-answer-question-id="demo-q-1"]');
    const q3 = page.locator('[data-answer-question][data-answer-question-id="demo-q-3"]');
    check("非选择题显示图片作答区", (await q3.locator("[data-answer-image-section]").count()) === 1);
    check("选择题不显示图片作答区", (await q1.locator("[data-answer-image-section]").count()) === 0);
    check("作答页保留已上传图片", (await q3.locator("[data-answer-image]").count()) === 1);
    check("拍照入口存在", (await q3.locator("[data-answer-image-camera]").count()) === 1);
    const camera = await q3.locator('[data-answer-image-input="camera"]').evaluate((el) => ({
      accept: el.getAttribute("accept"),
      capture: el.getAttribute("capture"),
    }));
    check("拍照输入带 capture=environment", camera.accept === "image/*" && camera.capture === "environment", JSON.stringify(camera));
    const multiple = await q3.locator('[data-answer-image-input="upload"]').evaluate((el) => el.hasAttribute("multiple"));
    check("上传输入支持多选", multiple);

    await q3.locator("[data-answer-image]").first().click();
    check("点击缩略图打开预览", await waitVisible(page.locator("[data-answer-image-preview]"), 5000, "image preview"));
    await page.locator('[aria-label="关闭图片预览"]').click();
    await page.waitForTimeout(300);
    check("预览可关闭", (await page.locator("[data-answer-image-preview]").count()) === 0);

    await q3.locator("[data-answer-image-remove]").first().click();
    await page.waitForTimeout(400);
    check("可删除作答图片", (await page.locator('[data-answer-question][data-answer-question-id="demo-q-3"]').locator("[data-answer-image]").count()) === 0);
    await page.waitForTimeout(700);
  });

  await step("中途退出：保存 / 不保存 / 取消三选一", async () => {
    const exitButton = page.locator('[aria-label="退出作答"]');
    const dialog = page.locator("[data-exit-draft]");
    await exitButton.click();
    check("有作答时退出弹出选择框", await waitVisible(dialog, 5000, "exit dialog"));
    check("弹窗使用 alertdialog 语义", (await dialog.getAttribute("role")) === "alertdialog");
    check("提供「保存草稿并退出」", (await page.locator("[data-exit-save]").count()) === 1);
    check("提供「不保存并退出」", (await page.locator("[data-exit-discard]").count()) === 1);
    check("提供「取消」", (await page.locator("[data-exit-cancel]").count()) === 1);
    const dialogText = await dialog.innerText().catch(() => "");
    check("弹窗说明草稿处理方式", /退出作答/.test(dialogText) && /草稿/.test(dialogText), dialogText.replace(/\s+/g, " ").slice(0, 60));
    await shot("04-exit-draft", "中途退出三选一弹窗");

    await page.locator("[data-exit-cancel]").click();
    await page.waitForTimeout(300);
    check("点「取消」留在作答页", (await page.locator("[data-exit-draft]").count()) === 0 && /answer/.test(await currentHash()));

    await exitButton.click();
    await waitVisible(dialog, 5000, "exit dialog");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check("Esc 关闭弹窗且不退出", (await page.locator("[data-exit-draft]").count()) === 0 && /answer/.test(await currentHash()));

    await exitButton.click();
    await waitVisible(dialog, 5000, "exit dialog");
    await page.locator("[data-exit-save]").click();
    check("选择保存后返回试卷详情页", await waitHashExact("#/paper/demo-paper-1", 15000), await currentHash());

    await gotoHash("/paper/demo-paper-1/answer");
    await waitVisible(page.locator("[data-answer-page]"), 20000, "answer page");
    await waitForQuestionCount(5, 20000);
    await page.waitForTimeout(600);
    check("重新进入恢复草稿进度 4 / 5", /已答\s*4\s*\/\s*5/.test(await progressText()), await progressText());

    await page.locator('[aria-label="退出作答"]').click();
    await waitVisible(page.locator("[data-exit-draft]"), 5000, "exit dialog");
    await page.locator("[data-exit-discard]").click();
    check("选择不保存后返回试卷详情页", await waitHashExact("#/paper/demo-paper-1", 15000), await currentHash());

    await gotoHash("/paper/demo-paper-1/answer");
    await waitVisible(page.locator("[data-answer-page]"), 20000, "answer page");
    await waitForQuestionCount(5, 20000);
    await page.waitForTimeout(600);
    check("不保存退出后草稿被清空", /已答\s*0\s*\/\s*5/.test(await progressText()), await progressText());

    await page.locator('[aria-label="退出作答"]').click();
    await page.waitForTimeout(700);
    check("无作答时退出不弹选择框", (await page.locator("[data-exit-draft]").count()) === 0);
    check("无作答时直接返回试卷详情页", await waitHashExact("#/paper/demo-paper-1", 15000), await currentHash());
  });

  await step("手机端：侧栏全部改为可展开抽屉", async () => {
    await page.setViewportSize(MOBILE_VIEWPORT);
    await page.waitForTimeout(400);

    await gotoHash("/assistant");
    check("手机端 AI 助手页已打开", await waitVisible(page.locator("[data-ai-page]"), 20000, "ai page"));
    const chatToggle = page.locator("[data-mobile-chat-toggle]");
    check("手机端有会话抽屉入口", await waitVisible(chatToggle, 5000, "chat toggle"));
    await chatToggle.click();
    const drawer = page.locator('[data-side-drawer][data-side-drawer="left"]');
    check("会话抽屉已展开", await waitVisible(drawer, 5000, "chat drawer"));
    check("抽屉内包含会话列表", (await drawer.locator("[data-ai-chat-list]").count()) === 1);
    const drawerGeom = await page.evaluate(() => {
      const panel = document.querySelector("[data-side-drawer-panel]");
      if (!panel) return null;
      const r = panel.getBoundingClientRect();
      return { width: +r.width.toFixed(1), left: +r.left.toFixed(1), bodyOverflow: getComputedStyle(document.body).overflow };
    });
    check("抽屉宽度受 320px 上限约束", !!drawerGeom && drawerGeom.width <= 321 && drawerGeom.width >= 260, drawerGeom ? JSON.stringify(drawerGeom) : "no-panel");
    check("抽屉打开时锁定页面滚动", !!drawerGeom && drawerGeom.bodyOverflow === "hidden", drawerGeom ? drawerGeom.bodyOverflow : "no-panel");
    await page.locator("[data-side-drawer-backdrop]").click({ position: { x: 360, y: 400 } });
    await page.waitForTimeout(350);
    check("点遮罩可关闭抽屉", (await page.locator("[data-side-drawer]").count()) === 0);
    await chatToggle.click();
    await waitVisible(drawer, 5000, "chat drawer");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check("Esc 可关闭抽屉", (await page.locator("[data-side-drawer]").count()) === 0);

    await page.locator("[data-mobile-nav-toggle]").click();
    check("主导航抽屉已展开", await waitVisible(page.locator("[data-side-drawer]"), 5000, "nav drawer"));
    check("导航抽屉包含全部主导航项", (await page.locator("[data-mobile-nav-item]").count()) >= 6, await page.locator("[data-mobile-nav-item]").count());
    await shot("05-mobile-nav-drawer", "手机端主导航抽屉");
    await page.locator('[data-mobile-nav-item="note"]').click();
    check("点击导航项跳转并自动收起抽屉", (await waitHashPrefix("#/note", 10000)) && (await page.locator("[data-side-drawer]").count()) === 0);

    await gotoHash("/note/demo-note-1");
    check("手机端笔记页已打开", await waitVisible(page.locator("[data-note-page]"), 20000, "note page"));
    const noteToggle = page.locator("[data-mobile-note-list-toggle]");
    check("手机端有笔记列表抽屉入口", await waitVisible(noteToggle, 5000, "note list toggle"));
    await noteToggle.click();
    check("笔记列表抽屉已展开", await waitVisible(page.locator('[data-side-drawer] [data-note-list]'), 5000, "note list drawer"));
    await shot("06-mobile-note-drawer", "手机端笔记列表抽屉");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check("笔记列表抽屉可关闭", (await page.locator("[data-side-drawer]").count()) === 0);

    await gotoHash("/wrong");
    check("手机端错题本已打开", await waitVisible(page.locator("[data-wrong-page]"), 20000, "wrong page"));
    const filterToggle = page.locator("[data-mobile-wrong-filter-toggle]");
    const listToggle = page.locator("[data-mobile-wrong-list-toggle]");
    check("手机端有错题筛选抽屉入口", await waitVisible(filterToggle, 5000, "wrong filter toggle"));
    check("手机端有错题列表抽屉入口", await waitVisible(listToggle, 5000, "wrong list toggle"));
    await filterToggle.click();
    check("筛选抽屉（底部）已展开", await waitVisible(page.locator('[data-side-drawer][data-side-drawer="bottom"]'), 5000, "filter drawer"));
    const bottomHeight = await page.evaluate(() => {
      const panel = document.querySelector("[data-side-drawer-panel]");
      if (!panel) return null;
      return +panel.getBoundingClientRect().height.toFixed(1);
    });
    check("底部抽屉高度约为 85vh", !!bottomHeight && Math.abs(bottomHeight - MOBILE_VIEWPORT.height * 0.85) <= 3, bottomHeight);
    await shot("07-mobile-wrong-filter", "手机端错题筛选底部抽屉");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await listToggle.click();
    check("错题列表抽屉已展开", await waitVisible(page.locator("[data-side-drawer]"), 5000, "wrong list drawer"));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    check("错题列表抽屉可关闭", (await page.locator("[data-side-drawer]").count()) === 0);
    const overflow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
    check("手机端无横向溢出", overflow.scrollWidth <= overflow.innerWidth + 1, JSON.stringify(overflow));
    check("底部移动导航仍保留", (await page.locator("[data-mobile-nav]").count()) === 1);
  });

  await step("桌面端：抽屉零 DOM 与布局恢复", async () => {
    await page.setViewportSize(VIEWPORT);
    await page.waitForTimeout(400);
    await gotoHash("/");
    check("桌面端首页已渲染", await waitVisible(page.locator("[data-desk-welcome]"), 20000, "vdesk home"));
    await page.waitForTimeout(300);
    check("桌面端不渲染任何抽屉", (await page.locator("[data-side-drawer]").count()) === 0);
    check("桌面端隐藏手机菜单入口", !(await page.locator("[data-mobile-nav-toggle]").isVisible()));
    check("桌面端保留左侧导航栏", (await page.locator("aside").count()) >= 1, await page.locator("aside").count());
    check("桌面端不出现底部移动导航", !(await page.locator("[data-mobile-nav]").isVisible()));
    await shot("08-desktop-home", "桌面端布局恢复");
  });

  await step("清理：恢复设置与示例数据", async () => {
    await page.unroute("**/chat/completions").catch(() => {});
    const cleaned = await cleanupData(meta.originalAi);
    const originalAi = meta.originalAi || {};
    check("示例数据已清理", cleaned.demoLoaded === false, String(cleaned.demoLoaded));
    check("恢复原始 API 地址", cleaned.baseUrl === (originalAi.baseUrl !== undefined ? originalAi.baseUrl : cleaned.baseUrl), cleaned.baseUrl);
    check("恢复原始 API Key", cleaned.apiKey === (originalAi.apiKey !== undefined ? originalAi.apiKey : ""), cleaned.apiKey ? "非空" : "空");
    check("恢复原始思考强度", cleaned.effort === (originalAi.reasoningEffort || "high"), cleaned.effort);
    check("无遗留会话与操作记录", cleaned.chats === 0 && cleaned.logs === 0, JSON.stringify({ chats: cleaned.chats, logs: cleaned.logs }));
    check("全程无 console 错误", consoleErrors.length === 0, JSON.stringify(consoleErrors.slice(0, 3)));
    check("全程无页面异常", pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 3)));
  });

  const failed = checks.filter((c) => !c.ok).length;
  const ok = failed === 0 && consoleErrors.length === 0 && pageErrors.length === 0;
  writeReport(ok, ok ? "done" : "checks", null);
  log("");
  log("RESULT " + (ok ? "PASS" : "FAIL") + " steps=" + steps.length + " checks=" + checks.length + " failed=" + failed);
  await session.close();
  process.exit(ok ? 0 : 1);
}

main().catch(async (error) => {
  console.error("[FATAL] " + (error && error.stack ? error.stack : String(error)));
  try {
    writeReport(false, "fatal", error && error.message ? error.message : String(error));
  } catch {
    /* ignore */
  }
  try {
    if (session) await session.close();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
