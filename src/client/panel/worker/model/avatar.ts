/**
 * Worker 头像读取：文件头像优先，内置头像 id 次之。
 *
 * 文件头像按 version 缓存；同一版本只拉一次，避免轮询重复下载。
 */

import type { WorkerRow } from '../../../../shared/worker.ts'
import type { WorkerClient } from '../../../data/lemon-worker-client.ts'
import { avatarSrcOf } from './avatars.ts'

const AVATAR_CACHE = new Map<string, string>()

export async function avatarOf(
  client: WorkerClient,
  row: WorkerRow,
): Promise<string | null> {
  const builtin = (): string | null => {
    return row.avatar !== '' ? avatarSrcOf(row.avatar) : null
  }
  if (row.avatarFile === null || row.avatarFile === undefined) return builtin()
  const key = `${row.workspace}\u0000${row.name}\u0000${row.avatarFile.version}:${row.avatarFile.ext}`
  const cached = AVATAR_CACHE.get(key)
  if (cached !== undefined) return cached
  try {
    const result = await client.avatar(row.name, row.workspace)
    AVATAR_CACHE.set(key, result.dataUrl)
    return result.dataUrl
  } catch {
    return builtin()
  }
}
