/**
 * 索引缓存：按 workspace 懒建，指纹命中就复用，进程内 LRU。
 *
 * 不每查一次重建；重建是稀有的（文件变了）事件。并发搜索共享同一个
 * in-flight promise，避免同一 workspace 同时建多份索引。
 *
 * 磁盘缓存和增量更新先不做：201 条规模下全量重建的瓶颈在读文件/分词，
 * 不在 MiniSearch 建索引本身。
 */

import { loadDocuments } from './corpus.ts'
import { fingerprintOf } from './fingerprint.ts'
import { buildIndex, type BuiltIndex } from './search-index.ts'

const CACHE_LIMIT = 8

interface CachedIndex {
  fingerprint: string
  built: BuiltIndex
}

const cache = new Map<string, CachedIndex>()
const inflight = new Map<string, Promise<CachedIndex>>()

/** 供测试/观测：命中、重建、语料读取诊断数。 */
export const retrievalStats = {
  memory: 0,
  rebuild: 0,
  corpusIssues: 0,
}

/** 测试用：清空进程内缓存与计数，强制下一次重新读盘。 */
export function resetRetrievalCache(): void {
  cache.clear()
  inflight.clear()
  retrievalStats.memory = 0
  retrievalStats.rebuild = 0
  retrievalStats.corpusIssues = 0
}

function touch(root: string, entry: CachedIndex): CachedIndex {
  cache.delete(root)
  cache.set(root, entry)
  return entry
}

function trim(): void {
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) return
    cache.delete(oldest)
  }
}

export async function getRetrievalIndex(root: string): Promise<BuiltIndex> {
  const fingerprint = await fingerprintOf(root)

  const cached = cache.get(root)
  if (cached !== undefined && cached.fingerprint === fingerprint) {
    retrievalStats.memory += 1
    return touch(root, cached).built
  }

  const pending = inflight.get(root)
  if (pending !== undefined) {
    return (await pending).built
  }

  const build = (async (): Promise<CachedIndex> => {
    const { docs, issues } = await loadDocuments(root)
    retrievalStats.corpusIssues += issues.length
    return { fingerprint, built: buildIndex(docs) }
  })()

  inflight.set(root, build)
  try {
    const entry = await build
    cache.set(root, entry)
    trim()
    retrievalStats.rebuild += 1
    return entry.built
  } finally {
    inflight.delete(root)
  }
}
