#!/usr/bin/env node
/**
 * VDesk Android APK 构建流水线
 *   npm run build（Vite 前端）-> node_modules/@capacitor/cli sync（dist -> android assets）
 *   -> 复制 android/ 到纯 ASCII 构建目录（中文路径会破坏 Gradle/aapt2）
 *   -> gradlew assembleDebug（有 keystore 时 assembleRelease）
 *   -> 产物复制为 release/VDesk-<version>.apk，并写 artifacts/build-apk.json
 *
 * 工具链路径（可用环境变量覆盖，默认装在 D:/android，ASCII 目录）：
 *   VDESK_JAVA_HOME      = D:/android/jdk17
 *   VDESK_ANDROID_HOME   = D:/android/sdk
 *   VDESK_ANDROID_BUILD_DIR = D:/vdesk-apk
 *
 * 签名策略：build/vdesk.keystore 存在时打 signed release（-Pvdesk.* 传参）；
 * 否则打 debug 包（Android 可用 debug key 直接安装，适合内部验证/演示）。
 *
 * 用法：node scripts/build-apk.mjs [--skip-frontend] [--debug] [--release]
 * 退出码：0 成功，1 失败。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const BUILD_DIR = process.env.VDESK_ANDROID_BUILD_DIR || 'D:/vdesk-apk'
const JAVA_HOME = process.env.VDESK_JAVA_HOME || 'D:/android/jdk17'
const ANDROID_HOME = process.env.VDESK_ANDROID_HOME || 'D:/android/sdk'
const VERSION = process.env.VDESK_APP_VERSION || '0.6.0'
const VERSION_CODE = process.env.VDESK_APP_VERSION_CODE || '12'
const RELEASE_DIR = path.join(ROOT, 'release')
const ARTIFACTS = path.join(ROOT, 'artifacts')
const STARTED = Date.now()
const steps = []

const argv = process.argv.slice(2)
const SKIP_FRONTEND = argv.includes('--skip-frontend')
const FORCE_DEBUG = argv.includes('--debug')
const FORCE_RELEASE = argv.includes('--release')

function log(msg) {
  console.log('[build:apk] ' + msg)
}
function isAscii(p) {
  return /^[\x20-\x7E]+$/.test(p)
}
function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}
function step(name, fn) {
  const entry = { name, ok: false, startedAt: new Date().toISOString() }
  steps.push(entry)
  log('▶ ' + name)
  const t0 = Date.now()
  try {
    const result = fn()
    entry.ok = true
    entry.durationMs = Date.now() - t0
    entry.finishedAt = new Date().toISOString()
    return result
  } catch (err) {
    entry.error = String(err && err.message ? err.message : err)
    entry.durationMs = Date.now() - t0
    entry.finishedAt = new Date().toISOString()
    throw err
  }
}
function run(command, cwd, extraEnv) {
  log('$ ' + command)
  const result = spawnSync(command, [], {
    cwd,
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, JAVA_HOME, ANDROID_HOME, ANDROID_SDK_ROOT: ANDROID_HOME, ...extraEnv },
  })
  if (result.error) throw new Error(command + ' 启动失败：' + result.error.message)
  if (result.status !== 0) throw new Error(command + ' 失败，退出码 ' + result.status)
  return result
}

try {
  if (!isAscii(BUILD_DIR)) throw new Error('构建目录必须是纯 ASCII 路径（中文路径会破坏 Gradle/aapt2）：' + BUILD_DIR)
  if (!existsSync(path.join(JAVA_HOME, 'bin', 'java.exe'))) throw new Error('未找到 JDK 17：' + JAVA_HOME)
  if (!existsSync(path.join(ANDROID_HOME, 'platforms', 'android-34'))) throw new Error('未找到 Android SDK platform 34：' + ANDROID_HOME)
  log('构建目录：' + BUILD_DIR)
  log('JAVA_HOME：' + JAVA_HOME + ' / ANDROID_HOME：' + ANDROID_HOME)

  if (!SKIP_FRONTEND) {
    step('构建前端（npm run build）', () => run('npm run build', ROOT))
  } else {
    log('跳过前端构建（--skip-frontend）')
  }

  step('Capacitor 同步（dist -> android assets）', () => {
    run('node node_modules/@capacitor/cli/bin/capacitor sync android', ROOT)
  })

  const asciiAndroid = path.join(BUILD_DIR, 'android')
  step('准备 ASCII 构建目录（复制 android/）', () => {
    mkdirSync(BUILD_DIR, { recursive: true })
    rmSync(asciiAndroid, { recursive: true, force: true })
    cpSync(path.join(ROOT, 'android'), asciiAndroid, { recursive: true })
    writeFileSync(path.join(asciiAndroid, 'local.properties'), 'sdk.dir=' + ANDROID_HOME.replace(/\\/g, '/') + '\n')
    // android/settings.gradle 用相对路径 '../node_modules/@capacitor/android/capacitor' 引用 capacitor 模块；
    // 复制到 ASCII 目录后该相对路径失效，因此在构建目录建 node_modules 目录联接（junction）指回仓库。
    const linkPath = path.join(BUILD_DIR, 'node_modules')
    try {
      if (existsSync(linkPath)) rmSync(linkPath, { recursive: false, force: true })
      symlinkSync(path.join(ROOT, 'node_modules'), linkPath, 'junction')
    } catch (err) {
      throw new Error('创建 node_modules junction 失败：' + err.message)
    }
    log('android/ -> ' + asciiAndroid + '（node_modules junction 已建立）')
  })

  const keystore = path.join(ROOT, 'build', 'vdesk.keystore')
  const hasKeystore = existsSync(keystore) && !FORCE_DEBUG
  const variant = hasKeystore ? 'release' : 'debug'
  if (FORCE_RELEASE && !existsSync(keystore)) throw new Error('--release 需要 build/vdesk.keystore（生成命令见 README/构建说明）')

  const gradleArgs = []
  if (hasKeystore) {
    const ks = path.join(asciiAndroid, 'vdesk.keystore')
    cpSync(keystore, ks)
    gradleArgs.push(
      '-Pvdesk.keystore.file=' + ks.replace(/\\/g, '/'),
      '-Pvdesk.keystore.password=' + (process.env.VDESK_KEYSTORE_PASSWORD || 'vdesk123456'),
      '-Pvdesk.key.alias=' + (process.env.VDESK_KEY_ALIAS || 'vdesk'),
      '-Pvdesk.key.password=' + (process.env.VDESK_KEY_PASSWORD || 'vdesk123456'),
    )
  }
  const task = variant === 'release' ? 'assembleRelease' : 'assembleDebug'
  step('Gradle 打包（' + task + '）', () => {
    const cmd = 'gradlew.bat ' + task + ' ' + gradleArgs.join(' ') + ' --console=plain'
    run(cmd, asciiAndroid, {
      GRADLE_OPTS: '-Dfile.encoding=UTF-8',
      VDESK_VERSION_CODE: VERSION_CODE,
      VDESK_VERSION_NAME: VERSION,
    })
  })

  const apk = step('收集 APK 到 release/', () => {
    const outDir = path.join(asciiAndroid, 'app', 'build', 'outputs', 'apk', variant)
    if (!existsSync(outDir)) throw new Error('未找到 Gradle 产物目录：' + outDir)
    const apks = readdirSync(outDir).filter((f) => f.endsWith('.apk'))
    if (apks.length === 0) throw new Error('Gradle 产物目录中没有 APK：' + outDir)
    const picked = apks.find((f) => f === 'app-' + variant + '.apk') || apks[0]
    mkdirSync(RELEASE_DIR, { recursive: true })
    const target = path.join(RELEASE_DIR, 'VDesk-' + VERSION + '.apk')
    rmSync(target, { force: true })
    cpSync(path.join(outDir, picked), target)
    return target
  })

  const size = statSync(apk).size
  const hash = sha256(apk)
  let distHash = null
  const distIndex = path.join(ROOT, 'dist', 'index.html')
  if (existsSync(distIndex)) distHash = sha256(distIndex)

  const report = {
    ok: true,
    action: 'build-apk',
    variant,
    apk: path.relative(ROOT, apk).split(path.sep).join('/'),
    apkBytes: size,
    apkSha256: hash,
    version: VERSION,
    versionCode: Number(VERSION_CODE),
    distIndexSha256: distHash,
    buildDir: BUILD_DIR,
    javaHome: JAVA_HOME,
    androidHome: ANDROID_HOME,
    durationMs: Date.now() - STARTED,
    startedAt: new Date(STARTED).toISOString(),
    finishedAt: new Date().toISOString(),
    steps,
  }
  mkdirSync(ARTIFACTS, { recursive: true })
  writeFileSync(path.join(ARTIFACTS, 'build-apk.json'), JSON.stringify(report, null, 2) + '\n')
  log('完成：' + report.apk + '（' + (size / 1048576).toFixed(2) + ' MB，variant=' + variant + '）')
  log('sha256：' + hash)
  log('报告：artifacts/build-apk.json')
} catch (err) {
  const report = {
    ok: false,
    action: 'build-apk',
    error: String(err && err.message ? err.message : err),
    durationMs: Date.now() - STARTED,
    finishedAt: new Date().toISOString(),
    steps,
  }
  mkdirSync(ARTIFACTS, { recursive: true })
  writeFileSync(path.join(ARTIFACTS, 'build-apk.json'), JSON.stringify(report, null, 2) + '\n')
  console.error('[build:apk] 失败：' + report.error)
  process.exit(1)
}
