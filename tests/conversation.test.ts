import assert from 'node:assert/strict'
import test from 'node:test'

import {
  conversationExpired,
  conversationView,
  isSessionHeld,
  planConversation,
  settleConversation,
  type WorkerConversationState,
} from '../src/host/worker/conversation.ts'
import { conversationFromInput, parseConversationConfig } from '../src/host/worker/workers.ts'
import { defaultWorkerConversation } from '../src/shared/worker.ts'
import type { WorkerConversationConfig } from '../src/shared/worker.ts'

const NOW = new Date('2026-12-09T12:00:00.000Z')

function config(patch: Partial<WorkerConversationConfig> = {}): WorkerConversationConfig {
  return { ...defaultWorkerConversation(), ...patch }
}

function state(patch: Partial<WorkerConversationState> = {}): WorkerConversationState {
  return { sessionId: 'worker-demo-run-1', startedAt: '2026-12-09T10:00:00.000Z', runs: 1, ...patch }
}

test('conversation：默认每次新建，缺少 state 时不复用', () => {
  const off = planConversation(config(), null, NOW)
  assert.equal(off.action, 'new')
  assert.equal(off.reason, 'off')
  const reuse = planConversation(config({ reuse: true }), null, NOW)
  assert.equal(reuse.action, 'new')
  assert.equal(reuse.reason, 'missing')
})

test('conversation：有效 state 且未超限时复用', () => {
  const plan = planConversation(config({ reuse: true, maxAgeHours: 24, maxRuns: 3 }), state(), NOW)
  assert.equal(plan.action, 'reuse')
  assert.equal(plan.sessionId, 'worker-demo-run-1')
})

test('conversation：已归档的会话不再复用', () => {
  const plan = planConversation(config({ reuse: true }), state(), NOW, true)
  assert.equal(plan.action, 'new')
  assert.equal(plan.reason, 'archived')
})

test('conversation：年龄上限从会话创建时间算', () => {
  assert.equal(conversationExpired(config({ reuse: true, maxAgeHours: 1 }), state(), NOW), true)
  assert.equal(conversationExpired(config({ reuse: true, maxAgeHours: 3 }), state(), NOW), false)
  assert.equal(conversationExpired(config({ reuse: true, maxAgeHours: null }), state(), NOW), false)
})

test('conversation：运行次数上限达到后换新', () => {
  const plan = planConversation(config({ reuse: true, maxRuns: 2 }), state({ runs: 2 }), NOW)
  assert.equal(plan.action, 'new')
  assert.equal(plan.reason, 'runs')
})

test('conversation：resetOnNextRun 优先于年龄/次数', () => {
  const plan = planConversation(
    config({ reuse: true, maxAgeHours: 24, maxRuns: 5 }),
    state({ resetOnNextRun: true }),
    NOW,
  )
  assert.equal(plan.action, 'new')
  assert.equal(plan.reason, 'reset')
})

test('conversation：坏时间戳当作需要新建', () => {
  const plan = planConversation(config({ reuse: true }), state({ startedAt: 'not-a-date' }), NOW)
  assert.equal(plan.action, 'new')
  assert.equal(plan.reason, 'invalid')
})

test('conversationView：展示下一次动作和是否过期', () => {
  const view = conversationView(config({ reuse: true, maxRuns: 2 }), state({ runs: 1 }), NOW)
  assert.equal(view.sessionId, 'worker-demo-run-1')
  assert.equal(view.expired, false)
  assert.equal(view.nextAction, 'reuse')
  assert.equal(view.runs, 1)
  const expired = conversationView(config({ reuse: true, maxRuns: 2 }), state({ runs: 2 }), NOW)
  assert.equal(expired.expired, true)
  assert.equal(expired.nextAction, 'new')
})

