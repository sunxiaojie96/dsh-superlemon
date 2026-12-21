/**
 * 左下角运行状态：Worker / 脚本 job 有任务在跑时出现。
 *
 * 原型：真实轮询 `lemonWorker.status()` 与 `lemonWatchdog.status()`；
 * Worker 优先显示头像，没有头像或纯 job 时显示 icon。
 */

import { useEffect, useState } from 'react'
import { Bot, Terminal } from 'lucide-react'

import type { WorkerClient } from '../../../data/lemon-worker-client.ts'
import type { WatchdogClient } from '../../../data/lemon-watchdog-client.ts'
import { avatarOf } from '../model/avatar.ts'
import { avatarSrcOf } from '../model/avatars.ts'

const POLL_MS = 3_000

interface ActivityItem {
  kind: 'worker' | 'job'
  name: string
  workspace: string
  avatar: string | null
  startedAt: string
}

export interface WorkerActivityProps {
  wide: boolean
  t: (key: string) => string
  worker: WorkerClient
  watchdog: WatchdogClient
  onOpen?: (tab: 'workers' | 'script-tasks') => void
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`
  if (minutes > 0) return `${minutes}:${pad(seconds)}`
  return `${seconds}s`
}

function typeLabel(t: (key: string) => string, item: ActivityItem): string {
  return t(item.kind === 'worker' ? 'footer.worker' : 'footer.job')
}

export function WorkerActivity({ wide, t, worker, watchdog, onOpen }: WorkerActivityProps) {
  const [items, setItems] = useState<readonly ActivityItem[]>([])
  const [clock, setClock] = useState(() => Date.now())

  useEffect(() => {
    let alive = true
    let timer: number | undefined

    const refresh = async (): Promise<void> => {
      const [workerResult, watchdogResult] = await Promise.allSettled([
        worker.status(),
        watchdog.status(),
      ])
      const runningWorkers = workerResult.status === 'fulfilled' ? workerResult.value.running : []
      const runningJobs = watchdogResult.status === 'fulfilled' ? watchdogResult.value.running : []
      let rows: Awaited<ReturnType<WorkerClient['jobs']>> = []
      if (runningWorkers.length > 0) {
        try {
          rows = await worker.jobs()
        } catch {
          rows = []
        }
      }
      const next: ActivityItem[] = []
      for (const running of runningWorkers) {
        const row = rows.find((candidate) => (
          candidate.workspace === running.workspace && candidate.name === running.name
        ))
        next.push({
          kind: 'worker',
          name: running.name,
          workspace: running.workspace,
          avatar: row === undefined ? null : await avatarOf(worker, row),
          startedAt: running.startedAt,
        })
      }
      for (const running of runningJobs) {
        next.push({
          kind: 'job',
          name: running.name,
          workspace: running.workspace,
          avatar: null,
          startedAt: running.startedAt,
        })
      }
      if (alive) setItems(next)
    }

    const tick = async (): Promise<void> => {
      if (!alive) return
      if (document.visibilityState === 'visible') {
        try {
          await refresh()
        } catch {
          if (alive) setItems([])
        }
      }
      if (alive) timer = window.setTimeout(() => { void tick() }, POLL_MS)
    }

    void tick()
    return () => {
      alive = false
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [worker, watchdog])

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [])

  const shown = items
  if (shown.length === 0) return null

  const workers = shown.filter((item) => item.kind === 'worker').length
  const jobs = shown.length - workers
  const primary = shown.find((item) => item.kind === 'worker' && item.avatar !== null)
    ?? shown.find((item) => item.kind === 'worker')
    ?? shown[0]
  if (primary === undefined) return null
  const names = shown.map((item) => `${typeLabel(t, item)}：${item.name}`).join('，')
  const title = t('footer.runningTitle')
  const startedAt = shown
    .map((item) => Date.parse(item.startedAt))
    .filter((value) => Number.isFinite(value))
  const elapsed = startedAt.length > 0 ? formatElapsed(clock - Math.min(...startedAt)) : null
  const summary = `${title}，${names}${elapsed === null ? '' : `，${t('footer.elapsed')} ${elapsed}`}`
  const open = (): void => {
    onOpen?.(shown.some((item) => item.kind === 'worker') ? 'workers' : 'script-tasks')
  }

  return (
    <div
      className={`dmp-activity ${wide ? 'is-wide' : 'is-rail'}`}
      data-kind={primary.kind}
      role="button"
      tabIndex={0}
      aria-label={summary}
      title={summary}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        open()
      }}
    >
      <div className="dmp-activity-orb">
        <div className="dmp-activity-spinner" aria-hidden="true" />
        {primary.avatar !== null ? (
          <img className="dmp-activity-avatar" src={primary.avatar} alt="" draggable={false} />
        ) : (
          <div className="dmp-activity-icon" aria-hidden="true">
            {primary.kind === 'worker' ? <Bot size={18} strokeWidth={1.8} /> : <Terminal size={14} strokeWidth={2} />}
          </div>
        )}
        {shown.length > 1 && <div className="dmp-activity-count">{shown.length}</div>}
      </div>
      {wide && (
        <div className="dmp-activity-copy">
          <div className="dmp-activity-title">{title}</div>
          <div className="dmp-activity-meta">
            {t('footer.worker')} {workers} · {t('footer.job')} {jobs}
            {elapsed === null ? '' : ` · ${t('footer.elapsed')} ${elapsed}`}
          </div>
        </div>
      )}
    </div>
  )
}
