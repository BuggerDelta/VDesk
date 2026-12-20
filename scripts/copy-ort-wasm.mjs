// 内置小模型（0.3.9）：把 onnxruntime-web 的 WASM 运行时复制到 public/ort，供 transformers.js 在运行时加载。
// 权重不随应用打包；这里只复制运行时文件（asyncify 构建给常规浏览器，无后缀构建给 Safari < 26），由 vite 原样复制到 dist/ort。
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sourceDir = join(root, 'node_modules', 'onnxruntime-web', 'dist')
const destDir = join(root, 'public', 'ort')
const files = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
]

mkdirSync(destDir, { recursive: true })
let copied = 0
for (const name of files) {
  const from = join(sourceDir, name)
  const to = join(destDir, name)
  if (!existsSync(from)) {
    console.error('[copy-ort-wasm] 缺少 ' + from + '，请先安装依赖（npm install）')
    process.exit(1)
  }
  if (existsSync(to) && statSync(to).size === statSync(from).size) continue
  copyFileSync(from, to)
  copied += 1
}
console.log('[copy-ort-wasm] 已准备 public/ort（' + files.length + ' 个文件，更新 ' + copied + ' 个）')
