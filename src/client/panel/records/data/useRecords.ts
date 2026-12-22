/**
 * 日记录的读取与写回。
 *
 * 列表用 catalog 的 summary；选中后再 read 详情。
 * 所有写操作都按最新 version 串行执行，最后 refresh 一次详情并更新快照。
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import type { LemonRecordMutation } from '../../../../shared/memory.ts'
import { useMemoryData } from '../../data/MemoryDataProvider.tsx'
import type { PanelSearchFn } from '../../data/panel-search.ts'
import { fill } from '../../utils/format.ts'
import type { DayRecord, LoadedRecord, RecordEntry, RecordListItem } from '../model/types.ts'
import {
  entryHeading,
  planEntryMutation,
  planRecordMutations,
  toListItem,
  toLoaded,
  type RecordPlanStep,
} from '../model/record-plan.ts'

export interface RecordsState {
  records: readonly RecordListItem[]
  loading: boolean
  /** 致命错误：读取失败或记忆库不可用，此时列表为空。 */
  error: string | null
  /** 非致命提示：诊断信息，例如词表缺失。 */
  warning: string | null
  reload: () => void
  searchEntries: PanelSearchFn
  details: ReadonlyMap<string, LoadedRecord>
  detailLoading: string | null
  detailError: { date: string; message: string } | null
  clearDetailError: () => void
  loadRecord: (item: RecordListItem) => Promise<LoadedRecord | null>
  saveSummary: (record: LoadedRecord, summary: string) => Promise<void>
  saveEntry: (record: LoadedRecord, index: number, entry: RecordEntry) => Promise<void>
  addEntry: (record: LoadedRecord, entry: RecordEntry) => Promise<void>
  deleteEntry: (record: LoadedRecord, index: number) => Promise<void>
  deleteRecord: (record: { date: string; version: string }) => Promise<void>
  saveRecord: (record: LoadedRecord, next: DayRecord) => Promise<void>
}

