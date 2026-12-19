#!/usr/bin/env node
/**
 * verify-d22b.mjs — VDesk 手机端（<768px）响应式验收
 *
 * 在 390x844 触摸视口（isMobile + hasTouch + DPR3）下逐页检查：
 *   1. 页面根容器无横向溢出（scrollWidth <= clientWidth + 1）
 *   2. App 内容滚动区无横向溢出（main > div）
 *   3. 文档无横向溢出（documentElement）
 *   4. 关键内容可见（每页 data-* 挂点）
 *   5. 无越出视口的元素（同级横向滚动条内的元素除外，如面包屑）
 *
 * 覆盖页面：桌面 / 资料夹 / 试卷袋 / 试卷编辑 / 作答 / 结果 / 错题本 / 笔记本 / AI 助手 / 设置
 * 数据准备：进入首页后调用 src/core/demo/index.ts 的 loadDemoData()（幂等）
 *
 * 用法：
 *   VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d22b.mjs
 *   VDESK_HEADED=1 VDESK_URL=http://127.0.0.1:5174 node scripts/verify-d22b.mjs   # 有头调试
 *
 * 产出：
 *   artifacts/verify-report-d22b.json
 *   artifacts/d22b-<序号>-<slug>.png
 *   artifacts/failures/d22b-*.png（失败时）
 *
 * 退出码：0 全部通过；1 存在失败检查；2 启动/致命错误。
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
mkdirSync(ARTIFACTS, { recursive: true })
mkdirSync(FAILURES, { recursive: true })
mkdirSync(TMP_DIR, { recursive: true })
process.env.TMP = TMP_DIR
process.env.TEMP = TMP_DIR

const TOOL = 'd22b'
const BASE = (process.env.VDESK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '')
const VIEWPORT = { width: 390, height: 844 }
const CONTEXT_OPTIONS = { isMobile: true, hasTouch: true, deviceScaleFactor: 3 }
const CHROME = DEFAULT_CHROME
const HEADED = process.env.VDESK_HEADED === '1'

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

class StepFailure extends Error {}

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/')
const log = (msg = '') => console.error(msg)
const slug = (text) =>
  String(text)
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

function check(stepName, label, ok, detail) {
  const entry = {
    step: stepName,
    label,
    ok: !!ok,
    detail: detail === undefined ? null : detail,
    at: new Date().toISOString(),
  }
  checks.push(entry)
  const tail = detail === undefined || detail === null ? '' : ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))
  log('  ' + (ok ? 'OK  ' : 'FAIL') + ' ' + label + tail)
  return !!ok
}

async function step(name, fn) {
  const entry = { name, startAt: new Date().toISOString(), finishedAt: null, durationMs: null, ok: true, error: null }
  steps.push(entry)
  log('')
  log('> ' + name)
  try {
    await fn()
  } catch (err) {
    entry.error = err && err.message ? err.message : String(err)
    log('  X ' + entry.error)
    try {
      const fname = 'fail-' + slug(name)
      const fpath = path.join(FAILURES, fname + '.png')
      await page.screenshot({ path: fpath, timeout: 15000 })
      shots.push({ name: fname, path: rel(fpath), note: '失败截图', url: page.url(), at: new Date().toISOString() })
      writeFileSync(
        path.join(FAILURES, fname + '.json'),
        JSON.stringify({ step: name, error: entry.error, checks: checks.slice(-10) }, null, 2),
      )
      log('  失败截图：' + rel(fpath))
    } catch {
      /* 截图失败不掩盖原始错误 */
    }
  } finally {
    entry.finishedAt = new Date().toISOString()
    entry.durationMs = Date.now() - Date.parse(entry.startAt)
  }
}

