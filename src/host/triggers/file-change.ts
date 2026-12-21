/**
 * 文件/目录变化触发器。
 *
 * 不依赖 fs.watch：每次 observe 对监听路径做一次元数据快照，用 sha256 指纹判断有没有变化。
 * 变化先写 pending，等 settle_seconds 内不再出现新指纹后才产 signal；真正启动成功后才消费。
 * 这样宿主重启、事件合并/丢失、网络盘 watcher 失效都不会让任务漏跑或重复跑。
 */

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, statSync } from 'node:fs'
import { basename, matchesGlob } from 'node:path'

import type {
  FileChangeTrigger,
  TriggerDriver,
  TriggerObservation,
  TriggerState,
  Trigger,
} from './types.ts'

/** 文件任务的轮询间隔；settle 到点前每 5 秒看一次有没有新变化。 */
const POLL_MS = 5_000
/** 单次快照的目录条目上限，防止误监听大目录把宿主卡死。 */
const MAX_ENTRIES = 10_000

export const fileChangeDriver: TriggerDriver = {
  kind: 'file-change',
  consumeOnObserve: false,

  signature(trigger: Trigger): string {
    if (trigger.kind !== 'file-change') return 'file-change'
    const watch = trigger.watch
    return [
      'file-change',
      watch.path,
      watch.recursive ? 'recursive' : 'top',
      [...watch.patterns].sort().join(','),
      [...watch.ignore].sort().join(','),
      String(watch.settleSeconds),
    ].join('|')
  },

  prime(trigger: Trigger, state: TriggerState, now: Date): boolean {
    if (trigger.kind !== 'file-change') return false
    if (state.delivered !== null) return false
    // 第一次看到目标（或配置变了）时把当前快照当基线，不补跑历史文件。
    state.delivered = snapshot(trigger.watch)
    state.deliveredAt = now.toISOString()
    state.pending = null
    return true
  },

  observe(trigger: Trigger, state: TriggerState, now: Date): TriggerObservation {
    if (trigger.kind !== 'file-change') return { signal: null, stateChanged: false }
    const version = snapshot(trigger.watch)
    if (state.delivered === null) {
      // 正常路径下调度器已经 prime 过；这里兜底，避免把第一眼看到的内容当成事件。
      state.delivered = version
      state.deliveredAt = now.toISOString()
      state.pending = null
      return { signal: null, stateChanged: true }
    }
    if (version === state.delivered) {
      if (state.pending === null) return { signal: null, stateChanged: false }
      // 文件又回到已处理的状态，撤销没发出去的 pending。
      state.pending = null
      return { signal: null, stateChanged: true }
    }

    let stateChanged = false
    if (state.pending === null || state.pending.version !== version) {
      // 每次出现新指纹都重新计时：要求“最后一次变化后再稳定 settle_seconds”。
      state.pending = { version, since: now.toISOString() }
      stateChanged = true
    }

    const since = state.pending === null ? Number.NaN : Date.parse(state.pending.since)
    const settleMs = Math.max(0, trigger.watch.settleSeconds) * 1_000
    if (Number.isFinite(since) && now.getTime() - since < settleMs) {
      return { signal: null, stateChanged }
    }
    return {
      signal: {
        kind: 'file-change',
        stream: trigger.watch.path,
        version,
        at: now,
        detail: `file-change ${trigger.watch.rawPath}`,
        path: trigger.watch.path,
      },
      stateChanged,
    }
  },

  nextWake(trigger: Trigger, _state: TriggerState, now: Date): Date | null {
    if (trigger.kind !== 'file-change') return null
    return new Date(now.getTime() + POLL_MS)
  },

  describe(trigger: Trigger): string {
    return trigger.kind === 'file-change' ? `file-change ${trigger.watch.rawPath}` : 'file-change'
  },
}

function snapshot(watch: FileChangeTrigger['watch']): string {
  if (watch.path === '') return 'error:EMPTY_PATH'
  let root
  try {
    root = statSync(watch.path, { bigint: true })
  } catch (error) {
    return errorVersion(error)
  }
  if (!root.isDirectory()) {
    if (!root.isFile()) return `other:${meta(root)}`
    if (watch.patterns.length > 0 && !matchesAny(basename(watch.path), watch.patterns)) return 'ignored'
    return `file:${meta(root)}`
  }

  const lines: string[] = []
  const truncated = !walkDir(watch, watch.path, '', lines)
  const hash = createHash('sha256')
  for (const line of lines) hash.update(line).update('\n')
  return `dir:${lines.length}:${hash.digest('hex')}${truncated ? ':truncated' : ''}`
}

/** 返回 false 表示达到条目上限，目录没有走完。 */
function walkDir(
  watch: FileChangeTrigger['watch'],
  dir: string,
  relDir: string,
  out: string[],
): boolean {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    out.push(`error:${relDir}:${errorCode(error)}`)
    return true
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (out.length >= MAX_ENTRIES) {
      out.push(`truncated:${MAX_ENTRIES}`)
      return false
    }
    const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`
    if (ignored(watch, rel)) continue
    let info
    try {
      info = lstatSync(`${dir}/${entry.name}`, { bigint: true })
    } catch (error) {
      out.push(`error:${rel}:${errorCode(error)}`)
      continue
    }
    // 符号链接不展开，避免监听路径被链到目录树外面。
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      // 有 patterns 时只关心匹配的文件，目录本身不参与指纹，避免新建空目录误触发。
      if (watch.patterns.length === 0) out.push(`dir:${rel}:${meta(info)}`)
      if (watch.recursive && !walkDir(watch, `${dir}/${entry.name}`, rel, out)) return false
      continue
    }
    if (info.isFile()) {
      if (watch.patterns.length > 0 && !matchesAny(rel, watch.patterns)) continue
      out.push(`file:${rel}:${meta(info)}`)
      continue
    }
    out.push(`other:${rel}:${meta(info)}`)
  }
  return true
}

function ignored(watch: FileChangeTrigger['watch'], rel: string): boolean {
  return watch.ignore.length > 0 && matchesAny(rel, watch.ignore)
}

function matchesAny(rel: string, patterns: readonly string[]): boolean {
  const name = basename(rel)
  for (const pattern of patterns) {
    if (matches(rel, pattern) || matches(name, pattern)) return true
  }
  return false
}

function matches(value: string, pattern: string): boolean {
  try {
    return matchesGlob(value, pattern)
  } catch {
    // 写坏的 glob 不应该让整个任务挂掉；按不匹配处理。
    return false
  }
}

/**
 * 文件指纹只用 size、mtime 和 inode，不把 ctime 算进去。
 *
 * macOS 的沙箱会给被访问的文件异步挂 `com.apple.macl`，只更新 ctime、不动 mtime，
 * 把 ctime 放进指纹会把这种元数据更新误判成内容变化，导致任务多跑一次（2026-12-10 实测）。
 * inode 已经能覆盖“删掉再建同名文件”的情况。
 */
function meta(info: {
  size: bigint
  mtimeNs: bigint
  ino: bigint
}): string {
  return `${info.size}:${info.mtimeNs}:${info.ino}`
}

function errorVersion(error: unknown): string {
  return `error:${errorCode(error)}`
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code !== '') return code
  }
  return 'UNKNOWN'
}
