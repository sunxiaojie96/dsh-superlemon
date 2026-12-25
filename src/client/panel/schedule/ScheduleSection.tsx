/**
 * 调度：未来执行的只读时间轴。
 *
 * 每个会执行的时间点都是一枚小头像，钉在对应的横向泳道上；等待上游的 Worker
 * 和它的上游排在同一条泳道里，用一条虚线圆角框圈出等待关系。没有左侧栏、
 * 没有固定浮层，拖拽/滚轮只改视窗。
 */

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { AlertCircle, AlertTriangle, CalendarRange, Loader2, Minus, Plus, Terminal } from 'lucide-react'

import type { SectionProps } from '../types.ts'
import type { WatchdogJobRow, WatchdogRunRow } from '../../../shared/watchdog.ts'
import type { WorkerRow, WorkerRunRecord } from '../../../shared/worker.ts'
import { avatarOf } from '../worker/model/avatar.ts'
import { triggerLabel } from '../trigger/labels.ts'
import { InfoTip, useHoverTip, type TipAnchor } from '../tip/InfoTip.tsx'
import { consumePanelFocus, OPEN_TAB_EVENT, requestPanelTab, type OpenTabDetail } from '../open-tab.ts'
import {
  buildChains,
  buildLanes,
  clusterPoints,
  clusterRuns,
  PAST_MIN_WIDTH,
  daySegments,
  formatClock,
  formatDuration,
  outcomeLabel,
  jobSignalLabel,
  formatRange,
  formatSpan,
  formatWhen,
  outcomeTone,
  positionOf,
  runningMap,
  scheduleWindow,
  timeOf,
  timeTicks,
  triggerText,
  type DaySegment,
  type PointCluster,
  type RunCluster,
  type ScheduleChain,
  type ScheduleLane,
  type ScheduleRun,
  type ScheduleRunningRow,
} from './model.ts'

const POLL_MS = 5000
const MIN_SPAN = 1000
const MAX_SPAN = 48 * 60 * 60 * 1000
const ZOOM_STEP = 1.5
const AXIS_H = 52
const CHAIN_TOP = 16
const BAND_PAD = 4
const TRACK_H = 28
const TRACK_GAP = 2
const AVATAR = 18
const CHILD_GAP = 5
const BOX_PAD = 4
const HISTORY_MS = 30 * 24 * 60 * 60 * 1000
const PAST_BAR_H = 20
const PAST_BAR_LINE_H = 10
const RUN_CARD_H = 20
// 运行卡的最小宽度只够放下头像/图标；名字要等条够宽再出现。
const RUN_MIN_W = 30
// 够放下头像 + 一段名字才显示文字，避免一条条都挤成小圆点。
const RUN_CARD_NAME = 96
const NOW_LEAD_PX = 120
const RUN_BRIDGE_MS = 30_000
const RUN_MATCH_SLOP_MS = 2_000
const RUN_END_SLOP_MS = 6_000

interface SideSnapshot<Row> {
  jobs: Row[]
  running: Map<string, string>
  error: string | null
}

interface Snapshot {
  jobs: readonly WatchdogJobRow[]
  workers: readonly WorkerRow[]
  jobRunning: ReadonlyMap<string, string>
  workerRunning: ReadonlyMap<string, string>
  avatars: ReadonlyMap<string, string>
  errors: readonly string[]
}

interface SideClient<Row> {
  jobs(): Promise<Row[]>
  status(): Promise<{ running: readonly ScheduleRunningRow[] }>
}

interface DragState {
  x: number
  y: number
  start: number
  end: number
  scrollTop: number
  mode: 'time' | 'scroll' | null
}

interface TipState {
  lane: ScheduleLane
  avatar: string | null
  run?: ScheduleRun | undefined
  runs?: readonly ScheduleRun[] | undefined
  count?: number | undefined
}

interface HistoryData {
  jobHistory: ReadonlyMap<string, readonly WatchdogRunRow[]>
  workerHistory: ReadonlyMap<string, readonly WorkerRunRecord[]>
}

interface RecentRun {
  startedAt: string
  endedAt: number
}

interface ChipItem {
  kind: 'chip'
  key: string
  left: number
  right: number
  row: number
  top: number
  lane: ScheduleLane
  at: number | null
  x: number
  count: number
  waiting: boolean
  anchor: boolean
}

interface PastItem {
  kind: 'past'
  key: string
  left: number
  right: number
  row: number
  top: number
  lane: ScheduleLane
  cluster: RunCluster
}

interface RunItem {
  kind: 'run' | 'done'
  key: string
  left: number
  right: number
  row: number
  top: number
  lane: ScheduleLane
  startedAt: string | null
  endedAt: number | null
}

type LaneItem = ChipItem | PastItem | RunItem

interface ChainLayout {
  chain: ScheduleChain
  top: number
  bottom: number
  height: number
  items: readonly LaneItem[]
  live: boolean
  box: { left: number; top: number; width: number; height: number } | null
  link: { left: number; top: number; width: number } | null
}

export function ScheduleSection({ t, watchdog, worker, workspaceRoot, active }: SectionProps) {
  if (watchdog === undefined && worker === undefined) {
    return (
      <div className="dmp-sch">
        <div className="dmp-sch-state" role="status">
          <AlertCircle size={24} strokeWidth={1.5} aria-hidden="true" />
          <p className="dmp-sch-state-title">{t('sch.unavailable')}</p>
        </div>
      </div>
    )
  }
  return (
    <ScheduleBoard
      t={t}
      watchdog={watchdog}
      worker={worker}
      workspaceRoot={workspaceRoot}
      active={active}
    />
  )
}

function packTracks(items: readonly { left: number; right: number }[]): number[] {
  const ends: number[] = []
  return items.map((item) => {
    let track = ends.findIndex((end) => item.left >= end + TRACK_GAP)
    if (track < 0) {
      track = ends.length
      ends.push(item.right)
    } else {
      ends[track] = item.right
    }
    return track
  })
}

function historyHasRun(lane: ScheduleLane, record: RecentRun, history: HistoryData | null): boolean {
  if (history === null) return false
  const key = lane.key.slice(lane.key.indexOf(':') + 1)
  const rows = lane.kind === 'job' ? history.jobHistory.get(key) : history.workerHistory.get(key)
  if (rows === undefined) return false
  const started = timeOf(record.startedAt)
  for (const row of rows) {
    const ended = timeOf(row.ts)
    if (ended === null) continue
    if (row.durationMs !== null && started !== null) {
      if (Math.abs(ended - row.durationMs - started) <= RUN_MATCH_SLOP_MS) return true
    } else if (Math.abs(ended - record.endedAt) <= RUN_END_SLOP_MS) {
      return true
    }
  }
  return false
}

interface BoardProps {
  t: SectionProps['t']
  watchdog: SectionProps['watchdog']
  worker: SectionProps['worker']
  workspaceRoot?: string | undefined
  active?: boolean | undefined
}

