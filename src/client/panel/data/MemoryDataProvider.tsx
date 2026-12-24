/**
 * 面板级数据上下文：快照只拉一次，详情按 path 懒加载并缓存。
 *
 * 组件只通过 hooks 取数，不直接碰 Remote：
 *   useMemoryData()        —— 面板级状态与重载
 *   useMemoryModule(...)   —— 某个模块的列表 + 详情加载
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  LemonMemoryEntryDetail,
  LemonMemoryEntrySummary,
  LemonMemoryRemoveResult,
  LemonMemorySearchInput,
  LemonMemorySearchResult,
  LemonMemoryCatalog,
  LemonMemoryUpdatePatch,
  LemonOpenLoopRemoveInput,
  LemonOpenLoopUpdateInput,
  LemonRecordAppendInput,
  LemonRecordEditInput,
  LemonRecordEntryRemoveInput,
  LemonRecordMutation,
  LemonRecordRemoveInput,
  LemonUserUpdateInput,
} from '../../../shared/memory.ts'
import type { LemonMemoryClient } from '../../data/lemon-memory-client.ts'

export interface MemoryDataValue {
  catalog: LemonMemoryCatalog | null
  loading: boolean
  error: string | null
  reload: () => void
  /** 统一词法搜索：与 Agent 搜索共用宿主引擎，返回全部有序命中。 */
  searchEntries: (input: LemonMemorySearchInput) => Promise<LemonMemorySearchResult>
  readDetail: (path: string) => Promise<LemonMemoryEntryDetail>
  updateEntry: (
    path: string,
    version: string,
    patch: LemonMemoryUpdatePatch,
  ) => Promise<LemonMemoryEntryDetail>
  removeEntry: (path: string, version: string) => Promise<LemonMemoryRemoveResult>
  refreshRecord: (path: string) => Promise<LemonMemoryEntryDetail>
  editRecord: (input: LemonRecordEditInput) => Promise<LemonRecordMutation>
  appendRecord: (input: LemonRecordAppendInput) => Promise<LemonRecordMutation>
  removeRecordEntry: (input: LemonRecordEntryRemoveInput) => Promise<LemonRecordMutation>
  removeRecord: (input: LemonRecordRemoveInput) => Promise<LemonMemoryRemoveResult>
  removeOpenLoop: (input: LemonOpenLoopRemoveInput) => Promise<LemonMemoryRemoveResult>
  /** 改标题会换文件名，所以把旧路径传进来清缓存。 */
  updateOpenLoop: (
    input: LemonOpenLoopUpdateInput,
    previousPath?: string,
  ) => Promise<LemonMemoryEntryDetail>
  updateUserCognition: (
    input: LemonUserUpdateInput,
    previousPath?: string,
  ) => Promise<LemonMemoryEntryDetail>
}

function summaryOfDetail(detail: LemonMemoryEntryDetail): LemonMemoryEntrySummary {
  const { meta: _meta, sections: _sections, body: _body, entries: _entries, ...summary } = detail
  return summary
}

const MemoryDataContext = createContext<MemoryDataValue | null>(null)

