#!/usr/bin/env node
/**
 * VDesk Android APK 验收脚本（静态校验，无需模拟器）
 *   1) aapt2 dump badging：包名/versionName/versionCode/minSdk/targetSdk/应用名/启动 Activity
 *   2) APK 内资源：assets/public/index.html、JS/CSS bundle、assets/capacitor.config.json、classes.dex
 *   3) apksigner 验签 + zipalign 对齐（保证“可安装”）
 *   4) 体积与 sha256 记录
 *
 * 用法：
 *   node scripts/verify-apk.mjs                       # 默认 release/VDesk-0.3.7.apk
 *   VDESK_APK=release/xxx.apk node scripts/verify-apk.mjs
 * 环境变量：
 *   VDESK_ANDROID_HOME = D:/android/sdk   VDESK_JAVA_HOME = D:/android/jdk17
 * 产物：artifacts/verify-report-apk.json
 * 退出码：0 = 全部通过；1 = 有失败项。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const ANDROID_HOME = process.env.VDESK_ANDROID_HOME || 'D:/android/sdk'
const JAVA_HOME = process.env.VDESK_JAVA_HOME || 'D:/android/jdk17'
const BUILD_TOOLS = process.env.VDESK_BUILD_TOOLS || '34.0.0'
const BT = path.join(ANDROID_HOME, 'build-tools', BUILD_TOOLS)
const AAPT2 = path.join(BT, 'aapt2.exe')
const APKSIGNER = path.join(BT, 'apksigner.bat')
const ZIPALIGN = path.join(BT, 'zipalign.exe')
const TAR = 'C:/Windows/System32/tar.exe'
const APK = path.resolve(ROOT, process.env.VDESK_APK || 'release/VDesk-0.3.8.apk')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const STARTED = Date.now()
const EXPECTED = {
  package: 'com.vdesk.app',
  versionName: process.env.VDESK_EXPECT_VERSION || '0.3.8',
  minSdkMax: 24,
  targetSdk: 34,
  labelKeyword: 'V书桌',
}

const steps = []
const checks = []
const generatedAt = new Date().toISOString()

function log(msg) {
  console.error(msg)
}
function check(step, label, ok, detail) {
  checks.push({ step, label, ok: !!ok, detail: detail === undefined ? null : detail, at: new Date().toISOString() })
  log('  ' + (ok ? 'OK  ' : 'FAIL ') + label + (detail === undefined || detail === null ? '' : '（' + detail + '）'))
  return !!ok
}
function step(name, fn) {
  const entry = { name, ok: false, startedAt: new Date().toISOString() }
  steps.push(entry)
  log('\n▶ ' + name)
  try {
    const result = fn()
    entry.ok = true
    entry.finishedAt = new Date().toISOString()
    return result
  } catch (err) {
    entry.error = String(err && err.message ? err.message : err)
    entry.finishedAt = new Date().toISOString()
    check(name, '步骤执行未抛错', false, entry.error)
    return null
  }
}
function run(cmd, args) {
  const env = { ...process.env, JAVA_HOME }
  // apksigner 是 .bat，Windows 下必须经 cmd.exe 启动（直接 spawn .bat 会 ENOENT）
  const r = /\.bat$/i.test(cmd)
    ? spawnSync('cmd.exe', ['/c', cmd, ...args], { encoding: 'utf8', env, windowsHide: true })
    : spawnSync(cmd, args, { encoding: 'utf8', env, windowsHide: true })
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error }
}
function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const report = {
  ok: false,
  phase: 'apk',
  scope: 'Android APK（Capacitor 6 + Vite dist）静态验收',
  apk: { path: path.relative(ROOT, APK).split(path.sep).join('/'), exists: false, bytes: 0, sha256: null },
  aapt: null,
  checks,
  steps,
  shots: [],
  consoleErrors: [],
  pageErrors: [],
  generatedAt,
  durationMs: 0,
}

step('文件与工具链', () => {
  check('文件与工具链', 'APK 文件存在', existsSync(APK), report.apk.path)
  check('文件与工具链', 'aapt2 可用', existsSync(AAPT2), AAPT2)
  check('文件与工具链', 'apksigner 可用', existsSync(APKSIGNER), APKSIGNER)
  check('文件与工具链', 'zipalign 可用', existsSync(ZIPALIGN), ZIPALIGN)
  if (!existsSync(APK)) throw new Error('APK 不存在：' + APK)
  const bytes = statSync(APK).size
  report.apk.exists = true
  report.apk.bytes = bytes
  report.apk.sha256 = sha256(APK)
  check('文件与工具链', 'APK 体积在 3–120 MB', bytes > 3 * 1024 * 1024 && bytes < 120 * 1024 * 1024, (bytes / 1048576).toFixed(2) + ' MB')
})

step('aapt2 元数据校验', () => {
  const r = run(AAPT2, ['dump', 'badging', APK])
  if (r.error) throw new Error('aapt2 启动失败：' + r.error.message)
  if (r.status !== 0) throw new Error('aapt2 dump badging 失败（exit ' + r.status + '）：' + (r.stderr || '').slice(0, 600))
  const text = r.stdout
  const meta = {
    package: (text.match(/^package: name='([^']+)'/) || [])[1] || null,
    versionCode: (text.match(/versionCode='([^']+)'/) || [])[1] || null,
    versionName: (text.match(/versionName='([^']+)'/) || [])[1] || null,
    minSdk: (text.match(/^sdkVersion:'([^']+)'/m) || [])[1] || null,
    targetSdk: (text.match(/^targetSdkVersion:'([^']+)'/m) || [])[1] || null,
    label: (text.match(/^application-label:'([^']*)'/m) || [])[1] || null,
    labelZh: (text.match(/^application-label-zh-CN:'([^']*)'/m) || [])[1] || null,
    launchableActivity: (text.match(/^launchable-activity: name='([^']+)'/m) || [])[1] || null,
    icons: [...text.matchAll(/^application-icon-[^:]+:'([^']+)'/gm)].map((m) => m[1]),
  }
  report.aapt = meta
  check('aapt2 元数据校验', 'badging 可解析', true, 'aapt2 exit 0')
  check('aapt2 元数据校验', 'package = ' + EXPECTED.package, meta.package === EXPECTED.package, meta.package)
  check('aapt2 元数据校验', 'versionName = ' + EXPECTED.versionName, meta.versionName === EXPECTED.versionName, meta.versionName)
  check('aapt2 元数据校验', 'versionCode >= 1', Number(meta.versionCode) >= 1, meta.versionCode)
  check('aapt2 元数据校验', 'minSdk <= ' + EXPECTED.minSdkMax, Number(meta.minSdk) > 0 && Number(meta.minSdk) <= EXPECTED.minSdkMax, 'minSdk=' + meta.minSdk)
  check('aapt2 元数据校验', 'targetSdk = ' + EXPECTED.targetSdk, Number(meta.targetSdk) === EXPECTED.targetSdk, meta.targetSdk)
  check('aapt2 元数据校验', '应用名包含「' + EXPECTED.labelKeyword + '」', (meta.label || '').includes(EXPECTED.labelKeyword), meta.label)
  check('aapt2 元数据校验', '存在启动 Activity', !!meta.launchableActivity, meta.launchableActivity)
  check('aapt2 元数据校验', '应用图标含多密度资源', meta.icons.length >= 3, meta.icons.length + ' 个')
  check(
    'aapt2 元数据校验',
    '应用图标均为 ic_launcher（含自适应 XML）',
    meta.icons.length > 0 && meta.icons.every((p) => /\/mipmap[^/]*\/ic_launcher(_round)?\.(png|xml)$/.test(p)),
    meta.icons.join(' | '),
  )
})

step('APK 包内资源校验', () => {
  const r = run(TAR, ['-tf', APK])
  if (r.error) throw new Error('tar 启动失败：' + r.error.message)
  if (r.status !== 0) throw new Error('读取 APK zip 目录失败：' + (r.stderr || '').slice(0, 400))
  const entries = r.stdout.split(/\r?\n/).filter(Boolean)
  report.zipEntries = { total: entries.length, sample: entries.filter((e) => e.startsWith('assets/')).slice(0, 12) }
  const find = (re) => entries.find((e) => re.test(e)) || null
  check('APK 包内资源校验', '包含 classes.dex', !!find(/^classes\.dex$/), find(/^classes\.dex$/))
  check('APK 包内资源校验', '包含 AndroidManifest.xml', !!find(/^AndroidManifest\.xml$/), null)
  check('APK 包内资源校验', '包含 assets/public/index.html', !!find(/^assets\/public\/index\.html$/), null)
  check('APK 包内资源校验', '包含 assets/public JS bundle', !!find(/^assets\/public\/assets\/.+\.js$/), find(/^assets\/public\/assets\/.+\.js$/))
  check('APK 包内资源校验', '包含应用图标资源', !!find(/^res\/mipmap-.+\/ic_launcher\.png$/), null)
  check('APK 包内资源校验', '包含圆形图标 ic_launcher_round', !!find(/^res\/mipmap-[^/]+\/ic_launcher_round\.png$/), find(/^res\/mipmap-[^/]+\/ic_launcher_round\.png$/))
  check(
    'APK 包内资源校验',
    '包含自适应图标前景 ic_launcher_foreground',
    !!find(/^res\/mipmap-[^/]+\/ic_launcher_foreground\.png$/),
    find(/^res\/mipmap-[^/]+\/ic_launcher_foreground\.png$/),
  )
  check('APK 包内资源校验', '包含自适应图标 XML', !!find(/^res\/mipmap-anydpi-v26\/ic_launcher_round?\.xml$/), find(/^res\/mipmap-anydpi-v26\/ic_launcher_round?\.xml$/))
  const cfgEntry = find(/^assets\/capacitor\.config\.json$/)
  check('APK 包内资源校验', '包含 assets/capacitor.config.json', !!cfgEntry, null)
  if (cfgEntry) {
    const cfgOut = run(TAR, ['-xOf', APK, cfgEntry])
    if (cfgOut.status === 0) {
      let cfg = null
      try {
        cfg = JSON.parse(cfgOut.stdout)
      } catch (err) {
        cfg = null
      }
      report.capacitorConfig = cfg ? { appId: cfg.appId, appName: cfg.appName, webDir: cfg.webDir, androidScheme: cfg.server && cfg.server.androidScheme } : null
      check('APK 包内资源校验', 'capacitor.config.json 可解析且 appId 正确', !!cfg && cfg.appId === EXPECTED.package, cfg ? cfg.appId : '解析失败')
    }
  }
})

step('签名与对齐校验（可安装性）', () => {
  const sign = run(APKSIGNER, ['verify', '--print-certs', APK])
  const signText = (sign.stdout || '') + (sign.stderr || '')
  report.signature = {
    verified: sign.status === 0,
    output: signText.split(/\r?\n/).filter((l) => /certificate|Verified|DN:|SHA-256/.test(l)).slice(0, 8),
  }
  check('签名与对齐校验（可安装性）', 'apksigner 验签通过', sign.status === 0, 'exit ' + sign.status)
  const align = run(ZIPALIGN, ['-c', '-v', '4', APK])
  const alignText = (align.stdout || '') + (align.stderr || '')
  check('签名与对齐校验（可安装性）', 'zipalign 4 字节对齐', align.status === 0, 'exit ' + align.status + (align.status !== 0 ? ' / ' + alignText.slice(0, 200) : ''))
})

report.ok = checks.length > 0 && checks.every((c) => c.ok)
report.durationMs = Date.now() - STARTED
report.summary = report.ok
  ? 'APK 校验通过：package=' + (report.aapt && report.aapt.package) + '，versionName=' + (report.aapt && report.aapt.versionName) +
    '，minSdk=' + (report.aapt && report.aapt.minSdk) + '，targetSdk=' + (report.aapt && report.aapt.targetSdk) +
    '，体积 ' + (report.apk.bytes / 1048576).toFixed(2) + ' MB，签名与对齐正常，可安装。'
  : 'APK 校验失败：' + checks.filter((c) => !c.ok).length + ' 项不通过。'

mkdirSync(ARTIFACTS, { recursive: true })
writeFileSync(path.join(ARTIFACTS, 'verify-report-apk.json'), JSON.stringify(report, null, 2) + '\n')

const passed = checks.filter((c) => c.ok).length
log('\n' + (report.ok ? 'PASS' : 'FAIL') + '  ' + passed + '/' + checks.length + ' 项通过，' + steps.length + ' 个步骤')
log('APK：' + report.apk.path + '（' + report.apk.bytes + ' bytes）')
log('sha256：' + report.apk.sha256)
log('报告：artifacts/verify-report-apk.json')
process.exit(report.ok ? 0 : 1)
