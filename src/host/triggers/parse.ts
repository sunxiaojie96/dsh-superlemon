/**
 * 触发器解析：把 YAML 里的 trigger 和它专属的字段解析成 Trigger。
 *
 * 脚本任务和 Worker 共用；Worker 的 cron 允许空 schedule（仅手动运行），
 * 脚本任务要求 cron 必须写 schedule。
 */

import { join, resolve } from 'node:path'

import { JOB_SIGNALS, type JobDoneCondition, type JobOutcome, type TriggerKind } from '../../shared/trigger.ts'
import { nextCronTime, parseCron, type CronSchedule } from '../cron.ts'
import { isValidWorkerName, workersDir } from '../worker/workers.ts'
import type { FileChangeWatch, JobDoneTrigger, Trigger, WorkerDoneOn, WorkerDoneTrigger } from './types.ts'

export interface ParseTriggerOptions {
  /** 脚本任务默认 true；Worker 传 false，允许“只手动运行”的 cron。 */
  requireCronSchedule?: boolean
  /** self-wake 只用于 Worker；脚本任务默认拒绝。 */
  allowSelfWake?: boolean
  /** job-done 只用于 Worker；脚本任务默认拒绝。 */
  allowJobDone?: boolean
  /** Worker 的 watchdog runtime 目录；job-done 读 ledger 用。 */
  jobRuntimeDir?: string
}

const TRIGGER_KINDS: readonly TriggerKind[] = ['cron', 'file-change', 'worker-done', 'job-done', 'self-wake']
const SETTLE_DEFAULT_SECONDS = 60
const SETTLE_MAX_SECONDS = 3_600

/**
 * 读 job.yml 里的 trigger 和它专属的字段。
 * trigger 决定策略：cron 读 schedule，file-change 读 watch；另一个字段写了也不生效，
 * 不报错（用户可能先在两种触发之间切换）。
 */
export function parseTrigger(
  raw: Record<string, unknown>,
  problems: string[],
  workspace: string,
  memoryDir: string,
  now: Date = new Date(),
  options: ParseTriggerOptions = {},
): Trigger {
  const kind = readKind(raw, problems)
  if (kind === 'cron') {
    const required = options.requireCronSchedule ?? true
    const value = raw.schedule
    let schedule = ''
    if (value === undefined || value === null) {
      if (required) problems.push('schedule 必填')
    } else if (typeof value !== 'string') {
      problems.push('schedule 必须是字符串')
    } else {
      schedule = value.trim()
      if (schedule === '' && required) problems.push('schedule 必填')
    }
    let cron: CronSchedule | null = null
    if (schedule !== '') {
      try {
        cron = parseCron(schedule)
        // 语法合法但永远不会命中的表达式（如 2 月 30 日）在加载时就拦下，
        // 避免调度器在运行期抛错。
        nextCronTime(cron, now)
      } catch (error) {
        problems.push(`schedule 无效：${errorMessage(error)}`)
      }
    }
    return { kind: 'cron', schedule, cron }
  }

  if (kind === 'file-change') {
    // schedule 可以留着（切换 trigger 时不用删），file-change 下不解析也不报错。
    return { kind: 'file-change', watch: readWatch(raw.watch, workspace, problems) }
  }

  if (kind === 'self-wake') {
    if (options.allowSelfWake !== true) {
      problems.push('self-wake 只用于 Worker，脚本任务不支持')
      // 返回一个不可运行的占位，让 jobRunnable 因 problems 拒绝执行。
      return { kind: 'cron', schedule: '', cron: null }
    }
    // 没有静态配置：下一次唤醒由运行中的 Worker 工具写入状态。
    return { kind: 'self-wake' }
  }

  if (kind === 'job-done') {
    if (options.allowJobDone !== true) {
      problems.push('job-done 只用于 Worker，脚本任务不支持')
      return { kind: 'cron', schedule: '', cron: null }
    }
    return readJobDone(raw, options.jobRuntimeDir ?? '', problems)
  }

  return readWorkerDone(raw, workspace, memoryDir, problems)
}

function readJobDone(
  raw: Record<string, unknown>,
  runtimeDir: string,
  problems: string[],
): JobDoneTrigger {
  const block = raw.job_done
  if (block !== undefined && !isRecord(block)) {
    problems.push('job_done 必须是对象')
  }
  const source = isRecord(block) ? block : raw
  const rawAfter = readString(source, 'after', true, problems) ?? ''
  if (rawAfter !== '' && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(rawAfter)) {
    problems.push(`job_done.after 不是合法的 job 名：${rawAfter}`)
  }
  if (runtimeDir === '') problems.push('job-done 缺少 watchdog runtime 目录')
  return {
    kind: 'job-done',
    after: rawAfter,
    rawAfter,
    on: normalizeJobDoneOn(source.on, problems),
    runtimeDir,
  }
}

const ALL_JOB_OUTCOMES: readonly JobOutcome[] = ['success', 'failure', 'timeout', 'error', 'interrupted']
const UNSUCCESSFUL_JOB_OUTCOMES: readonly JobOutcome[] = ['failure', 'timeout', 'error', 'interrupted']

/**
 * 解析 job-done 的 on：单值或数组；unsuccessful/any 展开成精确结果，
 * ready/idle 保留为业务信号条件。多个条件之间是“或”。
 */