function writeReport(ok, phase, error) {
  const finished = Date.now()
  const failedChecks = checks.filter((c) => !c.ok)
  for (const s of steps) {
    if (!s.error) s.ok = !failedChecks.some((c) => c.step === s.name)
  }
  const summary = {
    steps: steps.length,
    passedSteps: steps.filter((s) => s.ok).length,
    failedSteps: steps.filter((s) => !s.ok).length,
    checks: checks.length,
    passedChecks: checks.filter((c) => c.ok).length,
    failedChecks: failedChecks.length,
    consoleErrors: consoleErrors.length,
    pageErrors: pageErrors.length,
  }
  const report = {
    tool: TOOL,
    mode: 'mobile',
    ok: !!ok,
    phase,
    scope: '手机端 <768px 逐页响应式验收（390x844 触摸视口）',
    base: BASE,
    url: BASE + '/#/',
    viewport: VIEWPORT,
    emulation: CONTEXT_OPTIONS,
    chrome: CHROME,
    headed: HEADED,
    browserVersion,
    launchMode: session ? session.mode : null,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date(finished).toISOString(),
    durationMs: finished - started,
    error: error ? { message: error.message || String(error), stack: error.stack || null } : null,
    meta,
    summary,
    steps,
    checks,
    shots,
    consoleErrorList: consoleErrors,
    pageErrorList: pageErrors,
  }
  const file = path.join(ARTIFACTS, 'verify-report-' + TOOL + '.json')
  writeFileSync(file, JSON.stringify(report, null, 2))
  log('')
  log('报告：' + rel(file))
  log(
    '步骤 ' + summary.steps + '（通过 ' + summary.passedSteps + '）/ 检查项 ' + summary.checks +
      '（通过 ' + summary.passedChecks + '）/ 控制台错误 ' + summary.consoleErrors + ' / 页面错误 ' + summary.pageErrors,
  )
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

/** 页面矩阵：root 为溢出探针根容器，required 为必须可见的关键挂点 */
const PAGES = [
  {
    id: '01',
    slug: 'desk',
    label: 'V书桌（桌面）',
    hash: '/#/',
    wait: '[data-desk-welcome]',
    root: 'main > div',
    required: ['[data-desk-welcome]', 'header', '[data-plan-section]'],
  },
  {
    id: '02',
    slug: 'resource',
    label: '资料夹',
    hash: '/#/resource',
    wait: '[data-file-explorer]',
    root: '[data-file-explorer]',
    required: ['[data-file-explorer]', '[data-node-id]'],
  },
  {
    id: '03',
    slug: 'paper',
    label: '试卷袋',
    hash: '/#/paper',
    wait: '[data-file-explorer]',
    root: '[data-file-explorer]',
    required: ['[data-file-explorer]', '[data-node-id]'],
  },
  {
    id: '04',
    slug: 'paper-editor',
    label: '试卷编辑',
    hash: '/#/paper/demo-paper-1',
    wait: '[data-paper-editor]',
    root: '[data-paper-editor]',
    required: ['[data-paper-editor]', '[data-paper-header]', '[data-paper-title]', '[data-question-list]'],
  },
  {
    id: '05',
    slug: 'answer',
    label: '作答',
    hash: '/#/paper/demo-paper-1/answer',
    wait: '[data-answer-page]',
    root: '[data-answer-page]',
    required: ['[data-answer-page]', '[data-answer-content]', '[data-answer-question]', '[data-submit="header"]'],
  },
  {
    id: '06',
    slug: 'result',
    label: '成绩结果',
    hash: '/#/paper/demo-paper-1/result/demo-attempt-1',
    wait: '[data-result-page]',
    root: '[data-result-page]',
    required: ['[data-result-page]', '[data-result-score]', '[data-result-list]'],
  },
  {
    id: '07',
    slug: 'wrong',
    label: '错题本',
    hash: '/#/wrong',
    wait: '[data-wrong-page]',
    root: '[data-wrong-page]',
    // task-15：手机端（<768px）筛选 / 错题列表改为抽屉，先校验入口按钮与抽屉内容
    required: ['[data-wrong-page]'],
    prepare: async (stepName) => {
      const filterToggle = page.locator('[data-mobile-wrong-filter-toggle]')
      const fb = (await filterToggle.isVisible().catch(() => false)) ? await filterToggle.boundingBox().catch(() => null) : null
      check(
        stepName,
        '错题本：手机端筛选抽屉入口可见且 >= 40px',
        !!fb && fb.width >= 40 && fb.height >= 40,
        fb && { w: Math.round(fb.width), h: Math.round(fb.height) },
      )
      await filterToggle.click()
      await waitDrawerVisible('错题本筛选抽屉')
      const filters = page.locator('[data-wrong-filters]').first()
      const fVisible = await filters.isVisible().catch(() => false)
      const fBox = fVisible ? await filters.boundingBox().catch(() => null) : null
      check(stepName, '错题本：打开筛选抽屉后筛选面板可见', fVisible && !!fBox && fBox.height > 0, fBox && { h: Math.round(fBox.height) })
      const filterPanel = await page.locator('[data-side-drawer-panel]').boundingBox().catch(() => null)
      check(stepName, '错题本：筛选抽屉高度约占屏幕 85%', !!filterPanel && filterPanel.height >= 700, filterPanel && { h: Math.round(filterPanel.height) })
      await drawerShot('d22b-07-wrong-filter-drawer', '错题本筛选抽屉 390x844')
      await closeDrawerByEsc(stepName, '错题本：Esc 关闭筛选抽屉')

      const listToggle = page.locator('[data-mobile-wrong-list-toggle]')
      const lb = (await listToggle.isVisible().catch(() => false)) ? await listToggle.boundingBox().catch(() => null) : null
      check(
        stepName,
        '错题本：手机端错题列表抽屉入口可见且 >= 40px',
        !!lb && lb.width >= 40 && lb.height >= 40,
        lb && { w: Math.round(lb.width), h: Math.round(lb.height) },
      )
      await listToggle.click()
      await waitDrawerVisible('错题本列表抽屉')
      const list = page.locator('[data-wrong-list]').first()
      const lVisible = await list.isVisible().catch(() => false)
      const lBox = lVisible ? await list.boundingBox().catch(() => null) : null
      check(stepName, '错题本：打开列表抽屉后错题列表可见', lVisible && !!lBox && lBox.height > 0, lBox && { h: Math.round(lBox.height) })
      const listPanel = await page.locator('[data-side-drawer-panel]').boundingBox().catch(() => null)
      check(stepName, '错题本：列表抽屉高度约占屏幕 85%', !!listPanel && listPanel.height >= 700, listPanel && { h: Math.round(listPanel.height) })
      await drawerShot('d22b-07-wrong-list-drawer', '错题本错题列表抽屉 390x844')
      const cardCount = await page.locator('[data-wrong-card]').count()
      if (cardCount > 0) {
        await page.locator('[data-wrong-card]').first().click()
        await page.waitForTimeout(400)
        check(stepName, '错题本：选中错题后列表抽屉自动收起', (await page.locator('[data-side-drawer]').count()) === 0, null)
      } else {
        await closeDrawerByEsc(stepName, '错题本：列表抽屉可关闭（无错题卡片，跳过选中收起）')
      }
    },
  },
  {
    id: '08',
    slug: 'note',
    label: '笔记本',
    hash: '/#/note',
    wait: '[data-note-page]',
    root: '[data-note-page]',
    // task-15：手机端（<768px）笔记列表改为抽屉（portal 到 body，故用 [data-note-list] 而非 aside 选择器）；
    // 先打开抽屉校验列表与示例笔记文案，再由 cleanup 关闭后测量溢出
    required: ['[data-note-page]', '[data-note-list]'],
    expectText: ['函数与导数复习（示例）', '笔记本'],
    prepare: async (stepName) => {
      const toggle = page.locator('[data-mobile-note-list-toggle]')
      const tb = (await toggle.isVisible().catch(() => false)) ? await toggle.boundingBox().catch(() => null) : null
      check(
        stepName,
        '笔记本：手机端列表抽屉入口可见且 >= 40px',
        !!tb && tb.width >= 40 && tb.height >= 40,
        tb && { w: Math.round(tb.width), h: Math.round(tb.height) },
      )
      await toggle.click()
      await waitDrawerVisible('笔记本列表抽屉')
      const list = page.locator('[data-note-list]').first()
      const visible = await list.isVisible().catch(() => false)
      const lBox = visible ? await list.boundingBox().catch(() => null) : null
      check(stepName, '笔记本：列表抽屉打开后笔记列表可见', visible && !!lBox && lBox.height > 0, lBox && { w: Math.round(lBox.width), h: Math.round(lBox.height) })
      const panel = await page.locator('[data-side-drawer-panel]').boundingBox().catch(() => null)
      check(stepName, '笔记本：抽屉宽度符合设计（约 320px / 86vw）', !!panel && panel.width >= 280 && panel.width <= 330, panel && { w: Math.round(panel.width) })
      await drawerShot('d22b-08-note-list-drawer', '笔记本列表抽屉 390x844')
    },
    cleanup: async (stepName) => {
      await closeDrawerByEsc(stepName, '笔记本：Esc 关闭列表抽屉')
    },
  },
  {
    id: '09',
    slug: 'assistant',
    label: 'AI 助手',
    hash: '/#/assistant',
    wait: '[data-ai-page]',
    root: '[data-ai-page]',
    required: ['[data-ai-page]', '[data-ai-page] header'],
  },
  {
    id: '10',
    slug: 'settings',
    label: '设置',
    hash: '/#/settings',
    wait: '[data-ai-settings]',
    root: '[data-ai-settings]',
    required: ['[data-ai-settings]', '[data-backup-section="main"]', '[data-appearance-section]', '[data-oplog-list]'],
  },
]

/** 在页面内测量：文档 / App 滚动区 / 页面根容器 横向溢出 + 越界元素 */
async function measure(rootSel) {
  return page.evaluate((sel) => {
    const doc = document.documentElement
    const root = document.querySelector(sel)
    const main = document.querySelector('main')
    const mainScroll = main ? main.querySelector(':scope > div') : null
    const out = {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio,
      maxTouchPoints: navigator.maxTouchPoints || 0,
      doc: { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth },
      main: mainScroll ? { scrollWidth: mainScroll.scrollWidth, clientWidth: mainScroll.clientWidth } : null,
      root: null,
      offenders: [],
      smallTargets: 0,
    }

    // 触摸目标统计（仅记录，不作为失败项）：可见交互元素高度 < 28px 的个数
    if (root) {
      const interactive = root.querySelectorAll('button, a[href], input, textarea, select, [role="button"]')
      for (const el of interactive) {
        const r = el.getBoundingClientRect()
        if (r.width > 0 && r.height > 0 && r.height < 28) out.smallTargets += 1
      }
    }

    if (!root) return out
    const rr = root.getBoundingClientRect()
    out.root = {
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
      rect: { left: Math.round(rr.left), right: Math.round(rr.right), width: Math.round(rr.width) },
    }

    const vw = window.innerWidth
    const seen = new Set()
    for (const el of root.querySelectorAll('*')) {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) continue
      if (r.right <= vw + 1 && r.left >= -1) continue
      // 豁免：位于页面内部的横向滚动条（如面包屑）中的元素
      let allowed = false
      let p = el.parentElement
      while (p && p !== root) {
        const s = getComputedStyle(p)
        if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && p.clientWidth < rr.width - 2) {
          allowed = true
          break
        }
        p = p.parentElement
      }
      if (allowed) continue
      const dataAttrs = Array.from(el.attributes)
        .filter((a) => a.name.startsWith('data-'))
        .map((a) => a.name + '=' + String(a.value).slice(0, 40))
      const cls = typeof el.className === 'string' ? el.className : ''
      const sig = el.tagName + '|' + cls + '|' + dataAttrs.join(',')
      if (seen.has(sig)) continue
      seen.add(sig)
      out.offenders.push({
        tag: el.tagName.toLowerCase(),
        cls: cls.slice(0, 150),
        data: dataAttrs.slice(0, 4).join(' '),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
      })
      if (out.offenders.length >= 10) break
    }
    return out
  }, rootSel)
}

