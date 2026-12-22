import { useCallback, useEffect, useState } from 'react'
import type { LemonMemoryModule } from '../../../shared/memory.ts'
import type { PanelSearchFn, PanelSearchState } from './panel-search.ts'

interface SearchSnapshot {
  key: string
  hitIds: readonly string[] | null
  loading: boolean
  error: string | null
}

const EMPTY: SearchSnapshot = { key: '', hitIds: null, loading: false, error: null }

/**
 * 面板统一的异步搜索状态。
 *
 * 空查询不发请求，保留各页签原有的本地筛选与排序；非空查询只采用宿主返回的命中与顺序。
 * revision 传当前快照列表，新增、编辑或删除后会自动用同一查询重搜；每次 effect 清理都会
 * 丢弃过期响应，避免慢请求覆盖新查询。
 */
export function usePanelSearch(
  search: PanelSearchFn,
  module: LemonMemoryModule,
  query: string,
  revision: unknown,
): PanelSearchState {
  const needle = query.trim()
  const key = needle === '' ? '' : `${module}\u0000${needle}`
  const [attempt, setAttempt] = useState(0)
  const [snapshot, setSnapshot] = useState<SearchSnapshot>(EMPTY)

  useEffect(() => {
    if (needle === '') {
      setSnapshot(EMPTY)
      return
    }
    let alive = true
    setSnapshot((prev) =>
      prev.key === key
        ? { ...prev, loading: true, error: null }
        : { key, hitIds: null, loading: true, error: null },
    )
    void search({ query: needle, modules: [module] })
      .then((result) => {
        if (!alive) return
        setSnapshot({
          key,
          hitIds: result.hits.filter((hit) => hit.module === module).map((hit) => hit.id),
          loading: false,
          error: null,
        })
      })
      .catch((cause: unknown) => {
        if (!alive) return
        setSnapshot({
          key,
          hitIds: [],
          loading: false,
          error: cause instanceof Error ? cause.message : String(cause),
        })
      })
    return () => {
      alive = false
    }
  }, [attempt, key, module, needle, revision, search])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  if (needle === '') return { hitIds: null, loading: false, error: null, retry }
  if (snapshot.key !== key) return { hitIds: null, loading: true, error: null, retry }
  return {
    hitIds: snapshot.hitIds,
    loading: snapshot.loading,
    error: snapshot.error,
    retry,
  }
}
