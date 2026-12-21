/**
 * 整文件版本与原子写。
 *
 * 版本是整份文件字节的 sha256；写操作必须带版本，可以是完整值或至少 8 位前缀。
 * 这是从 runtime/file_base/core.py 移植的最小实现，供记忆读写使用。
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  chmod,
  link,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import {
  AmbiguousError,
  ConflictError,
  InvalidEditError,
  NotFoundError,
} from './errors.ts'

export const ALGO = 'sha256'
/** 对外暴露的版本号长度。 */
export const VERSION_LENGTH = 8
export const VERSION_MIN_PREFIX = VERSION_LENGTH

/** 整份文件字节的 8 位版本号（sha256 前 8 位十六进制）。 */
export function versionOf(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  return createHash(ALGO).update(bytes).digest('hex').slice(0, VERSION_LENGTH)
}

/** 去掉 "sha256:" 前缀，返回小写 hash。 */
function hashPart(version: string): string {
  return (version.startsWith(`${ALGO}:`) ? version.slice(ALGO.length + 1) : version)
    .trim()
    .toLowerCase()
}

/** expected 必须与 current 完全一致，或至少 8 位 hash 前缀一致。 */
export function checkVersion(path: string, expected: string | null | undefined, current: string | null): void {
  if (expected === null || expected === undefined || current === null) {
    throw new ConflictError(path, expected ?? null, current)
  }
  if (expected === current) return
  const given = hashPart(expected)
  const target = hashPart(current)
  if (!target.startsWith(given)) {
    throw new ConflictError(path, expected, current)
  }
  if (given.length < VERSION_MIN_PREFIX) {
    throw new InvalidEditError(
      `${path}: 版本号至少写 ${VERSION_MIN_PREFIX} 位，比如 ${target.slice(0, VERSION_MIN_PREFIX)}`,
    )
  }
}

async function readBytes(path: string): Promise<{ data: Buffer; version: string }> {
  try {
    const info = await stat(path)
    if (info.isDirectory()) {
      throw new InvalidEditError(`${path}: 是目录，不是文件`)
    }
    const data = await readFile(path)
    return { data, version: versionOf(data) }
  } catch (error) {
    if (error instanceof InvalidEditError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new NotFoundError(path)
    }
    throw error
  }
}

export async function readBytesWithVersion(path: string): Promise<{ data: Buffer; version: string }> {
  return readBytes(path)
}

export async function readText(path: string): Promise<{ text: string; version: string }> {
  const { data, version } = await readBytes(path)
  return { text: data.toString('utf8'), version }
}

/** 同目录临时文件，写入并 fsync 后返回路径。 */
async function writeTemp(path: string, data: Uint8Array): Promise<string> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${dirname(path)}/.${basename(path)}.${randomUUID()}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await unlink(temp).catch(() => {})
    throw error
  }
  await handle.close()
  return temp
}

