/**
 * 一次性构建：npm run build
 *
 * 打包选项在 build-options.mjs，dev.mjs 共用同一份。
 */

import { copyFile } from 'node:fs/promises'
import { rm } from 'node:fs/promises'
import { build } from 'esbuild'
import { clientOptions, daemonOptions, nodeOptions, copySkillAssets, copyWasmAssets } from './build-options.mjs'

await rm('dist', { recursive: true, force: true })

await Promise.all([
  build(clientOptions),
  build(nodeOptions),
  build(daemonOptions),
])

// 分词器的 wasm 无法内联进 bundle，随 dist 一起发布
await copyWasmAssets()

// 插件自带的 skill 随 dist 一起发布，宿主动态注册
await copySkillAssets()