/* ------------------------- 手机端抽屉公共工具（task-15） ------------------------- */

async function waitDrawerVisible(label) {
  await page.waitForSelector('[data-side-drawer-panel]', { state: 'visible', timeout: 10000 })
  // 等待入场动画结束，避免量到滑动中的尺寸
  await page.waitForTimeout(320)
  return label
}

async function closeDrawerByEsc(stepName, label) {
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-side-drawer]'), null, { timeout: 5000 })
  await page.waitForTimeout(150)
  check(stepName, label, (await page.locator('[data-side-drawer]').count()) === 0, null)
}

async function drawerShot(name, note) {
  const fpath = path.join(ARTIFACTS, name + '.png')
  await page.screenshot({ path: fpath, timeout: 20000 })
  shots.push({ name, path: rel(fpath), note, url: page.url(), hash: await page.evaluate(() => location.hash || ''), at: new Date().toISOString() })
  log('  截图：' + rel(fpath))
}

async function runPage(cfg) {
  const stepName = cfg.id + ' ' + cfg.label
  await step(stepName, async () => {
    const url = BASE + cfg.hash
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
    if (resp && resp.status() >= 400) throw new StepFailure('页面 HTTP ' + resp.status() + '：' + url)
    await page.waitForSelector(cfg.wait, { state: 'visible', timeout: 20000 })
    await page.waitForTimeout(450)

    // task-15：手机端部分侧栏改为抽屉，required 断言前先由 cfg.prepare 打开抽屉
    if (cfg.prepare) await cfg.prepare(stepName)

    for (const sel of cfg.required) {
      const loc = page.locator(sel).first()
      const visible = await loc.isVisible().catch(() => false)
      const box = visible ? await loc.boundingBox().catch(() => null) : null
      check(
        stepName,
        '关键内容可见 ' + sel,
        visible && !!box && box.height > 0,
        box ? { w: Math.round(box.width), h: Math.round(box.height) } : '未找到/不可见',
      )
    }

    if (cfg.expectText) {
      const text = await page.evaluate(() => document.body.innerText)
      for (const needle of cfg.expectText) {
        check(stepName, '关键文本可见 ' + needle, text.includes(needle), text.length + ' 字符')
      }
    }

    const m = await measure(cfg.root)
    if (m.smallTargets) meta['smallTargets_' + cfg.slug] = m.smallTargets

    const rootDetail = m.root
      ? { scrollWidth: m.root.scrollWidth, clientWidth: m.root.clientWidth, rect: m.root.rect }
      : '未找到根容器 ' + cfg.root
    check(stepName, '页面根容器无横向溢出', !!m.root && m.root.scrollWidth <= m.root.clientWidth + 1, rootDetail)
    check(
      stepName,
      'App 内容滚动区无横向溢出',
      !m.main || m.main.scrollWidth <= m.main.clientWidth + 1,
      m.main ? { scrollWidth: m.main.scrollWidth, clientWidth: m.main.clientWidth } : '未找到 main > div',
    )
    check(
      stepName,
      '文档无横向溢出',
      m.doc.scrollWidth <= m.doc.clientWidth + 1,
      { scrollWidth: m.doc.scrollWidth, clientWidth: m.doc.clientWidth },
    )
    check(stepName, '无越出视口的元素', m.offenders.length === 0, m.offenders.length ? m.offenders.slice(0, 6) : '0 个')

    const fname = 'd22b-' + cfg.id + '-' + cfg.slug
    const fpath = path.join(ARTIFACTS, fname + '.png')
    await page.waitForTimeout(150)
    await page.screenshot({ path: fpath, timeout: 20000 })
    shots.push({
      name: fname,
      path: rel(fpath),
      note: cfg.label + ' 390x844',
      url: page.url(),
      hash: await page.evaluate(() => location.hash || ''),
      at: new Date().toISOString(),
    })
    log('  截图：' + rel(fpath))

    // task-15：测量/截图完成后收尾（关闭抽屉），避免影响后续页面
    if (cfg.cleanup) await cfg.cleanup(stepName)
  })
}

