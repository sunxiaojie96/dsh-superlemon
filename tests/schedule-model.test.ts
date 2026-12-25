import test from 'node:test'
import assert from 'node:assert/strict'

import { buildLanes } from '../src/client/panel/schedule/model.ts'
import type { WatchdogJobRow, WatchdogRunRow } from '../src/shared/watchdog.ts'
import type { WorkerRow, WorkerRunRecord } from '../src/shared/worker.ts'

const WS = '/tmp/schedule-model-test'
const WINDOW_START = Date.parse('2026-12-17T03:00:00.000Z')
const WINDOW_END = WINDOW_START + 48 * 60 * 60 * 1000

function worker(): WorkerRow {
  return {
    workspace: WS,
    name: 'demo-worker',
    description: '',
    avatar: 'worker.svg',
    avatarFile: null,
    trigger: 'cron',
    schedule: '0 0 * * *',
    workerDone: null,
    jobDone: null,
    fileChange: null,
    selfWake: null,
    conversation: {
      reuse: false,
      maxAgeHours: null,
      maxRuns: null,
      onFailure: 'reuse',
      sessionId: null,
      startedAt: null,
      runs: 0,
      expired: false,
      nextAction: 'new',
      resetOnNextRun: false,
    },
    enabled: true,
    runnable: true,
    problems: [],
    space: 'autonomous',
    sessionWorkspace: 'auto',
    sessionWorkspaceName: '',
    permission: 'workspace-write',
    memory: 'read',
    timeoutMinutes: 30,
    maxRunsPerDay: 0,
    agentPreset: '',
    model: null,
    nextRunAt: null,
    lastRunAt: null,
    lastOutcome: null,
    lastNote: null,
    lastDurationMs: null,
    running: false,
  }
}

function workerRun(overrides: Partial<WorkerRunRecord>): WorkerRunRecord {
  return {
    v: 1,
    runId: 'run-1',
    ts: '2026-12-17T03:12:49.281Z',
    trigger: 'cron',
    outcome: 'interrupted',
    durationMs: null,
    sessionId: 'session-1',
    text: '',
    reply: '',
    note: '',
    usage: null,
    model: null,
    truncated: false,
    ...overrides,
  }
}

function job(): WatchdogJobRow {
  return {
    workspace: WS,
    name: 'demo-job',
    description: '',
    trigger: 'cron',
    schedule: '0 0 * * *',
    fileChange: null,
    workerDone: null,
    jobDone: null,
    command: 'true',
    timeoutMinutes: 30,
    enabled: true,
    runnable: true,
    problems: [],
    nextRunAt: null,
    lastRunAt: null,
    lastOutcome: null,
    lastNote: null,
    lastLog: null,
    lastDurationMs: null,
    running: false,
  }
}

function jobRun(overrides: Partial<WatchdogRunRow>): WatchdogRunRow {
  return {
    ts: '2026-12-17T03:12:49.281Z',
    workspace: WS,
    job: 'demo-job',
    runId: 'run-1',
    trigger: 'cron',
    triggerKey: null,
    triggerVersion: null,
    outcome: 'interrupted',
    durationMs: 0,
    exitCode: null,
    signal: null,
    log: '',
    note: null,
    ...overrides,
  }
}

function lanesFor(workerRuns: readonly WorkerRunRecord[], jobRuns: readonly WatchdogRunRow[] = []) {
  return buildLanes({
    jobs: [job()],
    workers: [worker()],
    jobRunning: new Map(),
    workerRunning: new Map(),
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    jobHistory: new Map([[`${WS}\u0000demo-job`, jobRuns]]),
    workerHistory: new Map([[`${WS}\u0000demo-worker`, workerRuns]]),
  })
}

test('同一次 Worker 运行留下的中断和超时记录不会共用 key', () => {
  const interrupted = workerRun({})
  const timeout = workerRun({
    ts: '2026-12-17T03:12:49.287Z',
    outcome: 'timeout',
    durationMs: 343_111,
  })
  const workerLane = lanesFor([interrupted, timeout]).find((lane) => lane.kind === 'worker')
  assert.ok(workerLane !== undefined)
  assert.deepEqual(workerLane.runs.map((run) => run.outcome), ['timeout', 'interrupted'])
  assert.equal(workerLane.runs[0]?.runId, workerLane.runs[1]?.runId)
  assert.equal(new Set(workerLane.runs.map((run) => run.key)).size, 2)
})