/** 读取当前版本，版本一致才原子替换。 */
async function commit(path: string, expected: string, data: Uint8Array): Promise<string> {
  const { data: currentData, version: current } = await readBytes(path)
  checkVersion(path, expected, current)
  if (currentData.equals(Buffer.from(data))) return current

  const mode = (await stat(path)).mode & 0o777
  const temp = await writeTemp(path, data)
  try {
    await chmod(temp, mode)
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
  return versionOf(data)
}

/** 新建文件；已存在抛出 Conflict。 */
export async function create(path: string, text: string): Promise<string> {
  const data = Buffer.from(text, 'utf8')
  const temp = await writeTemp(path, data)
  try {
    await link(temp, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      let current: string | null = null
      try {
        current = versionOf(await readFile(path))
      } catch {
        current = null
      }
      throw new ConflictError(path, null, current)
    }
    throw error
  } finally {
    await unlink(temp).catch(() => {})
  }
  return versionOf(data)
}

/** 整文件覆盖。 */
export async function write(path: string, text: string, expected: string): Promise<string> {
  return commit(path, expected, Buffer.from(text, 'utf8'))
}

/** 末尾追加；保证与原文之间有换行，末尾保留一个换行。 */
export async function append(path: string, text: string, expected: string): Promise<string> {
  const { text: oldText, version: current } = await readText(path)
  checkVersion(path, expected, current)
  if (!text) return current
  let next = oldText
  if (next && !next.endsWith('\n')) next += '\n'
  next += text
  if (!next.endsWith('\n')) next += '\n'
  return write(path, next, expected)
}

function countOccurrences(text: string, fragment: string): number {
  if (!fragment) return 0
  let count = 0
  let index = text.indexOf(fragment)
  while (index !== -1) {
    count += 1
    index = text.indexOf(fragment, index + fragment.length)
  }
  return count
}

/** 精确字符串替换；默认要求 old 只出现一次。 */
export async function replace(
  path: string,
  oldText: string,
  newText: string,
  expected: string,
  replaceAll = false,
): Promise<string> {
  if (!oldText) throw new InvalidEditError('old_string 不能为空')
  const { text, version: current } = await readText(path)
  checkVersion(path, expected, current)
  const count = countOccurrences(text, oldText)
  if (count === 0) throw new NotFoundError(path, 'old_string 没有找到，先读文件')
  if (count > 1 && !replaceAll) throw new AmbiguousError(path, oldText, count)
  const next = replaceAll
    ? text.split(oldText).join(newText)
    : text.replace(oldText, () => newText)
  if (next === text) return current
  return write(path, next, expected)
}

export async function insertAfter(path: string, anchor: string, text: string, expected: string): Promise<string> {
  return replace(path, anchor, anchor + text, expected)
}

export async function insertBefore(path: string, anchor: string, text: string, expected: string): Promise<string> {
  return replace(path, anchor, text + anchor, expected)
}

/** 按顺序应用多条精确替换；全部成功才写。 */
export async function applyEdits(
  path: string,
  edits: ReadonlyArray<readonly [string, string]>,
  expected: string,
): Promise<string> {
  const { text, version: current } = await readText(path)
  checkVersion(path, expected, current)
  let next = text
  edits.forEach(([oldText, newText], index) => {
    if (!oldText) throw new InvalidEditError(`第 ${index + 1} 条 old_string 为空`)
    const count = countOccurrences(next, oldText)
    if (count === 0) throw new NotFoundError(path, `第 ${index + 1} 条 old_string 没有找到`)
    if (count > 1) throw new AmbiguousError(path, oldText, count)
    next = next.replace(oldText, () => newText)
  })
  if (next === text) return current
  return write(path, next, expected)
}

/** 删除文件；missingOk 时不存在也视为成功。 */
export async function remove(path: string, expected: string, missingOk = false): Promise<string | null> {
  try {
    const info = await stat(path)
    if (info.isDirectory()) throw new InvalidEditError('delete 只删文件，不删目录')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (missingOk) return null
      throw new NotFoundError(path)
    }
    throw error
  }
  const { version: current } = await readBytes(path)
  checkVersion(path, expected, current)
  await unlink(path)
  return current
}

/** 移动文件；不覆盖目标。 */
export async function move(src: string, dst: string, expected: string): Promise<string> {
  const { version: current } = await readBytes(src)
  checkVersion(src, expected, current)
  if (resolve(src) === resolve(dst)) return current

  try {
    const dstInfo = await stat(dst)
    const srcInfo = await stat(src)
    if (dstInfo.dev === srcInfo.dev && dstInfo.ino === srcInfo.ino) {
      await unlink(src)
      return current
    }
    throw new ConflictError(dst, null, null)
  } catch (error) {
    if (error instanceof ConflictError) throw error
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  await mkdir(dirname(dst), { recursive: true })
  try {
    await link(src, dst)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ConflictError(dst, null, null)
    }
    throw error
  }
  await unlink(src)
  return current
}

/** 供测试/调用方判断文件是否已存在。 */
export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/** 直接写文件（仅用于测试夹具；业务写操作必须走带 version 的函数）。 */
export async function writeFixture(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text, 'utf8')
}
