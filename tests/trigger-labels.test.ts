import test from 'node:test'
import assert from 'node:assert/strict'

import { triggerEn, triggerZh } from '../src/client/panel/i18n/trigger.ts'
import { buildGraph, relationEdgeLabel } from '../src/client/panel/relation/model.ts'
import { buildLanes, triggerText } from '../src/client/panel/schedule/model.ts'
import {
  runTriggerLabel,
  triggerLabel,
  upstreamTriggerText,
  upstreamWaitingText,
} from '../src/client/panel/trigger/labels.ts'
import { nextRunText, workerTriggerText } from '../src/client/panel/worker/model/format.ts'
import type { WatchdogJobRow } from '../src/shared/watchdog.ts'
import type { WorkerRow } from '../src/shared/worker.ts'

const WS = '/tmp/trigger-labels-test'
const WINDOW_START = Date.parse('2026-12-17T03:00:00.000Z')
const WINDOW_END = WINDOW_START + 48 * 60 * 60 * 1000

const zh = (key: string): string => triggerZh[key] ?? key
const en = (key: string): string => triggerEn[key] ?? key

function worker(overrides: Partial<WorkerRow> = {}): WorkerRow {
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
    ...overrides,
  }
}

function job(overrides: Partial<WatchdogJobRow> = {}): WatchdogJobRow {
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
    ...overrides,
  }
}

test('上游触发文案带名称和条件，中英文一致', () => {
  assert.equal(
    upstreamTriggerText(zh, 'job', 'build', 'ready,idle'),
    '上游 Job「build」· 可继续或无事可做时触发',
  )
  assert.equal(
    upstreamTriggerText(zh, 'worker', 'digest', 'success'),
    '上游 Worker「digest」· 成功时触发',
  )
  assert.equal(
    upstreamTriggerText(en, 'job', 'build', 'ready,idle'),
    'upstream job "build" · ready or idle',
  )
  assert.equal(
    upstreamTriggerText(en, 'worker', 'digest', 'success'),
    'upstream worker "digest" · succeeded',
  )
  assert.equal(
    upstreamTriggerText(zh, 'job', 'build', null),
    '上游 Job「build」· 完成时触发',
  )
})

test('等待上游文案带条件，没有条件时不拼残缺句子', () => {
  assert.equal(
    upstreamWaitingText(zh, 'job', 'build', 'ready,idle'),
    '等待上游 Job「build」完成（可继续或无事可做）',
  )
  assert.equal(
    upstreamWaitingText(zh, 'worker', 'digest', 'failure'),
    '等待上游 Worker「digest」完成（失败）',
  )
  assert.equal(
    upstreamWaitingText(en, 'job', 'build', 'ready,idle'),
    'Waiting for upstream job "build" to finish (ready or idle)',
  )
  assert.equal(
    upstreamWaitingText(zh, 'job', 'build', ''),
    '等待上游 Job「build」完成',
  )
})

test('Worker 卡片和详情显示上游名称与触发条件', () => {
  const jobDone = worker({
    trigger: 'job-done',
    jobDone: { after: 'build', on: ['ready', 'idle'] },
  })
  assert.equal(workerTriggerText(zh, jobDone), '上游 Job「build」· 可继续或无事可做时触发')
  assert.equal(nextRunText(zh, jobDone), '等待上游 Job「build」完成（可继续或无事可做）')

  const workerDone = worker({
    trigger: 'worker-done',
    workerDone: { after: 'digest', on: 'success' },
  })
  assert.equal(workerTriggerText(zh, workerDone), '上游 Worker「digest」· 成功时触发')
  assert.equal(nextRunText(zh, workerDone), '等待上游 Worker「digest」完成（成功）')
})

test('调度面板的上游触发文案带条件', () => {
  const lanes = buildLanes({
    jobs: [job({ name: 'build', trigger: 'job-done', jobDone: { after: 'prepare', on: ['ready', 'idle'] } })],
    workers: [
      worker({ name: 'digest', trigger: 'worker-done', workerDone: { after: 'collect', on: 'success' } }),
    ],
    jobRunning: new Map(),
    workerRunning: new Map(),
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
  })
  const jobLane = lanes.find((lane) => lane.kind === 'job')
  const workerLane = lanes.find((lane) => lane.kind === 'worker')
  assert.ok(jobLane !== undefined)
  assert.ok(workerLane !== undefined)
  assert.equal(triggerText(zh, jobLane), '上游 Job「prepare」· 可继续或无事可做时触发')
  assert.equal(triggerText(zh, workerLane), '上游 Worker「collect」· 成功时触发')
})

test('运行记录显示实际触发条件，旧记录退回泛化触发方式', () => {
  assert.equal(
    runTriggerLabel(zh, 'job-done', 'build', 'ready'),
    '上游 Job「build」· 可继续时触发',
  )
  assert.equal(
    runTriggerLabel(zh, 'worker-done', 'digest', 'success'),
    '上游 Worker「digest」· 成功时触发',
  )
  assert.equal(runTriggerLabel(zh, 'job-done', undefined, undefined), 'job 执行')
  assert.equal(runTriggerLabel(zh, 'worker-done', '', ''), 'worker 执行')
  assert.equal(runTriggerLabel(zh, 'cron', undefined, undefined), '定时')
  assert.equal(triggerLabel(zh, 'job-done', 'error'), 'job 执行错误')
})

test('关系图的连线与节点提示使用同一套上游触发文案', () => {
  const lanes = buildLanes({
    jobs: [
      job({ name: 'source' }),
      job({ name: 'build', trigger: 'job-done', jobDone: { after: 'source', on: ['ready', 'idle'] } }),
      job({ name: 'broken', trigger: 'job-done', jobDone: { after: 'missing-upstream', on: ['ready'] } }),
    ],
    workers: [
      worker({ name: 'digest', trigger: 'worker-done', workerDone: { after: 'source', on: 'success' } }),
    ],
    jobRunning: new Map(),
    workerRunning: new Map(),
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
  })
  const graph = buildGraph(lanes)
  const edgeTo = (name: string) => graph.edges.find(
    (edge) => graph.nodes.some((node) => node.key === edge.to && node.lane.name === name),
  )
  const buildEdge = edgeTo('build')
  const digestEdge = edgeTo('digest')
  const brokenEdge = edgeTo('broken')
  assert.ok(buildEdge !== undefined)
  assert.ok(digestEdge !== undefined)
  assert.ok(brokenEdge !== undefined)
  assert.equal(relationEdgeLabel(zh, graph, buildEdge), '上游 Job「source」· 可继续或无事可做时触发')
  assert.equal(relationEdgeLabel(zh, graph, digestEdge), '上游 Worker「source」· 成功时触发')
  assert.equal(relationEdgeLabel(zh, graph, brokenEdge), '上游 Job「missing-upstream」· 可继续时触发')
})
