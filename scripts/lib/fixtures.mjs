// D2 验收用测试素材生成（纯 Node 实现，无第三方依赖、无需浏览器/Python）
// 生成：
//   artifacts/fixtures/d2-test.png   —— 用于上传/预览/缩放/删除撤销链路的测试图片
//   artifacts/fixtures/smoke.html    —— 用于 screenshot.mjs 自测的本地静态页
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

/** 编码 8bit RGB PNG；pixel(x,y) 返回 [r,g,b] */
function encodePng(width, height, pixel) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  let o = 0
  for (let y = 0; y < height; y++) {
    raw[o++] = 0 // filter: none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      raw[o++] = r
      raw[o++] = g
      raw[o++] = b
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: truecolor RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/** 生成 720×480 的测试图片：顶部色条 + 中央同心圆 + 细网格 + 底部渐变，便于目视检查缩放/清晰度 */
export function makeD2TestPng() {
  const W = 720
  const H = 480
  const bars = [
    [194, 87, 31],
    [59, 107, 143],
    [63, 143, 91],
    [192, 139, 46],
    [190, 59, 46],
    [34, 31, 26],
  ]
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)))
  return encodePng(W, H, (x, y) => {
    let r = 250
    let g = 248
    let b = 243

    // 顶部 6 段色条
    if (y >= 40 && y < 130) {
      const [br, bg, bb] = bars[Math.min(5, Math.floor((x / W) * 6))]
      r = br
      g = bg
      b = bb
      if (x % 4 === 0 || y % 4 === 0) return [clamp(r - 18), clamp(g - 18), clamp(b - 18)]
    }

    // 中央同心圆测试图案
    const cx = W / 2
    const cy = 300
    const d = Math.round(Math.hypot(x - cx, y - cy))
    if (d < 150) {
      const ring = Math.floor(d / 25) % 2
      ;[r, g, b] = ring === 0 ? [34, 31, 26] : [250, 248, 243]
      if (d < 20) [r, g, b] = [194, 87, 31]
    }

    // 底部渐变条
    if (y > H - 70 && y < H - 10 && x > 20 && x < W - 20) {
      const t = (x - 20) / (W - 40)
      r = clamp(229 * (1 - t) + 194 * t)
      g = clamp(222 * (1 - t) + 87 * t)
      b = clamp(208 * (1 - t) + 31 * t)
    }

    // 全局细网格（每 60px 一格，放大到 200%+ 时可见）
    if (x % 60 === 0 || y % 60 === 0) return [clamp(r - 28), clamp(g - 28), clamp(b - 28)]

    // 外边框
    if (x < 4 || y < 4 || x >= W - 4 || y >= H - 4) return [194, 87, 31]

    return [r, g, b]
  })
}

const TINY_PNG_RGB = [194, 87, 31]

/**
 * 1×1 极小 PNG buffer（D3 50 文件批量上传用）。
 * 所有 payload 共用同一像素内容 → 字节数完全相同，便于验证「按大小排序稳定」。
 */
export function makeTinyPngBuffer(rgb = TINY_PNG_RGB) {
  const [r, g, b] = rgb
  return encodePng(1, 1, () => [r, g, b])
}

/**
 * 生成 page.setInputFiles 可直接使用的 payload 数组（内存 fixture，不落盘）。
 * 名称：img-01.png … img-50.png
 * @param {number} count
 * @param {string} prefix
 * @returns {{ name: string, mimeType: string, buffer: Buffer }[]}
 */
export function makeTinyPngPayloads(count = 50, prefix = 'img') {
  const buffer = makeTinyPngBuffer()
  return Array.from({ length: count }, (_, index) => ({
    name: `${prefix}-${String(index + 1).padStart(2, '0')}.png`,
    mimeType: 'image/png',
    buffer: Buffer.from(buffer),
  }))
}

const SMOKE_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>VDesk screenshot smoke test</title>
    <style>
      body { margin: 0; height: 100vh; display: grid; place-items: center; background: #e7ded0; font-family: system-ui, "Microsoft YaHei", sans-serif; color: #221f1a; }
      .card { background: #faf8f3; border: 1px solid #e3dccc; border-radius: 14px; padding: 40px 56px; text-align: center; }
      h1 { margin: 0 0 8px; font-size: 22px; }
      p { margin: 0; color: #7c746a; font-size: 14px; }
      button { margin-top: 20px; padding: 8px 16px; border: 1px solid #e3dccc; border-radius: 10px; background: #c2571f; color: #fff; font-size: 14px; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>VDesk 截图自测页</h1>
      <p>playwright-core + 本机 Chrome 无头截图链路正常</p>
      <button type="button" aria-label="自测按钮">自测按钮</button>
    </div>
  </body>
</html>
`

/**
 * 确保 artifacts/fixtures/ 下的测试素材存在（图片每次重写，保证内容确定）。
 * @param {string} fixturesDir 绝对路径
 * @returns {{ imagePath: string, smokeHtmlPath: string }}
 */
export function ensureFixtures(fixturesDir) {
  mkdirSync(fixturesDir, { recursive: true })
  const imagePath = path.join(fixturesDir, 'd2-test.png')
  const smokeHtmlPath = path.join(fixturesDir, 'smoke.html')
  writeFileSync(imagePath, makeD2TestPng())
  writeFileSync(smokeHtmlPath, SMOKE_HTML, 'utf8')
  return { imagePath, smokeHtmlPath }
}

/** 供 make-fixtures.mjs 直接调用 */
export function fixturesReady(fixturesDir) {
  return existsSync(path.join(fixturesDir, 'd2-test.png'))
}