function ScheduleBoard({ t, watchdog, worker, workspaceRoot, active = true }: BoardProps) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [history, setHistory] = useState<HistoryData | null>(null)
  const [loading, setLoading] = useState(true)
  const [now, setNow] = useState(() => Date.now())
  const [view, setView] = useState(() => scheduleWindow(Date.now()))
  const [follow, setFollow] = useState(true)
  const [dragging, setDragging] = useState(false)
  const [width, setWidth] = useState(0)
  const [boardHeight, setBoardHeight] = useState(0)
  const { tip, open: openTip, keep: keepTip, closeSoon: closeTipSoon, closeNow: closeTipNow } = useHoverTip<TipState>()
  const alive = useRef(true)
  const historyAt = useRef(0)
  const observer = useRef<ResizeObserver | null>(null)
  const boardObserver = useRef<ResizeObserver | null>(null)
  const boardRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [flash, setFlash] = useState<{ key: string; tick: number } | null>(null)
  const flashTimer = useRef<number | null>(null)

  // tab 面板常驻、切换只改 hidden：切走时清掉高亮，
  // 免得 display:none 取消动画后，切回来浏览器又从头闪一遍。
  useEffect(() => {
    if (active) return
    if (flashTimer.current !== null) {
      window.clearTimeout(flashTimer.current)
      flashTimer.current = null
    }
    setFlash(null)
  }, [active])

  const drag = useRef<DragState | null>(null)
  const previousRunning = useRef(new Map<string, string>())
  const [recentRuns, setRecentRuns] = useState<ReadonlyMap<string, RecentRun>>(() => new Map())

  const load = useCallback(async (): Promise<void> => {
    try {
      const [jobs, workers] = await Promise.all([
        watchdog === undefined ? Promise.resolve(null) : loadSide(watchdog),
        worker === undefined ? Promise.resolve(null) : loadSide(worker),
      ])
      const workerRows = workers?.jobs ?? []
      const avatars = new Map<string, string>()
      const workerClient = worker
      if (workerClient !== undefined) {
        const entries = await Promise.all(
          workerRows.map(async (row) => {
            try {
              const src = await avatarOf(workerClient, row)
              if (src === null) return null
              return [`${row.workspace}\u0000${row.name}`, src] as const
            } catch {
              return null
            }
          }),
        )
        for (const entry of entries) {
          if (entry !== null) avatars.set(entry[0], entry[1])
        }
      }
      if (!alive.current) return
      setSnapshot({
        jobs: jobs?.jobs ?? [],
        workers: workerRows,
        jobRunning: jobs?.running ?? new Map(),
        workerRunning: workers?.running ?? new Map(),
        avatars,
        errors: [jobs?.error ?? null, workers?.error ?? null].filter((item): item is string => item !== null),
      })
    } catch (error) {
      if (!alive.current) return
      setSnapshot({
        jobs: [],
        workers: [],
        jobRunning: new Map(),
        workerRunning: new Map(),
        avatars: new Map(),
        errors: [messageOf(error)],
      })
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [watchdog, worker])

  useEffect(() => {
    alive.current = true
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)
    const onFocus = (): void => {
      void load()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      alive.current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  const loadHistory = useCallback(async (current: Snapshot): Promise<void> => {
    if (watchdog === undefined && worker === undefined) return
    const from = new Date(Date.now() - HISTORY_MS).toISOString()
    const to = new Date().toISOString()
    const workspaces = new Set<string>()
    for (const row of current.jobs) {
      if (workspaceRoot === undefined || row.workspace === workspaceRoot) workspaces.add(row.workspace)
    }
    for (const row of current.workers) {
      if (workspaceRoot === undefined || row.workspace === workspaceRoot) workspaces.add(row.workspace)
    }
    const jobHistory = new Map<string, WatchdogRunRow[]>()
    const workerHistory = new Map<string, WorkerRunRecord[]>()
    const tasks: Promise<void>[] = []
    if (watchdog !== undefined) {
      for (const workspace of workspaces) {
        tasks.push((async () => {
          try {
            const result = await watchdog.history(workspace, from, to)
            for (const run of result.runs) {
              const key = `${run.workspace}\u0000${run.job}`
              const list = jobHistory.get(key) ?? []
              list.push(run)
              jobHistory.set(key, list)
            }
          } catch {
            // 历史读不到不影响未来排期；下次轮询再试。
          }
        })())
      }
    }
    if (worker !== undefined) {
      for (const row of current.workers) {
        if (workspaceRoot !== undefined && row.workspace !== workspaceRoot) continue
        tasks.push((async () => {
          try {
            const result = await worker.runs(row.name, row.workspace, 200)
            workerHistory.set(`${row.workspace}\u0000${row.name}`, [...result.runs])
          } catch {
            // 同上，历史是增量信息。
          }
        })())
      }
    }
    await Promise.all(tasks)
    if (!alive.current) return
    setHistory({ jobHistory, workerHistory })
    historyAt.current = Date.now()
  }, [watchdog, worker, workspaceRoot])

  useEffect(() => {
    if (snapshot === null) return
    if (Date.now() - historyAt.current < 30_000) return
    void loadHistory(snapshot)
  }, [snapshot, loadHistory])

  useEffect(() => {
    // 放大后要能看到时间轴按秒移动；隐藏页面时不必每秒重绘。
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setNow(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [])

  const leftLimit = useMemo(() => {
    let oldest: number | null = null
    const jobsEnabled = new Set(
      (snapshot?.jobs ?? [])
        .filter((row) => row.enabled && (workspaceRoot === undefined || row.workspace === workspaceRoot))
        .map((row) => `${row.workspace}\u0000${row.name}`),
    )
    const workersEnabled = new Set(
      (snapshot?.workers ?? [])
        .filter((row) => row.enabled && (workspaceRoot === undefined || row.workspace === workspaceRoot))
        .map((row) => `${row.workspace}\u0000${row.name}`),
    )
    const note = (value: number | null): void => {
      if (value !== null && (oldest === null || value < oldest)) oldest = value
    }
    for (const [key, runs] of history?.jobHistory ?? []) {
      if (!jobsEnabled.has(key)) continue
      for (const run of runs) {
        const end = timeOf(run.ts)
        if (end !== null) note(end - Math.max(0, run.durationMs))
      }
    }
    for (const [key, runs] of history?.workerHistory ?? []) {
      if (!workersEnabled.has(key)) continue
      for (const run of runs) {
        const end = timeOf(run.ts)
        if (end !== null) note(run.durationMs === null ? end : end - run.durationMs)
      }
    }
    for (const [key, startedAt] of snapshot?.jobRunning ?? []) {
      if (jobsEnabled.has(key)) note(timeOf(startedAt))
    }
    for (const [key, startedAt] of snapshot?.workerRunning ?? []) {
      if (workersEnabled.has(key)) note(timeOf(startedAt))
    }
    return oldest ?? now - 30 * 60_000
  }, [history, snapshot, workspaceRoot, now])

  const nowWindow = useCallback((at: number, span: number, pxWidth: number): { start: number; end: number } => {
    // 当前时间左侧至少留出运行中卡片的最小宽度，卡片右边缘才能贴住 now；
    // 秒级窗口按比例留白，避免卡片被裁掉。
    const minLead = pxWidth > 0
      ? (NOW_LEAD_PX / pxWidth) * span
      : span * 0.1
    const lead = Math.min(span * 0.45, Math.max(100, minLead))
    const start = at - lead
    return { start, end: start + span }
  }, [])

  useEffect(() => {
    if (!follow) return
    setView((current) => {
      const span = current.end - current.start
      return clampView(nowWindow(now, span, width), leftLimit)
    })
  }, [follow, now, leftLimit, nowWindow, width])

  useEffect(() => {
    setView((current) => clampView(current, leftLimit))
  }, [leftLimit])

  const measureWidth = useCallback((node: HTMLDivElement | null): void => {
    observer.current?.disconnect()
    observer.current = null
    if (node === null) return
    if (typeof ResizeObserver === 'undefined') {
      setWidth(Math.max(0, Math.round(node.clientWidth)))
      return
    }
    const next = new ResizeObserver((entries) => {
      const entry = entries[0]
      const measured = entry?.contentRect.width ?? node.clientWidth
      setWidth(Math.max(0, Math.round(measured)))
    })
    next.observe(node)
    observer.current = next
    setWidth(Math.max(0, Math.round(node.clientWidth)))
  }, [])

  useEffect(() => () => {
    observer.current?.disconnect()
    observer.current = null
  }, [])

  const zoomAt = useCallback((factor: number, clientX?: number): void => {
    if (width <= 0) return
    closeTipNow()
    setView((current) => {
      const currentSpan = current.end - current.start
      const nextSpan = clamp(currentSpan * factor, MIN_SPAN, MAX_SPAN)
      if (Math.abs(nextSpan - currentSpan) < 500) return current
      const anchorX = clientX ?? (
        now >= current.start && now <= current.end
          ? positionOf(now, current.start, current.end, width)
          : width / 2
      )
      const ratio = clamp(anchorX / width, 0, 1)
      const anchor = current.start + ratio * currentSpan
      const start = anchor - ratio * nextSpan
      return clampView({ start, end: start + nextSpan }, leftLimit)
    })
  }, [now, width, leftLimit])

  const reset = useCallback((): void => {
    const at = Date.now()
    setNow(at)
    setFollow(true)
    closeTipNow()
  }, [])

  const jumpEarliest = useCallback((): void => {
    setFollow(false)
    setView((current) => {
      const length = current.end - current.start
      return { start: leftLimit, end: leftLimit + length }
    })
    closeTipNow()
  }, [leftLimit])

  useEffect(() => {
    const node = boardRef.current
    if (node === null) return
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY === 0 && event.deltaX === 0) return
      event.preventDefault()
      const rect = node.getBoundingClientRect()
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        closeTipNow()
        setFollow(false)
        setView((current) => {
          const span = current.end - current.start
          const delta = (event.deltaX / rect.width) * span
          return clampView({ start: current.start + delta, end: current.end + delta }, leftLimit)
        })
        return
      }
      zoomAt(Math.exp(event.deltaY * 0.0015), event.clientX - rect.left)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [zoomAt, leftLimit])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || width <= 0) return
    // 不抢滚动条的原生拖拽。
    if (event.target === scrollRef.current) return
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      start: view.start,
      end: view.end,
      scrollTop: scrollRef.current?.scrollTop ?? 0,
      mode: null,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
    closeTipNow()
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = drag.current
    if (current === null) return
    const dx = event.clientX - current.x
    const dy = event.clientY - current.y
    if (current.mode === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 3) return
      current.mode = Math.abs(dx) >= Math.abs(dy) ? 'time' : 'scroll'
    }
    if (current.mode === 'scroll') {
      const node = scrollRef.current
      if (node !== null) node.scrollTop = current.scrollTop - dy
      return
    }
    const span = current.end - current.start
    const delta = -(dx / width) * span
    setView(clampView({ start: current.start + delta, end: current.end + delta }, leftLimit))
    setFollow(false)
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (drag.current === null) return
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const range = view
  const span = range.end - range.start

  const focusAt = useCallback((at: number, desiredSpan: number): void => {
    const nextSpan = clamp(desiredSpan, MIN_SPAN, MAX_SPAN)
    setFollow(false)
    closeTipNow()
    setView(clampView({ start: at - nextSpan / 2, end: at + nextSpan / 2 }, leftLimit))
  }, [leftLimit])

  const focusPoint = useCallback((at: number): void => {
    // 双击未来节点：保留上下文，收紧到 3h 以内；已在更小窗口时继续减半。
    const nextSpan = Math.max(MIN_SPAN, Math.min(span / 2, 3 * 60 * 60_000))
    focusAt(at, nextSpan)
  }, [focusAt, span])

  const focusRun = useCallback((cluster: RunCluster): void => {
    const run = cluster.runs[0]
    if (run === undefined) return
    const duration = Math.max(0, run.durationMs ?? 0)
    // 历史项双击：把它放大到约 180px 宽，名称和耗时都能展开；不主动缩小当前视图。
    const target = Math.max(5_000, duration * (width / 180))
    focusAt((run.start + run.end) / 2, Math.min(span, target))
  }, [focusAt, span, width])
  const lanes = useMemo(() => buildLanes({
    jobs: snapshot?.jobs ?? [],
    workers: snapshot?.workers ?? [],
    jobRunning: snapshot?.jobRunning ?? new Map(),
    workerRunning: snapshot?.workerRunning ?? new Map(),
    workspaceRoot,
    windowStart: range.start,
    windowEnd: range.end,
    jobHistory: history?.jobHistory,
    workerHistory: history?.workerHistory,
  }), [snapshot, workspaceRoot, range.start, range.end, history])
  // 运行结束的那一帧记一条临时记录：卡片原地变成普通节点，等历史接口追上
  //（最长 30s）之后由真实历史接手。这一段以前只写了读、没人写，所以任务
  // 跑完会直接消失。
  useEffect(() => {
    const seen = new Map<string, string>()
    const ended: Array<[string, RecentRun]> = []
    for (const lane of lanes) {
      if (lane.running && lane.startedAt !== null) {
        seen.set(lane.key, lane.startedAt)
        continue
      }
      const startedAt = previousRunning.current.get(lane.key)
      if (startedAt !== undefined) ended.push([lane.key, { startedAt, endedAt: Date.now() }])
    }
    previousRunning.current = seen
    if (ended.length === 0) return
    setRecentRuns((old) => {
      const next = new Map(old)
      const cutoff = Date.now() - RUN_BRIDGE_MS
      for (const [key, record] of next) {
        if (record.endedAt < cutoff) next.delete(key)
      }
      for (const [key, record] of ended) next.set(key, record)
      return next
    })
  }, [lanes])
  const errors = useMemo(() => {
    const list = [...(snapshot?.errors ?? [])]
    if (watchdog === undefined) list.push(t('sch.noWatchdog'))
    if (worker === undefined) list.push(t('sch.noWorker'))
    return list
  }, [snapshot?.errors, t, watchdog, worker])
  const ticks = useMemo(() => timeTicks(range.start, range.end, width), [range.start, range.end, width])
  const days = useMemo(() => daySegments(range.start, range.end), [range.start, range.end])
  const lineXs = useMemo(() => {
    if (width <= 0) return []
    const xs = new Set<number>()
    for (const tick of ticks) {
      const x = Math.round(positionOf(tick, range.start, range.end, width))
      if (x > 0 && x < width) xs.add(x)
    }
    for (const day of days.slice(1)) {
      const x = Math.round(positionOf(day.start, range.start, range.end, width))
      if (x > 0 && x < width) xs.add(x)
    }
    return [...xs].sort((left, right) => left - right)
  }, [days, range.start, range.end, ticks, width])
  const dayXs = useMemo(() => {
    if (width <= 0) return []
    return days.slice(1)
      .map((day) => Math.round(positionOf(day.start, range.start, range.end, width)))
      .filter((x) => x > 0 && x < width)
  }, [days, range.start, range.end, width])
  const nowVisible = now >= range.start && now <= range.end
  const nowX = width <= 0 || !nowVisible
    ? 0
    : Math.max(0, Math.min(width - 1, positionOf(now, range.start, range.end, width)))

  // 关联关系建在全部泳道上：上游被停用不代表它不是上游，链不能因此断成两条。
  const chains = useMemo(() => buildChains(lanes), [lanes])
  const visibleChains = useMemo(
    () => chains.filter((chain) => chain.members.some((lane) => lane.enabled)
      && (chain.members.length > 1
        || chain.root.points.some((ts) => ts > now)
        || chain.root.running
        || chain.members.some((lane) => lane.runs.length > 0))),
    [chains, now],
  )
  // 一条链就是一条泳道：未来点、历史条、运行中、刚结束全部丢进同一个
  // 按时间重叠分行的小盒子里 —— 只有时间真的撞在一起才上下分排。
  const rows = useMemo<ChainLayout[]>(() => {
    if (width <= 0) return []
    const byKey = new Map(lanes.map((lane) => [lane.key, lane]))
    const centerY = (base: number, row: number): number =>
      base + BAND_PAD + row * (TRACK_H + TRACK_GAP) + TRACK_H / 2
    let top = CHAIN_TOP
    return visibleChains.map((chain) => {
      const root = chain.root
      const items: LaneItem[] = []
      const future = root.points.filter((ts) => ts > now)
      // 有等待链时锚点单独画一枚，避免聚合成 ×N 后框不住上下游。
      const anchor = chain.members.length > 1
        ? chainAnchor(chain, now, range.start, range.end)
        : null
      const anchorX = anchor === null ? null : positionOf(anchor, range.start, range.end, width)
      const summary = anchor === null ? future : future.filter((ts) => ts !== anchor)
      for (const point of clusterPoints(summary, range.start, range.end, width, now, span)) {
        const x = positionOf(point.at, range.start, range.end, width)
        items.push({
          kind: 'chip',
          key: `point\u0000${point.at}`,
          left: x - AVATAR / 2,
          right: x + AVATAR / 2,
          row: 0,
          top: 0,
          lane: root,
          at: point.at,
          x,
          count: point.count,
          waiting: false,
          anchor: false,
        })
      }
      let anchorItem: ChipItem | null = null
      if (anchor !== null && anchorX !== null) {
        anchorItem = {
          kind: 'chip',
          key: 'anchor',
          left: anchorX - AVATAR / 2,
          right: anchorX + AVATAR / 2,
          row: 0,
          top: 0,
          lane: root,
          at: anchor,
          x: anchorX,
          count: 1,
          waiting: !future.includes(anchor),
          anchor: true,
        }
        items.push(anchorItem)
      }
      // 下游成员：自己排了程的按自己的时间画点；纯粹等上游的才挂在锚点右边。
      const pinned: ChipItem[] = []
      chain.members.slice(1).forEach((lane) => {
        const own = lane.points.filter((ts) => ts > now)
        if (own.length === 0 && anchorX !== null) {
          const x = anchorX + AVATAR + CHILD_GAP + pinned.length * (AVATAR + CHILD_GAP)
          const chip: ChipItem = {
            kind: 'chip',
            key: `child\u0000${lane.key}`,
            left: x - AVATAR / 2,
            right: x + AVATAR / 2,
            row: 0,
            top: 0,
            lane,
            at: anchor,
            x,
            count: 1,
            waiting: true,
            anchor: false,
          }
          pinned.push(chip)
          items.push(chip)
          return
        }
        for (const point of clusterPoints(own, range.start, range.end, width, now, span)) {
          const x = positionOf(point.at, range.start, range.end, width)
          items.push({
            kind: 'chip',
            key: `own\u0000${lane.key}\u0000${point.at}`,
            left: x - AVATAR / 2,
            right: x + AVATAR / 2,
            row: 0,
            top: 0,
            lane,
            at: point.at,
            x,
            count: point.count,
            waiting: false,
            anchor: false,
          })
        }
      })
      for (const cluster of clusterRuns(
        chain.members.flatMap((lane) => lane.runs),
        range.start,
        range.end,
        width,
      )) {
        const first = cluster.runs[0]
        const lane = first === undefined ? root : byKey.get(first.laneKey) ?? root
        items.push({
          kind: 'past',
          key: `past\u0000${first?.key ?? cluster.start}`,
          left: cluster.left,
          right: cluster.left + Math.max(PAST_MIN_WIDTH, cluster.width),
          row: 0,
          top: 0,
          lane,
          cluster,
        })
      }
      for (const lane of chain.members) {
        if (lane.running && lane.startedAt !== null) {
          const from = timeOf(lane.startedAt)
          if (from === null) continue
          const leftTime = Math.max(from, range.start)
          const rightTime = Math.min(now, range.end)
          if (rightTime <= leftTime) continue
          const leftPx = positionOf(leftTime, range.start, range.end, width)
          items.push({
            kind: 'run',
            key: `run\u0000${lane.key}`,
            left: leftPx,
            // 运行卡有最小宽度，包装按渲染尺寸占位，免得盖住同一行后面的事件。
            right:
              leftPx +
              Math.max(RUN_MIN_W, positionOf(rightTime, range.start, range.end, width) - leftPx),
            row: 0,
            top: 0,
            lane,
            startedAt: lane.startedAt,
            endedAt: null,
          })
          continue
        }
        const record = recentRuns.get(lane.key)
        if (record === undefined || now >= record.endedAt + RUN_BRIDGE_MS) continue
        // 历史已经接上时立刻交接，避免灰色占位和历史卡片同时出现。
        if (historyHasRun(lane, record, history)) continue
        const from = timeOf(record.startedAt)
        if (from === null) continue
        const leftTime = Math.max(from, range.start)
        const rightTime = Math.min(record.endedAt, range.end)
        if (rightTime <= leftTime) continue
        items.push({
          kind: 'done',
          key: `done\u0000${lane.key}`,
          left: positionOf(leftTime, range.start, range.end, width),
          right: positionOf(rightTime, range.start, range.end, width),
          row: 0,
          top: 0,
          lane,
          startedAt: record.startedAt,
          endedAt: record.endedAt,
        })
      }
      items.sort((left, right) => left.left - right.left || left.right - right.right)
      const tracks = packTracks(items)
      let rowCount = 1
      items.forEach((item, index) => {
        item.row = tracks[index] ?? 0
        rowCount = Math.max(rowCount, item.row + 1)
      })
      const height = BAND_PAD * 2 + rowCount * TRACK_H + (rowCount - 1) * TRACK_GAP
      items.forEach((item) => {
        item.top = centerY(top, item.row)
      })
      const lastPinned = pinned[pinned.length - 1]
      const box = anchorItem === null || lastPinned === undefined
        ? null
        : {
          left: anchorItem.x - AVATAR / 2 - BOX_PAD,
          top: anchorItem.top - AVATAR / 2 - BOX_PAD,
          width: lastPinned.x - anchorItem.x + AVATAR + BOX_PAD * 2,
          height: AVATAR + BOX_PAD * 2,
        }
      const link = anchorItem === null || lastPinned === undefined
        ? null
        : {
          left: anchorItem.x + AVATAR / 2,
          top: anchorItem.top,
          width: Math.max(0, lastPinned.x - anchorItem.x - AVATAR),
        }
      const bottom = top + height
      const layout: ChainLayout = {
        chain,
        live: items.some((item) => item.kind === 'run'),
        top,
        bottom,
        height,
        items,
        box,
        link,
      }
      top = bottom
      return layout
    })
  }, [lanes, visibleChains, now, range.start, range.end, width, span, recentRuns, history])
  const runsLayer = useMemo(
    () => rows.flatMap((row) => row.items.filter((item): item is RunItem => item.kind === 'run')),
    [rows],
  )
  const canvasHeight = Math.max(
    boardHeight - AXIS_H,
    (rows[rows.length - 1]?.bottom ?? 0) + 8,
  )
  const hasData = lanes.length > 0

  // 跳转高亮：从关系图或侧边栏跳进来时，把对应泳道滚进视野并闪三次。
  // 数据是异步回来的，挂载时可能还没有泳道，所以先把 key 挂起，等 rows 就绪再应用。
  const [focusKey, setFocusKey] = useState<string | null>(null)
  useEffect(() => {
    const initial = consumePanelFocus('schedule')
    if (initial !== null) setFocusKey(initial)
    const onOpen = (event: Event): void => {
      const detail = (event as CustomEvent<OpenTabDetail>).detail
      if (detail.tab !== 'schedule' || detail.focus === undefined) return
      // 事件路径已经处理过了，清掉挂起值，避免下次重新挂载时再闪一次。
      consumePanelFocus('schedule')
      setFocusKey(detail.focus)
    }
    window.addEventListener(OPEN_TAB_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_TAB_EVENT, onOpen)
  }, [])

  useEffect(() => {
    if (focusKey === null) return
    const row = rows.find((item) => item.chain.members.some((member) => member.key === focusKey))
    if (row === undefined) return
    setFocusKey(null)
    setFlash((prev) => ({ key: row.chain.key, tick: (prev?.tick ?? 0) + 1 }))
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlash(null), 2400)
    scrollRef.current?.scrollTo({ top: Math.max(0, row.top - 96), behavior: 'smooth' })
  }, [focusKey, rows])

  const hasVisible = visibleChains.length > 0

  useEffect(() => {
    const node = boardRef.current
    boardObserver.current?.disconnect()
    boardObserver.current = null
    if (node === null) return
    if (typeof ResizeObserver === 'undefined') {
      setBoardHeight(Math.max(0, Math.round(node.clientHeight)))
      return
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      setBoardHeight(Math.max(0, Math.round(entry?.contentRect.height ?? node.clientHeight)))
    })
    observer.observe(node)
    boardObserver.current = observer
    setBoardHeight(Math.max(0, Math.round(node.clientHeight)))
    return () => {
      observer.disconnect()
      boardObserver.current = null
    }
  }, [hasVisible])

  const showTip = useCallback((
    lane: ScheduleLane,
    element: HTMLElement,
    avatar: string | null,
    extra?: Pick<TipState, 'run' | 'runs' | 'count'>,
  ): void => {
    openTip(lane.key, element, { lane, avatar, ...extra })
  }, [openTip])

  return (
    <div className="dmp-sch">
      <div className="dmp-sch-bar">
        <div className="dmp-sch-heading">
          <CalendarRange size={16} strokeWidth={1.7} aria-hidden="true" />
          <span className="dmp-sch-heading-title">{t('sch.title')}</span>
          <span className="dmp-sch-range">{formatRange(range.start, range.end, span < 60_000)}</span>
        </div>
        <div className="dmp-sch-bar-right">
          <span className="dmp-sch-now-text">
            <span className="dmp-sch-now-dot" aria-hidden="true" />
            {fill(t('sch.now'), { time: formatClock(now, span < 60_000) })}
          </span>
          <div className="dmp-sch-zoom" role="group" aria-label={t('sch.zoomHint')}>
            <button
              type="button"
              className="dmp-sch-zoombtn"
              onClick={() => zoomAt(ZOOM_STEP)}
              disabled={width <= 0}
              aria-label={t('sch.zoomOut')}
              title={t('sch.zoomOut')}
            >
              <Minus size={13} strokeWidth={2} aria-hidden="true" />
            </button>
            <span className="dmp-sch-span" title={t('sch.zoomHint')}>{formatSpan(span)}</span>
            <button
              type="button"
              className="dmp-sch-zoombtn"
              onClick={() => zoomAt(1 / ZOOM_STEP)}
              disabled={width <= 0}
              aria-label={t('sch.zoomIn')}
              title={t('sch.zoomIn')}
            >
              <Plus size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
          <button type="button" className="dmp-sch-now-btn" onClick={reset}>
            {t('sch.backNow')}
          </button>
          <button type="button" className="dmp-sch-now-btn" onClick={jumpEarliest}>
            {t('sch.earliest')}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="dmp-sch-state" aria-busy="true">
          <Loader2 size={20} className="dmp-sch-spin" aria-hidden="true" />
          <p>{t('sch.loading')}</p>
        </div>
      ) : !hasData ? (
        <div className="dmp-sch-state">
          {errors.length > 0
            ? <AlertCircle size={26} strokeWidth={1.5} aria-hidden="true" />
            : <CalendarRange size={28} strokeWidth={1.4} aria-hidden="true" />}
          <p className="dmp-sch-state-title">
            {errors.length > 0 ? t('sch.unavailable') : t('sch.empty')}
          </p>
          <p className="dmp-sch-state-hint">
            {errors.length > 0 ? errors.join(' · ') : t('sch.emptyHint')}
          </p>
        </div>
      ) : !hasVisible ? (
        <div className="dmp-sch-state">
          <CalendarRange size={28} strokeWidth={1.4} aria-hidden="true" />
          <p className="dmp-sch-state-title">{t('sch.empty')}</p>
          <p className="dmp-sch-state-hint">{t('sch.hiddenDisabled')}</p>
        </div>
      ) : (
        <>
          {errors.length > 0 && (
            <div className="dmp-sch-alert" role="alert">
              <AlertCircle size={14} strokeWidth={1.8} aria-hidden="true" />
              <span>{fill(t('sch.partialError'), { message: errors.join(' · ') })}</span>
            </div>
          )}
          <div
            className="dmp-sch-board"
            ref={boardRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={reset}
          >
            <div className="dmp-sch-scroll" ref={scrollRef}>
              <div className="dmp-sch-axis" ref={measureWidth}>
                {width > 0 && (
                  <Axis
                    width={width}
                    start={range.start}
                    end={range.end}
                    ticks={ticks}
                    days={days}
                    now={now}
                    showNow={nowVisible}
                  />
                )}
              </div>
              <div
                className={`dmp-sch-canvas${dragging ? ' is-dragging' : ''}`}
                style={{ height: canvasHeight }}
              >
                <div className="dmp-sch-gridlines" aria-hidden="true">
                  {lineXs.map((x) => <span key={x} className="dmp-sch-gridline" style={{ left: x }} />)}
                  {dayXs.map((x) => <span key={`day-${x}`} className="dmp-sch-gridline is-day" style={{ left: x }} />)}
                </div>
                {nowVisible && width > 0 && (
                  <span className="dmp-sch-nowline" style={{ left: nowX }} aria-hidden="true" />
                )}
                <div className="dmp-sch-lanes">
                  {rows.map((row) => (
                    <Fragment key={row.chain.key}>
                      {flash !== null && flash.key === row.chain.key && (
                        <span
                          key={flash.tick}
                          className="dmp-sch-lane-flash"
                          style={{ top: row.top, height: row.height }}
                          aria-hidden="true"
                        />
                      )}
                      {row.live && (
                        <span
                          className="dmp-sch-lane-band"
                          style={{ top: row.top, height: row.height }}
                          aria-hidden="true"
                        />
                      )}
                      <span className="dmp-sch-lane-boundary" style={{ top: row.top }} aria-hidden="true" />
                      {row.box !== null && (
                        <span
                          className="dmp-sch-chain-box"
                          style={{ left: row.box.left, top: row.box.top, width: row.box.width, height: row.box.height }}
                          aria-hidden="true"
                        />
                      )}
                      {row.link !== null && (
                        <span
                          className="dmp-sch-chain-link"
                          style={{ left: row.link.left, top: row.link.top, width: row.link.width }}
                          aria-hidden="true"
                        />
                      )}
                      {row.items.map((item) => item.kind === 'past' ? (
                        <PastCard
                          key={`${row.chain.key}\u0000${item.key}`}
                          t={t}
                          lane={item.lane}
                          cluster={item.cluster}
                          top={item.top}
                          avatar={snapshot?.avatars.get(avatarKey(item.lane)) ?? null}
                          onFocus={focusRun}
                          onHover={showTip}
                          onLeave={closeTipSoon}
                        />
                      ) : item.kind === 'done' ? (
                        <PendingCard
                          key={`${row.chain.key}\u0000${item.key}`}
                          left={item.left}
                          right={item.right}
                          top={item.top}
                          lane={item.lane}
                          avatar={snapshot?.avatars.get(avatarKey(item.lane)) ?? null}
                          onHover={showTip}
                          onLeave={closeTipSoon}
                        />
                      ) : item.kind === 'chip' ? (
                        <Chip
                          key={`${row.chain.key}\u0000${item.key}`}
                          t={t}
                          lane={item.lane}
                          at={item.at}
                          x={item.x}
                          top={item.top - AVATAR / 2}
                          avatar={snapshot?.avatars.get(avatarKey(item.lane)) ?? null}
                          count={item.count}
                          waiting={item.waiting}
                          running={item.anchor && row.chain.root.running}
                          onFocus={focusPoint}
                          onHover={showTip}
                          onLeave={closeTipSoon}
                        />
                      ) : null)}
                    </Fragment>
                  ))}
                  {rows.length > 0 && (
                    <span
                      className="dmp-sch-lane-boundary"
                      style={{ top: rows[rows.length - 1]?.bottom }}
                      aria-hidden="true"
                    />
                  )}
                </div>
                <div className="dmp-sch-runs">
                  {runsLayer.map((item) => (
                    <RunningCard
                      key={item.key}
                      lane={item.lane}
                      top={item.top}
                      left={item.left}
                      barWidth={item.right - item.left}
                      avatar={snapshot?.avatars.get(avatarKey(item.lane)) ?? null}
                      onHover={showTip}
                      onLeave={closeTipSoon}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        </>
      )}
      {tip !== null && (
        <ScheduleTip
          t={t}
          tip={tip.data}
          anchor={tip.anchor}
          now={now}
          onEnter={keepTip}
          onLeave={closeTipSoon}
        />
      )}
    </div>
  )
}

interface ChipProps {
  t: SectionProps['t']
  lane: ScheduleLane
  at: number | null
  x: number
  top: number
  avatar: string | null
  waiting?: boolean
  running?: boolean
  count?: number | undefined
  onFocus: (at: number) => void
  onHover: (lane: ScheduleLane, element: HTMLElement, avatar: string | null, extra?: Pick<TipState, 'run' | 'runs' | 'count'>) => void
  onLeave: () => void
}

function Chip({ t, lane, at, x, top, avatar, waiting = false, running = false, count = 1, onFocus, onHover, onLeave }: ChipProps) {
  const kind = lane.kind === 'job' ? t('sch.kindJob') : t('sch.kindWorker')
  const label = waiting
    ? `${lane.name} · ${t('sch.waiting')}`
    : `${lane.name} · ${at === null ? t('sch.waiting') : formatWhen(at, Date.now(), t)} · ${kind}`
  return (
    <button
      type="button"
      className={`dmp-sch-chip${waiting ? ' is-waiting' : ''}${running ? ' is-running' : ''}${lane.problems.length > 0 ? ' is-warn' : ''}`}
      style={{ left: x - AVATAR / 2, top }}
      aria-label={label}
      onPointerEnter={(event) => onHover(lane, event.currentTarget, avatar, count > 1 ? { count } : undefined)}
      onPointerLeave={onLeave}
      onDoubleClick={(event) => {
        event.stopPropagation()
        if (at !== null) onFocus(at)
      }}
    >
      {count > 1
        ? <span className="dmp-sch-chip-count">{count > 99 ? '99+' : count}</span>
        : <LaneAvatar lane={lane} avatar={avatar} />}
      {running && <span className="dmp-sch-live" aria-label={t('sch.running')} />}
      {lane.problems.length > 0 && (
        <AlertTriangle className="dmp-sch-chip-warn" size={9} strokeWidth={2} aria-hidden="true" />
      )}
    </button>
  )
}

interface RunningCardProps {
  lane: ScheduleLane
  top: number
  left: number
  barWidth: number
  avatar: string | null
  onHover: (lane: ScheduleLane, element: HTMLElement, avatar: string | null) => void
  onLeave: () => void
}

/**
 * 运行卡就是时间轴上的一段：左端钉在开始时间，右端跟着 now 走，宽度只由
 * "已经跑了多久"决定；名字只在卡够宽时放进去，否则留给 hover 提示。
 * 它不做任何"为了放字而向右延长"的事——右侧永远是 now。
 */
function RunningCard({ lane, top, left, barWidth, avatar, onHover, onLeave }: RunningCardProps) {
  // 起点钉在开始时间，宽度只由"已经跑了多久"决定：最小只露头像/图标，够宽才补名字。
  const width = Math.max(RUN_MIN_W, barWidth)
  const named = width >= RUN_CARD_NAME
  return (
    <button
      type="button"
      className="dmp-sch-runcard is-live"
      style={{ left, width, top: top - RUN_CARD_H / 2 }}
      aria-label={lane.name}
      onPointerEnter={(event) => onHover(lane, event.currentTarget, avatar)}
      onPointerLeave={onLeave}
      onDoubleClick={(event) => {
        event.stopPropagation()
      }}
    >
      <span className="dmp-sch-runcard-body">
        <LaneAvatar lane={lane} avatar={avatar} />
        {named && <span className="dmp-sch-runcard-name">{lane.name}</span>}
      </span>
    </button>
  )
}

/** 刚结束、历史接口还没追上的那几秒：按普通节点的样子占位，hover 照样出提示。 */
function PendingCard({ left, right, top, lane, avatar, onHover, onLeave }: PendingCardProps) {
  const width = Math.max(PAST_MIN_WIDTH, right - left)
  const line = width < 26
  const showAvatar = !line && width >= 56
  const showName = !line && width >= 96
  const height = line ? PAST_BAR_LINE_H : PAST_BAR_H
  return (
    <button
      type="button"
      className={`dmp-sch-past is-ok is-pending${line ? ' is-line' : ''}`}
      style={{ left, top: top - height / 2, width, height }}
      aria-label={lane.name}
      onPointerEnter={(event) => onHover(lane, event.currentTarget, avatar)}
      onPointerLeave={onLeave}
    >
      {showAvatar && <LaneAvatar lane={lane} avatar={avatar} />}
      {showName && (
        <span className="dmp-sch-past-body">
          <span className="dmp-sch-past-name">{lane.name}</span>
        </span>
      )}
    </button>
  )
}

interface PendingCardProps {
  left: number
  right: number
  top: number
  lane: ScheduleLane
  avatar: string | null
  onHover: (lane: ScheduleLane, element: HTMLElement, avatar: string | null) => void
  onLeave: () => void
}

interface PastCardProps {
  t: SectionProps['t']
  lane: ScheduleLane
  cluster: RunCluster
  top: number
  avatar: string | null
  onFocus: (cluster: RunCluster) => void
  onHover: (lane: ScheduleLane, element: HTMLElement, avatar: string | null, extra?: Pick<TipState, 'run' | 'runs' | 'count'>) => void
  onLeave: () => void
}

function PastCard({ t, lane, cluster, top, avatar, onFocus, onHover, onLeave }: PastCardProps) {
  const first = cluster.runs[0]
  if (first === undefined) return null
  const tone = outcomeTone(first.outcome)
  const text = formatDuration(first.durationMs)
  const when = formatWhen(first.start, Date.now(), t)
  const bucket = cluster.count > 1
  const desc = first.durationMs === null
    ? outcomeLabel(t, first.outcome)
    : fill(t('sch.ranFor'), { duration: text })
  const label = bucket
    ? `${lane.name} · ${fill(t('sch.pointCount'), { count: cluster.count })}`
    : `${lane.name} · ${t('sch.past')} · ${when} · ${text}`
  // 宽度只来自真实时长；短到看不见时画一根 3px 的短柱，绝不虚增成一段假区间。
  const width = Math.max(PAST_MIN_WIDTH, cluster.width)
  const line = width < 26
  const showAvatar = !line && width >= 56
  const showName = !line && width >= 96
  const showDesc = !line && !bucket && width >= 156
  const showTime = !line && !bucket && !showName
  const height = line ? PAST_BAR_LINE_H : PAST_BAR_H
  return (
    <button
      type="button"
      className={`dmp-sch-past is-${tone}${line ? ' is-line' : ''}${bucket ? ' is-bucket' : ''}`}
      style={{
        left: cluster.left,
        top: top - height / 2,
        width,
        height,
      }}
      aria-label={label}
      onPointerEnter={(event) => onHover(lane, event.currentTarget, avatar, { runs: cluster.runs, count: cluster.count })}
      onPointerLeave={onLeave}
      onDoubleClick={(event) => {
        event.stopPropagation()
        onFocus(cluster)
      }}
    >
      {showAvatar && <LaneAvatar lane={lane} avatar={avatar} />}
      {showName ? (
        <span className="dmp-sch-past-body">
          <span className="dmp-sch-past-name">{lane.name}</span>
          {showDesc && <span className="dmp-sch-past-desc">{desc}</span>}
        </span>
      ) : showTime ? (
        <span className="dmp-sch-past-time">{text}</span>
      ) : null}
      {bucket && !line && width >= 24 && (
        <span className="dmp-sch-past-count" aria-hidden="true">×{cluster.count}</span>
      )}
    </button>
  )
}

function LaneAvatar({ lane, avatar }: { lane: ScheduleLane; avatar: string | null }) {

  const className = `dmp-sch-avatar${lane.kind === 'job' ? ' is-job' : ''}`
  if (lane.kind === 'worker' && avatar !== null) {
    return (
      <span className={className}>
        <img
          src={avatar}
          alt=""
          onError={(event) => {
            event.currentTarget.style.display = 'none'
          }}
        />
      </span>
    )
  }
  if (lane.kind === 'job') {
    return (
      <span className={className} aria-hidden="true">
        <Terminal size={9} strokeWidth={2} />
      </span>
    )
  }
  return (
    <span className={className} aria-hidden="true">
      {lane.name.slice(0, 1).toUpperCase()}
    </span>
  )
}

function ScheduleTip({
  t,
  tip,
  anchor,
  now,
  onEnter,
  onLeave,
}: {
  t: SectionProps['t']
  tip: TipState
  anchor: TipAnchor
  now: number
  onEnter: () => void
  onLeave: () => void
}) {
  const lane = tip.lane
  const kind = lane.kind === 'job' ? t('sch.kindJob') : t('sch.kindWorker')
  const next = lane.points.filter((ts) => ts > now).slice(0, 3)
  const started = lane.startedAt === null ? null : timeOf(lane.startedAt)
  const last = lane.lastAt === null
    ? '—'
    : [
      formatWhen(lane.lastAt, now, t),
      outcomeLabel(t, lane.lastOutcome ?? ''),
      jobSignalLabel(t, lane.lastSignal),
      lane.lastDurationMs === null ? '' : formatDuration(lane.lastDurationMs),
    ].filter((part) => part !== '').join(' · ')
  const upstream = lane.upstream
  const runs = tip.runs ?? (tip.run === undefined ? [] : [tip.run])
  return (
    <InfoTip
      anchor={anchor}
      onEnter={onEnter}
      onLeave={onLeave}
      head={(
        <>
          <LaneAvatar lane={lane} avatar={tip.avatar} />
          <strong>{lane.name}</strong>
          <span className="dmp-tip-kind">{kind}</span>
        </>
      )}
    >
      {runs.length > 0 && (
        <div className="dmp-tip-section">
          <div className="dmp-tip-row">
            <span>{t('sch.pastRuns')}</span>
            <span>{fill(t('sch.pointCount'), { count: runs.length })}</span>
          </div>
          {runs.slice(0, 4).map((run) => (
            <div className="dmp-tip-run" key={run.key}>
              <span className="dmp-tip-run-time">
                {formatWhen(run.start, now, t)}
                {run.durationMs !== null && run.durationMs > 0 ? ` → ${formatClock(run.end)}` : ''}
              </span>
              <span className="dmp-tip-run-meta">
                {outcomeLabel(t, run.outcome)} · {formatDuration(run.durationMs)}
                {runs.length > 1 ? ` · ${run.name}` : ''}
              </span>
            </div>
          ))}
          {runs.length > 4 && (
            <div className="dmp-tip-run-more">…</div>
          )}
          {runs.length === 1 && (
            <div className="dmp-tip-row">
              <span>{t('sch.runTrigger')}</span>
              <span>{runTriggerLabel(t, runs[0]?.trigger ?? null)}</span>
            </div>
          )}
          {runs.length === 1 && runs[0]?.note !== null && runs[0]?.note !== undefined && runs[0]?.note !== '' && (
            <div className="dmp-tip-note">
              <span>{t('sch.note')}</span>
              <span>{runs[0]?.note}</span>
            </div>
          )}
        </div>
      )}
      <div className="dmp-tip-row">
        <span>{t('sch.workspace')}</span>
        <span>{workspaceName(lane.workspace)}</span>
      </div>
      <div className="dmp-tip-row">
        <span>{t('sch.trigger')}</span>
        <span>{triggerText(t, lane)}</span>
      </div>
      {upstream !== null && (
        <div className="dmp-tip-row">
          <span>{t('sch.waitsFor')}</span>
          <span>
            {upstream.kind === 'job' ? t('sch.kindJob') : t('sch.kindWorker')} · {upstream.name}
          </span>
        </div>
      )}
      {lane.running && started !== null && (
        <div className="dmp-tip-row">
          <span>{t('sch.running')}</span>
          <span>
            {fill(t('sch.runningSince'), {
              time: formatClock(started),
              span: formatSpan(Math.max(0, now - started)),
            })}
          </span>
        </div>
      )}
      <div className="dmp-tip-row">
        <span>{t('sch.nextRuns')}</span>
        <span>
          {next.length > 0 ? next.map((ts) => formatWhen(ts, now, t)).join(' · ') : t('sch.noNext')}
          {tip.count !== undefined && tip.count > 1 ? ` · ${fill(t('sch.pointCount'), { count: tip.count })}` : ''}
        </span>
      </div>
      <div className="dmp-tip-row">
        <span>{t('sch.lastRun')}</span>
        <span>{last}</span>
      </div>
      {lane.lastNote !== null && lane.lastNote !== '' && runs.length === 0 && (
        <div className="dmp-tip-note">
          <span>{t('sch.note')}</span>
          <span>{lane.lastNote}</span>
        </div>
      )}
      {lane.problems.length > 0 && (
        <div className="dmp-tip-problem">
          <AlertTriangle size={11} strokeWidth={1.8} aria-hidden="true" />
          <span>{t('sch.problems')}：{lane.problems.join('；')}</span>
        </div>
      )}
      <div className="dmp-tip-actions">
        <button
          type="button"
          className="dmp-tip-action"
          onClick={() => requestPanelTab('relation', tip.lane.key)}
        >
          {t('sch.openRelation')}
        </button>
        <button
          type="button"
          className="dmp-tip-action"
          onClick={() => {
            requestPanelTab(tip.lane.kind === 'worker' ? 'workers' : 'script-tasks', tip.lane.key)
            onLeave()
          }}
        >
          {tip.lane.kind === 'worker' ? t('sch.openWorker') : t('sch.openJob')}
        </button>
      </div>
    </InfoTip>
  )
}

function chainAnchor(chain: ScheduleChain, now: number, start: number, end: number): number | null {
  const future = chain.root.points.find((ts) => ts > now && ts >= start && ts <= end)
  if (future !== undefined) return future
  if (chain.root.nextAt !== null && chain.root.nextAt > now && chain.root.nextAt <= end) {
    return chain.root.nextAt
  }
  // 没有可预测的下一次时不要拿 now 当锚点：否则新建的等待链会一直贴着
  // 时间轴移动，看起来像“下一次就在现在”。
  return null
}

function avatarKey(lane: ScheduleLane): string {
  return `${lane.workspace}\u0000${lane.name}`
}

function workspaceName(workspace: string): string {
  const parts = workspace.split('/').filter((part) => part !== '')
  return parts[parts.length - 1] ?? workspace
}

interface AxisProps {
  width: number
  start: number
  end: number
  ticks: readonly number[]
  days: readonly DaySegment[]
  now: number
  showNow: boolean
}

function Axis({ width, start, end, ticks, days, now, showNow }: AxisProps) {
  const xOf = (ts: number): number => positionOf(ts, start, end, width)
  const nowX = Math.max(3, Math.min(width - 3, xOf(now)))
  const showSeconds = ticks.length > 1
    ? (ticks[1] ?? 0) - (ticks[0] ?? 0) < 60_000
    : end - start < 60_000
  return (
    <div className="dmp-sch-axis-inner">
      <div className="dmp-sch-days">
        {days.map((day, index) => {
          const left = xOf(day.start)
          const dayWidth = xOf(day.end) - left
          if (dayWidth < 2) return null
          return (
            <div
              key={day.start}
              className={`dmp-sch-day${index > 0 ? ' is-new' : ''}`}
              style={{ left, width: dayWidth }}
            >
              {dayWidth >= 48 && (
                <span className="dmp-sch-day-label">
                  {day.label}
                  {day.weekday !== '' && <span className="dmp-sch-weekday">{day.weekday}</span>}
                </span>
              )}
            </div>
          )
        })}
      </div>
      <div className="dmp-sch-hours">
        {ticks.map((ts) => {
          const x = xOf(ts)
          if (x < 18 || x > width - 18) return null
          return <span key={ts} className="dmp-sch-hour" style={{ left: x }}>{formatClock(ts, showSeconds)}</span>
        })}
      </div>
      {showNow && <span className="dmp-sch-axis-now" style={{ left: nowX }} aria-hidden="true" />}
    </div>
  )
}

async function loadSide<Row>(client: SideClient<Row>): Promise<SideSnapshot<Row>> {
  const [jobs, status] = await Promise.allSettled([client.jobs(), client.status()])
  return {
    jobs: jobs.status === 'fulfilled' ? jobs.value : [],
    running: status.status === 'fulfilled' ? runningMap(status.value.running) : new Map(),
    error: jobs.status === 'rejected' ? messageOf(jobs.reason) : null,
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? `{${name}}`))
}

function runTriggerLabel(t: SectionProps['t'], trigger: string | null): string {
  if (trigger === null || trigger === '') return '—'
  return triggerLabel(t, trigger)
}

function clampView(view: { start: number; end: number }, left: number): { start: number; end: number } {
  if (view.start >= left) return view
  const span = view.end - view.start
  return { start: left, end: left + span }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