test('历史记录的 key 不随视窗、刷新和新增记录变化', () => {
  const interrupted = workerRun({})
  const timeout = workerRun({
    ts: '2026-12-17T03:12:49.287Z',
    outcome: 'timeout',
    durationMs: 343_111,
  })
  const canceled = workerRun({
    runId: 'run-2',
    ts: '2026-12-17T03:35:12.922Z',
    outcome: 'canceled',
    durationMs: 603_626,
  })
  const before = lanesFor([interrupted, timeout]).find((lane) => lane.kind === 'worker')
  assert.ok(before !== undefined)
  const zoomed = buildLanes({
    jobs: [],
    workers: [worker()],
    jobRunning: new Map(),
    workerRunning: new Map(),
    windowStart: Date.parse('2026-12-17T03:12:00.000Z'),
    windowEnd: Date.parse('2026-12-17T03:13:00.000Z'),
    workerHistory: new Map([[`${WS}\u0000demo-worker`, [interrupted, timeout]]]),
  }).find((lane) => lane.kind === 'worker')
  const after = lanesFor([canceled, interrupted, timeout]).find((lane) => lane.kind === 'worker')
  assert.ok(zoomed !== undefined && after !== undefined)
  const identity = (run: { end: number; outcome: string; key: string }): string => `${run.end}:${run.outcome}`
  const zoomedKeys = new Map(zoomed.runs.map((run) => [identity(run), run.key]))
  const refreshedKeys = new Map(after.runs.map((run) => [identity(run), run.key]))
  assert.deepEqual(zoomedKeys, new Map(before.runs.map((run) => [identity(run), run.key])))
  for (const [record, key] of zoomedKeys) assert.equal(refreshedKeys.get(record), key)
  assert.equal(new Set(after.runs.map((run) => run.key)).size, 3)
})

test('完全相同的重复历史行也会分到不同的 key，job 的重复 runId 同理', () => {
  const duplicate = workerRun({ outcome: 'timeout', durationMs: 5_000 })
  const workerLane = lanesFor([duplicate, duplicate]).find((lane) => lane.kind === 'worker')
  assert.ok(workerLane !== undefined)
  assert.equal(workerLane.runs.length, 2)
  assert.equal(new Set(workerLane.runs.map((run) => run.key)).size, 2)

  const jobLane = lanesFor([], [
    jobRun({ outcome: 'timeout', durationMs: 5_000 }),
    jobRun({ outcome: 'interrupted', durationMs: 0 }),
  ]).find((lane) => lane.kind === 'job')
  assert.ok(jobLane !== undefined)
  assert.equal(jobLane.runs.length, 2)
  assert.equal(jobLane.runs[0]?.runId, jobLane.runs[1]?.runId)
  assert.equal(new Set(jobLane.runs.map((run) => run.key)).size, 2)
})

test('job 泳道保留业务信号，下游 job-done 条件原样带出', () => {
  const lanes = buildLanes({
    jobs: [
      { ...job(), lastOutcome: 'success', lastSignal: 'ready' },
      {
        ...job(),
        name: 'after-ready',
        trigger: 'job-done',
        jobDone: { after: 'demo-job', on: ['ready', 'idle'] },
      },
    ],
    workers: [],
    jobRunning: new Map(),
    workerRunning: new Map(),
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
  })
  const producer = lanes.find((lane) => lane.name === 'demo-job')
  assert.equal(producer?.lastSignal, 'ready')
  const consumer = lanes.find((lane) => lane.name === 'after-ready')
  assert.equal(consumer?.lastSignal, null)
  assert.equal(consumer?.upstreamOn, 'ready,idle')
  assert.deepEqual(consumer?.upstream, { kind: 'job', name: 'demo-job' })
})
