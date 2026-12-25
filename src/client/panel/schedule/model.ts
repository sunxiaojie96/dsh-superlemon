/**
 * 调度泳道的纯数据层：把 job / Worker 行整理成一条泳道。
 *
 * 时间轴只展示未来 24 小时，但保留最近半小时作为“刚刚发生过”的上下文。
 * cron 使用和宿主同一套 croner（paused），只算时间，不启动定时器。
 */

import { Cron } from 'croner'
import type { TriggerKind } from '../../../shared/trigger.ts'
import type { WatchdogJobRow, WatchdogRunRow } from '../../../shared/watchdog.ts'
import type { WorkerRow, WorkerRunRecord, WorkerSelfWakeView } from '../../../shared/worker.ts'
import { upstreamTriggerText } from '../trigger/labels.ts'

export type Translate = (key: string) => string
export type ScheduleKind = 'job' | 'worker'
export type ScheduleTone = 'running' | 'ok' | 'fail' | 'timeout' | 'interrupted' | 'warn' | 'muted' | 'idle'

export interface ScheduleLane {
  key: string
  kind: ScheduleKind
  name: string
  workspace: string
  enabled: boolean
  running: boolean
  /** 本次运行的开始时间；状态里拿不到时为 null。 */
  startedAt: string | null
  trigger: TriggerKind
  schedule: string
  filePath: string | null
  workerDoneAfter: string | null
  jobDoneAfter: string | null
  wake: WorkerSelfWakeView | null
  problems: readonly string[]
  tone: ScheduleTone
  nextAt: number | null
  lastAt: number | null
  lastOutcome: string | null
  /** job 成功时脚本抛出的业务信号；没有或非 job 时为 null。 */
  lastSignal: string | null
  lastDurationMs: number | null
  lastNote: string | null
  /** 等待触发的上游；没有上游时为 null。 */
  upstream: ScheduleUpstream | null
  /** 上游触发条件（success / failure / any；job-done 可能是逗号串）。 */
  upstreamOn: string | null
  /** 窗口内的执行时间点；已按密度采样。 */
  points: readonly number[]
  /** 过去的执行记录，按开始时间升序。 */
  runs: readonly ScheduleRun[]
}

export interface ScheduleRun {
  /**
   * 单条历史记录的唯一键。runId 只标识一次运行，同一次运行可能留下多条终态
   * 记录（例如先 interrupted 再 timeout），所以还要带上记录自身的字段。
   */
  key: string
  laneKey: string
  kind: ScheduleKind
  name: string
  workspace: string
  start: number
  end: number
  outcome: string
  durationMs: number | null
  trigger: string | null
  triggerKey: string | null
  triggerVersion: string | null
  note: string | null
  log: string | null
  runId: string
}

export interface ScheduleUpstream {
  kind: ScheduleKind
  name: string
}

export interface BuildLanesInput {
  jobs: readonly WatchdogJobRow[]
  workers: readonly WorkerRow[]
  jobRunning: ReadonlyMap<string, string>
  workerRunning: ReadonlyMap<string, string>
  workspaceRoot?: string | undefined
  windowStart: number
  windowEnd: number
  /** job / Worker 的历史记录，key 为 `${workspace}\u0000${name}`。 */
  jobHistory?: ReadonlyMap<string, readonly WatchdogRunRow[]> | undefined
  workerHistory?: ReadonlyMap<string, readonly WorkerRunRecord[]> | undefined
}

export interface ScheduleRunningRow {
  workspace: string
  name: string
  startedAt: string
}

export interface ScheduleWindow {
  start: number
  end: number
}

