#!/usr/bin/env node
// Windows 安装包构建：electron-builder 生成卸载程序时，若输出目录含中文会挂起，
// 因此先构建到纯 ASCII 路径，再把安装包与免安装目录复制到 release/。
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = process.cwd()
const RELEASE = path.join(ROOT, 'release')
const isAscii = (p) => /^[\x20-\x7E]+$/.test(p)

function pickBuildDir() {
  const candidates = [
    process.env.VDESK_BUILD_DIR,
    path.join(os.tmpdir(), 'vdesk-release'),
    'D:\\vdesk-release',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (isAscii(candidate)) return candidate
  }
  throw new Error('没有可用的纯 ASCII 构建目录，请设置环境变量 VDESK_BUILD_DIR 指向英文路径')
}

function run(cmd, args, extraEnv = {}, { allowFailure = false } = {}) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...extraEnv }, shell: process.platform === 'win32' })
  if (allowFailure) return result
  if (result.status !== 0) throw new Error(cmd + ' ' + args.join(' ') + ' 失败，退出码 ' + result.status)
}

const buildDir = pickBuildDir()
console.log('[dist:win] 构建目录：' + buildDir)

// 上一个构建目录可能被仍在运行的 VDesk.exe / 杀软扫描锁住：先结束进程并重试删除，
// 仍失败则改名让路，避免整个构建因为一个临时目录而失败。
function cleanBuildDir(dir) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (!existsSync(dir)) return true
    run('taskkill', ['/IM', 'VDesk.exe', '/F', '/T'], {}, { allowFailure: true })
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
      return true
    } catch {
      spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 700'])
    }
  }
  return false
}

if (!cleanBuildDir(buildDir)) {
  const stale = buildDir + '-stale-' + Date.now()
  try {
    renameSync(buildDir, stale)
    console.warn('[dist:win] 旧构建目录被占用，已改名为 ' + stale + '（可稍后手动删除）')
  } catch (error) {
    throw new Error('构建目录无法清空或改名：' + buildDir + '（' + error.message + '）')
  }
}
mkdirSync(buildDir, { recursive: true })

// 构建期的临时目录也放进构建目录：系统 %TEMP% 无效（被删 / 指向不存在的盘）时，
// electron-builder、makensis、nsis 解压仍能正常写临时文件。
const buildTemp = path.join(buildDir, 'build-tmp')
try {
  mkdirSync(buildTemp, { recursive: true })
  const probe = path.join(buildTemp, '.write-probe')
  writeFileSync(probe, 'ok')
  rmSync(probe, { force: true })
} catch (error) {
  throw new Error('构建临时目录不可写：' + buildTemp + '（' + error.message + '）')
}
const buildEnv = { TEMP: buildTemp, TMP: buildTemp }
console.log('[dist:win] 构建临时目录：' + buildTemp)

run('npm', ['run', 'build'], buildEnv)
run('npx', ['electron-builder', '--win', 'nsis', '--x64', '-c.directories.output=' + buildDir], buildEnv)

mkdirSync(RELEASE, { recursive: true })
const setup = readdirSync(buildDir).filter(f => /^VDesk-Setup-.*\.exe$/.test(f))
if (setup.length === 0) throw new Error('构建目录中未找到安装包')
for (const file of setup) {
  rmSync(path.join(RELEASE, file), { force: true })
  cpSync(path.join(buildDir, file), path.join(RELEASE, file))
  console.log('[dist:win] 安装包：release/' + file)
}
const blockmap = setup[0] + '.blockmap'
if (existsSync(path.join(buildDir, blockmap))) cpSync(path.join(buildDir, blockmap), path.join(RELEASE, blockmap))

const unpacked = path.join(buildDir, 'win-unpacked')
if (existsSync(unpacked)) {
  // 复制免安装目录前先结束正在运行的实例，否则 Windows 会锁住 exe / asar 导致 EPERM。
  run('taskkill', ['/IM', 'VDesk.exe', '/F', '/T'], {}, { allowFailure: true })
  try {
    rmSync(path.join(RELEASE, 'win-unpacked'), { recursive: true, force: true })
    cpSync(unpacked, path.join(RELEASE, 'win-unpacked'), { recursive: true })
    console.log('[dist:win] 免安装目录：release/win-unpacked/VDesk.exe')
  } catch (error) {
    // 免安装目录只是附赠产物，复制失败不影响安装包交付
    console.warn('[dist:win] 免安装目录复制失败（可忽略）：' + error.message)
  }
}
