/**
 * 脚本任务：卡片总览、详情弹窗、日志弹窗、状态筛选。
 *
 * 数据走 WatchdogClient（Remote 命名空间 lemonWatchdog）。卡片只显示摘要，
 * 点开卡片看详情，日志单独弹窗，避免点击后改变整个面板布局。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  FolderSearch,
  Loader2,
  Play,
  Power,
  Square,
  PowerOff,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react'

import { notify } from '../../ui/notify.ts'
import { BlockMosaic } from '../components/BlockMosaic.tsx'
import { DeleteAction } from '../components/DeleteAction.tsx'
import type { WatchdogClient } from '../../data/lemon-watchdog-client.ts'
import type {
  WatchdogCheckReport,
  WatchdogJobRow,
} from '../../../shared/watchdog.ts'
import type { SectionProps } from '../types.ts'
import {
  triggerKindLabel,
  upstreamTriggerText,
  upstreamWaitingText,
} from '../trigger/labels.ts'
import { OPEN_TAB_EVENT, consumePanelFocus, focusRowName, type OpenTabDetail } from '../open-tab.ts'

const POLL_MS = 5000
const LOG_LINES = 60
/** 跳转高亮的 CSS 动画是 3s；多留一点余量再清状态。 */
const FLASH_MS = 3_200

type Filter = 'all' | 'running' | 'enabled' | 'disabled' | 'problems'

const FILTERS: readonly Filter[] = ['all', 'running', 'enabled', 'disabled', 'problems']

interface Snapshot {
  jobs: readonly WatchdogJobRow[]
  check: WatchdogCheckReport
  readErrors: { workspace: string; error: string }[]
}

interface LogState {
  key: string
  name: string
  workspace: string
  loading: boolean
  path: string | null
  text: string
  error: string | null
}

export function WatchdogSection({ t, watchdog, workspaceRoot, active }: SectionProps) {
  if (watchdog === undefined) {
    return (
      <div className="dmp-wd">
        <p className="dmp-wd-unavailable" role="status">
          {t('wd.unavailable')}
        </p>
      </div>
    )
  }
  return <WatchdogBoard t={t} client={watchdog} workspaceRoot={workspaceRoot} active={active} />
}

interface BoardProps {
  t: SectionProps['t']
  client: WatchdogClient
  workspaceRoot?: string | undefined
  active?: boolean | undefined
}