export function MemoryDataProvider({ client, children }: { client: LemonMemoryClient; children: ReactNode }) {
  const [catalog, setCatalog] = useState<LemonMemoryCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  const detailCache = useRef(new Map<string, LemonMemoryEntryDetail>())
  const detailInflight = useRef(new Map<string, Promise<LemonMemoryEntryDetail>>())
  const detailSequence = useRef(0)
  const latestRequest = useRef(new Map<string, number>())

  useEffect(() => {
    let alive = true
    let attempts = 0
    setLoading(true)
    setError(null)
    detailCache.current.clear()
    detailInflight.current.clear()
    latestRequest.current.clear()

    // Remote 的 $mount 是异步的；面板在挂载完成前打开时，等一下再重试。
    const load = async (): Promise<void> => {
      try {
        const next = await client.catalog()
        if (!alive) return
        // 浏览器半边可能先于宿主重组更新；旧清单没有新模块时补空数组，避免面板崩溃。
        const modules = next.modules ?? ({} as LemonMemoryCatalog['modules'])
        setCatalog({
          ...next,
          modules: {
            records: modules.records ?? [],
            knowledge: modules.knowledge ?? [],
            experience: modules.experience ?? [],
            openLoops: modules.openLoops ?? [],
            userCognition: modules.userCognition ?? [],
          },
        })
        setLoading(false)
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        if (alive && attempts < 3 && message.includes('尚未挂载')) {
          attempts += 1
          window.setTimeout(() => {
            if (alive) void load()
          }, 300)
          return
        }
        if (!alive) return
        setError(message)
        setLoading(false)
      }
    }

    void load()

    return () => {
      alive = false
    }
  }, [client, reloadToken])

  const readDetail = useCallback(
    async (path: string): Promise<LemonMemoryEntryDetail> => {
      const store = (detail: LemonMemoryEntryDetail): LemonMemoryEntryDetail => {
        const cached = detailCache.current.get(path)
        if (cached && cached.module === detail.module && (cached.views ?? 0) > (detail.views ?? 0)) {
          return cached
        }
        detailCache.current.set(path, detail)
        return detail
      }

      const cached = detailCache.current.get(path)
      if (cached) return Promise.resolve(cached)

      const pending = detailInflight.current.get(path)
      if (pending) return pending

      const sequence = ++detailSequence.current
      latestRequest.current.set(path, sequence)
      const request = client.read(path).then((detail) => {
        return latestRequest.current.get(path) === sequence ? store(detail) : detail
      })
        .finally(() => {
          if (detailInflight.current.get(path) === request) {
            detailInflight.current.delete(path)
          }
        })

      detailInflight.current.set(path, request)
      return request
    },
    [client],
  )

  const reload = useCallback(() => setReloadToken((value) => value + 1), [])

  const searchEntries = useCallback(
    (input: LemonMemorySearchInput): Promise<LemonMemorySearchResult> => client.searchEntries(input),
    [client],
  )

  const updateEntry = useCallback(
    async (
      path: string,
      version: string,
      patch: LemonMemoryUpdatePatch,
    ): Promise<LemonMemoryEntryDetail> => {
      const detail = await client.update(path, version, patch)
      const summary = summaryOfDetail(detail)

      setCatalog((prev) => {
        if (!prev) return prev
        const list = prev.modules[detail.module] ?? []
        const nextList = list.some((item) => item.id === detail.id)
          ? list.map((item) => (item.id === detail.id ? summary : item))
          : [...list, summary]
        return {
          ...prev,
          generatedAt: new Date().toISOString(),
          modules: { ...prev.modules, [detail.module]: nextList },
        }
      })

      // 标题变化会换路径；旧缓存不要再留着。
      detailCache.current.delete(path)
      detailCache.current.set(detail.path, detail)
      return detail
    },
    [client],
  )

  const removeEntry = useCallback(
    async (path: string, version: string): Promise<LemonMemoryRemoveResult> => {
      const result = await client.removeEntry(path, version)
      detailCache.current.delete(result.path)

      setCatalog((prev) => {
        if (!prev) return prev
        const list = prev.modules[result.module] ?? []
        return {
          ...prev,
          generatedAt: new Date().toISOString(),
          modules: {
            ...prev.modules,
            [result.module]: list.filter((item) => item.path !== result.path),
          },
        }
      })

      return result
    },
    [client],
  )

  const refreshRecord = useCallback(
    async (path: string): Promise<LemonMemoryEntryDetail> => {
      const detail = await client.read(path)
      detailCache.current.set(path, detail)
      const summary = summaryOfDetail(detail)

      setCatalog((prev) => {
        if (!prev) return prev
        const list = prev.modules.records
        const nextList = list.some((item) => item.id === summary.id)
          ? list.map((item) => (item.id === summary.id ? summary : item))
          : [...list, summary].sort((left, right) =>
              (right.date ?? right.id).localeCompare(left.date ?? left.id),
            )
        return {
          ...prev,
          generatedAt: new Date().toISOString(),
          modules: { ...prev.modules, records: nextList },
        }
      })

      return detail
    },
    [client],
  )

  const editRecord = useCallback(
    (input: LemonRecordEditInput) => client.editRecord(input),
    [client],
  )
  const appendRecord = useCallback(
    (input: LemonRecordAppendInput) => client.appendRecord(input),
    [client],
  )
  const removeRecordEntry = useCallback(
    (input: LemonRecordEntryRemoveInput) => client.removeRecordEntry(input),
    [client],
  )
  const removeRecord = useCallback(
    async (input: LemonRecordRemoveInput): Promise<LemonMemoryRemoveResult> => {
      const result = await client.removeRecord(input)
      detailCache.current.delete(result.path)

      setCatalog((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          generatedAt: new Date().toISOString(),
          modules: {
            ...prev.modules,
            records: prev.modules.records.filter((item) => item.path !== result.path),
          },
        }
      })

      return result
    },
    [client],
  )
  const removeOpenLoop = useCallback(
    async (input: LemonOpenLoopRemoveInput): Promise<LemonMemoryRemoveResult> => {
      const result = await client.removeOpenLoop(input)
      detailCache.current.delete(result.path)

      setCatalog((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          generatedAt: new Date().toISOString(),
          modules: {
            ...prev.modules,
            openLoops: prev.modules.openLoops.filter((item) => item.id !== result.id),
          },
        }
      })

      return result
    },
    [client],
  )

  const updateOpenLoop = useCallback(
    async (
      input: LemonOpenLoopUpdateInput,
      previousPath?: string,
    ): Promise<LemonMemoryEntryDetail> => {
      const detail = await client.updateOpenLoop(input)
      const summary = summaryOfDetail(detail)

      setCatalog((prev) => {
        if (!prev) return prev
        const list = prev.modules.openLoops ?? []
        const nextList = list.some((item) => item.id === detail.id)
          ? list.map((item) => (item.id === detail.id ? summary : item))
          : [...list, summary]
        return {
          ...prev,
          generatedAt: new Date().toISOString(),
          modules: { ...prev.modules, openLoops: nextList },
        }
      })

      if (previousPath !== undefined) detailCache.current.delete(previousPath)
      detailCache.current.set(detail.path, detail)
      return detail
    },
    [client],
  )

  const updateUserCognition = useCallback(
    async (
      input: LemonUserUpdateInput,
      previousPath?: string,
    ): Promise<LemonMemoryEntryDetail> => {
      const detail = await client.updateUserCognition(input)
      const summary = summaryOfDetail(detail)

      setCatalog((prev) => {
        if (!prev) return prev
        const list = prev.modules.userCognition ?? []
        const nextList = list.some((item) => item.id === detail.id)
          ? list.map((item) => (item.id === detail.id ? summary : item))
          : [...list, summary]
        return {
          ...prev,
          generatedAt: new Date().toISOString(),
          modules: { ...prev.modules, userCognition: nextList },
        }
      })

      if (previousPath !== undefined) detailCache.current.delete(previousPath)
      detailCache.current.set(detail.path, detail)
      return detail
    },
    [client],
  )

  const value = useMemo<MemoryDataValue>(
    () => ({
      catalog,
      loading,
      error,
      reload,
      searchEntries,
      readDetail,
      updateEntry,
      removeEntry,
      refreshRecord,
      editRecord,
      appendRecord,
      removeRecordEntry,
      removeRecord,
      removeOpenLoop,
      updateOpenLoop,
      updateUserCognition,
    }),
    [
      catalog,
      loading,
      error,
      reload,
      searchEntries,
      readDetail,
      updateEntry,
      removeEntry,
      refreshRecord,
      editRecord,
      appendRecord,
      removeRecordEntry,
      removeRecord,
      removeOpenLoop,
      updateOpenLoop,
      updateUserCognition,
    ],
  )

  return <MemoryDataContext.Provider value={value}>{children}</MemoryDataContext.Provider>
}

export function useMemoryData(): MemoryDataValue {
  const value = useContext(MemoryDataContext)
  if (!value) throw new Error('useMemoryData 必须在 MemoryDataProvider 内使用')
  return value
}
