/**
 * 记忆库的辅助状态：放在根目录的 `status/`，不写进 Markdown 正文。
 *
 * 目前只记录知识/经验的阅读数。每次操作读取最新账本、在锁内合并后原子替换，
 * 所以多个宿主进程同时读取，或与列表、废弃、删除交错时都不会丢计数。
 */

import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withLock } from './lock.ts'

export type MemoryViewModule = 'knowledge' | 'experience'

const STATUS_VERSION = 1
const VIEWS_FILE = 'views.json'
const LOCK_RETRY_MS = 20
const LOCK_TIMEOUT_MS = 3000
const LOCK_STALE_MS = 10_000

interface ViewsLedger {
  version: typeof STATUS_VERSION
  views: Record<string, number>
}

function emptyLedger(): ViewsLedger {
  return { version: STATUS_VERSION, views: {} }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isViewKey(key: string): boolean {
  return /^(knowledge:K|experience:E)\d+$/.test(key)
}

function parseLedger(text: string): ViewsLedger | null {
  let raw: unknown
  try {
    raw = JSON.parse(text) as unknown
  } catch {
    return null
  }
  if (!isPlainObject(raw) || raw.version !== STATUS_VERSION || !isPlainObject(raw.views)) return null
  const views: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw.views)) {
    if (!isViewKey(key)) return null
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null
    views[key] = value
  }
  return { version: STATUS_VERSION, views }
}

function keyOf(module: MemoryViewModule, id: string): string {
  const valid = module === 'knowledge' ? /^K\d+$/.test(id) : /^E\d+$/.test(id)
  if (!valid) throw new Error(`无效的阅读计数条目：${module}:${id}`)
  return `${module}:${id}`
}

function fileOf(root: string): string {
  return join(root, 'status', VIEWS_FILE)
}

/** 读取当前账本；文件不存在、损坏或暂不可读都视为尚无计数，不阻断 Markdown 的读取。 */
export async function readViews(root: string): Promise<Readonly<Record<string, number>>> {
  let text: string
  try {
    text = await readFile(fileOf(root), 'utf8')
  } catch {
    return {}
  }
  return parseLedger(text)?.views ?? {}
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function withStatusLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  return withLock(`status:${file}`, async () => {
    const lockPath = `${file}.lock`
    const startedAt = Date.now()
    for (;;) {
      try {
        await mkdir(lockPath, { mode: 0o700 })
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST') throw error
        const info = await stat(lockPath).catch(() => undefined)
        if (info === undefined) continue
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await rm(lockPath, { recursive: true, force: true })
          continue
        }
        if (Date.now() - startedAt > LOCK_TIMEOUT_MS) {
          throw new Error(`等待阅读计数锁超时：${lockPath}`)
        }
        await delay(LOCK_RETRY_MS)
      }
    }
    try {
      return await run()
    } finally {
      await rm(lockPath, { recursive: true, force: true })
    }
  })
}

async function quarantineBrokenLedger(file: string): Promise<void> {
  const backup = `${file}.corrupt-${Date.now()}-${randomUUID().slice(0, 8)}`
  try {
    await rename(file, backup)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** 在锁内读取并修改账本；损坏的账本先留档再重建，避免其它计数在恢复时被静默覆盖。 */
async function mutateViews<T>(
  root: string,
  run: (ledger: ViewsLedger) => { changed: boolean; result: T },
): Promise<T> {
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  return withStatusLock(file, async () => {
    let text: string | undefined
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    let ledger: ViewsLedger
    let needsWrite = false
    if (text === undefined) {
      ledger = emptyLedger()
    } else {
      const parsed = parseLedger(text)
      if (parsed === null) {
        await quarantineBrokenLedger(file)
        ledger = emptyLedger()
        needsWrite = true
      } else {
        ledger = parsed
      }
    }
    const outcome = run(ledger)
    if (!outcome.changed && !needsWrite) return outcome.result
    const temp = join(dirname(file), `.${VIEWS_FILE}-${process.pid}-${randomUUID()}.tmp`)
    const handle = await open(temp, 'wx', 0o600)
    try {
      await handle.writeFile(`${JSON.stringify(ledger, null, 2)}\n`, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    try {
      await rename(temp, file)
    } catch (error) {
      await rm(temp, { force: true })
      throw error
    }
    return outcome.result
  })
}

/** 智能体读取一条知识/经验详情成功后调用一次，返回加一后的阅读数。 */
export async function recordView(
  root: string,
  module: MemoryViewModule,
  id: string,
): Promise<number> {
  const key = keyOf(module, id)
  return mutateViews(root, (ledger) => {
    const next = (ledger.views[key] ?? 0) + 1
    ledger.views[key] = next
    return { changed: true, result: next }
  })
}

/**
 * 读取内容时的阅读计数是附加价值：状态账本暂时不可写不应让已经成功读出的
 * 正文和版本一起失败。批量/迁移需要确知计数是否落盘时仍用 recordView。
 */
export async function recordViewBestEffort(
  root: string,
  module: MemoryViewModule,
  id: string,
): Promise<number | undefined> {
  try {
    return await recordView(root, module, id)
  } catch {
    return undefined
  }
}

/** 条目真正删除后清掉对应计数；废弃不移入删除，所以仍保留阅读数。 */
export async function clearView(
  root: string,
  module: MemoryViewModule,
  id: string,
): Promise<void> {
  const key = keyOf(module, id)
  await mutateViews(root, (ledger) => {
    if (!(key in ledger.views)) return { changed: false, result: undefined }
    delete ledger.views[key]
    return { changed: true, result: undefined }
  })
}

/** 条目已经删除成功时清理计数；状态账本不可写不应把删除报告为失败。 */
export async function clearViewBestEffort(
  root: string,
  module: MemoryViewModule,
  id: string,
): Promise<void> {
  try {
    await clearView(root, module, id)
  } catch {
    // 计数是辅助状态，清理失败不应把已经完成的删除报告为失败。
  }
}
