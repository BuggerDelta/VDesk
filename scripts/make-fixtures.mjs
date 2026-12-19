#!/usr/bin/env node
// 生成 D2 验收测试素材：node scripts/make-fixtures.mjs
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureFixtures } from './lib/fixtures.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const out = ensureFixtures(path.join(ROOT, 'artifacts', 'fixtures'))
console.log(JSON.stringify({ ok: true, ...out }, null, 2))
