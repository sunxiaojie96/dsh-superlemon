/**
 * Worker 模块：对接宿主 `lemonWorker` Remote。
 *
 * 列表、运行状态、runs.jsonl 运行记录、删除与编辑都走真实数据；
 * 每 5 秒在页面可见时刷新一次。列表轮询只在状态真正变化时才重拉该 Worker 的
 * 运行记录，运行记录 tab 打开时按需拉完整历史。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, Bot, RefreshCw } from 'lucide-react'

import type { SectionProps } from '../types.ts'
import type { DshModelCatalog } from '../../data/dsh-model-catalog.ts'
import { notify } from '../../ui/notify.ts'
import {
  WORKER_AVATAR_MAX_BYTES,
  WORKER_AVATAR_SVG_MAX_BYTES,
  type WorkerAgentPresetOption,
  type WorkerConfigPatch,
  type WorkerDefinitionResult,
  type WorkerLatestAction,
  type WorkerProcessResult,
  type WorkerRow,
  type WorkerRunRecord,
} from '../../../shared/worker.ts'
import { avatarOf } from './model/avatar.ts'
import {
  WORKER_FILTERS,
  WORKER_FILTER_LABELS,
  fill,
  outcomeKey,
  workerCounts,
  workerKeyOf,
  workerMatches,
} from './model/format.ts'
import type { WorkerConfigDraft, WorkerFilter, WorkerView } from './model/types.ts'
import { WorkerCard } from './ui/WorkerCard.tsx'
import { WorkerInspector } from './ui/WorkerInspector.tsx'
import { WorkerRunDialog } from './ui/WorkerRunDialog.tsx'
import { OPEN_TAB_EVENT, consumePanelFocus, focusRowName, type OpenTabDetail } from '../open-tab.ts'

const RUNS_IN_CARD = 7
const RUNS_IN_MODAL = 100
const POLL_MS = 5_000
const RUNNING_POLL_MS = 2_000
/** 跳转高亮的 CSS 动画是 3s；多留一点余量再清状态。 */
const FLASH_MS = 3_200

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function runningKey(workspace: string, name: string): string {
  return `${workspace}\u0000${name}`
}

