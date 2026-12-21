/**
 * 测试入口：用 esbuild 把 tests/all.test.ts 打成 CJS，再交给 node --test。
 * 这样不需要额外引入测试框架，测试直接跑 TypeScript 源码。
 */

import { spawn } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { build } from 'esbuild'
import { copyWasmAssets } from './build-options.mjs'

await rm('.test-dist', { recursive: true, force: true })

await build({
  entryPoints: ['tests/all.test.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: '.test-dist/all.test.cjs',
  loader: { '.txt': 'text' },
  logLevel: 'warning',
})

await copyWasmAssets('.test-dist')

const code = await new Promise((resolve) => {
  // 这些测试共享进程级状态（日期、临时目录、模块缓存），并发跑会出现
  // 互相干扰的假失败；串行执行结果稳定，代价只有几秒。
  const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '.test-dist/all.test.cjs'], {
    stdio: 'inherit',
  })
  child.on('exit', (value) => resolve(value ?? 1))
})

process.exit(code)