function WatchdogBoard({ t, client, workspaceRoot, active = true }: BoardProps) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [detailKey, setDetailKey] = useState<string | null>(null)
  const [logs, setLogs] = useState<LogState | null>(null)
  const alive = useRef(true)

  // 切换工作区后，旧工作区的详情/日志不应继续挂着。
  useEffect(() => {
    setDetailKey(null)
    setLogs(null)
  }, [workspaceRoot])

  const load = useCallback(async () => {
    try {
      const [jobs, check, status] = await Promise.all([client.jobs(), client.check(), client.status()])
      if (!alive.current) return
      setSnapshot({
        jobs,
        check,
        readErrors: status.workspaces.flatMap((workspace) =>
          workspace.error === null ? [] : [{ workspace: workspace.workspace, error: workspace.error }],
        ),
      })
      setErrorMessage(null)
    } catch (error) {
      if (!alive.current) return
      const message = messageOf(error)
      setErrorMessage(message)
      notify(message, { tone: 'warning' })
    }
  }, [client])

  useEffect(() => {
    alive.current = true
    void load()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)
    const onFocus = (): void => {
      void load()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      alive.current = false
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  useEffect(() => {
    if (detailKey === null && logs === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (logs !== null) setLogs(null)
      else setDetailKey(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [detailKey, logs])

  const closeDetail = useCallback(() => setDetailKey(null), [])
  const closeLogs = useCallback(() => setLogs(null), [])

  const checkNow = useCallback(async (): Promise<void> => {
    setBusy('check')
    try {
      const report = await client.check()
      notify(
        report.problems.length > 0
          ? fill(t('wd.checkDone'), { n: report.total, m: report.problems.length })
          : fill(t('wd.checkClean'), { n: report.total }),
      )
      await load()
    } catch (error) {
      const message = messageOf(error)
      setErrorMessage(message)
      notify(message, { tone: 'warning' })
    } finally {
      setBusy(null)
    }
  }, [client, load, t])

  const refresh = useCallback(async (): Promise<void> => {
    setBusy('refresh')
    await load()
    setBusy(null)
  }, [load])

  const manualStart = useCallback(async (row: WatchdogJobRow): Promise<void> => {
    setBusy(`run:${keyOf(row)}`)
    try {
      await client.run(row.name, row.workspace)
      notify(fill(t('wd.runStarted'), { name: row.name }))
      await load()
    } catch (error) {
      setErrorMessage(messageOf(error))
    } finally {
      setBusy(null)
    }
  }, [client, load, t])

  const manualStop = useCallback(async (row: WatchdogJobRow): Promise<void> => {
    setBusy(`stop:${keyOf(row)}`)
    try {
      await client.stop(row.name, row.workspace)
      notify(fill(t('wd.stopDone'), { name: row.name }))
      await load()
    } catch (error) {
      setErrorMessage(messageOf(error))
    } finally {
      setBusy(null)
    }
  }, [client, load, t])

  const toggleEnabled = useCallback(async (row: WatchdogJobRow): Promise<void> => {
    setBusy(`toggle:${keyOf(row)}`)
    try {
      await client.setEnabled(row.name, row.workspace, !row.enabled)
      notify(row.enabled ? fill(t('wd.disableDone'), { name: row.name }) : fill(t('wd.enableDone'), { name: row.name }))
      await load()
    } catch (error) {
      setErrorMessage(messageOf(error))
    } finally {
      setBusy(null)
    }
  }, [client, load, t])

  const removeJob = useCallback(async (row: WatchdogJobRow): Promise<void> => {
    setBusy(`delete:${keyOf(row)}`)
    try {
      await client.deleteJob(row.name, row.workspace)
      if (detailKey === keyOf(row)) setDetailKey(null)
      notify(fill(t('wd.deleteDone'), { name: row.name }))
      await load()
    } catch (error) {
      notify(messageOf(error), { tone: 'warning' })
    } finally {
      setBusy(null)
    }
  }, [client, detailKey, load, t])

  const fetchLogs = useCallback(async (row: WatchdogJobRow): Promise<void> => {
    const key = keyOf(row)
    setLogs({ key, name: row.name, workspace: row.workspace, loading: true, path: null, text: '', error: null })
    try {
      const result = await client.logs(row.name, row.workspace, LOG_LINES)
      if (!alive.current) return
      setLogs((current) => current !== null && current.key === key
        ? { ...current, loading: false, path: result.path, text: result.text }
        : current)
    } catch (error) {
      if (!alive.current) return
      setLogs((current) => current !== null && current.key === key
        ? { ...current, loading: false, error: messageOf(error) }
        : current)
    }
  }, [client])

  const jobs = snapshot?.jobs ?? []
  const scopedJobs = useMemo(
    () =>
      workspaceRoot === undefined
        ? jobs
        : jobs.filter((row) => row.workspace === workspaceRoot),
    [jobs, workspaceRoot],
  )
  const counts = useMemo(() => countsOf(scopedJobs), [scopedJobs])
  /** 从关系图/时间轴跳过来时要定位并闪一次的脚本任务（按名字）。 */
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

  useEffect(() => {
    const pending = consumePanelFocus('script-tasks')
    if (pending !== null) {
      setFilter('all')
      showFlash(focusRowName(pending))
    }
    const onChange = (event: Event): void => {
      const detail = (event as CustomEvent<OpenTabDetail>).detail
      if (detail.tab !== 'script-tasks') return
      consumePanelFocus('script-tasks')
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

  const visible = useMemo(() => scopedJobs.filter(filterOf(filter)), [scopedJobs, filter])
  useEffect(() => {
    if (flash === null) return
    const target = Array.from(gridRef.current?.querySelectorAll<HTMLElement>('[data-wd-name]') ?? [])
      .find((element) => element.dataset.wdName === flash.name)
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [flash, visible])

  const detailRow =
    detailKey === null ? undefined : scopedJobs.find((row) => keyOf(row) === detailKey)
  const refreshLogs = useCallback(async (): Promise<void> => {
    const row = scopedJobs.find((item) => keyOf(item) === logs?.key)
    if (row !== undefined) await fetchLogs(row)
  }, [fetchLogs, scopedJobs, logs?.key])

  return (
    <div className="dmp-wd">
      <div className="dmp-wd-bar">
        <div className="dmp-wd-filters" role="tablist" aria-label={t('tabs.scripts')}>
          {FILTERS.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={filter === item}
              className={`dmp-wd-filter${filter === item ? ' is-active' : ''}`}
              onClick={() => setFilter(item)}
            >
              {t(FILTER_LABELS[item])}
              <span className="dmp-wd-filter-count">{counts[item]}</span>
            </button>
          ))}
        </div>
        <div className="dmp-wd-actions">
          <button type="button" className="dmp-btn-ghost dmp-wd-action" onClick={() => void checkNow()} disabled={busy === 'check'}>
            {busy === 'check' ? <Loader2 size={14} className="dmp-wd-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
            {busy === 'check' ? t('wd.checking') : t('wd.check')}
          </button>
          <button type="button" className="dmp-btn-ghost dmp-wd-action" onClick={() => void refresh()} disabled={busy === 'refresh'}>
            <RefreshCw size={14} aria-hidden="true" />
            {t('wd.refresh')}
          </button>
        </div>
      </div>

      {snapshot === null && errorMessage === null && <p className="dmp-wd-loading">{t('wd.loading')}</p>}
      {snapshot === null && errorMessage !== null && (
        <p className="dmp-wd-empty" role="alert">{errorMessage}</p>
      )}

      {snapshot !== null && snapshot.readErrors.length > 0 && (
        <div className="dmp-wd-empty" role="alert">
          <div>{t('wd.readErrorTitle')}</div>
          {snapshot.readErrors.map((item) => (
            <div key={item.workspace}>{item.error}</div>
          ))}
        </div>
      )}

      {snapshot !== null && visible.length === 0 && snapshot.readErrors.length === 0 && (
        <p className="dmp-wd-empty">{scopedJobs.length === 0 ? t('wd.empty') : t('wd.emptyFilter')}</p>
      )}

      <div className="dmp-wd-grid" ref={gridRef}>
        {visible.map((row) => (
          <article
            key={`${keyOf(row)}@${flash?.name === row.name ? flash.tick : 0}`}
            data-wd-name={row.name}
            className={`dmp-wd-card dmp-mosaic-host tone-${toneOf(row)}${row.enabled ? '' : ' is-disabled'}${flash?.name === row.name ? ' is-flash' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => setDetailKey(keyOf(row))}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              setDetailKey(keyOf(row))
            }}
          >
            <BlockMosaic seed={row.name} tone={toneOf(row)} active={row.running} variant="compact" blur />
            <div className="dmp-wd-card-body">
            <div className="dmp-wd-card-top">
              <div className="dmp-wd-card-name">
                <span className={`dmp-wd-dot ${dotOf(row)}`} aria-hidden="true" />
                <span className="dmp-wd-name">{row.name}</span>
              </div>
              <div className="dmp-wd-card-badges">
                {!row.enabled && <span className="dmp-wd-badge is-muted">{t('wd.closed')}</span>}
                {badgeOf(row, t)}
              </div>
            </div>
            <p className="dmp-wd-card-desc">{row.description || t('wd.noDescription')}</p>
            <div className="dmp-wd-card-meta">
              <span className="dmp-wd-meta-item">
                {row.trigger === 'cron' ? (
                  <>
                    <CalendarClock size={12} className="dmp-wd-meta-icon dmp-wd-meta-icon-cron" aria-hidden="true" />
                    <code className="dmp-wd-cron">{row.schedule}</code>
                  </>
                ) : row.trigger === 'file-change' ? (
                  <>
                    <FolderSearch size={12} className="dmp-wd-meta-icon dmp-wd-meta-icon-cron" aria-hidden="true" />
                    <code className="dmp-wd-cron">{row.fileChange?.path ? row.fileChange.path : '—'}</code>
                  </>
                ) : (
                  <>
                    <CalendarClock size={12} className="dmp-wd-meta-icon dmp-wd-meta-icon-cron" aria-hidden="true" />
                    <span className="dmp-wd-trigger-text">{jobTriggerText(t, row)}</span>
                  </>
                )}
              </span>
              <span className="dmp-wd-meta-item">
                <Clock size={12} className="dmp-wd-meta-icon dmp-wd-meta-icon-next" aria-hidden="true" />
                <span className="dmp-wd-next">{nextRunText(t, row)}</span>
              </span>
            </div>
            </div>
            <div className="dmp-wd-card-actions">
              <button type="button" className="dmp-wd-icon-btn" title={row.running ? t('wd.stopTitle') : t('wd.start')}
                aria-label={row.running ? t('wd.stop') : t('wd.start')}
                disabled={!row.running && (!row.runnable || busy === `run:${keyOf(row)}`)}
                onClick={(event) => { event.stopPropagation(); if (row.running) void manualStop(row); else void manualStart(row) }}>
                {row.running
                  ? busy === `stop:${keyOf(row)}` ? <Loader2 size={15} className="dmp-wd-spin" aria-hidden="true" /> : <Square size={14} aria-hidden="true" />
                  : busy === `run:${keyOf(row)}` ? <Loader2 size={15} className="dmp-wd-spin" aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
                <span className="dmp-wd-btn-text">{row.running ? t('wd.stop') : t('wd.start')}</span>
              </button>
              <button type="button" className="dmp-wd-icon-btn" title={t('wd.logs')} aria-label={t('wd.logs')}
                onClick={(event) => { event.stopPropagation(); void fetchLogs(row) }}>
                <FileText size={15} aria-hidden="true" />
                <span className="dmp-wd-btn-text">{t('wd.logs')}</span>
              </button>
              <button type="button" className="dmp-wd-icon-btn" title={row.enabled ? t('wd.disable') : t('wd.enable')}
                aria-label={row.enabled ? t('wd.disable') : t('wd.enable')}
                disabled={busy === `toggle:${keyOf(row)}`}
                onClick={(event) => { event.stopPropagation(); void toggleEnabled(row) }}>
                {busy === `toggle:${keyOf(row)}`
                  ? <Loader2 size={15} className="dmp-wd-spin" aria-hidden="true" />
                  : row.enabled ? <PowerOff size={15} aria-hidden="true" /> : <Power size={15} aria-hidden="true" />}
                <span className="dmp-wd-btn-text">{row.enabled ? t('wd.disable') : t('wd.enable')}</span>
              </button>
              <DeleteAction
                label={t('wd.delete')}
                message={fill(t('wd.deleteConfirm'), { name: row.name })}
                onConfirm={() => void removeJob(row)}
                t={t}
                triggerClassName="dmp-wd-icon-btn"
                iconSize={15}
                text={t('wd.deleteAction')}
              />
            </div>
          </article>
        ))}
      </div>

      {detailRow !== undefined && (
        <div className="dmp-wd-overlay" onClick={closeDetail}>
          <div
            className="dmp-wd-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t('wd.detailTitle')}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="dmp-wd-modal-head">
              <div>
                <div className="dmp-wd-modal-title">{detailRow.name}</div>
                <div className="dmp-wd-modal-sub">{detailRow.description || t('wd.noDescription')}</div>
              </div>
              <div className="dmp-wd-modal-head-actions">
                <button type="button" className="dmp-wd-icon-btn" onClick={() => void copyText(pathOf(detailRow), t)} title={t('wd.copy')} aria-label={t('wd.copy')}>
                  <Copy size={15} aria-hidden="true" />
                </button>
                <button type="button" className="dmp-wd-icon-btn" onClick={closeDetail} title={t('wd.close')} aria-label={t('wd.close')}>
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </header>
            <div className="dmp-wd-modal-body">
              <dl className="dmp-wd-kv">
                <div>
                  <dt>
                    {detailRow.trigger === 'cron'
                      ? t('wd.schedule')
                      : detailRow.trigger === 'file-change'
                        ? t('wd.watch')
                        : t('wd.trigger')}
                  </dt>
                  <dd>
                    {detailRow.trigger === 'cron' || detailRow.trigger === 'file-change' ? (
                      <code className="dmp-wd-cron-text">
                        {detailRow.trigger === 'cron'
                          ? detailRow.schedule
                          : detailRow.fileChange?.path || '—'}
                      </code>
                    ) : (
                      jobTriggerText(t, detailRow)
                    )}
                  </dd>
                </div>
                {detailRow.fileChange != null && detailRow.fileChange.path !== '' && (
                  <>
                    <div>
                      <dt>{t('wd.watchScope')}</dt>
                      <dd>{detailRow.fileChange.recursive ? t('wd.watchRecursive') : t('wd.watchTopLevel')}</dd>
                    </div>
                    <div>
                      <dt>{t('wd.watchPatterns')}</dt>
                      <dd>{detailRow.fileChange.patterns.length === 0 ? t('wd.watchAllFiles') : detailRow.fileChange.patterns.join('、')}</dd>
                    </div>
                    <div>
                      <dt>{t('wd.watchIgnore')}</dt>
                      <dd>{detailRow.fileChange.ignore.length === 0 ? t('wd.watchNone') : detailRow.fileChange.ignore.join('、')}</dd>
                    </div>
                    <div>
                      <dt>{t('wd.watchSettleLabel')}</dt>
                      <dd>{fill(t('wd.watchSettle'), { n: detailRow.fileChange.settleSeconds })}</dd>
                    </div>
                  </>
                )}
                <div><dt>{t('wd.nextRunLabel')}</dt><dd className="dmp-wd-next-text">{nextRunText(t, detailRow)}</dd></div>
                <div><dt>{t('wd.lastRunLabel')}</dt><dd>{lastRunText(t, detailRow)}</dd></div>
                <div><dt>{t('wd.jobSignal')}</dt><dd className={detailRow.lastSignal == null ? 'dmp-wd-dim' : undefined}>{signalLabel(t, detailRow)}</dd></div>
                <div><dt>{t('wd.duration')}</dt><dd>{formatDuration(detailRow.lastDurationMs)}</dd></div>
                <div><dt>{t('wd.timeout')}</dt><dd>{fill(t('wd.timeout'), { n: detailRow.timeoutMinutes })}</dd></div>
                <div><dt>{t('wd.command')}</dt><dd><code className="dmp-wd-command">{detailRow.command}</code></dd></div>
                <div><dt>{t('wd.workspace')}</dt><dd><code className="dmp-wd-command">{detailRow.workspace}</code></dd></div>
                <div><dt>{t('wd.note')}</dt><dd className={detailRow.lastNote === null ? 'dmp-wd-dim' : undefined}>{detailRow.lastNote ?? '—'}</dd></div>
                {detailRow.problems.length > 0 && (
                  <div>
                    <dt>{t('wd.problems')}</dt>
                    <dd>
                      <ul className="dmp-wd-detail-problems">
                        {detailRow.problems.map((problem) => <li key={problem}>{problem}</li>)}
                      </ul>
                    </dd>
                  </div>
                )}
              </dl>
            </div>
            <footer className="dmp-wd-modal-actions">
              <button type="button" className="dmp-btn-primary dmp-wd-action"
                onClick={() => { if (detailRow.running) void manualStop(detailRow); else void manualStart(detailRow) }}
                disabled={!detailRow.running && (!detailRow.runnable || busy === `run:${keyOf(detailRow)}`)}>
                {detailRow.running
                  ? busy === `stop:${keyOf(detailRow)}` ? <Loader2 size={14} className="dmp-wd-spin" aria-hidden="true" /> : <Square size={13} aria-hidden="true" />
                  : busy === `run:${keyOf(detailRow)}` ? <Loader2 size={14} className="dmp-wd-spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                {detailRow.running ? t('wd.stop') : t('wd.start')}
              </button>
              <button type="button" className="dmp-btn-ghost dmp-wd-action" onClick={() => void fetchLogs(detailRow)}>
                <FileText size={14} aria-hidden="true" />
                {t('wd.logs')}
              </button>
              <button type="button" className="dmp-btn-ghost dmp-wd-action" onClick={() => void toggleEnabled(detailRow)}
                disabled={busy === `toggle:${keyOf(detailRow)}`}>
                {detailRow.enabled ? <PowerOff size={14} aria-hidden="true" /> : <Power size={14} aria-hidden="true" />}
                {detailRow.enabled ? t('wd.disable') : t('wd.enable')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {logs !== null && (
        <div className="dmp-wd-overlay" onClick={() => setLogs(null)}>
          <div
            className="dmp-wd-modal is-log"
            role="dialog"
            aria-modal="true"
            aria-label={t('wd.logsTitle')}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="dmp-wd-modal-head">
              <div>
                <div className="dmp-wd-modal-title">{t('wd.logsTitle')}</div>
                <div className="dmp-wd-modal-sub">{logs.name}</div>
              </div>
              <div className="dmp-wd-modal-head-actions">
                <button type="button" className="dmp-wd-icon-btn" onClick={() => void refreshLogs()} title={t('wd.logRefresh')} aria-label={t('wd.logRefresh')}>
                  <RefreshCw size={15} aria-hidden="true" />
                </button>
                <button type="button" className="dmp-wd-icon-btn" onClick={() => setLogs(null)} title={t('wd.close')} aria-label={t('wd.close')}>
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </header>
            <div className="dmp-wd-modal-body dmp-wd-modal-body-log">
              {logs.loading && <p className="dmp-wd-loading">{t('wd.logLoading')}</p>}
              {!logs.loading && logs.error !== null && <p className="dmp-wd-error" role="alert">{logs.error}</p>}
              {!logs.loading && logs.error === null && logs.text === '' && <p className="dmp-wd-empty">{t('wd.logEmpty')}</p>}
              {!logs.loading && logs.error === null && logs.text !== '' && (
                <pre className="dmp-wd-log-pre">{logs.text}</pre>
              )}
            </div>
            <footer className="dmp-wd-modal-actions">
              {logs.path !== null && <code className="dmp-wd-log-path">{logs.path}</code>}
              <button type="button" className="dmp-btn-ghost dmp-wd-action" onClick={() => void copyText(logs.path ?? '', t)}>
                <Copy size={14} aria-hidden="true" />
                {t('wd.copy')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  )
}

const FILTER_LABELS: Record<Filter, string> = {
  all: 'wd.filterAll',
  running: 'wd.filterRunning',
  enabled: 'wd.filterEnabled',
  disabled: 'wd.filterDisabled',
  problems: 'wd.filterProblems',
}

function keyOf(row: WatchdogJobRow): string {
  return `${row.workspace}|${row.name}`
}

function filterOf(filter: Filter): (row: WatchdogJobRow) => boolean {
  if (filter === 'running') return (row) => row.running
  if (filter === 'enabled') return (row) => row.enabled
  if (filter === 'disabled') return (row) => !row.enabled
  if (filter === 'problems') return (row) => row.problems.length > 0
  return () => true
}

function countsOf(jobs: readonly WatchdogJobRow[]): Record<Filter, number> {
  const counts: Record<Filter, number> = { all: jobs.length, running: 0, enabled: 0, disabled: 0, problems: 0 }
  for (const row of jobs) {
    if (row.running) counts.running += 1
    if (row.enabled) counts.enabled += 1
    if (!row.enabled) counts.disabled += 1
    if (row.problems.length > 0) counts.problems += 1
  }
  return counts
}

function toneOf(row: WatchdogJobRow): 'running' | 'ok' | 'fail' | 'warn' | 'muted' | 'idle' {
  if (row.problems.length > 0) return 'warn'
  if (!row.enabled) return 'muted'
  if (row.running) return 'running'
  if (row.lastOutcome === 'failure' || row.lastOutcome === 'timeout' || row.lastOutcome === 'error' || row.lastOutcome === 'interrupted') return 'fail'
  if (row.lastOutcome === 'success') return 'ok'
  return 'idle'
}

function dotOf(row: WatchdogJobRow): string {
  if (row.problems.length > 0) return 'is-warn'
  if (!row.enabled) return 'is-muted'
  if (row.running) return 'is-running'
  if (row.lastOutcome === 'failure' || row.lastOutcome === 'timeout' || row.lastOutcome === 'error' || row.lastOutcome === 'interrupted') return 'is-error'
  return 'is-idle'
}

function badgeOf(row: WatchdogJobRow, t: SectionProps['t']) {
  if (row.running) {
    return (
      <span className="dmp-wd-badge is-running">
        <Loader2 size={12} className="dmp-wd-spin" aria-hidden="true" />
        {t('wd.running')}
      </span>
    )
  }
  if (row.lastOutcome === 'success') {
    const signal = signalLabel(t, row)
    return (
      <span className="dmp-wd-badge is-ok">
        <CheckCircle2 size={12} aria-hidden="true" />
        {signal === '—' ? t('wd.lastSuccess') : `${t('wd.lastSuccess')} · ${signal}`}
      </span>
    )
  }
  if (row.lastOutcome === 'failure' || row.lastOutcome === 'timeout' || row.lastOutcome === 'error' || row.lastOutcome === 'interrupted') {
    return (
      <span className="dmp-wd-badge is-fail">
        <XCircle size={12} aria-hidden="true" />
        {row.lastOutcome === 'timeout' ? t('wd.lastTimeout') : row.lastOutcome === 'interrupted' ? t('wd.lastInterrupted') : row.lastOutcome === 'error' ? t('wd.lastError') : t('wd.lastFailure')}
      </span>
    )
  }
  return <span className="dmp-wd-badge is-muted">{t('wd.neverRun')}</span>
}

function pathOf(row: WatchdogJobRow): string {
  return row.workspace
}

function lastRunText(t: SectionProps['t'], row: WatchdogJobRow): string {
  if (row.lastRunAt === null) return t('wd.neverRun')
  const when = formatTime(row.lastRunAt)
  if (row.lastOutcome === 'success') {
    const signal = signalLabel(t, row)
    return `${when} · ${t('wd.lastSuccess')}${signal === '—' ? '' : ` · ${signal}`}`
  }
  if (row.lastOutcome === 'timeout') return `${when} · ${t('wd.lastTimeout')}`
  if (row.lastOutcome === 'interrupted') return `${when} · ${t('wd.lastInterrupted')}`
  if (row.lastOutcome === 'failure') return `${when} · ${t('wd.lastFailure')}`
  if (row.lastOutcome === 'error') return `${when} · ${t('wd.lastError')}`
  return when
}

function signalLabel(t: SectionProps['t'], row: WatchdogJobRow): string {
  if (row.lastSignal === 'ready') return t('wd.lastReady')
  if (row.lastSignal === 'idle') return t('wd.lastIdle')
  return '—'
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  return `${month}-${day} ${hour}:${minute}`
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${ms} ms`
  const seconds = Math.round(ms / 100) / 10
  if (seconds < 60) return `${seconds} s`
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
}

function nextRunText(t: SectionProps['t'], row: WatchdogJobRow): string {
  if (!row.enabled) return t('wd.closed')
  if (row.running) return t('wd.running')
  if (row.trigger === 'file-change') return t('wd.watchWaiting')
  if (row.trigger === 'worker-done') {
    return upstreamWaitingText(t, 'worker', row.workerDone?.after ?? '—', row.workerDone?.on)
  }
  if (row.trigger === 'job-done') {
    return upstreamWaitingText(t, 'job', row.jobDone?.after ?? '—', row.jobDone?.on.join(','))
  }
  if (row.nextRunAt === null) return '—'
  const iso = row.nextRunAt
  const clock = formatTime(iso)
  const diff = new Date(iso).getTime() - Date.now()
  if (Number.isNaN(diff) || diff <= 0) return t('wd.soon')
  const minutes = Math.ceil(diff / 60000)
  if (minutes <= 90) return fill(t('wd.minutesLater'), { n: minutes, clock })
  const hours = Math.floor(minutes / 60)
  if (hours <= 36) return fill(t('wd.hoursLater'), { n: hours, clock })
  return fill(t('wd.daysLater'), { n: Math.floor(hours / 24), clock })
}

function jobTriggerText(t: SectionProps['t'], row: WatchdogJobRow): string {
  if (row.trigger === 'worker-done') {
    return upstreamTriggerText(t, 'worker', row.workerDone?.after ?? '—', row.workerDone?.on)
  }
  if (row.trigger === 'job-done') {
    return upstreamTriggerText(t, 'job', row.jobDone?.after ?? '—', row.jobDone?.on.join(','))
  }
  return triggerKindLabel(t, row.trigger)
}

async function copyText(text: string, t: SectionProps['t']): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    return
  }
  notify(t('wd.copied'))
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? `{${name}}`))
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