export function WorkerSection({
  t,
  worker,
  modelCatalog,
  desktopFiles,
  workspaceRoot,
  active = true,
}: SectionProps) {
  const [workers, setWorkers] = useState<WorkerView[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [filter, setFilter] = useState<WorkerFilter>('all')
  const [inspectorKey, setInspectorKey] = useState<string | null>(null)
  const [runTarget, setRunTarget] = useState<WorkerView | null>(null)
  const [runsSnapshot, setRunsSnapshot] = useState<{ key: string; runs: readonly WorkerRunRecord[] } | null>(null)
  const [runsLoading, setRunsLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [avatarBusy, setAvatarBusy] = useState(false)
  /** 从关系图/时间轴跳过来时要定位并闪一次的 Worker（按名字）。 */
  const [flash, setFlash] = useState<{ name: string; tick: number } | null>(null)
  const flashTimer = useRef<number | null>(null)
  /** 高亮只闪一次：到点清掉状态，切走时也清，避免 tab 显示切换把动画重放一遍。 */
  const clearFlash = useCallback((): void => {
    if (flashTimer.current !== null) {
      window.clearTimeout(flashTimer.current)
      flashTimer.current = null
    }
    setFlash(null)
  }, [])
  const showFlash = useCallback((name: string): void => {
    setFlash({ name, tick: Date.now() })
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => {
      flashTimer.current = null
      setFlash(null)
    }, FLASH_MS)
  }, [])
  const gridRef = useRef<HTMLDivElement | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [catalog, setCatalog] = useState<DshModelCatalog | null>(null)
  const [presets, setPresets] = useState<WorkerAgentPresetOption[] | null>(null)
  const alive = useRef(true)
  const workersRef = useRef<readonly WorkerView[]>([])
  const inspectorKeyRef = useRef<string | null>(null)

  useEffect(() => {
    inspectorKeyRef.current = inspectorKey
  }, [inspectorKey])

  // 切换工作区后，旧工作区的检查器不应残留。
  useEffect(() => {
    setInspectorKey(null)
    setRunsSnapshot(null)
    setRunTarget(null)
  }, [workspaceRoot])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const load = useCallback(async (silent: boolean): Promise<void> => {
    if (worker === undefined) {
      setError(t('wk.errorUnavailable'))
      setLoading(false)
      return
    }
    if (!silent) setRefreshing(true)
    const client = worker
    try {
      const [status, jobs] = await Promise.all([client.status(), client.jobs()])
      const running = new Map<string, { startedAt: string; latestAction: WorkerLatestAction | null }>()
      for (const item of status.running) {
        running.set(runningKey(item.workspace, item.name), {
          startedAt: item.startedAt,
          latestAction: item.latestAction ?? null,
        })
      }
      const previous = new Map<string, WorkerView>()
      for (const item of workersRef.current) previous.set(workerKeyOf(item), item)
      const next = await Promise.all(jobs.map(async (row: WorkerRow): Promise<WorkerView> => {
        const key = workerKeyOf(row)
        const prev = previous.get(key)
        const runInfo = running.get(runningKey(row.workspace, row.name))
        const startedAt = runInfo?.startedAt ?? null
        const isRunning = startedAt !== null
        const changed = prev === undefined
          || prev.running !== isRunning
          || prev.lastRunAt !== row.lastRunAt
          || prev.lastOutcome !== row.lastOutcome
        let runs: readonly WorkerRunRecord[] = prev?.runs ?? []
        if (changed) {
          try {
            const result = await client.runs(row.name, row.workspace, RUNS_IN_CARD)
            runs = result.runs
          } catch {
            // 单个 Worker 的 runs.jsonl 坏了不影响列表。
          }
        }
        const avatarSrc = await avatarOf(client, row)
        return {
          ...row,
          startedAt,
          latestAction: isRunning ? runInfo?.latestAction ?? null : null,
          running: isRunning,
          runs,
          avatarSrc,
        }
      }))
      if (!alive.current) return
      workersRef.current = next
      setWorkers(next)
      setError(null)
    } catch (caught) {
      if (alive.current) setError(fill(t('wk.error'), { message: messageOf(caught) }))
    } finally {
      if (!alive.current) return
      setLoading(false)
      if (!silent) setRefreshing(false)
    }
  }, [worker, t])

  useEffect(() => {
    setLoading(true)
    void load(false)
    const onFocus = (): void => {
      void load(true)
    }
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') void load(true)
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [load])

  const anyRunning = workers.some((item) => item.running)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true)
    }, anyRunning ? RUNNING_POLL_MS : POLL_MS)
    return () => window.clearInterval(timer)
  }, [load, anyRunning])

  // 模块间跳转：target tab 挂载时取一次挂起目标，再监听运行中的跳转请求。
  useEffect(() => {
    const pending = consumePanelFocus('workers')
    if (pending !== null) {
      setFilter('all')
      showFlash(focusRowName(pending))
    }
    const onChange = (event: Event): void => {
      const detail = (event as CustomEvent<OpenTabDetail>).detail
      if (detail.tab !== 'workers') return
      consumePanelFocus('workers')
      if (detail.focus !== undefined) {
        setFilter('all')
        showFlash(focusRowName(detail.focus))
      }
    }
    window.addEventListener(OPEN_TAB_EVENT, onChange)
    return () => window.removeEventListener(OPEN_TAB_EVENT, onChange)
  }, [showFlash])

  // tab 面板常驻、切换只改 hidden：切走时清掉高亮，
  // 免得 display:none 取消动画后，切回来浏览器又从头闪一遍。
  useEffect(() => {
    if (!active) clearFlash()
  }, [active, clearFlash])

  useEffect(() => () => {
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current)
  }, [])


  // 模型目录来自 DSH 自己的 Remote；拿不到时编辑器回退到手输，不阻塞列表。
  const loadCatalog = modelCatalog?.load
  useEffect(() => {
    if (loadCatalog === undefined) return
    let cancelled = false
    void loadCatalog().then((value) => {
      if (!cancelled) setCatalog(value)
    })
    return () => {
      cancelled = true
    }
  }, [loadCatalog, inspectorKey])

  // Agent 预设列表来自宿主服务；读不到时编辑器回退到手输。
  const loadPresets = worker?.presets
  useEffect(() => {
    if (loadPresets === undefined) {
      setPresets(null)
      return
    }
    let cancelled = false
    void loadPresets().then((value) => {
      if (!cancelled) setPresets(value)
    }).catch(() => {
      if (!cancelled) setPresets(null)
    })
    return () => {
      cancelled = true
    }
  }, [loadPresets, inspectorKey])

  const scopedWorkers =
    workspaceRoot === undefined
      ? workers
      : workers.filter((item) => item.workspace === workspaceRoot)

  const findWorker = (key: string | null): WorkerView | null => {
    if (key === null) return null
    return scopedWorkers.find((item) => workerKeyOf(item) === key) ?? null
  }

  const selected = findWorker(inspectorKey)
  const counts = workerCounts(scopedWorkers)
  const visible = scopedWorkers.filter((item) => workerMatches(filter, item))
  // 列表数据还没到时先挂着，等 visible 变化后再滚动。
  useEffect(() => {
    if (flash === null) return
    const target = Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-wk-name]') ?? [])
      .find((element) => element.dataset.wkName === flash.name)
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [flash, visible])

  const selectedRuns = runsSnapshot !== null && runsSnapshot.key === inspectorKey ? runsSnapshot.runs : null

  const patchFromDraft = (draft: WorkerConfigDraft): WorkerConfigPatch => ({
    avatar: draft.avatar,
    description: draft.description,
    enabled: draft.enabled,
    timeoutMinutes: draft.timeoutMinutes,
    maxRunsPerDay: draft.maxRunsPerDay,
    conversation: draft.conversation,
    space: draft.space,
    sessionWorkspace: draft.sessionWorkspace,
    sessionWorkspaceName: draft.sessionWorkspaceName,
    memory: draft.memory,
    permission: draft.permission,
    model: draft.model,
    agentPreset: draft.agentPreset,
  })

  const loadRuns = useCallback(async (item: WorkerView, keep = false): Promise<void> => {
    if (worker === undefined) return
    const key = workerKeyOf(item)
    if (!keep) setRunsSnapshot(null)
    setRunsLoading(true)
    try {
      const result = await worker.runs(item.name, item.workspace, RUNS_IN_MODAL)
      if (alive.current) setRunsSnapshot({ key, runs: result.runs })
    } catch (caught) {
      if (alive.current) notify(fill(t('wk.error'), { message: messageOf(caught) }), { tone: 'warning' })
    } finally {
      if (alive.current) setRunsLoading(false)
    }
  }, [worker, t])

  const loadProcess = useCallback(async (item: WorkerView, run: WorkerRunRecord): Promise<WorkerProcessResult> => {
    if (worker === undefined) throw new Error(t('wk.errorUnavailable'))
    return worker.process(item.name, item.workspace, run.runId)
  }, [worker, t])

  const loadDefinition = useCallback(async (item: WorkerView): Promise<WorkerDefinitionResult> => {
    if (worker === undefined) throw new Error(t('wk.errorUnavailable'))
    return worker.definition(item.name, item.workspace)
  }, [worker, t])

  const uploadAvatar = (item: WorkerView, file: File): void => {
    if (worker === undefined) {
      notify(t('wk.errorUnavailable'), { tone: 'warning' })
      return
    }
    if (avatarBusy) return
    const limit = file.type === 'image/svg+xml' ? WORKER_AVATAR_SVG_MAX_BYTES : WORKER_AVATAR_MAX_BYTES
    if (file.size > limit) {
      notify(t('wk.avatarTooLarge'), { tone: 'warning' })
      return
    }
    setAvatarBusy(true)
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : ''
      if (dataUrl === '') {
        setAvatarBusy(false)
        notify(t('wk.avatarTooLarge'), { tone: 'warning' })
        return
      }
      void worker.uploadAvatar(item.name, item.workspace, dataUrl).then(() => {
        if (!alive.current) return
        notify(fill(t('wk.avatarUploaded'), { name: item.name }), { tone: 'success' })
        void load(true)
      }).catch((caught: unknown) => {
        notify(fill(t('wk.error'), { message: messageOf(caught) }), { tone: 'warning' })
      }).finally(() => {
        if (alive.current) setAvatarBusy(false)
      })
    }
    reader.onerror = () => {
      setAvatarBusy(false)
      notify(t('wk.avatarTooLarge'), { tone: 'warning' })
    }
    reader.readAsDataURL(file)
  }

  const resetAvatar = (item: WorkerView): void => {
    if (worker === undefined) {
      notify(t('wk.errorUnavailable'), { tone: 'warning' })
      return
    }
    if (avatarBusy) return
    setAvatarBusy(true)
    void worker.resetAvatar(item.name, item.workspace).then(() => {
      if (!alive.current) return
      notify(fill(t('wk.avatarReset'), { name: item.name }), { tone: 'success' })
      void load(true)
    }).catch((caught: unknown) => {
      notify(fill(t('wk.error'), { message: messageOf(caught) }), { tone: 'warning' })
    }).finally(() => {
      if (alive.current) setAvatarBusy(false)
    })
  }

  const openRun = (item: WorkerView): void => {
    if (worker === undefined) {
      notify(t('wk.errorUnavailable'), { tone: 'warning' })
      return
    }
    if (item.running || !item.enabled || item.problems.length > 0) return
    setRunTarget(item)
  }

  const run = (item: WorkerView, task: string): void => {
    if (worker === undefined) {
      notify(t('wk.errorUnavailable'), { tone: 'warning' })
      return
    }
    const key = workerKeyOf(item)
    setWorkers((prev) => prev.map((row) => (
      workerKeyOf(row) === key
        ? { ...row, running: true, startedAt: new Date().toISOString(), latestAction: null }
        : row
    )))
    notify(fill(t('wk.startDone'), { name: item.name }), { tone: 'success' })
    void worker.run(item.name, item.workspace, task).then((result) => {
      if (!alive.current) return
      notify(fill(t('wk.runFinished'), { name: item.name, outcome: t(outcomeKey(result.record.outcome)) }), {
        tone: result.record.outcome === 'success' ? 'success' : 'warning',
      })
      if (inspectorKeyRef.current === key) void loadRuns(item, true)
      void load(true)
    }).catch((caught: unknown) => {
      notify(fill(t('wk.error'), { message: messageOf(caught) }), { tone: 'warning' })
      void load(true)
    })
  }

  const stop = (item: WorkerView): void => {
    if (worker === undefined) {
      notify(t('wk.errorUnavailable'), { tone: 'warning' })
      return
    }
    void worker.stop(item.name, item.workspace).then(() => {
      if (!alive.current) return
      notify(fill(t('wk.stopRequested'), { name: item.name }), { tone: 'success' })
      void load(true)
    }).catch((caught: unknown) => {
      notify(fill(t('wk.error'), { message: messageOf(caught) }), { tone: 'warning' })
      void load(true)
    })
  }

  const submitRun = (task: string): void => {
    const target = runTarget
    if (target === null) return
    setRunTarget(null)
    run(target, task)
  }

  const save = (item: WorkerView, draft: WorkerConfigDraft): void => {
    if (worker === undefined || saving) {
      if (worker === undefined) notify(t('wk.errorUnavailable'), { tone: 'warning' })
      return
    }
    setSaving(true)
    void worker.update(item.name, item.workspace, patchFromDraft(draft)).then((row) => {
      if (!alive.current) return
      setWorkers((prev) => prev.map((entry) => (
        workerKeyOf(entry) === workerKeyOf(row)
          ? { ...entry, ...row, startedAt: entry.startedAt, running: entry.running, runs: entry.runs }
          : entry
      )))
      notify(fill(t('wk.saved'), { name: item.name }), { tone: 'success' })
      void load(true)
    }).catch((caught: unknown) => {
      notify(fill(t('wk.error'), { message: messageOf(caught) }), { tone: 'warning' })
    }).finally(() => {
      if (alive.current) setSaving(false)
    })
  }

  const remove = (item: WorkerView): void => {
    if (worker === undefined) {
      notify(t('wk.errorUnavailable'), { tone: 'warning' })
      return
    }
    const key = workerKeyOf(item)
    if (runTarget !== null && workerKeyOf(runTarget) === key) setRunTarget(null)
    void worker.remove(item.name, item.workspace).then(() => {
      if (!alive.current) return
      setWorkers((prev) => prev.filter((entry) => workerKeyOf(entry) !== key))
      if (inspectorKeyRef.current === key) {
        setInspectorKey(null)
        setRunsSnapshot(null)
      }
      notify(fill(t('wk.deleteDone'), { name: item.name }), { tone: 'success' })
    }).catch((caught: unknown) => {
      notify(fill(t('wk.error'), { message: messageOf(caught) }), { tone: 'warning' })
    })
  }

  const refresh = (): void => {
    if (!refreshing) void load(false)
  }

  const retry = (): void => {
    setLoading(true)
    void load(false)
  }

  return (
    <div className="dmp-wk-board">
      <div className="dmp-wk-toolbar">
        <div className="dmp-wk-filters" role="group" aria-label={t('tabs.workers')}>
          {WORKER_FILTERS.map((item) => (
            <button
              key={item}
              type="button"
              className={item === filter ? 'dmp-wk-filter is-active' : 'dmp-wk-filter'}
              aria-pressed={item === filter}
              onClick={() => setFilter(item)}
            >
              <span>{t(WORKER_FILTER_LABELS[item])}</span>
              <span className="dmp-wk-filter-count">{counts[item]}</span>
            </button>
          ))}
        </div>
        <div className="dmp-wk-toolbar-actions">
          <button type="button" className="dmp-wk-btn" onClick={refresh} disabled={refreshing}>
            <RefreshCw size={13} strokeWidth={1.9} className={refreshing ? 'dmp-wk-spin' : undefined} aria-hidden="true" />
            <span>{refreshing ? t('wk.refreshing') : t('wk.refresh')}</span>
          </button>
        </div>
      </div>

      {error !== null && !loading && scopedWorkers.length > 0 ? (
        <div className="dmp-wk-error" role="alert">
          <AlertCircle size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" className="dmp-wk-btn is-ghost" onClick={retry}>
            {t('wk.retry')}
          </button>
        </div>
      ) : null}

      {loading ? (
        <div className="dmp-wk-grid" aria-busy="true" aria-label={t('wk.loading')}>
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="dmp-wk-id is-skeleton" aria-hidden="true">
              <div className="dmp-wk-id-body">
                <span className="dmp-wk-sk-photo" />
                <div className="dmp-wk-id-info">
                  <span className="dmp-wk-sk-line is-title" />
                  <span className="dmp-wk-sk-line is-desc" />
                  <span className="dmp-wk-sk-line is-meta" />
                </div>
              </div>
              <div className="dmp-wk-id-duty">
                <span className="dmp-wk-sk-pulse" />
              </div>
            </div>
          ))}
        </div>
      ) : scopedWorkers.length === 0 ? (
        error === null ? (
          <div className="dmp-wk-empty">
            <Bot size={28} strokeWidth={1.4} aria-hidden="true" />
            <p>{t('wk.empty')}</p>
            <p className="dmp-wk-empty-hint">{t('wk.emptyHint')}</p>
          </div>
        ) : (
          <div className="dmp-wk-empty is-error" role="alert">
            <AlertCircle size={26} strokeWidth={1.5} aria-hidden="true" />
            <p>{error}</p>
            <button type="button" className="dmp-wk-btn" onClick={retry}>
              {t('wk.retry')}
            </button>
          </div>
        )
      ) : visible.length === 0 ? (
        <div className="dmp-wk-empty">
          <Bot size={28} strokeWidth={1.4} aria-hidden="true" />
          <p>{t('wk.emptyFilter')}</p>
        </div>
      ) : (
        <div className="dmp-wk-grid" ref={gridRef}>
          {visible.map((item) => {
            const key = workerKeyOf(item)
            const flashing = flash?.name === item.name
            return (
              <WorkerCard
                key={`${key}@${flashing ? flash.tick : 0}`}
                flash={flashing}
                t={t}
                worker={item}
                now={now}
                onOpen={() => {
                  setInspectorKey(key)
                  setRunsSnapshot(null)
                }}
                avatarSrc={item.avatarSrc}
                onStart={() => openRun(item)}
                onStop={() => stop(item)}
              />
            )
          })}
        </div>
      )}

      {selected === null ? null : (
        <WorkerInspector
          key={workerKeyOf(selected)}
          t={t}
          worker={selected}
          now={now}
          catalog={catalog}
          presets={presets}
          saving={saving}
          runs={selectedRuns}
          runsLoading={runsLoading}
          avatarSrc={selected.avatarSrc}
          avatarBusy={avatarBusy}
          onUploadAvatar={(file) => uploadAvatar(selected, file)}
          onResetAvatar={() => resetAvatar(selected)}
          onLoadRuns={() => void loadRuns(selected)}
          onRefreshRuns={() => void loadRuns(selected, true)}
          onLoadProcess={(run) => loadProcess(selected, run)}
          onLoadDefinition={() => loadDefinition(selected)}
          desktopFiles={desktopFiles}
          onClose={() => setInspectorKey(null)}
          onStart={() => openRun(selected)}
          onStop={() => stop(selected)}
          onSave={(draft) => save(selected, draft)}
          onRemove={() => remove(selected)}
        />
      )}

      {runTarget === null ? null : (
        <WorkerRunDialog
          t={t}
          worker={runTarget}
          onCancel={() => setRunTarget(null)}
          onRun={submitRun}
        />
      )}
    </div>
  )
}
