/** 设置页数据：加载、编辑、保存；静态项保存后等待宿主重载。 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LemonMemoryClient } from '../../../data/lemon-memory-client.ts'
import { applyRetrievalGate, DEFAULT_RETRIEVAL_SETTINGS } from '../../../../shared/settings.ts'
import type {
  LemonMemoryContextSettings,
  LemonMemorySettings,
  LemonMemoryStaticSettings,
} from '../../../../shared/settings.ts'
import { isContextDirty, isStaticDirty } from '../model.ts'

export type SettingsStatus = 'idle' | 'saving' | 'saved' | 'restarting' | 'restarted' | 'error'

export interface SettingsState {
  draft: LemonMemorySettings | null
  saved: LemonMemorySettings | null
  loading: boolean
  status: SettingsStatus
  error: string | null
  dirty: boolean
  staticDirty: boolean
  contextDirty: boolean
  updateDraft: (updater: (current: LemonMemorySettings) => LemonMemorySettings) => void
  save: () => Promise<void>
  reset: () => void
  reload: () => Promise<void>
}

const RESTART_TIMEOUT_MS = 45_000
const POLL_MS = 900

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function sameStatic(a: LemonMemorySettings, b: LemonMemorySettings): boolean {
  return a.memoryDir === b.memoryDir && a.toolsMode === b.toolsMode
}

/** 总开关已从 UI 移除：enabled 由两个子开关推导；对话检索关闭时其内部子开关一并显示为关闭。 */
function normalizeSettings(value: LemonMemorySettings): LemonMemorySettings {
  // 旧宿主可能还没有这些展示开关；会话检索相关的展示开关缺省与 Config 一致（关闭）。
  const current = value.context
  let context: LemonMemoryContextSettings = {
    ...current,
    showTokenDebug: current.showTokenDebug ?? false,
    showMemoryActivity: current.showMemoryActivity ?? true,
    retrieval: { ...DEFAULT_RETRIEVAL_SETTINGS, ...(current.retrieval ?? {}) },
  }
  if (!context.enabled) {
    context = { ...context, brief: false, related: false }
  } else if (!context.brief && !context.related) {
    context = { ...context, enabled: false }
  }
  return { ...value, context: applyRetrievalGate(context) }
}

export function useSettings(memory: LemonMemoryClient): SettingsState {
  const [draft, setDraft] = useState<LemonMemorySettings | null>(null)
  const [saved, setSaved] = useState<LemonMemorySettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [status, setStatus] = useState<SettingsStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const reload = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const next = normalizeSettings(await memory.getSettings())
      if (!alive.current) return
      setDraft(next)
      setSaved(next)
      setStatus('idle')
    } catch (cause) {
      if (!alive.current) return
      setStatus('error')
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [memory])

  useEffect(() => {
    void reload()
  }, [reload])

  const updateDraft = useCallback(
    (updater: (current: LemonMemorySettings) => LemonMemorySettings): void => {
      setDraft((current) => (current === null ? current : updater(current)))
    },
    [],
  )

  const reset = useCallback((): void => {
    setDraft(saved)
    setError(null)
    setStatus('idle')
  }, [saved])

  const staticDirty = useMemo(
    () => (draft !== null && saved !== null ? isStaticDirty(draft, saved) : false),
    [draft, saved],
  )
  const contextDirty = useMemo(
    () => (draft !== null && saved !== null ? isContextDirty(draft, saved) : false),
    [draft, saved],
  )

  const save = useCallback(async (): Promise<void> => {
    if (draft === null || saved === null) return

    setStatus('saving')
    setError(null)
    const wantsStatic = staticDirty
    try {
      let base = saved
      if (contextDirty) {
        const contextToSave: LemonMemoryContextSettings = {
          ...draft.context,
          enabled: draft.context.brief || draft.context.related,
        }
        const nextContext: LemonMemoryContextSettings = await memory.saveContext(contextToSave)
        base = { ...base, context: nextContext }
        if (alive.current) {
          setSaved(base)
          setDraft((current) => (current === null ? current : { ...current, context: nextContext }))
        }
      }

      if (!wantsStatic) {
        if (alive.current) setStatus('saved')
        return
      }

      const input: LemonMemoryStaticSettings = {
        memoryDir: draft.memoryDir.trim(),
        toolsMode: draft.toolsMode,
      }
      await memory.saveStatic(input)
      if (alive.current) setStatus('restarting')

      const deadline = Date.now() + RESTART_TIMEOUT_MS
      while (Date.now() < deadline && alive.current) {
        await sleep(POLL_MS)
        try {
          const latest = normalizeSettings(await memory.getSettings())
          if (sameStatic(latest, { ...base, ...input })) {
            if (alive.current) {
              setSaved(latest)
              setDraft(latest)
              setStatus('restarted')
            }
            return
          }
        } catch {
          // 宿主重载期间 Remote 会短暂不可用，继续轮询。
        }
      }
      if (alive.current) {
        setStatus('error')
        setError('__restart_timeout__')
      }
    } catch (cause) {
      if (!alive.current) return
      setStatus('error')
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [contextDirty, draft, memory, saved, staticDirty])

  return {
    draft,
    saved,
    loading,
    status,
    error,
    dirty: staticDirty || contextDirty,
    staticDirty,
    contextDirty,
    updateDraft,
    save,
    reset,
    reload,
  }
}
