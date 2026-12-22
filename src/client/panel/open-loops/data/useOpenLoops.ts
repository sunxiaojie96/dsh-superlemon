/**
 * Open-loops 的读取。
 *
 * 列表用 catalog 的 summary；选中后再按 path 读详情并缓存。
 * 容器只通过这个 hook 取数，不直接依赖 Remote。
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import type { LemonOpenLoopUpdateInput } from '../../../../shared/memory.ts'
import { useMemoryData } from '../../data/MemoryDataProvider.tsx'
import type { PanelSearchFn } from '../../data/panel-search.ts'
import { fill } from '../../utils/format.ts'
import { toListItem, toLoaded } from '../model/adapters.ts'
import type { LoadedLoop, LoopListItem } from '../model/types.ts'

export interface OpenLoopsState {
  items: readonly LoopListItem[]
  loading: boolean
  /** 致命错误：读取失败或记忆库不可用，此时列表为空。 */
  error: string | null
  /** 非致命提示：诊断信息，例如某个文件校验不过。 */
  warning: string | null
  reload: () => void
  searchEntries: PanelSearchFn
  details: ReadonlyMap<string, LoadedLoop>
  detailLoading: string | null
  detailError: { id: string; message: string } | null
  clearDetailError: () => void
  loadLoop: (item: LoopListItem) => Promise<LoadedLoop | null>
  /** 删掉一条：宿主删文件，快照和详情缓存里也去掉。 */
  deleteLoop: (item: LoopListItem) => Promise<void>
  /** 保存编辑：宿主写回文件并追加一条修改记录，返回新的详情。 */
  saveLoop: (item: LoadedLoop, patch: LemonOpenLoopUpdateInput) => Promise<void>
}

export function useOpenLoops(t: (key: string) => string): OpenLoopsState {
  const {
    catalog,
    loading,
    error,
    reload,
    searchEntries,
    readDetail,
    removeOpenLoop,
    updateOpenLoop,
  } = useMemoryData()

  const [details, setDetails] = useState<Map<string, LoadedLoop>>(new Map())
  const [detailLoading, setDetailLoading] = useState<string | null>(null)
  const [detailError, setDetailError] = useState<{ id: string; message: string } | null>(null)
  const inflight = useRef(new Map<string, Promise<LoadedLoop>>())

  const items = useMemo<readonly LoopListItem[]>(
    () => (catalog?.modules.openLoops ?? []).map(toListItem),
    [catalog],
  )

  const warning = useMemo(() => {
    if (!catalog) return null
    const diagnostic =
      catalog.diagnostics.find((entry) => entry.module === 'openLoops') ??
      catalog.diagnostics.find((entry) => entry.module === 'root' || entry.module === 'tags')
    return diagnostic ? `${diagnostic.code}: ${diagnostic.message}` : null
  }, [catalog])

  const fatal = useMemo(() => {
    if (error) return error
    if (!catalog) return null
    if (!catalog.status.ok) return catalog.status.diagnostic ?? t('modules.noWorkspace')
    if (catalog.status.memoryRoot === null) return fill(t('modules.noMemoryRoot'), catalog.status.memoryDir)
    return null
  }, [error, catalog, t])

  const clearDetailError = useCallback((): void => setDetailError(null), [])

  const loadLoop = useCallback(
    async (item: LoopListItem): Promise<LoadedLoop | null> => {
      // 快照里的 version 才是最新；缓存版本对不上就重读。
      const cached = details.get(item.id)
      if (cached !== undefined && cached.version === item.version) return cached

      const pending = inflight.current.get(item.id)
      if (pending !== undefined) return pending

      setDetailLoading(item.id)
      setDetailError(null)

      const request = readDetail(item.path)
        .then((detail) => {
          const loaded = toLoaded(detail)
          setDetails((prev) => new Map(prev).set(loaded.id, loaded))
          return loaded
        })
        .catch((cause: unknown) => {
          setDetailError({
            id: item.id,
            message: cause instanceof Error ? cause.message : String(cause),
          })
          throw cause
        })
        .finally(() => {
          inflight.current.delete(item.id)
          setDetailLoading((current) => (current === item.id ? null : current))
        })

      inflight.current.set(item.id, request)
      try {
        return await request
      } catch {
        return null
      }
    },
    [details, readDetail],
  )

  const deleteLoop = useCallback(
    async (item: LoopListItem): Promise<void> => {
      await removeOpenLoop({ id: item.id, version: item.version })
      setDetails((prev) => {
        if (!prev.has(item.id)) return prev
        const next = new Map(prev)
        next.delete(item.id)
        return next
      })
      setDetailError(null)
    },
    [removeOpenLoop],
  )

  const saveLoop = useCallback(
    async (item: LoadedLoop, patch: LemonOpenLoopUpdateInput): Promise<void> => {
      // 改标题会换文件名，旧路径的缓存要一起清掉。
      const detail = await updateOpenLoop({ ...patch, id: item.id, version: item.version }, item.path)
      const loaded = toLoaded(detail)
      setDetails((prev) => new Map(prev).set(loaded.id, loaded))
      setDetailError(null)
    },
    [updateOpenLoop],
  )

  return {
    items,
    loading,
    error: fatal,
    warning,
    reload,
    searchEntries,
    details,
    detailLoading,
    detailError,
    clearDetailError,
    loadLoop,
    deleteLoop,
    saveLoop,
  }
}