export function useRecords(t: (key: string) => string): RecordsState {
  const {
    catalog,
    loading,
    error,
    reload,
    searchEntries,
    readDetail,
    refreshRecord,
    editRecord,
    appendRecord,
    removeRecordEntry,
    removeRecord,
  } = useMemoryData()

  const [details, setDetails] = useState<Map<string, LoadedRecord>>(new Map())
  const [detailLoading, setDetailLoading] = useState<string | null>(null)
  const [detailError, setDetailError] = useState<{ date: string; message: string } | null>(null)
  const inflight = useRef(new Map<string, Promise<LoadedRecord>>())

  const records = useMemo<readonly RecordListItem[]>(
    () => (catalog?.modules.records ?? []).map(toListItem),
    [catalog],
  )

  const warning = useMemo(() => {
    if (!catalog) return null
    const diagnostic =
      catalog.diagnostics.find((entry) => entry.module === 'records') ??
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

  const store = useCallback((loaded: LoadedRecord): void => {
    setDetails((prev) => new Map(prev).set(loaded.date, loaded))
  }, [])

  const clearDetailError = useCallback((): void => setDetailError(null), [])

  const loadRecord = useCallback(
    async (item: RecordListItem): Promise<LoadedRecord | null> => {
      const cached = details.get(item.date)
      if (cached !== undefined && cached.version === item.version) return cached

      const pending = inflight.current.get(item.date)
      if (pending !== undefined) return pending

      setDetailLoading(item.date)
      setDetailError(null)

      const request = (async (): Promise<LoadedRecord> => {
        // 快照里的 version 才是最新；命中旧缓存时强制重读一次。
        const cachedDetail = await readDetail(item.path)
        const detail =
          cachedDetail.version === item.version ? cachedDetail : await refreshRecord(item.path)
        const loaded = toLoaded(detail)
        store(loaded)
        return loaded
      })()
        .catch((cause: unknown) => {
          setDetailError({
            date: item.date,
            message: cause instanceof Error ? cause.message : String(cause),
          })
          throw cause
        })
        .finally(() => {
          inflight.current.delete(item.date)
          setDetailLoading((current) => (current === item.date ? null : current))
        })

      inflight.current.set(item.date, request)
      try {
        return await request
      } catch {
        return null
      }
    },
    [details, readDetail, refreshRecord, store],
  )

  const refreshMutation = useCallback(
    async (mutation: LemonRecordMutation): Promise<LoadedRecord> => {
      const detail = await refreshRecord(mutation.path)
      const loaded = toLoaded(detail)
      setDetailError(null)
      store(loaded)
      return loaded
    },
    [refreshRecord, store],
  )

  /** 按顺序执行写操作；每一步都用上一步返回的 version，最后统一重读一次详情。 */
  const runSteps = useCallback(
    async (record: LoadedRecord, steps: readonly RecordPlanStep[]): Promise<void> => {
      if (steps.length === 0) return
      let version = record.version
      let last: LemonRecordMutation | null = null

      for (const step of steps) {
        const mutation =
          step.kind === 'meta'
            ? await editRecord({ date: record.date, version, ...step.patch })
            : step.kind === 'remove'
              ? await removeRecordEntry({ date: record.date, heading: step.heading, version })
              : step.kind === 'edit'
                ? await editRecord({
                    date: record.date,
                    version,
                    entryHeading: step.heading,
                    content: step.content,
                    newHeading: step.newHeading,
                  })
                : await appendRecord({
                    date: record.date,
                    topic: step.topic,
                    body: step.body,
                    at: step.at,
                  })
        version = mutation.version
        last = mutation
      }

      if (last !== null) await refreshMutation(last)
    },
    [appendRecord, editRecord, refreshMutation, removeRecordEntry],
  )

  const saveSummary = useCallback(
    async (record: LoadedRecord, summary: string): Promise<void> => {
      const mutation = await editRecord({
        date: record.date,
        version: record.version,
        summary,
      })
      await refreshMutation(mutation)
    },
    [editRecord, refreshMutation],
  )

  const saveEntry = useCallback(
    async (record: LoadedRecord, index: number, entry: RecordEntry): Promise<void> => {
      await runSteps(record, planEntryMutation(record, index, entry))
    },
    [runSteps],
  )

  const addEntry = useCallback(
    async (record: LoadedRecord, entry: RecordEntry): Promise<void> => {
      const mutation = await appendRecord({
        date: record.date,
        topic: entry.title,
        body: entry.body,
        at: entry.time,
      })
      await refreshMutation(mutation)
    },
    [appendRecord, refreshMutation],
  )

  const deleteEntry = useCallback(
    async (record: LoadedRecord, index: number): Promise<void> => {
      const entry = record.entries[index]
      if (entry === undefined) return
      const mutation = await removeRecordEntry({
        date: record.date,
        heading: entryHeading(entry),
        version: record.version,
      })
      await refreshMutation(mutation)
    },
    [refreshMutation, removeRecordEntry],
  )

  const saveRecord = useCallback(
    async (record: LoadedRecord, next: DayRecord): Promise<void> => {
      await runSteps(record, planRecordMutations(record, next))
    },
    [runSteps],
  )

  /** 删掉整天：宿主删文件，快照里也去掉这一条。 */
  const deleteRecord = useCallback(
    async (record: { date: string; version: string }): Promise<void> => {
      await removeRecord({ date: record.date, version: record.version })
      setDetails((prev) => {
        if (!prev.has(record.date)) return prev
        const next = new Map(prev)
        next.delete(record.date)
        return next
      })
      setDetailError(null)
    },
    [removeRecord],
  )

  return {
    records,
    loading,
    error: fatal,
    warning,
    reload,
    searchEntries,
    details,
    detailLoading,
    detailError,
    clearDetailError,
    loadRecord,
    saveSummary,
    saveEntry,
    addEntry,
    deleteEntry,
    deleteRecord,
    saveRecord,
  }
}
