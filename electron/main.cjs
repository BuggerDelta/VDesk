// V书桌 VDesk 桌面壳：加载已构建的 dist/index.html（HashRouter，file:// 可直接运行）
const { app, BrowserWindow, Menu, protocol, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

// 内置小模型（0.3.9）：file:// 页面无法直接 fetch 本地 wasm/mjs，用自定义协议从 dist/ort 提供
protocol.registerSchemesAsPrivileged([
  { scheme: 'vdesk-ort', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

function registerOrtProtocol() {
  protocol.handle('vdesk-ort', async (request) => {
    try {
      const url = new URL(request.url)
      const name = path.basename(decodeURIComponent(url.pathname || ''))
      if (!/^[a-zA-Z0-9._-]+$/.test(name)) return new Response('Not found', { status: 404 })
      const candidates = [
        path.join(__dirname, '..', 'dist', 'ort', name),
        path.join(__dirname, '..', 'public', 'ort', name),
      ]
      const found = candidates.find((file) => fs.existsSync(file))
      if (!found) return new Response('Not found', { status: 404 })
      const data = await fs.promises.readFile(found)
      const type = name.endsWith('.mjs')
        ? 'text/javascript'
        : name.endsWith('.wasm')
          ? 'application/wasm'
          : 'application/octet-stream'
      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': type,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache',
        },
      })
    } catch {
      return new Response('Bad request', { status: 400 })
    }
  })
}

function dbg(message) {
  if (!process.env.VDESK_DEBUG) return
  try { console.error('[vdesk] ' + message) } catch {}
  try {
    const fs = require('node:fs')
    fs.appendFileSync(path.join(typeof tempDir === 'string' && tempDir ? tempDir : (process.env.TEMP || '.'), 'vdesk-main.log'), new Date().toISOString() + ' ' + message + '\n')
  } catch {}
}

const STARTED = Date.now()

// —— 临时目录兜底（D26）——
// Windows 上 %TEMP% 可能被改到已删除 / 不可写 / 不存在的盘符（常见于把软件装到非系统盘后
// 用户顺手清空了 D:\Temp）。Electron / Chromium 启动阶段要写临时文件，TEMP 无效时会报
// 「临时目录不存在 / 无法创建临时文件」。这里在最早阶段挑一个确定可写的目录，
// 写回 TEMP / TMP 并同步 app.setPath('temp', …)。
function probeWritableDir(dir) {
  try {
    const fs = require('node:fs')
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, '.vdesk-temp-probe-' + process.pid + '-' + Date.now())
    fs.writeFileSync(probe, 'ok')
    fs.unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

function tempCandidates() {
  const list = []
  const push = (value) => { if (value) list.push(String(value)) }
  push(process.env.VDESK_TEMP)
  push(process.env.TEMP)
  push(process.env.TMP)
  if (process.env.SystemRoot || process.env.windir) push(path.join(process.env.SystemRoot || process.env.windir, 'Temp'))
  if (process.env.LOCALAPPDATA) push(path.join(process.env.LOCALAPPDATA, 'Temp'))
  try { push(path.join(app.getPath('userData'), 'temp')) } catch {}
  try { push(path.join(path.dirname(app.getPath('exe')), 'temp')) } catch {}
  return list
}

let tempDir = null
for (const candidate of tempCandidates()) {
  const dir = path.resolve(candidate)
  if (probeWritableDir(dir)) { tempDir = dir; break }
}
if (tempDir) {
  process.env.TEMP = tempDir
  process.env.TMP = tempDir
  try { app.setPath('temp', tempDir) } catch {}
}
// 验收用：把最终采用的临时目录写出来（verify:desktop 在 TEMP 无效场景下断言）
if (process.env.VDESK_TEMP_REPORT) {
  try { require('node:fs').writeFileSync(process.env.VDESK_TEMP_REPORT, String(tempDir || '')) } catch {}
}

dbg('main loaded, electron=' + (typeof app) + ' runAsNode=' + process.env.ELECTRON_RUN_AS_NODE + ' temp=' + (tempDir || process.env.TEMP))

// 允许测试或便携场景把用户数据放到指定目录
if (process.env.VDESK_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.VDESK_USER_DATA))
}

const isDev = !app.isPackaged && !!process.env.VITE_DEV_SERVER_URL
let mainWindow = null

function buildMenu() {
  const template = [
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
  ]
  return Menu.buildFromTemplate(template)
}

function createWindow() {
  dbg('createWindow')
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#E7DED0',
    title: 'V书桌 VDesk',
    // 立刻显示窗口：先给一块暖色底 + index.html 内置的启动页，
    // 不再等 ready-to-show（冷启动时 AV 扫描 / GPU 初始化会让它迟几秒）
    show: true,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })

  mainWindow.once('ready-to-show', () => {
    dbg('ready-to-show +' + (Date.now() - STARTED) + 'ms')
    if (!mainWindow.isVisible()) mainWindow.show()
  })
  mainWindow.webContents.once('did-finish-load', () => dbg('did-finish-load +' + (Date.now() - STARTED) + 'ms'))
  mainWindow.on('closed', () => { mainWindow = null })

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  // 外链走系统浏览器，不在应用内打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
}

const gotLock = app.requestSingleInstanceLock()
dbg('singleInstanceLock=' + gotLock)
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    dbg('whenReady')
    app.setAppUserModelId('com.vdesk.app')
    registerOrtProtocol()
    Menu.setApplicationMenu(buildMenu())
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