export interface DaySegment {
  start: number
  end: number
  label: string
  weekday: string
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MAX_POINTS = 56
const MAX_CRON_STEPS = 2000

/** 默认窗口从当前时间前 30 分钟开始，向后 24 小时。 */
export function scheduleWindow(anchor: number): ScheduleWindow {
  const start = anchor - 30 * MINUTE
  return { start, end: start + DAY }
}

export function runningMap(rows: readonly ScheduleRunningRow[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const row of rows) map.set(`${row.workspace}\u0000${row.name}`, row.startedAt)
  return map
}

export function buildLanes(input: BuildLanesInput): ScheduleLane[] {
  const lanes: ScheduleLane[] = []
  for (const row of input.jobs) {
    if (input.workspaceRoot !== undefined && row.workspace !== input.workspaceRoot) continue
    lanes.push(jobLane(row, input))
  }
  for (const row of input.workers) {
    if (input.workspaceRoot !== undefined && row.workspace !== input.workspaceRoot) continue
    lanes.push(workerLane(row, input))
  }
  return lanes.sort(compareLanes)
}

export interface ScheduleChain {
  key: string
  root: ScheduleLane
  members: readonly ScheduleLane[]
}

/**
 * 把“等待上游”的关系折叠成横向泳道：根在上游，下游按 BFS 排在后面。
 * 一个上游可能被多个下游等待；这里用同一个泳道把它们都收进来。
 */
export function buildChains(lanes: readonly ScheduleLane[]): ScheduleChain[] {
  const byKey = new Map(lanes.map((lane) => [lane.key, lane]))
  // 同工作区同名就算同一个上游：上游 kind 写错（作业等作业却写成 worker-done）
  // 或者上游被停用，都不该把链静默拆成两条泳道。
  const byName = new Map(lanes.map((lane) => [`${lane.workspace}\u0000${lane.name}`, lane]))
  const parent = new Map<string, string>()
  const children = new Map<string, ScheduleLane[]>()
  for (const lane of lanes) {
    const upstream = lane.upstream
    if (upstream === null) continue
    const name = `${lane.workspace}\u0000${upstream.name}`
    const target = byKey.get(`${upstream.kind}:${name}`) ?? byName.get(name)
    if (target === undefined || target.key === lane.key) continue
    parent.set(lane.key, target.key)
    const list = children.get(target.key) ?? []
    list.push(lane)
    children.set(target.key, list)
  }
  for (const list of children.values()) {
    list.sort((left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name))
  }

  const visited = new Set<string>()
  const walk = (root: ScheduleLane): ScheduleChain => {
    const members: ScheduleLane[] = []
    const queue: ScheduleLane[] = [root]
    while (queue.length > 0) {
      const lane = queue.shift()
      if (lane === undefined || visited.has(lane.key)) continue
      visited.add(lane.key)
      members.push(lane)
      queue.push(...(children.get(lane.key) ?? []))
    }
    return { key: root.key, root, members }
  }

  const chains: ScheduleChain[] = []
  const roots = lanes.filter((lane) => !parent.has(lane.key)).sort(compareLanes)
  for (const root of roots) {
    if (!visited.has(root.key)) chains.push(walk(root))
  }
  // 环形依赖没有根；从一个未访问节点开始，至少让每个节点都落进一条泳道。
  for (const lane of lanes) {
    if (!visited.has(lane.key)) chains.push(walk(lane))
  }
  return chains.sort((left, right) => compareLanes(left.root, right.root))
}

function jobLane(row: WatchdogJobRow, input: BuildLanesInput): ScheduleLane {
  const key = `${row.workspace}\u0000${row.name}`
  const startedAt = input.jobRunning.get(key) ?? null
  const running = startedAt !== null || row.running
  const nextAt = timeOf(row.nextRunAt)
  return {
    key: `job:${key}`,
    kind: 'job',
    name: row.name,
    workspace: row.workspace,
    enabled: row.enabled,
    running,
    startedAt,
    trigger: row.trigger,
    schedule: row.schedule,
    filePath: row.fileChange?.path ?? null,
    workerDoneAfter: row.workerDone?.after ?? null,
    jobDoneAfter: row.jobDone?.after ?? null,
    wake: null,
    problems: row.problems,
    tone: jobTone(row),
    nextAt,
    lastAt: timeOf(row.lastRunAt),
    lastOutcome: row.lastOutcome,
    lastSignal: row.lastSignal ?? null,
    lastDurationMs: row.lastDurationMs,
    lastNote: row.lastNote ?? null,
    upstream: row.workerDone != null
      ? { kind: 'worker', name: row.workerDone.after }
      : row.jobDone != null
        ? { kind: 'job', name: row.jobDone.after }
        : null,
    upstreamOn: row.workerDone != null
      ? row.workerDone.on
      : row.jobDone != null
        ? jobDoneOnText(row.jobDone)
        : null,
    points: pointsFor(row.trigger, row.schedule, nextAt, null, row.enabled, input.windowStart, input.windowEnd),
    runs: jobRunsFor(row, input),
  }
}

function workerLane(row: WorkerRow, input: BuildLanesInput): ScheduleLane {
  const key = `${row.workspace}\u0000${row.name}`
  const startedAt = input.workerRunning.get(key) ?? null
  const running = startedAt !== null || row.running
  const wakeAt = row.selfWake?.mode === 'delay' ? timeOf(row.selfWake.at) : null
  const nextAt = timeOf(row.nextRunAt) ?? wakeAt
  return {
    key: `worker:${key}`,
    kind: 'worker',
    name: row.name,
    workspace: row.workspace,
    enabled: row.enabled,
    running,
    startedAt,
    trigger: row.trigger,
    schedule: row.schedule,
    filePath: row.fileChange?.path ?? null,
    workerDoneAfter: row.workerDone?.after ?? null,
    jobDoneAfter: row.jobDone?.after ?? null,
    wake: row.selfWake,
    problems: row.problems,
    tone: workerTone(row),
    nextAt,
    lastAt: timeOf(row.lastRunAt),
    lastOutcome: row.lastOutcome,
    lastSignal: null,
    lastDurationMs: row.lastDurationMs,
    lastNote: row.lastNote ?? null,
    upstream: workerUpstream(row),
    upstreamOn: row.workerDone != null
      ? row.workerDone.on
      : row.jobDone != null
        ? jobDoneOnText(row.jobDone)
        : row.selfWake?.mode === 'worker'
          ? row.selfWake.on ?? 'success'
          : null,
    points: pointsFor(row.trigger, row.schedule, nextAt, row.selfWake, row.enabled, input.windowStart, input.windowEnd),
    runs: workerRunsFor(row, input),
  }
}

function jobRunsFor(row: WatchdogJobRow, input: BuildLanesInput): ScheduleRun[] {
  const laneKey = `job:${row.workspace}\u0000${row.name}`
  const entries = input.jobHistory?.get(`${row.workspace}\u0000${row.name}`) ?? []
  const keyFor = runKeyFor(laneKey)
  const runs: ScheduleRun[] = []
  for (const entry of entries) {
    const end = timeOf(entry.ts)
    if (end === null) continue
    const duration = Number.isFinite(entry.durationMs) ? Math.max(0, entry.durationMs) : 0
    const start = end - duration
    runs.push({
      key: keyFor(entry),
      laneKey,
      kind: 'job',
      name: row.name,
      workspace: row.workspace,
      start,
      end,
      outcome: entry.outcome,
      durationMs: entry.durationMs,
      trigger: entry.trigger,
      triggerKey: entry.triggerKey,
      triggerVersion: entry.triggerVersion,
      note: entry.note,
      log: entry.log,
      runId: entry.runId,
    })
  }
  return runs.sort((left, right) => left.start - right.start)
}

function workerRunsFor(row: WorkerRow, input: BuildLanesInput): ScheduleRun[] {
  const laneKey = `worker:${row.workspace}\u0000${row.name}`
  const entries = input.workerHistory?.get(`${row.workspace}\u0000${row.name}`) ?? []
  const keyFor = runKeyFor(laneKey)
  const runs: ScheduleRun[] = []
  for (const entry of entries) {
    const end = timeOf(entry.ts)
    if (end === null) continue
    const duration = typeof entry.durationMs === 'number' ? Math.max(0, entry.durationMs) : null
    const start = duration === null ? end : end - duration
    runs.push({
      key: keyFor(entry),
      laneKey,
      kind: 'worker',
      name: row.name,
      workspace: row.workspace,
      start,
      end,
      outcome: entry.outcome,
      durationMs: duration,
      trigger: entry.trigger,
      triggerKey: null,
      triggerVersion: null,
      note: entry.note,
      log: null,
      runId: entry.runId,
    })
  }
  return runs.sort((left, right) => left.start - right.start)
}

interface RunIdentity {
  runId: string
  ts: string
  outcome: string
}

/**
 * 给一条泳道里的历史记录分配唯一键。runId 不能单独当 key：同一次运行可能
 * 同时有 interrupted 和 timeout 两条终态记录。重复的 React key 会让旧卡片
 * 在节点移出视窗后继续残留，所以这里把记录自身字段也纳入键，并兜底区分
 * 完全相同的重复行。键只由记录内容和同键出现次数决定，不随缩放或时间变化。
 */
function runKeyFor(laneKey: string): (entry: RunIdentity) => string {
  const used = new Set<string>()
  return (entry) => {
    const base = `${laneKey}:${entry.runId}:${entry.ts}:${entry.outcome}`
    let key = base
    for (let occurrence = 2; used.has(key); occurrence += 1) key = `${base}:${occurrence}`
    used.add(key)
    return key
  }
}

/** job-done 的触发条件可能是单个或多个 outcome，统一成逗号串给视图看。 */
function jobDoneOnText(config: { on: readonly string[] | string }): string {
  return typeof config.on === 'string' ? config.on : config.on.join(',')
}

function workerUpstream(row: WorkerRow): ScheduleUpstream | null {
  if (row.workerDone != null) return { kind: 'worker', name: row.workerDone.after }
  if (row.jobDone != null) return { kind: 'job', name: row.jobDone.after }
  if (row.selfWake?.mode === 'worker' && row.selfWake.after !== null) {
    return { kind: 'worker', name: row.selfWake.after }
  }
  return null
}

function pointsFor(
  trigger: TriggerKind,
  schedule: string,
  nextAt: number | null,
  wake: WorkerSelfWakeView | null,
  enabled: boolean,
  start: number,
  end: number,
): readonly number[] {
  if (!enabled) return []
  if (trigger === 'cron') {
    const listed = cronPoints(schedule, start, end)
    if (listed.length > 0) return listed
    // cron 解析失败时仍用宿主给的 nextRunAt 画一个点，避免整条泳道空白。
    return nextAt !== null && nextAt >= start && nextAt <= end ? [nextAt] : []
  }
  if (trigger === 'self-wake' && wake?.mode === 'delay' && wake.at !== null) {
    const at = timeOf(wake.at)
    return at !== null && at >= start && at <= end ? [at] : []
  }
  return []
}

function cronPoints(schedule: string, start: number, end: number): number[] {
  if (schedule.trim() === '') return []
  let cron: Cron
  try {
    cron = new Cron(schedule, { paused: true })
  } catch {
    return []
  }
  const points: number[] = []
  let cursor = new Date(start - 1000)
  for (let index = 0; index < MAX_CRON_STEPS; index += 1) {
    const next = cron.nextRun(cursor)
    if (next === null) break
    const ts = next.getTime()
    if (ts <= cursor.getTime() || ts > end) break
    points.push(ts)
    cursor = next
  }
  return points.length <= MAX_POINTS ? points : sample(points, MAX_POINTS)
}

/** 高频任务均匀采样，保留首尾，避免窗口里出现几百个点。 */
function sample(points: readonly number[], limit: number): number[] {
  const result: number[] = []
  const seen = new Set<number>()
  for (let index = 0; index < limit; index += 1) {
    const at = Math.round((index * (points.length - 1)) / (limit - 1))
    const value = points[at]
    if (value === undefined || seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

function compareLanes(left: ScheduleLane, right: ScheduleLane): number {
  // 只按"身份"排：启用的在前、Job 在 Worker 前、再按名字。
  // 绝不能把 running / nextAt 纳入排序——它们每分钟都在变，会让泳道在任务
  // 启动或到点时上下跳。
  if (left.enabled !== right.enabled) return left.enabled ? -1 : 1
  if (left.kind !== right.kind) return left.kind === 'job' ? -1 : 1
  return left.name.localeCompare(right.name)
}

function jobTone(row: WatchdogJobRow): ScheduleTone {
  if (row.problems.length > 0) return 'warn'
  if (!row.enabled) return 'muted'
  if (row.running) return 'running'
  if (row.lastOutcome === 'failure' || row.lastOutcome === 'timeout' || row.lastOutcome === 'error' || row.lastOutcome === 'interrupted') return 'fail'
  if (row.lastOutcome === 'success') return 'ok'
  return 'idle'
}

function workerTone(row: WorkerRow): ScheduleTone {
  if (row.problems.length > 0) return 'warn'
  if (!row.enabled) return 'muted'
  if (row.running) return 'running'
  if (row.lastOutcome === 'success') return 'ok'
  if (row.lastOutcome === 'question') return 'warn'
  if (row.lastOutcome === 'failure' || row.lastOutcome === 'timeout' || row.lastOutcome === 'error' || row.lastOutcome === 'interrupted') return 'fail'
  if (row.lastOutcome === 'no_work') return 'muted'
  return 'idle'
}

export function timeOf(iso: string | null | undefined): number | null {
  if (iso === null || iso === undefined || iso === '') return null
  const value = Date.parse(iso)
  return Number.isNaN(value) ? null : value
}

export function positionOf(ts: number, start: number, end: number, width: number): number {
  if (width <= 0 || end <= start) return 0
  return ((ts - start) / (end - start)) * width
}

export function daySegments(start: number, end: number): DaySegment[] {
  const segments: DaySegment[] = []
  let cursor = start
  while (cursor < end) {
    const midnight = new Date(cursor)
    midnight.setHours(24, 0, 0, 0)
    const segmentEnd = Math.min(end, midnight.getTime())
    if (segmentEnd <= cursor) break
    segments.push({
      start: cursor,
      end: segmentEnd,
      label: formatDay(cursor),
      weekday: formatWeekday(cursor),
    })
    cursor = segmentEnd
  }
  return segments
}

export function timeTicks(start: number, end: number, width: number): number[] {
  const span = end - start
  if (span <= 0 || width <= 0) return []
  const pxPerHour = width / (span / HOUR)
  const steps = [
    SECOND,
    2 * SECOND,
    5 * SECOND,
    10 * SECOND,
    15 * SECOND,
    30 * SECOND,
    MINUTE,
    2 * MINUTE,
    5 * MINUTE,
    10 * MINUTE,
    15 * MINUTE,
    30 * MINUTE,
    HOUR,
    2 * HOUR,
    3 * HOUR,
    4 * HOUR,
    6 * HOUR,
    8 * HOUR,
    12 * HOUR,
  ]
  const stepMs = steps.find((step) => (step / HOUR) * pxPerHour >= 64) ?? 12 * HOUR
  const first = Math.ceil(start / stepMs) * stepMs
  const ticks: number[] = []
  for (let cursor = first; cursor < end; cursor += stepMs) ticks.push(cursor)
  return ticks
}

/** 当前可见时间跨度，用于缩放档位显示；秒级也在窄窗口里可读。 */
export function formatSpan(spanMs: number): string {
  const totalSeconds = Math.max(1, Math.round(spanMs / SECOND))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`
  if (minutes > 0) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export interface PointCluster {
  /** 代表点：单点就是本身，聚合时取首尾中点。 */
  at: number
  first: number
  last: number
  count: number
  next: boolean
}

export interface PointLabel {
  at: number
  left: number
  width: number
  text: string
  next: boolean
}

/**
 * 按像素间距把相邻执行点合并；缩得越远阈值越大，避免高频 cron 糊成一条线。
 * 同时限制一个簇的最大像素跨度，避免整个 24 小时被并成一个点。
 */
function bucketPx(width: number): number {
  // 像素桶宽随可用宽度变化，但不按“缩放档位”跳变；历史柱和未来点共用同一把尺子。
  return Math.max(22, Math.min(36, width / 30))
}

export function clusterPoints(
  points: readonly number[],
  start: number,
  end: number,
  width: number,
  now: number,
  span: number,
): PointCluster[] {
  if (width <= 0 || points.length === 0) return []
  const threshold = bucketPx(width)
  const maxClusterPx = 96
  const nextTs = points.find((ts) => ts > now)
  const groups: Array<{ first: number; last: number; count: number }> = []
  let current: { first: number; last: number; count: number } | null = null
  for (const ts of points) {
    const x = positionOf(ts, start, end, width)
    if (current === null) {
      current = { first: ts, last: ts, count: 1 }
      continue
    }
    const firstX = positionOf(current.first, start, end, width)
    const lastX = positionOf(current.last, start, end, width)
    if (x - lastX <= threshold && x - firstX <= maxClusterPx) {
      current.last = ts
      current.count += 1
    } else {
      groups.push(current)
      current = { first: ts, last: ts, count: 1 }
    }
  }
  if (current !== null) groups.push(current)
  return groups.map((group) => ({
    at: Math.round((group.first + group.last) / 2),
    first: group.first,
    last: group.last,
    count: group.count,
    next: nextTs !== undefined && group.first <= nextTs && nextTs <= group.last,
  }))
}

export interface RunCluster {
  runs: ScheduleRun[]
  left: number
  width: number
  start: number
  end: number
  count: number
}

/**
 * 过去运行按时间轴比例落位，宽度就是实际持续时间在屏幕上的像素宽度；
 * 缩小时相邻运行会落进同一个像素桶，合成一个带计数的簇，避免单个
 * worker 的历史把泳道撑成很多条 track。放大后间距拉开，自然恢复 1:1。
 */
/** 画一条最短可见柱子的宽度；它只影响渲染，不参与“是否并行”的判断。 */
export const PAST_MIN_WIDTH = 3
const PAST_BUCKET_MAX = 96

/**
 * 过去运行按时间轴比例落位，左右边界就是真实起止时间，宽度不虚增。
 * 缩小时挤在一起的运行合成一个桶：桶的左右边界仍是首尾两条运行的
 * 真实时间，中间不再逐条画；放大到看得清时自动恢复 1:1。
 */
export function clusterRuns(
  runs: readonly ScheduleRun[],
  start: number,
  end: number,
  width: number,
): RunCluster[] {
  if (width <= 0 || end <= start) return []
  const clusters: RunCluster[] = []
  for (const run of runs
    .filter((item) => item.end >= start && item.start <= end)
    .sort((left, right) => left.start - right.start)) {
    const left = positionOf(Math.max(start, run.start), start, end, width)
    const right = positionOf(Math.min(end, run.end), start, end, width)
    const current = clusters[clusters.length - 1]
    if (
      current !== undefined
      && left - current.left <= bucketPx(width)
      && right - current.left <= PAST_BUCKET_MAX
    ) {
      current.runs.push(run)
      current.count += 1
      current.width = Math.max(current.width, right - current.left)
      current.start = Math.min(current.start, run.start)
      current.end = Math.max(current.end, run.end)
      continue
    }
    clusters.push({
      runs: [run],
      left,
      width: Math.max(0, right - left),
      start: run.start,
      end: run.end,
      count: 1,
    })
  }
  return clusters
}

/** 当前可见泳道里最早的一条历史开始时间；没有历史时为 null。 */
export function oldestRunAt(lanes: readonly ScheduleLane[]): number | null {
  let oldest: number | null = null
  for (const lane of lanes) {
    if (!lane.enabled) continue
    for (const run of lane.runs) {
      if (oldest === null || run.start < oldest) oldest = run.start
    }
  }
  return oldest
}

export function outcomeTone(outcome: string): ScheduleTone {
  if (outcome === 'success' || outcome === 'done') return 'ok'
  if (outcome === 'question') return 'warn'
  if (outcome === 'timeout') return 'timeout'
  if (outcome === 'interrupted') return 'interrupted'
  if (outcome === 'failure' || outcome === 'error') return 'fail'
  if (outcome === 'no_work') return 'muted'
  return 'idle'
}

/** 历史卡片/提示里的耗时：秒级也要能读出来。 */
export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  const totalMinutes = Math.round(ms / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours === 0) return `${minutes}m`
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`
}

export function formatRunRange(run: ScheduleRun): string {
  return `${formatDayTime(run.start)} → ${formatClock(run.end)}`
}

/**
 * 只在放大到 12 小时以内时给下一个执行点一个短时间标签；名字已经在行标题上，
 * 不再在每个点上重复，避免高频 cron 把轨道铺满。
 */
export function pointLabels(
  clusters: readonly PointCluster[],
  start: number,
  end: number,
  width: number,
  span: number,
): PointLabel[] {
  if (width <= 0 || span > 12 * HOUR) return []
  const cluster = clusters.find((item) => item.next)
  if (!cluster) return []
  const text = cluster.count > 1 ? `×${cluster.count}` : formatClock(cluster.at, span < HOUR)
  const textWidth = Math.min(72, Math.max(30, text.length * 6 + 12))
  const x = positionOf(cluster.at, start, end, width)
  let left = x + 8
  if (left + textWidth > width - 2) left = x - 8 - textWidth
  if (left < 2 || left + textWidth > width - 2) return []
  return [{ at: cluster.at, left, width: textWidth, text, next: cluster.next }]
}

export function formatClock(ts: number, seconds = false): string {
  const date = new Date(ts)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}${seconds ? `:${pad(date.getSeconds())}` : ''}`
}

/** 运行结果的统一说法；时间轴和关系图共用。 */
export function outcomeLabel(t: Translate, outcome: string): string {
  if (outcome === 'success') return t('sch.outcomeSuccess')
  if (outcome === 'failure') return t('sch.outcomeFailure')
  if (outcome === 'timeout') return t('sch.outcomeTimeout')
  if (outcome === 'error') return t('sch.outcomeError')
  if (outcome === 'interrupted') return t('sch.outcomeInterrupted')
  if (outcome === 'question') return t('sch.outcomeQuestion')
  if (outcome === 'no_work') return t('sch.outcomeNoWork')
  return outcome === '' ? '—' : outcome
}

/** job 成功时的业务信号；没有信号返回空串。 */
export function jobSignalLabel(t: Translate, signal: string | null): string {
  if (signal === 'ready') return t('sch.outcomeReady')
  if (signal === 'idle') return t('sch.outcomeIdle')
  return ''
}

export function formatWhen(ts: number, now: number, t: Translate): string {
  const date = new Date(ts)
  const base = new Date(now)
  const clock = formatClock(ts)
  const sameDay = date.getFullYear() === base.getFullYear()
    && date.getMonth() === base.getMonth()
    && date.getDate() === base.getDate()
  if (sameDay) return `${t('sch.today')} ${clock}`
  const tomorrow = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1)
  const isTomorrow = date.getFullYear() === tomorrow.getFullYear()
    && date.getMonth() === tomorrow.getMonth()
    && date.getDate() === tomorrow.getDate()
  if (isTomorrow) return `${t('sch.tomorrow')} ${clock}`
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}

export function formatHour(ts: number): string {
  const date = new Date(ts)
  return `${pad(date.getHours())}:00`
}

export function formatDay(ts: number): string {
  const date = new Date(ts)
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function formatDayTime(ts: number): string {
  return `${formatDay(ts)} ${formatClock(ts)}`
}

export function formatRange(start: number, end: number, seconds = false): string {
  return `${formatDay(start)} ${formatClock(start, seconds)} → ${formatDay(end)} ${formatClock(end, seconds)}`
}

export function formatWeekday(ts: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(new Date(ts))
  } catch {
    return ''
  }
}

export function formatPointTitle(ts: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts))
  } catch {
    return new Date(ts).toLocaleString()
  }
}

export function nextText(t: Translate, lane: ScheduleLane, now: number): string {
  if (!lane.enabled) return t('sch.disabled')
  if (lane.running) return t('sch.running')
  if (lane.nextAt !== null) {
    return lane.nextAt <= now ? t('sch.soon') : formatNext(t, lane.nextAt, now)
  }
  if (lane.kind === 'worker' && lane.trigger === 'self-wake' && lane.wake?.mode === 'idle') {
    return t('sch.wakeIdle')
  }
  return lane.trigger === 'cron' ? '—' : t('sch.waiting')
}

function formatNext(t: Translate, ts: number, now: number): string {
  const day = startOfDay(ts)
  const today = startOfDay(now)
  const diff = Math.round((day - today) / DAY)
  const clock = formatClock(ts)
  if (diff === 0) return `${t('sch.today')} ${clock}`
  if (diff === 1) return `${t('sch.tomorrow')} ${clock}`
  return `${formatDay(ts)} ${clock}`
}

export function triggerText(t: Translate, lane: ScheduleLane): string {
  if (lane.trigger === 'cron') {
    return lane.schedule.trim() === '' ? t('sch.manual') : `cron ${lane.schedule}`
  }
  if (lane.trigger === 'file-change') return fill(t('sch.watchPath'), { path: lane.filePath ?? '—' })
  if (lane.trigger === 'worker-done') {
    return upstreamTriggerText(t, 'worker', lane.workerDoneAfter ?? '—', lane.upstreamOn)
  }
  if (lane.trigger === 'job-done') {
    return upstreamTriggerText(t, 'job', lane.jobDoneAfter ?? '—', lane.upstreamOn)
  }
  if (lane.wake?.mode === 'delay' && lane.wake.at !== null) {
    const at = timeOf(lane.wake.at)
    return at === null ? t('sch.selfWake') : fill(t('sch.selfWakeAt'), { time: formatClock(at) })
  }
  if (lane.wake?.mode === 'worker' && lane.wake.after !== null) {
    return fill(t('sch.selfWakeAfter'), { name: lane.wake.after })
  }
  return t('sch.selfWake')
}

function startOfDay(ts: number): number {
  const date = new Date(ts)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? `{${name}}`))
}