export function normalizeJobDoneOn(value: unknown, problems: string[]): JobDoneCondition[] {
  const values = value === undefined || value === null
    ? ['success']
    : typeof value === 'string'
      ? [value]
      : Array.isArray(value)
        ? value
        : []
  if (!Array.isArray(values) || values.length === 0) {
    problems.push('job_done.on 必须是结果字符串或数组')
    return ['success']
  }
  const result = new Set<JobDoneCondition>()
  for (const item of values) {
    if (typeof item !== 'string') {
      problems.push('job_done.on 的每一项必须是字符串')
      continue
    }
    if (item === 'any') return [...ALL_JOB_OUTCOMES]
    if (item === 'unsuccessful') {
      for (const outcome of UNSUCCESSFUL_JOB_OUTCOMES) result.add(outcome)
      continue
    }
    if (JOB_SIGNALS.includes(item as (typeof JOB_SIGNALS)[number])) {
      result.add(item as (typeof JOB_SIGNALS)[number])
      continue
    }
    if (ALL_JOB_OUTCOMES.includes(item as JobOutcome)) {
      result.add(item as JobOutcome)
      continue
    }
    problems.push(`job_done.on 不认识的条件：${item}（可用 success / failure / timeout / error / interrupted / ready / idle / unsuccessful / any）`)
  }
  return result.size === 0 ? ['success'] : [...result]
}

function readWorkerDone(
  raw: Record<string, unknown>,
  workspace: string,
  memoryDir: string,
  problems: string[],
): WorkerDoneTrigger {
  const block = raw.worker_done
  if (block !== undefined && !isRecord(block)) {
    problems.push('worker_done 必须是对象')
  }
  const source = isRecord(block) ? block : raw
  const rawAfter = readString(source, 'after', true, problems) ?? ''
  if (rawAfter !== '' && !isValidWorkerName(rawAfter)) {
    problems.push(`worker_done.after 不是合法的 Worker 名：${rawAfter}`)
  }
  const on = readOn(source, problems)
  return {
    kind: 'worker-done',
    after: rawAfter,
    on,
    workerDir: rawAfter === '' ? '' : join(workersDir(workspace, memoryDir), rawAfter),
    rawAfter,
  }
}

function readOn(raw: Record<string, unknown>, problems: string[]): WorkerDoneOn {
  const value = raw.on
  if (value === undefined || value === null) return 'success'
  if (value === 'success' || value === 'failure' || value === 'any') return value
  problems.push('worker_done.on 只能是 success / failure / any')
  return 'success'
}

function readWatch(raw: unknown, workspace: string, problems: string[]): FileChangeWatch {
  if (!isRecord(raw)) {
    problems.push('trigger 是 file-change 时必须配置 watch，且 watch 必须是对象')
    return emptyWatch()
  }
  const rawPath = readString(raw, 'path', true, problems) ?? ''
  const watch: FileChangeWatch = {
    path: rawPath === '' ? '' : resolve(workspace, rawPath),
    rawPath,
    recursive: readBool(raw, 'recursive', false, problems),
    patterns: readStringArray(raw, 'patterns', problems),
    ignore: readStringArray(raw, 'ignore', problems),
    settleSeconds: readSettle(raw, problems),
  }
  return watch
}

function emptyWatch(): FileChangeWatch {
  return {
    path: '',
    rawPath: '',
    recursive: false,
    patterns: [],
    ignore: [],
    settleSeconds: SETTLE_DEFAULT_SECONDS,
  }
}

function readSettle(raw: Record<string, unknown>, problems: string[]): number {
  const value = raw.settle_seconds
  if (value === undefined || value === null) return SETTLE_DEFAULT_SECONDS
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > SETTLE_MAX_SECONDS) {
    problems.push(`watch.settle_seconds 必须是 0 到 ${SETTLE_MAX_SECONDS} 之间的数字`)
    return SETTLE_DEFAULT_SECONDS
  }
  return Math.floor(value)
}

function readStringArray(
  raw: Record<string, unknown>,
  key: string,
  problems: string[],
): readonly string[] {
  const value = raw[key]
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    problems.push(`watch.${key} 必须是字符串数组`)
    return []
  }
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      problems.push(`watch.${key} 里的每一项都必须是非空字符串`)
      continue
    }
    const normalized = item.trim()
    if (!result.includes(normalized)) result.push(normalized)
  }
  return result
}

function readKind(raw: Record<string, unknown>, problems: string[]): TriggerKind {
  const value = raw.trigger
  if (value === undefined || value === null) return 'cron'
  if (typeof value !== 'string' || value.trim() === '') {
    problems.push('trigger 必须是非空字符串')
    return 'cron'
  }
  const kind = value.trim()
  if ((TRIGGER_KINDS as readonly string[]).includes(kind)) {
    return kind as TriggerKind
  }
  problems.push(`trigger 只能是 ${TRIGGER_KINDS.join(' / ')}，收到 ${kind}`)
  return 'cron'
}

function readString(
  raw: Record<string, unknown>,
  key: string,
  required: boolean,
  problems: string[],
): string | null {
  const value = raw[key]
  if (value === undefined || value === null) {
    if (required) problems.push(`${key} 必填`)
    return null
  }
  if (typeof value !== 'string' || value.trim() === '') {
    problems.push(`${key} 必须是非空字符串`)
    return null
  }
  return value.trim()
}

function readBool(raw: Record<string, unknown>, key: string, fallback: boolean, problems: string[]): boolean {
  const value = raw[key]
  if (value === undefined || value === null) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true
    if (normalized === 'false' || normalized === '0' || normalized === 'no') return false
  }
  problems.push(`watch.${key} 必须是布尔值`)
  return fallback
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
