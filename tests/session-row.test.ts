import assert from 'node:assert/strict'
import test from 'node:test'

import { workerSessionRow } from '../src/host/worker/session-row.ts'

test('补发的会话行与宿主冷会话摘要同形', () => {
  const row = workerSessionRow({
    sessionId: 'worker-code-commit-run1',
    cwd: '/tmp/project',
    title: '代码提交Worker',
    seq: 42,
    updatedAt: 1700000000000,
  })
  assert.deepEqual(row, {
    sessionId: 'worker-code-commit-run1',
    updatedAt: 1700000000000,
    agentAvailable: false,
    formatStatus: 'current',
    running: false,
    blank: false,
    cwd: '/tmp/project',
    projections: { kind: 'cached', asOfSeq: 42, values: { title: '代码提交Worker' } },
  })
})

test('没有标题提示时不塞空的 title，客户端按 cwd 兜底', () => {
  const row = workerSessionRow({ sessionId: 's1', cwd: '/tmp/project', seq: 0 })
  assert.deepEqual(row.projections.values, {})
  assert.equal(row.projections.kind, 'cached')
})

test('updatedAt 缺省取当前时间，只需要是一个数字', () => {
  const before = Date.now()
  const row = workerSessionRow({ sessionId: 's1', cwd: '/tmp/project', seq: 0 })
  assert.equal(typeof row.updatedAt, 'number')
  assert.ok(row.updatedAt >= before)
})
