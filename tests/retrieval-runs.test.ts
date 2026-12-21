import test from 'node:test'
import assert from 'node:assert/strict'

import {
  finishRetrievalRun,
  getRetrievalRun,
  listRetrievalRuns,
  startRetrievalRun,
} from '../src/host/retrieval/runs.ts'
import { findActiveModelRun, readRetrievalMeta } from '../src/shared/retrieval.ts'

test('抽词运行状态：按 id 精确结束，并发会话互不影响', () => {
  const first = startRetrievalRun('s1', 3, '关系图 高亮', 'model', 15_000)
  const second = startRetrievalRun('s2', 4, '时间轴 居中', 'model', 15_000)
  assert.equal(getRetrievalRun()?.id, second.id)
  assert.equal(getRetrievalRun()?.sessionId, 's2')
  assert.equal(getRetrievalRun()?.turn, 4)
  assert.equal(getRetrievalRun()?.query, '时间轴 居中')
  assert.equal(getRetrievalRun()?.timeoutMs, 15_000)

  finishRetrievalRun(first.id, {
    keywords: ['关系图'],
    model: 'chat',
    fallback: false,
    durationMs: 12,
  })
  const done = listRetrievalRuns().find((run) => run.id === first.id)
  assert.ok(done?.finishedAt !== undefined)
  assert.deepEqual(done?.keywords, ['关系图'])
  // 结束旧运行不能覆盖后启动的运行。
  assert.equal(getRetrievalRun()?.id, second.id)
  assert.equal(getRetrievalRun()?.finishedAt, undefined)

  finishRetrievalRun(second.id, { keywords: ['时间轴'] })
  const history = listRetrievalRuns().filter((run) => run.id === first.id || run.id === second.id)
  assert.deepEqual(history.map((run) => run.sessionId), ['s1', 's2'])
  assert.deepEqual(history[1]?.keywords, ['时间轴'])
})

test('模型抽词筛选：只认当前会话未结束且未超时的模型运行', () => {
  const running = startRetrievalRun('s1', 2, '当前问题', 'model', 15_000)
  const other = startRetrievalRun('s2', 2, '其他会话', 'model', 15_000)
  const lexical = startRetrievalRun('s1', 3, '词法', 'lexical')
  finishRetrievalRun(lexical.id, { keywords: ['词法'] })

  assert.equal(findActiveModelRun([running, other, lexical], 's1', running.startedAt + 100)?.id, running.id)
  assert.equal(findActiveModelRun([running, other, lexical], 's2', other.startedAt + 100)?.id, other.id)
  assert.equal(findActiveModelRun([running, other, lexical], 's3', running.startedAt + 100), null)
  // 超过 timeoutMs + 宽限时间后视为失效，避免宿主异常时 loading 常驻。
  assert.equal(findActiveModelRun([running, other, lexical], 's1', running.startedAt + 15_001 + 2_000), null)

  finishRetrievalRun(running.id, { keywords: ['当前问题'] })
  const afterFinish = listRetrievalRuns()
  assert.ok(afterFinish.find((run) => run.id === running.id)?.finishedAt !== undefined)
  assert.equal(findActiveModelRun(afterFinish, 's1', running.startedAt + 100), null)
})

test('读取用户消息 source 上的检索摘要', () => {
  const meta = {
    mode: 'model' as const,
    model: 'chat',
    durationMs: 120,
    fallback: false,
    keywords: ['关系图', 1],
    hits: [{ module: 'dsh-superlemon:related-knowledge', id: 'K1', title: '关系图' }, { module: 'bad' }],
    tokens: { inputTokens: 120, outputTokens: 18, totalTokens: 138, cacheReadTokens: 40 },
  }
  assert.deepEqual(readRetrievalMeta({ kind: 'user', retrieval: meta }), {
    mode: 'model',
    model: 'chat',
    durationMs: 120,
    fallback: false,
    keywords: ['关系图'],
    hits: [{ module: 'dsh-superlemon:related-knowledge', id: 'K1', title: '关系图' }],
    tokens: { inputTokens: 120, outputTokens: 18, totalTokens: 138, cacheReadTokens: 40 },
  })
  const kept = readRetrievalMeta({
    retrieval: { mode: 'model', keywords: [], hits: [], tokens: { inputTokens: 1, outputTokens: 2, bad: 3 } },
  })
  assert.deepEqual(kept?.tokens, { inputTokens: 1, outputTokens: 2 })
  const dropped = readRetrievalMeta({
    retrieval: { mode: 'model', keywords: [], hits: [], tokens: { inputTokens: 'x', outputTokens: 2 } },
  })
  assert.equal(dropped?.tokens, undefined)
  assert.equal(readRetrievalMeta({ kind: 'user' }), null)
  assert.equal(readRetrievalMeta({ retrieval: { mode: 'other' } }), null)
})
