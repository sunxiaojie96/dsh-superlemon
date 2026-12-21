/**
 * 关系运行图的纯函数：边方向、断链/停用/自环/环的判定、分层与布局。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  assignLayers,
  buildGraph,
  layoutGraph,
  NODE_H,
  nodeWidth,
  type RelationIssue,
} from '../src/client/panel/relation/model.ts'
import type { ScheduleLane } from '../src/client/panel/schedule/model.ts'

const WS = '/ws'

function lane(
  kind: 'job' | 'worker',
  name: string,
  patch: Record<string, unknown> = {},
): ScheduleLane {
  const base = {
    key: `${kind}:${WS}\u0000${name}`,
    kind,
    name,
    workspace: WS,
    enabled: true,
    running: false,
    startedAt: null,
    trigger: 'cron',
    schedule: '* * * * *',
    filePath: null,
    workerDoneAfter: null,
    jobDoneAfter: null,
    wake: null,
    problems: [],
    tone: 'idle',
    nextAt: null,
    lastAt: null,
    lastOutcome: null,
    lastDurationMs: null,
    lastNote: null,
    upstream: null,
    upstreamOn: null,
    points: [],
    runs: [],
    ...patch,
  }
  return base as unknown as ScheduleLane
}

function waiting(
  kind: 'job' | 'worker',
  name: string,
  after: { kind: 'job' | 'worker'; name: string },
  patch: Record<string, unknown> = {},
): ScheduleLane {
  return lane(kind, name, {
    trigger: 'worker-done',
    schedule: '',
    workerDoneAfter: after.name,
    upstream: { kind: after.kind, name: after.name },
    upstreamOn: 'success',
    ...patch,
  })
}

function issueCodes(issues: readonly RelationIssue[]): string[] {
  return issues.map((issue) => issue.code).sort()
}

function nodeAt(lanes: readonly ScheduleLane[], key: string): { x: number; y: number; width: number } {
  const layout = layoutGraph(buildGraph(lanes))
  const found = layout.nodes.find((item) => item.node.key === key)
  assert.ok(found, `missing node ${key}`)
  return { x: found.x, y: found.y, width: found.width }
}

test('relation edges run upstream -> downstream', () => {
  const a = lane('worker', 'a')
  const b = waiting('worker', 'b', { kind: 'worker', name: 'a' })
  const graph = buildGraph([a, b])

  assert.equal(graph.edges.length, 1)
  assert.equal(graph.edges[0]?.from, a.key)
  assert.equal(graph.edges[0]?.to, b.key)
  assert.deepEqual(graph.out.get(a.key), [b.key])
  assert.deepEqual(graph.into.get(b.key), [a.key])
  assert.deepEqual(graph.orphans, [])
})

test('a dependent sits on the same row as its upstream', () => {
  const a = lane('worker', 'a')
  const odd = lane('worker', 'odd')
  const b = waiting('worker', 'b', { kind: 'worker', name: 'a' })

  const pa = nodeAt([a, b, odd], a.key)
  const pb = nodeAt([a, b, odd], b.key)
  assert.ok(pb.x > pa.x, '下游应在上游右侧')
  assert.equal(pb.y, pa.y, '下游应与上游同排')
})

test('missing upstream is an error on the dependent, not a phantom node', () => {
  const job = waiting('job', 'broken', { kind: 'worker', name: 'ghost' })
  const graph = buildGraph([job])

  assert.equal(graph.nodes.length, 1)
  assert.equal(graph.edges[0]?.missing, true)
  assert.ok(graph.edges[0]?.disabled === false)
  assert.ok(issueCodes(graph.issues).includes('missing'))
  assert.equal(graph.issues[0]?.key, job.key)
  assert.deepEqual(graph.orphans.map((node) => node.key), [job.key])
  assert.equal(graph.relationCount, 1)
})

test('disabled upstream is a warning and still connected', () => {
  const sleeping = lane('worker', 'sleeping', { enabled: false })
  const waiter = waiting('job', 'waits', { kind: 'worker', name: 'sleeping' })
  const graph = buildGraph([sleeping, waiter])

  assert.equal(graph.edges[0]?.disabled, true)
  const issue = graph.issues.find((item) => item.code === 'disabled')
  assert.equal(issue?.level, 'warning')
  assert.equal(issue?.key, waiter.key)
  assert.equal(issue?.upstreamKey, sleeping.key)
})

test('self reference is flagged', () => {
  const self = lane('worker', 'self-loop', {
    trigger: 'self-wake',
    schedule: '',
    wake: { mode: 'worker', at: null, after: 'self-loop', on: 'success', expiresAt: null, reason: null },
    upstream: { kind: 'worker', name: 'self-loop' },
  })
  const graph = buildGraph([self])

  assert.equal(graph.edges[0]?.from, self.key)
  assert.ok(issueCodes(graph.issues).includes('self'))
  assert.equal(graph.issues[0]?.level, 'error')
})

test('mutual waiting is reported as a cycle with a back edge', () => {
  const a = waiting('worker', 'a', { kind: 'worker', name: 'b' })
  const b = waiting('worker', 'b', { kind: 'worker', name: 'a' })
  const graph = buildGraph([a, b])

  const codes = issueCodes(graph.issues)
  assert.equal(codes.filter((code) => code === 'cycle').length, 2)
  assert.ok(graph.edges.some((edge) => edge.back), '环上应有一条回边')
  assert.equal(assignLayers(graph).length >= 1, true)
})

test('a chain of three lands on three layers', () => {
  const a = lane('worker', 'a')
  const b = waiting('worker', 'b', { kind: 'worker', name: 'a' })
  const c = waiting('worker', 'c', { kind: 'worker', name: 'b' })
  const graph = buildGraph([a, b, c])
  const layers = assignLayers(graph)

  assert.equal(layers.length, 3)
  assert.deepEqual(layers.map((layer) => layer.map((node) => node.lane.name)), [['a'], ['b'], ['c']])
  const pa = nodeAt([a, b, c], a.key)
  const pc = nodeAt([a, b, c], c.key)
  assert.ok(pc.x > pa.x)
  assert.equal(pc.y, pa.y)
})

test('lane problems are deduped when the node already has an edge problem', () => {
  const broken = waiting('job', 'broken', { kind: 'worker', name: 'ghost' }, {
    problems: ['上游「ghost」不存在，任务永远不会被触发'],
  })
  const graph = buildGraph([broken])

  assert.deepEqual(issueCodes(graph.issues), ['missing'], '只保留连线级问题')
})

test('lane problems alone are reported as lane issues', () => {
  const bad = lane('worker', 'bad', { problems: ['会话目录不存在'] })
  const graph = buildGraph([bad])

  assert.deepEqual(issueCodes(graph.issues), ['lane'])
  assert.equal(graph.issues[0]?.level, 'error')
  assert.equal(graph.issues[0]?.detail, '会话目录不存在')
})

test('layout keeps every node inside the canvas and sized like a pill', () => {
  const lanes = [
    lane('job', 'j1'),
    waiting('worker', 'w1', { kind: 'job', name: 'j1' }),
    waiting('job', 'j2', { kind: 'worker', name: 'w1' }),
    lane('worker', 'lonely', { problems: ['停用'] }),
  ]
  const layout = layoutGraph(buildGraph(lanes))

  assert.ok(layout.width > 0)
  assert.ok(layout.height > 0)
  for (const item of layout.nodes) {
    assert.equal(item.height, NODE_H)
    assert.ok(item.width >= 118 && item.width <= 230, `width ${item.width}`)
    assert.ok(item.x + item.width <= layout.width)
    assert.ok(item.y + item.height <= layout.height, '节点不能超出画布')
  }
  assert.equal(nodeWidth(lane('job', 'a')), 118)
  assert.ok(nodeWidth(lane('job', 'a'.repeat(40))) <= 230)
})
