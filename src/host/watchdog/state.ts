/**
 * 工作区级调度状态：`<workspace>/.lemon/runtime/jobs/state.json`。
 *
 * 只保存重新识别不出、且必须跨宿主重启保留的东西：
 * 每个 job 的上次运行信息、触发器状态和还在跑的进程。
 * 启停状态只认 job.yml 里的 enabled，这里不保存运行时停用清单。
 */

import { join } from 'node:path'

import type { WatchdogRunTrigger } from '../../shared/watchdog.ts'
import { isJobSignal, type JobSignal } from '../../shared/trigger.ts'
import { markStateBroken, readStateFile, writeStateFile } from '../state-file.ts'
import { normalizeTriggerState } from '../triggers/state.ts'
import type { TriggerState } from './triggers/types.ts'

export interface ActiveRun {
  runId: string
  pid: number | null
  startedAt: string
  log: string
  /** 这轮跑的超时时间；没有它的旧状态按「只看 pid」处理。 */
  timeoutMs: number | null
}

export interface WatchdogJobState {
  lastRunAt: string | null
  lastRunId: string | null
  lastTrigger: WatchdogRunTrigger | null
  lastLog: string | null
  /** 触发层状态：签名、已消费版本和事件型的 pending。 */
  trigger: TriggerState | null
  lastOutcome: 'success' | 'failure' | 'timeout' | 'error' | 'interrupted' | null
  /** 上次成功运行时脚本声明的业务信号；旧状态没有这个字段。 */
  lastSignal: JobSignal | null
  lastNote: string | null
  lastDurationMs: number | null
  /** 还在跑的进程；宿主重启后靠它避免同一任务被重复拉起。 */
  active: ActiveRun | null
}

export interface WatchdogState {
  schema: 1
  jobs: Record<string, WatchdogJobState>
}

export function emptyJobState(): WatchdogJobState {
  return {
    lastRunAt: null,
    lastRunId: null,
    lastTrigger: null,
    lastLog: null,
    trigger: null,
    lastOutcome: null,
    lastSignal: null,
    lastNote: null,
    lastDurationMs: null,
    active: null,
  }
}

export function emptyState(): WatchdogState {
  return { schema: 1, jobs: {} }
}

export function stateFile(runtimeDir: string): string {
  return join(runtimeDir, 'state.json')
}

export function readState(runtimeDir: string): WatchdogState {
  const file = stateFile(runtimeDir)
  const parsed = readStateFile(file)
  if (parsed.missing) return emptyState()
  const raw = parsed.value
  if (!isRecord(raw) || raw.schema !== 1) {
    markStateBroken(file)
    return emptyState()
  }
  const state = emptyState()
  // 旧版本会写 disabled；现在启停只认 job.yml，读到时直接忽略。
  if (isRecord(raw.jobs)) {
    for (const [name, value] of Object.entries(raw.jobs)) {
      if (isRecord(value)) state.jobs[name] = normalizeJobState(value)
    }
  }
  return state
}

export function writeState(runtimeDir: string, state: WatchdogState): void {
  writeStateFile(stateFile(runtimeDir), state)
}

function normalizeJobState(raw: Record<string, unknown>): WatchdogJobState {
  const state = emptyJobState()
  if (typeof raw.lastRunAt === 'string') state.lastRunAt = raw.lastRunAt
  if (typeof raw.lastRunId === 'string') state.lastRunId = raw.lastRunId
  if (isRunTrigger(raw.lastTrigger)) state.lastTrigger = raw.lastTrigger
  if (typeof raw.lastLog === 'string') state.lastLog = raw.lastLog
  state.trigger = normalizeTriggerState(raw.trigger, raw.lastMinute)
  if (
    raw.lastOutcome === 'success' ||
    raw.lastOutcome === 'failure' ||
    raw.lastOutcome === 'timeout' ||
    raw.lastOutcome === 'error' ||
    raw.lastOutcome === 'interrupted'
  ) {
    state.lastOutcome = raw.lastOutcome
  }
  if (typeof raw.lastNote === 'string') state.lastNote = raw.lastNote
  if (isJobSignal(raw.lastSignal)) state.lastSignal = raw.lastSignal
  if (typeof raw.lastDurationMs === 'number' && Number.isFinite(raw.lastDurationMs)) {
    state.lastDurationMs = raw.lastDurationMs
  }
  if (
    isRecord(raw.active) &&
    typeof raw.active.runId === 'string' &&
    typeof raw.active.startedAt === 'string' &&
    typeof raw.active.log === 'string'
  ) {
    state.active = {
      runId: raw.active.runId,
      timeoutMs: typeof raw.active.timeoutMs === 'number' ? raw.active.timeoutMs : null,
      pid: typeof raw.active.pid === 'number' ? raw.active.pid : null,
      startedAt: raw.active.startedAt,
      log: raw.active.log,
    }
  }
  return state
}

function isRunTrigger(value: unknown): value is WatchdogRunTrigger {
  return (
    value === 'cron' ||
    value === 'manual' ||
    value === 'file-change' ||
    value === 'worker-done' ||
    value === 'job-done'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
