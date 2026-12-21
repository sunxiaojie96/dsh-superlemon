/**
 * 工作区里脚本任务自己的目录：定义放 `<base>/jobs`，运行态放 `<base>/runtime/jobs`。
 *
 * 旧布局是 `<base>/watchdog/jobs` 与 `<base>/runtime/watchdog`。这里在旧目录还在、
 * 新目录不存在时顺手搬一次；搬不动（权限/跨设备）就继续用旧目录，任务不会丢。
 * Worker 模块也走这里，保证两条自动化线的目录规则不会各自漂移。
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { DEFAULT_MEMORY_DIR, detectLayoutAtSync } from '../memory/layout.ts'

export interface WatchdogDirs {
  readonly jobs: string
  readonly runtime: string
}

/** 工作区里脚本任务的两个目录；顺带完成旧布局迁移。 */
export function watchdogDirs(workspace: string, memoryDir: string = DEFAULT_MEMORY_DIR): WatchdogDirs {
  const base = watchdogBaseDir(workspace, memoryDir)
  const dirs: WatchdogDirs = {
    jobs: migrateDir(join(base, 'jobs'), join(base, 'watchdog', 'jobs')),
    runtime: migrateDir(join(base, 'runtime', 'jobs'), join(base, 'runtime', 'watchdog')),
  }
  removeEmptyLegacyShell(base)
  return dirs
}

/** 记忆库所在的 `.lemon` 目录（标准布局取 `memory/` 的父目录）。 */
export function watchdogBaseDir(workspace: string, memoryDir: string = DEFAULT_MEMORY_DIR): string {
  const root = detectLayoutAtSync(workspace, memoryDir)
  if (root === null) return join(workspace, memoryDir)
  if (basename(root) === 'memory' && basename(dirname(root)) === memoryDir) return dirname(root)
  return root
}

/** 新目录优先；只剩旧目录时搬一次，搬不动就返回旧路径继续用。 */
function migrateDir(target: string, legacy: string): string {
  if (existsSync(target)) return target
  if (!existsSync(legacy)) return target
  try {
    mkdirSync(dirname(target), { recursive: true })
    renameSync(legacy, target)
    return target
  } catch {
    return legacy
  }
}

/** 定义搬走后 `.lemon/watchdog` 会空出来；空目录顺手删掉。 */
function removeEmptyLegacyShell(base: string): void {
  const legacy = join(base, 'watchdog')
  try {
    if (existsSync(legacy) && readdirSync(legacy).length === 0) rmdirSync(legacy)
  } catch {
    // 有权限或占用问题就留个空目录，不影响功能。
  }
}