test('conversation：解析 YAML 对象并合并默认值', () => {
  const problems: string[] = []
  const parsed = parseConversationConfig({
    reuse: true,
    max_age_hours: 12,
    max_runs: 5,
    on_failure: 'fresh',
  }, problems)
  assert.deepEqual(problems, [])
  assert.deepEqual(parsed, { reuse: true, maxAgeHours: 12, maxRuns: 5, onFailure: 'fresh' })
})

test('conversation：非法配置进 problems，不抛异常', () => {
  const problems: string[] = []
  const parsed = parseConversationConfig({
    reuse: 'yes',
    max_age_hours: 0,
    max_runs: -1,
    on_failure: 'retry',
  }, problems)
  assert.deepEqual(parsed, defaultWorkerConversation())
  assert.ok(problems.some((item) => item.includes('conversation.reuse')))
  assert.ok(problems.some((item) => item.includes('conversation.max_age_hours')))
  assert.ok(problems.some((item) => item.includes('conversation.max_runs')))
  assert.ok(problems.some((item) => item.includes('conversation.on_failure')))
})

test('conversationFromInput：只覆盖传入字段', () => {
  const merged = conversationFromInput({ reuse: true, maxRuns: 8 }, { ...defaultWorkerConversation(), maxAgeHours: 6 })
  assert.deepEqual(merged, { reuse: true, maxAgeHours: 6, maxRuns: 8, onFailure: 'reuse' })
})

test('settleConversation：新建后 startedAt 是这次运行时间，runs=1', () => {
  const next = settleConversation(config({ reuse: true }), state({ runs: 4 }), NOW.toISOString(), {
    sessionId: 'worker-demo-run-2',
    mode: 'new',
    failed: false,
  })
  assert.deepEqual(next, { sessionId: 'worker-demo-run-2', startedAt: NOW.toISOString(), runs: 1 })
})

test('settleConversation：复用成功保留 startedAt 并清掉 reset', () => {
  const next = settleConversation(config({ reuse: true }), state({ runs: 2, resetOnNextRun: true }), NOW.toISOString(), {
    sessionId: 'worker-demo-run-1',
    mode: 'reuse',
    failed: false,
  })
  assert.deepEqual(next, { sessionId: 'worker-demo-run-1', startedAt: '2026-12-09T10:00:00.000Z', runs: 2 })
})

test('settleConversation：失败且 on_failure=fresh 标记下一次新建', () => {
  const next = settleConversation(config({ reuse: true, onFailure: 'fresh' }), state(), NOW.toISOString(), {
    sessionId: 'worker-demo-run-1',
    mode: 'reuse',
    failed: true,
  })
  assert.equal(next.resetOnNextRun, true)
  assert.equal(next.sessionId, 'worker-demo-run-1')
})

test('settleConversation：复用失败落到新会话时按新会话处理', () => {
  const next = settleConversation(config({ reuse: true }), state(), NOW.toISOString(), {
    sessionId: 'worker-demo-run-1-fresh',
    mode: 'new',
    failed: true,
  })
  assert.equal(next.sessionId, 'worker-demo-run-1-fresh')
  assert.equal(next.runs, 1)
  assert.equal(next.startedAt, NOW.toISOString())
})

test('isSessionHeld：认出会话被别的写者占用', () => {
  const held = new Error('session "worker-demo-run-1" is already owned by an active write handle')
  held.name = 'SessionAlreadyOwnedError'
  assert.equal(isSessionHeld(held), true)
  // 名字丢了也能靠消息认出来；dsh-agent 再包一层时仍然有效。
  assert.equal(isSessionHeld(new Error('session "x" is already owned by an active write handle')), true)
  assert.equal(isSessionHeld(new Error('model unavailable')), false)
  assert.equal(isSessionHeld('already owned by an active write handle'), false)
  assert.equal(isSessionHeld(undefined), false)
})

test('isSessionHeld：归档/超上限的普通失败不算占用', () => {
  assert.equal(isSessionHeld(new Error('会话已归档，已新建会话')), false)
  assert.equal(isSessionHeld(new Error('worker 没有配置模型')), false)
})
