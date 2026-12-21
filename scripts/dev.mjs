/**
 * 开发模式：npm run dev
 *
 * 两条更新链路：
 *
 *   浏览器半边（src/client/** → dist/client.js）
 *     宿主的 dsh-client-hmr 会轮询每个包的 client 入口产物，产物变化后
 *     自动替换运行中的插件，不需要刷新页面，也不需要重启宿主。
 *
 *   宿主半边（src/index.ts → dist/index.js）
 *     dsh-hmr 不监听 src/；它在 profile 重组合时比较已加载模块的 inode/size/mtime。
 *     所以产物写完后，本脚本往 bundle patch（cordis.patch.yml）写一行注释，
 *     触发一次 profile 重组合，让宿主换成新模块。
 *
 * 两个细节决定了这套脚本能不能稳定工作：
 *
 *   1. 不能相信 esbuild 的 onEnd 时文件已经落盘——onEnd 拿到的是内存产物，
 *      写盘发生在它返回之后。这里用 write:false + 自己写文件的方式接管写盘，
 *      并在写完后才由 dist 目录的 watch 事件触发 poke。
 *   2. 内容没变就不写文件。dsh-client-hmr 用 mtime/ctime/size 判断变化，
 *      touch 一下源文件也会让 esbuild 重建；如果直接写盘，页面会白重载一次。
 *      这里逐字节比对产物，只有内容真的变化才 rename 到正式文件名。
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { unwatchFile, watch, watchFile } from 'node:fs'
import { dirname } from 'node:path'
import { context } from 'esbuild'
import {
  clientOptions,
  nodeOptions,
  PLUGIN_ID,
  copySkillAssets,
  copyWasmAssets,
} from './build-options.mjs'

await copyWasmAssets()
await copySkillAssets()

const INDEX_FILE = 'dist/index.js'
const PATCH_FILE = 'cordis.patch.yml'
const ICON_FILE = 'assets/superlemon.png'
const DEBOUNCE_MS = 150

let pokes = 0
let hostTimer
let metaTimer
let pokeRunning = false
let pokeQueued = false
let lastHostHash = ''

/** 产物内容哈希：poke 前再确认一次 dist/index.js 真的变了。 */
async function hashFile(path) {
  try {
    return createHash('sha256').update(await readFile(path)).digest('hex')
  } catch {
    return ''
  }
}

/**
 * 内容有变化才写盘，并原子替换正式产物。
 *
 * esbuild 的 outputFiles 是内存里的产物；只有内容与磁盘一致时才跳过，
 * 这样 touch 源文件不会让 client 入口产生新的 mtime，也就不会触发无谓热替换。
 */
function outputPlugin(label) {
  return {
    name: `${PLUGIN_ID}-output-${label}`,
    setup(builder) {
      builder.onEnd(async (result) => {
        const stamp = new Date().toLocaleTimeString()
        if (result.errors.length > 0) {
          console.warn(`[${PLUGIN_ID}] ${label} 构建失败（${stamp}），保留上一版产物`)
          return
        }
        let changed = false
        for (const file of result.outputFiles ?? []) {
          const previous = await readFile(file.path).catch(() => null)
          if (previous !== null && previous.equals(file.contents)) continue
          await mkdir(dirname(file.path), { recursive: true })
          const temp = `${file.path}.tmp`
          await writeFile(temp, file.contents)
          await rename(temp, file.path)
          changed = true
        }
        console.log(
          changed
            ? `[${PLUGIN_ID}] ${label} 产物已更新（${stamp}）`
            : `[${PLUGIN_ID}] ${label} 无变化，跳过写入（${stamp}）`,
        )
      })
    },
  }
}

/** 往 bundle patch 顶部写一行开发标记，触发 profile 重组合。 */
async function poke() {
  if (pokeRunning) {
    pokeQueued = true
    return
  }
  pokeRunning = true
  try {
    const text = await readFile(PATCH_FILE, 'utf8')
    const stamp = `# dev rebuild #${(pokes += 1)} @ ${new Date().toISOString()}`
    const lines = text.split('\n').filter((line) => !line.startsWith('# dev rebuild #'))
    const temp = `${PATCH_FILE}.tmp`
    await writeFile(temp, `${stamp}\n${lines.join('\n')}`)
    await rename(temp, PATCH_FILE)
    console.log(`[${PLUGIN_ID}] 已通知宿主重组合（第 ${pokes} 次）`)
  } catch (error) {
    console.warn(`[${PLUGIN_ID}] 通知宿主失败：${String(error)}`)
  } finally {
    pokeRunning = false
    if (pokeQueued) {
      pokeQueued = false
      void poke()
    }
  }
}

/** 宿主产物变化：防抖后确认内容真的变了再 poke。 */
function scheduleHostPoke() {
  clearTimeout(hostTimer)
  hostTimer = setTimeout(async () => {
    const next = await hashFile(INDEX_FILE)
    if (next === '' || next === lastHostHash) return
    lastHostHash = next
    await poke()
  }, DEBOUNCE_MS)
}

/** locale / icon 这类显示元数据变化：不需要比对产物，直接 poke 一次。 */
function scheduleMetaPoke() {
  clearTimeout(metaTimer)
  metaTimer = setTimeout(() => { void poke() }, DEBOUNCE_MS)
}

const nodeCtx = await context({
  ...nodeOptions,
  write: false,
  logLevel: 'warning',
  plugins: [outputPlugin('宿主半边')],
})
const clientCtx = await context({
  ...clientOptions,
  write: false,
  logLevel: 'warning',
  plugins: [outputPlugin('浏览器半边')],
})

// 首次构建：先浏览器、再宿主，避免页面先收到指向旧 client 的新图。
await clientCtx.watch()
await nodeCtx.watch()
lastHostHash = await hashFile(INDEX_FILE)

// 首次构建完成后再挂 watcher，避免启动时自己 poke 自己。
const distWatcher = watch('dist', (_event, file) => {
  if (file !== undefined && file !== 'index.js') return
  void scheduleHostPoke()
})
const localeWatcher = watch('locale', () => scheduleMetaPoke())
watchFile(ICON_FILE, { interval: 300 }, () => scheduleMetaPoke())

console.log(`[${PLUGIN_ID}] dev 已启动`)
console.log(`  src/client/**  → dist/client.js，由 dsh-client-hmr 自动替换`)
console.log(`  src/index.ts   → dist/index.js + profile 重组合`)
console.log('  Ctrl+C 退出')

const shutdown = async () => {
  clearTimeout(hostTimer)
  clearTimeout(metaTimer)
  distWatcher.close()
  localeWatcher.close()
  unwatchFile(ICON_FILE)
  await Promise.all([nodeCtx.dispose(), clientCtx.dispose()])
  process.exit(0)
}

process.on('SIGINT', () => { void shutdown() })
process.on('SIGTERM', () => { void shutdown() })
