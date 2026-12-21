/**
 * self-wake：Worker 在运行时给自己安排下一次唤醒。
 *
 * 计划存在 TriggerState.wake 里（由 Worker 工具写入），这里只负责“到点没有”
 * 和“上游 Worker 有没有匹配的新运行”。计划是一次性的，启动成功后才清除。
 */

import { join } from 'node:path'

import type { WorkerRunRecord } from '../../shared/worker.ts'
import { readRunRecords } from '../worker/runs.ts'
import { matchesWorkerOutcome, newWorkerRuns } from './worker-done.ts'
import type {
  SelfWakePlan,
  SelfWakeWorkerPlan,
  TriggerDriver,
  TriggerObservation,
  TriggerState,
} from './types.ts'

const POLL_MS = 5_000

export const selfWakeDriver: TriggerDriver = {
  kind: 'self-wake',
  consumeOnObserve: false,

  signature(): string {
    return 'self-wake'
  },

  prime(): boolean {
    // 创建时没有计划是正常状态；第一次计划由工具写入。
    return false
  },

  observe(_trigger, state, now): TriggerObservation {
    const plan = state.wake
    if (plan === null || plan === undefined) return { signal: null, stateChanged: false }

    if (plan.mode === 'delay') {
      const at = Date.parse(plan.at)
      if (!Number.isFinite(at)) {
        state.wake = null
        state.pending = null
        return { signal: null, stateChanged: true }
      }
      if (now.getTime() < at) return { signal: null, stateChanged: false }
      return {
        signal: {
          kind: 'self-wake',
          stream: 'self-wake:timer',
          version: `delay:${plan.at}`,
          at: now,
          detail: plan.reason === '' ? `self-wake ${plan.at}` : plan.reason,
          reason: plan.reason,
          selfWake: { mode: 'delay', scheduledAt: plan.at },
        },
        stateChanged: false,
      }
    }

    const expiresAt = Date.parse(plan.expiresAt)
    if (!Number.isFinite(expiresAt) || now.getTime() >= expiresAt) {
      state.wake = null
      state.pending = null
      return { signal: null, stateChanged: true }
    }

    const runs = readRunRecords(plan.workerDir, 200).runs
    const fresh = newWorkerRuns(runs, {
      delivered: plan.baseline === '' ? '' : plan.baseline,
      deliveredAt: plan.baselineTs ?? plan.setAt,
    })
    if (fresh.length === 0) return { signal: null, stateChanged: false }

    const match = fresh.find((run) => matchesWorkerOutcome(run, plan.on))
    if (match === undefined) return { signal: null, stateChanged: false }

    state.pending = { version: match.runId, since: now.toISOString() }
    return {
      signal: {
        kind: 'self-wake',
        stream: `self-wake:worker:${plan.after}`,
        version: match.runId,
        at: now,
        detail: plan.reason === '' ? `worker ${plan.after} ${match.outcome}` : plan.reason,
        path: join(plan.workerDir, 'runs.jsonl'),
        upstreamRunId: match.runId,
        reason: plan.reason,
        selfWake: { mode: 'worker', after: plan.after, outcome: match.outcome },
      },
      stateChanged: true,
    }
  },

  nextWake(_trigger, state, now): Date | null {
    const plan = state.wake
    if (plan === null || plan === undefined) return null
    if (plan.mode === 'delay') {
      const at = Date.parse(plan.at)
      return Number.isFinite(at) ? new Date(at) : null
    }
    return new Date(now.getTime() + POLL_MS)
  },

  describe(): string {
    return 'self-wake'
  },
}

/** 给 UI/工具用的人类可读计划说明。 */
export function describeSelfWakePlan(plan: SelfWakePlan): string {
  if (plan.mode === 'delay') return `在 ${plan.at} 唤醒`
  return `等 ${plan.after} 完成（${plan.on}）`
}

/** 类型收窄：self-wake 的 worker 计划。 */
export function isWorkerPlan(plan: SelfWakePlan): plan is SelfWakeWorkerPlan {
  return plan.mode === 'worker'
}

/** 测试/状态归一化用的最小校验。 */
export function isWorkerRunRecord(value: unknown): value is WorkerRunRecord {
  return typeof value === 'object' && value !== null && typeof (value as { runId?: unknown }).runId === 'string'
}
