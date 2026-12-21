/** 记忆库目录布局：统一从 workspace 解析 `.lemon` 记忆库。 */

import { statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export const DEFAULT_MEMORY_DIR = '.lemon'

/** 只接受单段目录名，避免配置把记忆库带出 workspace。 */
export function normalizeMemoryDir(value?: string): string {
  const dir = value?.trim() || DEFAULT_MEMORY_DIR
  if (dir === '.' || dir === '..' || dir.includes('/') || dir.includes('\\')) {
    throw new Error(`记忆目录必须是一个目录名（不能包含路径分隔符）：${dir}`)
  }
  return dir
}

export const MODULE_DIRS = ['records', 'knowledge', 'experience', 'open-loops', 'user'] as const

const MAX_DEPTH = 8

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

function isDirectorySync(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * 识别一个目录下的记忆库位置。
 *
 * 默认布局是 `<memoryDir>/memory/<module>`；也兼容 `<memoryDir>/<module>` 直接放模块目录。
 * 返回记忆模块所在的目录（store 的 root），找不到返回 null。
 */
export async function detectLayoutAt(
  dir: string,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): Promise<string | null> {
  const base = join(dir, memoryDir)
  const standard = join(base, 'memory')
  if (await isDirectory(standard)) return standard

  if (!(await isDirectory(base))) return null
  for (const name of MODULE_DIRS) {
    if (await isDirectory(join(base, name))) return base
  }
  return null
}

/** `detectLayoutAt` 的同步版本，供系统提示词组装使用。 */
export function detectLayoutAtSync(
  dir: string,
  memoryDir: string = DEFAULT_MEMORY_DIR,
): string | null {
  const base = join(dir, memoryDir)
  const standard = join(base, 'memory')
  if (isDirectorySync(standard)) return standard

  if (!isDirectorySync(base)) return null
  for (const name of MODULE_DIRS) {
    if (isDirectorySync(join(base, name))) return base
  }
  return null
}

/** 从 start 向上找记忆库，最多 8 层。 */
export async function findMemoryRoot(
  start: string | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  maxDepth = MAX_DEPTH,
): Promise<string | null> {
  let dir = start
  for (let depth = 0; dir !== undefined && depth < maxDepth; depth += 1) {
    const found = await detectLayoutAt(dir, memoryDir)
    if (found !== null) return found
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/** `findMemoryRoot` 的同步存在性版本。 */
export function hasMemorySync(
  start: string | undefined,
  memoryDir: string = DEFAULT_MEMORY_DIR,
  maxDepth = MAX_DEPTH,
): boolean {
  let dir = start
  for (let depth = 0; dir !== undefined && depth < maxDepth; depth += 1) {
    if (detectLayoutAtSync(dir, memoryDir) !== null) return true
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return false
}

/**
 * 记忆库的运行时目录（索引缓存等），与模块目录同级：
 * 标准布局 `<workspace>/.lemon/memory` → `<workspace>/.lemon/runtime`；
 * 平铺布局 `<workspace>/.lemon` 本身是 store root → `<workspace>/.lemon/runtime`。
 */
export function runtimeDirFor(root: string, memoryDir: string = DEFAULT_MEMORY_DIR): string {
  const standard = basename(root) === 'memory' && basename(dirname(root)) === memoryDir
  return join(standard ? dirname(root) : root, 'runtime')
}