async function main() {
  log('VDesk 手机端响应式验收（' + TOOL + '）')
  log('目标：' + BASE + '  视口：' + VIEWPORT.width + 'x' + VIEWPORT.height + '  DPR3 isMobile/hasTouch')

  try {
    session = await launchBrowser({
      chromePath: CHROME,
      headless: !HEADED,
      viewport: VIEWPORT,
      tmpDir: path.join(TMP_DIR, 'd22b-profile'),
      contextOptions: CONTEXT_OPTIONS,
    })
  } catch (err) {
    log('浏览器启动失败：' + (err && err.message ? err.message : String(err)))
    writeReport(false, 'launch', err)
    await shutdown(2)
  }

  page = session.page
  browserVersion = (session.browserInfo && session.browserInfo.Browser) || null
  meta.launchMode = session.mode
  if (session.mode !== 'launch') {
    log('注意：走了 CDP 兜底启动，移动仿真 contextOptions 可能未生效')
  }

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (/Download the React DevTools|\[vite\]|favicon/i.test(text)) return
    consoleErrors.push({ text, url: page.url(), at: new Date().toISOString() })
  })
  page.on('pageerror', (err) => {
    pageErrors.push({
      message: err && err.message ? err.message : String(err),
      url: page.url(),
      at: new Date().toISOString(),
    })
  })

  await step('00 移动视口仿真 + 示例数据', async () => {
    const stepName = '00 移动视口仿真 + 示例数据'
    await page.goto(BASE + '/#/', { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.waitForSelector('[data-desk-welcome]', { state: 'visible', timeout: 20000 })
    await page.waitForTimeout(500)

    const env = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio,
      maxTouchPoints: navigator.maxTouchPoints || 0,
      visualScale: window.visualViewport ? window.visualViewport.scale : null,
    }))
    meta.env = env
    check(stepName, '视口宽度 390', env.innerWidth === 390, env)
    check(stepName, '触摸仿真生效（maxTouchPoints>0）', env.maxTouchPoints > 0, 'maxTouchPoints=' + env.maxTouchPoints)

    const loaded = await page.evaluate(async () => {
      const m = await import('/src/core/demo/index.ts')
      const before = m.hasDemoData ? m.hasDemoData() : null
      await m.loadDemoData()
      return {
        before,
        status: m.getDemoStatus ? m.getDemoStatus() : null,
        paperId: m.DEMO_PAPER_ID,
        attemptId: m.DEMO_ATTEMPT_ID,
      }
    })
    meta.demo = loaded
    check(stepName, '示例数据已就绪', !!loaded && !!loaded.paperId, loaded)
    await page.waitForTimeout(400)
  })

  for (const cfg of PAGES) {
    await runPage(cfg)
  }

  const failed = checks.filter((c) => !c.ok)
  const ok = failed.length === 0 && consoleErrors.length === 0 && pageErrors.length === 0
  writeReport(ok, ok ? 'done' : 'run-failed', null)
  if (consoleErrors.length) {
    log('控制台错误：')
    for (const e of consoleErrors.slice(0, 10)) log('  - ' + e.text)
  }
  if (pageErrors.length) {
    log('页面错误：')
    for (const e of pageErrors.slice(0, 10)) log('  - ' + e.message)
  }
  await shutdown(ok ? 0 : 1)
}

main().catch(async (err) => {
  log('致命错误：' + (err && err.stack ? err.stack : String(err)))
  try {
    writeReport(false, 'fatal', err)
  } catch {
    /* ignore */
  }
  await shutdown(2)
})
