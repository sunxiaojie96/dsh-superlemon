/**
 * job-done：等某个脚本 job 的下一次完成。
 *
 * 事实源是 watchdog 的 ledger（append-only，每条带 runId/outcome/exitCode/ts），
 * 不依赖 state 的“最新一次”，所以同一 tick 内完成多次也不会丢中间记录。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { isJobSignal, type JobDoneCondition, type JobOutcome, type JobSignal } from '../../shared/trigger.ts'
import type { JobDoneTrigger, TriggerDriver, TriggerObservation, TriggerState } from './types.ts'

const POLL_MS = 5_000
const READ_LIMIT = 200
const OUTCOMES: readonly JobOutcome[] = ['success', 'failure', 'timeout', 'error', 'interrupted']

export interface JobCompletion {
  job: string
  runId: string
  ts: string
  outcome: JobOutcome
  exitCode: number | null
  signal: string | null
  /** 脚本声明的业务信号；只有成功运行才可能有值。 */
  jobSignal: JobSignal | null
}

/** 判断一次完成是否满足 job-done 的 on 条件；多个条件之间是“或”。 */
export function matchesJobDone(
  conditions: readonly JobDoneCondition[],
  run: Pick<JobCompletion, 'outcome' | 'jobSignal'>,
): boolean {
  return conditions.some((condition) => {
    if (condition === 'any') return true
    if (condition === 'unsuccessful') return run.outcome !== 'success'
    if (condition === 'ready' || condition === 'idle') {
      return run.outcome === 'success' && run.jobSignal === condition
    }
    return run.outcome === condition
  })
}

export const jobDoneDriver: TriggerDriver = {
  kind: 'job-done',
  consumeOnObserve: false,

  signature(trigger): string {
    const value = trigger as JobDoneTrigger
    return `job-done:${value.after}:${[...value.on].sort().join('|')}`
  },

  prime(trigger, state, now): boolean {
    if (state.delivered !== null) return false
    const value = trigger as JobDoneTrigger
    const latest = readJobCompletions(value.runtimeDir, value.after, 1)[0]
    state.delivered = latest?.runId ?? ''
    state.deliveredAt = latest?.ts ?? now.toISOString()
    state.pending = null
    return true
  },

  observe(trigger, state, now): TriggerObservation {
    const value = trigger as JobDoneTrigger
    const runs = readJobCompletions(value.runtimeDir, value.after, READ_LIMIT)
    if (runs.length === 0) return { signal: null, stateChanged: false }

    const fresh = newJobCompletions(runs, state.delivered, state.deliveredAt)
    if (fresh.length === 0) return { signal: null, stateChanged: false }

    const match = fresh.find((run) => matchesJobDone(value.on, run))
    if (match === undefined) {
      // 看到了不匹配的完成，也要推进水位，否则后面永远卡在这一条上。
      state.delivered = fresh[0]?.runId ?? state.delivered
      state.deliveredAt = fresh[0]?.ts ?? state.deliveredAt
      state.pending = null
      return { signal: null, stateChanged: true }
    }

    state.pending = { version: match.runId, since: now.toISOString() }
    return {
      signal: {
        kind: 'job-done',
        stream: `job:${value.after}`,
        version: match.runId,
        at: now,
        detail: `job ${value.after} ${match.outcome}${match.jobSignal === null ? '' : ` ${match.jobSignal}`}`,
        path: join(value.runtimeDir, 'ledger', 'jobs'),
        upstreamRunId: match.runId,
        job: {
          name: value.after,
          runId: match.runId,
          outcome: match.outcome,
          signal: match.jobSignal,
        },
      },
      stateChanged: true,
    }
  },

  nextWake(_trigger, _state, now): Date | null {
    return new Date(now.getTime() + POLL_MS)
  },

  describe(trigger): string {
    const value = trigger as JobDoneTrigger
    return `job ${value.after}（${value.on.join(' / ')}）`
  },
}

/** 读某个 job 最近的完成记录，最新的在前。坏行跳过，读不到目录返回空。 */
export function readJobCompletions(runtimeDir: string, job: string, limit = READ_LIMIT): JobCompletion[] {
  const dir = join(runtimeDir, 'ledger', 'jobs')
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  const files = names.filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort().reverse()
  const result: JobCompletion[] = []
  for (const name of files) {
    let text: string
    try {
      text = readFileSync(join(dir, name), 'utf8')
    } catch {
      continue
    }
    const lines = text.split('\n')
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]
      if (line === undefined || line.trim() === '') continue
      let raw: unknown
      try {
        raw = JSON.parse(line) as unknown
      } catch {
        continue
      }
      const entry = normalizeCompletion(raw, job)
      if (entry === null) continue
      result.push(entry)
      if (result.length >= limit) return result
    }
  }
  return result
}

function normalizeCompletion(raw: unknown, job: string): JobCompletion | null {
  if (typeof raw !== 'object' || raw === null) return null
  const value = raw as Record<string, unknown>
  if (value.kind !== 'script' || value.job !== job) return null
  if (typeof value.runId !== 'string' || value.runId === '') return null
  if (typeof value.ts !== 'string' || !Number.isFinite(Date.parse(value.ts))) return null
  if (typeof value.outcome !== 'string' || !OUTCOMES.includes(value.outcome as JobOutcome)) return null
  return {
    job,
    runId: value.runId,
    ts: value.ts,
    outcome: value.outcome as JobOutcome,
    exitCode: typeof value.exitCode === 'number' ? value.exitCode : null,
    signal: typeof value.signal === 'string' ? value.signal : null,
    jobSignal: isJobSignal(value.jobSignal) ? value.jobSignal : null,
  }
}

/** 找出 delivered 之后的新完成；delivered 找不到时用 deliveredAt 兜底。 */
export function newJobCompletions(
  runs: readonly JobCompletion[],
  delivered: string | null,
  deliveredAt: string | null,
): JobCompletion[] {
  if (delivered !== null && delivered !== '') {
    const index = runs.findIndex((run) => run.runId === delivered)
    if (index >= 0) return runs.slice(0, index)
  }
  if (deliveredAt !== null) {
    const since = Date.parse(deliveredAt)
    if (Number.isFinite(since)) return runs.filter((run) => Date.parse(run.ts) > since)
  }
  return []
}
