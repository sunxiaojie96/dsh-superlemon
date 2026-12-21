import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEBUG_MESSAGE_LIMIT,
  analyzeQuery,
  diagnoseQueries,
  getLastQuery,
  latestUserQuery,
  recentUserQueries,
  recordLastQuery,
} from '../src/host/retrieval/index.ts'

test('诊断缓存保存每个 session 的最新一条消息', () => {
  recordLastQuery('query-debug-a', '第一版问题')
  recordLastQuery('query-debug-a', '  最新问题  ')
  assert.equal(getLastQuery('query-debug-a')?.query, '最新问题')
  assert.equal(typeof getLastQuery('query-debug-a')?.updatedAt, 'number')
  assert.equal(getLastQuery('query-debug-missing'), undefined)
})

test('诊断缓存忽略空消息和没有 session id 的调用', () => {
  recordLastQuery('query-debug-empty', '   ')
  recordLastQuery(undefined, '没有会话')
  assert.equal(getLastQuery('query-debug-empty'), undefined)
})

test('诊断缓存最多保留 100 个会话，淘汰最旧的', () => {
  for (let index = 0; index < 105; index += 1) {
    recordLastQuery(`query-debug-bulk-${index}`, `问题 ${index}`)
  }
  assert.equal(getLastQuery('query-debug-bulk-0'), undefined)
  assert.equal(getLastQuery('query-debug-bulk-4'), undefined)
  assert.equal(getLastQuery('query-debug-bulk-5')?.query, '问题 5')
  assert.equal(getLastQuery('query-debug-bulk-104')?.query, '问题 104')
})


test('latestUserQuery 从会话事件倒序取真实用户消息', () => {
  const events = [
    {
      seq: 1,
      type: 'user/message',
      data: {
        source: { kind: 'dsh-superlemon', form: 'snapshot' },
        content: [{ type: 'text' as const, text: '插件注入，不算' }],
      },
    },
    {
      seq: 2,
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [{ type: 'text' as const, text: '第一条用户消息' }],
      },
    },
    {
      seq: 3,
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [{ type: 'text' as const, text: '  最新用户消息  ' }],
      },
    },
  ]

  assert.equal(latestUserQuery(events), '最新用户消息')
  assert.equal(latestUserQuery([]), undefined)
  assert.equal(latestUserQuery(undefined), undefined)
})


test('recentUserQueries 按时间倒序返回最近十条，忽略插件消息', () => {
  const events = Array.from({ length: 12 }, (_, index) => ({
    seq: index + 1,
    type: 'user/message',
    time: 1_000 + index,
    data: {
      source: { kind: 'user' },
      content: [{ type: 'text' as const, text: `问题 ${index}` }],
    },
  }))
  const injected = {
    seq: 13,
    type: 'user/message',
    time: 2_000,
    data: {
      source: { kind: 'dsh-superlemon' },
      content: [{ type: 'text' as const, text: '插件注入' }],
    },
  }

  const samples = recentUserQueries([...events, injected])
  assert.equal(samples.length, DEBUG_MESSAGE_LIMIT)
  assert.deepEqual(
    samples.map((sample) => sample.query),
    Array.from({ length: 10 }, (_, index) => `问题 ${11 - index}`),
  )
  assert.equal(samples[0]?.updatedAt, 1_011)
  assert.equal(samples.at(-1)?.updatedAt, 1_002)

  assert.deepEqual(recentUserQueries([injected]), [])
  assert.deepEqual(recentUserQueries(undefined), [])
  assert.deepEqual(recentUserQueries(events, 0), [])
})

test('diagnoseQueries 用检索分词器分析消息，结果给调试视图直接使用', () => {
  const result = diagnoseQueries([
    { query: '关系图高亮', updatedAt: 1_000 },
    { query: 'Worker 工牌 底纹', updatedAt: 2_000 },
  ])
  assert.equal(result.messages.length, 2)
  const first = result.messages[0]
  assert.equal(first?.query, '关系图高亮')
  assert.equal(first?.updatedAt, 1_000)
  assert.ok((first?.terms.length ?? 0) > 0)
  assert.equal(typeof first?.posMode, 'boolean')
  assert.ok(result.segmenter.length > 0)
  // 和 analyzeQuery 是同一套结果，不另做一份。
  assert.deepEqual(first?.terms, analyzeQuery('关系图高亮').terms)
})
