import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseTrigger } from '../src/host/triggers/parse.ts'
import { commitTriggerState } from '../src/host/triggers/registry.ts'
import { selfWakeDriver } from '../src/host/triggers/self-wake.ts'
import { normalizeTriggerState } from '../src/host/triggers/state.ts'
import type { SelfWakePlan, TriggerState } from '../src/host/triggers/types.ts'
import type { WorkerRunRecord } from '../src/shared/worker.ts'

function state(wake: SelfWakePlan): TriggerState {
  return { signature: 'self-wake', delivered: null, deliveredAt: null, pending: null, wake }
}

function record(runId: string, ts: string, outcome: WorkerRunRecord['outcome']): WorkerRunRecord {
  return {
    v: 1,
    runId,
    ts,
    trigger: 'cron',
    outcome,
    durationMs: 10,
    sessionId: 's',
    text: 'ok',
    reply: 'ok',
    note: '',
    usage: null,
    model: null,
    deliverables: [],
    truncated: false,
  }
}

function workerDirWith(runs: WorkerRunRecord[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-self-wake-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'runs.jsonl'), runs.map((run) => JSON.stringify(run)).join('\n') + '\n')
  return dir
}

test('self-wake：解析只允许 Worker，脚本任务拒绝', () => {
  const workerProblems: string[] = []
  const trigger = parseTrigger({ trigger: 'self-wake' }, workerProblems, '/tmp/ws', '.lemon', new Date(), {
    allowSelfWake: true,
  })
  assert.equal(trigger.kind, 'self-wake')
  assert.deepEqual(workerProblems, [])

  const watchdogProblems: string[] = []
  const rejected = parseTrigger({ trigger: 'self-wake' }, watchdogProblems, '/tmp/ws', '.lemon')
  assert.equal(rejected.kind, 'cron')
  assert.ok(watchdogProblems.some((problem) => problem.includes('self-wake')))
})

test('self-wake：延迟计划到点才产信号，消费后清空计划', () => {
  const plan: SelfWakePlan = { mode: 'delay', at: '2026-12-08T10:00:00.000Z', reason: '等报告' }
  const trigger = { kind: 'self-wake' as const }
  const before = selfWakeDriver.observe(trigger, state(plan), new Date('2026-12-08T09:59:59.000Z'))
  assert.equal(before.signal, null)

  const due = selfWakeDriver.observe(trigger, state(plan), new Date('2026-12-08T10:00:01.000Z'))
  assert.equal(due.signal?.version, `delay:${plan.at}`)
  assert.equal(due.signal?.kind, 'self-wake')
  assert.equal(due.signal?.reason, '等报告')
  assert.deepEqual(due.signal?.selfWake, { mode: 'delay', scheduledAt: plan.at })

  const next = state(plan)
  commitTriggerState(next, due.signal!, new Date('2026-12-08T10:00:01.000Z'))
  assert.equal(next.wake, null)
  assert.equal(next.pending, null)
})

test('self-wake：等上游 Worker 只认基线之后且匹配 on 的新运行', () => {
  const baseline = record('run-1', '2026-12-08T09:00:00.000Z', 'success')
  const dir = workerDirWith([baseline])
  const plan: SelfWakePlan = {
    mode: 'worker',
    after: 'upstream',
    on: 'success',
    workerDir: dir,
    baseline: baseline.runId,
    baselineTs: baseline.ts,
    setAt: '2026-12-08T09:01:00.000Z',
    expiresAt: '2026-12-09T09:01:00.000Z',
    reason: '等上游完成',
  }
  assert.equal(selfWakeDriver.observe({ kind: 'self-wake' }, state(plan), new Date()).signal, null)

  const failed = record('run-2', '2026-12-08T09:02:00.000Z', 'failure')
  const succeeded = record('run-3', '2026-12-08T09:03:00.000Z', 'success')
  writeFileSync(join(dir, 'runs.jsonl'), [baseline, failed, succeeded].map((run) => JSON.stringify(run)).join('\n') + '\n')

  const observation = selfWakeDriver.observe({ kind: 'self-wake' }, state(plan), new Date('2026-12-08T09:04:00.000Z'))
  assert.equal(observation.signal?.version, 'run-3')
  assert.equal(observation.signal?.upstreamRunId, 'run-3')
  assert.equal(observation.signal?.stream, 'self-wake:worker:upstream')
  assert.equal(observation.signal?.reason, '等上游完成')
  assert.deepEqual(observation.signal?.selfWake, {
    mode: 'worker',
    after: 'upstream',
    outcome: 'success',
  })
  assert.ok(observation.stateChanged)
})

test('self-wake：state 归一化保留合法计划，过期计划由 driver 清掉', () => {
  const plan: SelfWakePlan = { mode: 'delay', at: '2026-12-08T10:00:00.000Z', reason: '' }
  const normalized = normalizeTriggerState({
    signature: 'self-wake',
    delivered: null,
    deliveredAt: null,
    pending: null,
    wake: plan,
  })
  assert.deepEqual(normalized?.wake, plan)

  const expired: SelfWakePlan = {
    mode: 'worker',
    after: 'upstream',
    on: 'success',
    workerDir: '/tmp/nope',
    baseline: '',
    baselineTs: null,
    setAt: '2026-12-08T09:00:00.000Z',
    expiresAt: '2026-12-08T09:10:00.000Z',
    reason: '',
  }
  const stateExpired = state(expired)
  const observation = selfWakeDriver.observe({ kind: 'self-wake' }, stateExpired, new Date('2026-12-08T09:11:00.000Z'))
  assert.equal(observation.signal, null)
  assert.equal(stateExpired.wake, null)
  assert.ok(observation.stateChanged)
})
