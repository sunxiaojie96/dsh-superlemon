/**
 * worker-done：上游 Worker 写出一条新的运行记录后触发。
 *
 * 不依赖 WorkerService 的内存事件：Worker 的结果落在 runs.jsonl，宿主重启后仍然
 * 能判断哪条记录处理过。首次看到目标时只记基线，不补跑历史；之后只处理基线之后
 * 的记录，按 on 过滤结果。
 */

import { join } from 'node:path'

import { readRunRecords } from '../worker/runs.ts'
import type { WorkerRunRecord } from '../../shared/worker.ts'
import type { Trigger, TriggerDriver, TriggerObservation, TriggerState, WorkerDoneTrigger } from './types.ts'

const POLL_MS = 5_000

export const workerDoneDriver: TriggerDriver = {
  kind: 'worker-done',
  consumeOnObserve: false,

  signature(trigger: Trigger): string {
    return trigger.kind === 'worker-done' ? `worker-done:${trigger.after}:${trigger.on}` : 'worker-done'
  },

  prime(trigger: Trigger, state: TriggerState): boolean {
    if (trigger.kind !== 'worker-done') return false
    if (state.delivered !== null) return false
    const latest = readWorkerRuns(trigger)[0]
    // delivered='' 表示“已经建过空基线”，之后出现的第一条运行记录要触发。
    state.delivered = latest?.runId ?? ''
    state.deliveredAt = latest?.ts ?? null
    state.pending = null
    return true
  },

  observe(trigger: Trigger, state, now): TriggerObservation {
    if (trigger.kind !== 'worker-done') return { signal: null, stateChanged: false }
    if (state.delivered === null) {
      const latest = readWorkerRuns(trigger)[0]
      state.delivered = latest?.runId ?? ''
      state.deliveredAt = latest?.ts ?? null
      state.pending = null
      return { signal: null, stateChanged: true }
    }
    const runs = readWorkerRuns(trigger)
    const fresh = newWorkerRuns(runs, state)
    if (fresh.length === 0) return { signal: null, stateChanged: false }

    const match = fresh.find((run) => matchesWorkerOutcome(run, trigger.on))
    if (match === undefined) {
      // 不关心的结果也消费掉，避免它们在下一轮反复出现。
      const latest = fresh[0] as WorkerRunRecord
      state.delivered = latest.runId
      state.deliveredAt = now.toISOString()
      state.pending = null
      return { signal: null, stateChanged: true }
    }

    state.pending = { version: match.runId, since: now.toISOString() }
    return {
      signal: {
        kind: 'worker-done',
        stream: trigger.after,
        version: match.runId,
        at: now,
        detail: `worker ${trigger.after} ${match.outcome}`,
        path: join(trigger.workerDir, 'runs.jsonl'),
        upstreamRunId: match.runId,
      },
      stateChanged: true,
    }
  },

  nextWake(_trigger: Trigger, _state, now: Date): Date {
    return new Date(now.getTime() + POLL_MS)
  },

  describe(trigger: Trigger): string {
    return trigger.kind === 'worker-done' ? `worker ${trigger.after} ${trigger.on}` : 'worker-done'
  },
}

export function readWorkerRuns(trigger: WorkerDoneTrigger): WorkerRunRecord[] {
  return readRunRecords(trigger.workerDir, 200).runs
}

/** 按 delivered 找新记录；delivered='' 表示空基线，所有记录都是新的。 */
export function newWorkerRuns(runs: readonly WorkerRunRecord[], state: { delivered: string | null; deliveredAt: string | null }): WorkerRunRecord[] {
  if (state.delivered === '') return [...runs]
  if (state.delivered === null) return []
  const index = runs.findIndex((run) => run.runId === state.delivered)
  if (index >= 0) return runs.slice(0, index)
  if (state.deliveredAt === null) return []
  const since = Date.parse(state.deliveredAt)
  if (!Number.isFinite(since)) return []
  return runs.filter((run) => {
    const at = Date.parse(run.ts)
    return Number.isFinite(at) && at > since
  })
}

export function matchesWorkerOutcome(run: WorkerRunRecord, on: WorkerDoneTrigger['on']): boolean {
  if (on === 'any') return true
  if (on === 'success') return run.outcome === 'success' || run.outcome === 'no_work'
  return run.outcome === 'failure' || run.outcome === 'timeout' || run.outcome === 'error' || run.outcome === 'interrupted'
}
