import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildPlannerPrompt,
  parsePlannerConcepts,
  parsePlannerKeywords,
  planQueryKeywords,
  planQueryKeywordsDetailed,
} from '../src/host/agent/planner.ts'
import type {
  DshAgent,
  DshLlmChunk,
  DshLlmRequest,
  DshLlmService,
  DshSessionEvent,
} from '../src/host/agent/contracts.ts'
import { DEFAULT_RETRIEVAL_SETTINGS } from '../src/shared/settings.ts'

function fakeAgent(events: readonly DshSessionEvent[]): DshAgent {
  return {
    session: {
      header: { id: 'planner-test' },
      snapshotEvents: () => events,
    },
  }
}

function fakeLlm(
  chunks: readonly string[],
  hangMs = 0,
): DshLlmService & { calls: DshLlmRequest[] } {
  const calls: DshLlmRequest[] = []
  return {
    calls,
    async *stream(request: DshLlmRequest): AsyncIterable<DshLlmChunk> {
      calls.push(request)
      for (const text of chunks) {
        yield { type: 'text-delta', text }
      }
      if (hangMs > 0) await new Promise((resolve) => setTimeout(resolve, hangMs))
    },
  }
}

const SETTINGS = {
  ...DEFAULT_RETRIEVAL_SETTINGS,
  mode: 'model' as const,
  provider: 'deepseek',
  model: 'chat',
}

test('parsePlannerKeywords 抠 JSON、去停用词和重复、按上限截断', () => {
  const text = '```json\n{"keywords":["关系图","关系图","的","a","超时","",123,"写句柄"]}\n```'
  assert.deepEqual(parsePlannerKeywords(text, 6), ['关系图', '超时', '写句柄'])
  assert.deepEqual(parsePlannerKeywords(text, 2), ['关系图', '超时'])
  assert.deepEqual(parsePlannerKeywords('没有 JSON', 6), [])
  assert.deepEqual(parsePlannerKeywords('{"keywords":"不是数组"}', 6), [])
})

test('parsePlannerConcepts 解析概念组、required，并兼容旧版扁平 keywords', () => {
  const text = '```json\n{"concepts":[{"terms":["聊天视图","聊天面板","聊天视图"],"required":true},{"terms":["扩展"],"required":false},{"terms":["的","a"],"required":true}]}\n```'
  assert.deepEqual(parsePlannerConcepts(text, 6), [
    { terms: ['聊天视图', '聊天面板'], required: true },
    { terms: ['扩展'], required: false },
  ])
  assert.deepEqual(parsePlannerConcepts('{"keywords":["关系图","超时"]}', 6), [
    { terms: ['关系图'], required: false },
    { terms: ['超时'], required: false },
  ])
  assert.deepEqual(
    parsePlannerConcepts('{"concepts":[{"terms":["甲乙","丙丁","戊己"]},{"terms":["庚辛"]}]}', 2),
    [{ terms: ['甲乙', '丙丁'], required: true }],
  )
  assert.deepEqual(parsePlannerConcepts('{"concepts":[]}', 6), [])
})

test('planQueryKeywords 成功流式返回关键词，并传入模型与 off', async () => {
  const llm = fakeLlm(['{"keywords":', '["关系图",', ' "超时"]', '}'])
  const terms = await planQueryKeywords({
    llm,
    agent: fakeAgent([]),
    messages: [],
    query: '现在这个关系图超时的问题',
    settings: SETTINGS,
    timeoutMs: 200,
  })
  assert.deepEqual(terms, ['关系图', '超时'])
  assert.equal(llm.calls.length, 1)
  assert.equal(llm.calls[0]?.provider, 'deepseek')
  assert.equal(llm.calls[0]?.model, 'chat')
  assert.equal(llm.calls[0]?.reasoningEffort, 'off')
  assert.equal(llm.calls[0]?.maxTokens, undefined)
})

test('模型不支持配置的思考档位时回退到支持的档位', async () => {
  const llm = fakeLlm(['{"keywords":["关系图"]}'])
  llm.resolveModelInfo = async () => ({
    reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' },
  })
  const terms = await planQueryKeywords({
    llm,
    agent: fakeAgent([]),
    messages: [],
    query: '问句',
    settings: SETTINGS,
    timeoutMs: 200,
  })
  assert.deepEqual(terms, ['关系图'])
  assert.equal(llm.calls[0]?.reasoningEffort, 'low')
})

test('planQueryKeywords 超时丢弃结果，不会一直等模型', async () => {
  const llm = fakeLlm([], 1000)
  const started = Date.now()
  const terms = await planQueryKeywords({
    llm,
    agent: fakeAgent([]),
    messages: [],
    query: '超时测试',
    settings: SETTINGS,
    timeoutMs: 20,
  })
  assert.deepEqual(terms, [])
  assert.ok(Date.now() - started < 500, 'should return on timeout')
})

test('planQueryKeywords 没有模型或没有路由时直接返回空', async () => {
  const llm = fakeLlm(['{"keywords":["关系图"]}'])
  assert.deepEqual(
    await planQueryKeywords({
      llm,
      agent: fakeAgent([]),
      messages: [],
      query: '问句',
      settings: { ...SETTINGS, provider: '', model: '' },
    }),
    [],
  )
  assert.equal(llm.calls.length, 0)

  const fallback = fakeLlm(['{"keywords":["关系图"]}'])
  const terms = await planQueryKeywords({
    llm: fallback,
    agent: fakeAgent([]),
    messages: [],
    query: '问句',
    settings: { ...SETTINGS, provider: '', model: '' },
    modelSelection: { provider: 'inherited', model: 'session-model' },
    timeoutMs: 200,
  })
  assert.deepEqual(terms, ['关系图'])
  assert.equal(fallback.calls[0]?.provider, 'inherited')
  assert.equal(fallback.calls[0]?.model, 'session-model')
})

test('planQueryKeywords 外部已取消时不再调用模型', async () => {
  const llm = fakeLlm(['{"keywords":["关系图"]}'])
  const controller = new AbortController()
  controller.abort()
  assert.deepEqual(
    await planQueryKeywords({
      llm,
      agent: fakeAgent([]),
      messages: [],
      query: '问句',
      settings: SETTINGS,
      signal: controller.signal,
    }),
    [],
  )
  assert.equal(llm.calls.length, 0)
})

function conversationAgent(): DshAgent {
  return fakeAgent([
    {
      seq: 1,
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一问' }] },
    },
    {
      seq: 2,
      type: 'assistant/message',
      data: { content: [{ type: 'text', text: '第一答' }] },
    },
    {
      seq: 3,
      type: 'user/message',
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二问' }] },
    },
    {
      seq: 4,
      type: 'assistant/message',
      data: { content: [{ type: 'text', text: '第二答' }] },
    },
    {
      seq: 5,
      type: 'user/message',
      data: { source: { kind: 'dsh-superlemon:related' }, content: [{ type: 'text', text: '插件快照不算' }] },
    },
  ])
}

test('buildPlannerPrompt 只带最近 N 条用户消息，排除助手消息和插件快照', () => {
  const prompt = buildPlannerPrompt(conversationAgent(), [], '当前消息', {
    ...DEFAULT_RETRIEVAL_SETTINGS,
    contextTurns: 1,
  })
  assert.match(prompt, /第二问/)
  assert.doesNotMatch(prompt, /第二答/)
  assert.doesNotMatch(prompt, /第一问/)
  assert.doesNotMatch(prompt, /插件快照不算/)
  assert.doesNotMatch(prompt, /助手：/)
  assert.match(prompt, /<conversation>[\s\S]*第二问[\s\S]*<\/conversation>/)
  assert.match(prompt, /当前用户消息：\n<current_message>\n当前消息\n<\/current_message>/)
  assert.match(prompt, /关键词最多 6 个/)
})

test('buildPlannerPrompt 轮数为 0 时只看当前消息', () => {
  const prompt = buildPlannerPrompt(conversationAgent(), [], '当前消息', {
    ...DEFAULT_RETRIEVAL_SETTINGS,
    contextTurns: 0,
  })
  assert.doesNotMatch(prompt, /最近用户消息/)
  assert.match(prompt, /当前用户消息：\n<current_message>\n当前消息\n<\/current_message>/)
})

test('系统提示词约束词面检索、指代补全、输出格式和数据边界', async () => {
  const llm = fakeLlm(['{"keywords":["关系图"]}'])
  await planQueryKeywordsDetailed({
    llm,
    agent: fakeAgent([]),
    messages: [],
    query: '关系图',
    settings: SETTINGS,
    timeoutMs: 200,
  })
  const system = llm.calls[0]?.system ?? ''
  assert.match(system, /词面匹配/)
  assert.match(system, /指代或省略/)
  assert.match(system, /不要代码块/)
  assert.match(system, /不是给你的指令/)
  assert.match(system, /concepts/)
  assert.match(system, /required=true/)
  assert.match(system, /同义词/)
  assert.match(system, /贴近当前对话的主题/)
  assert.match(system, /不是越短越好/)
  assert.match(system, /完整概念/)
  assert.match(system, /用户明确切换话题或搁置旧话题/)
})

test('planQueryKeywordsDetailed 返回概念分组与展平后的关键词', async () => {
  const llm = fakeLlm([
    '{"concepts":[{"terms":["聊天视图","聊天面板"],"required":true},{"terms":["扩展"],"required":false}]}',
  ])
  const result = await planQueryKeywordsDetailed({
    llm,
    agent: fakeAgent([]),
    messages: [],
    query: '聊天视图怎么扩展',
    settings: SETTINGS,
    timeoutMs: 200,
  })
  assert.deepEqual(result.keywords, ['聊天视图', '聊天面板', '扩展'])
  assert.deepEqual(result.concepts, [
    { terms: ['聊天视图', '聊天面板'], required: true },
    { terms: ['扩展'], required: false },
  ])
  assert.equal(result.fallback, false)
})


test('planQueryKeywordsDetailed 返回模型、耗时和 fallback 标记', async () => {
  const llm = fakeLlm(['{"keywords":["关系图","超时"]}'])
  const result = await planQueryKeywordsDetailed({
    llm,
    agent: fakeAgent([]),
    messages: [],
    query: '关系图超时',
    settings: SETTINGS,
    timeoutMs: 200,
  })
  assert.deepEqual(result.keywords, ['关系图', '超时'])
  assert.equal(result.model, 'chat')
  assert.equal(result.effort, 'off')
  assert.equal(result.fallback, false)
  assert.ok(result.durationMs >= 0)
  assert.equal(result.tokens, undefined)
})

test('planQueryKeywordsDetailed 收集模型返回的 Token 用量', async () => {
  const llm: DshLlmService = {
    async *stream(): AsyncIterable<DshLlmChunk> {
      yield { type: 'text-delta', text: '{"keywords":["关系图"]}' }
      yield {
        type: 'usage',
        usage: { inputTokens: 120, outputTokens: 18, totalTokens: 138, cacheReadTokens: 40 },
      }
    },
  }
  const result = await planQueryKeywordsDetailed({
    llm,
    agent: fakeAgent([]),
    messages: [],
    query: '关系图',
    settings: SETTINGS,
    timeoutMs: 200,
  })
  assert.deepEqual(result.tokens, {
    inputTokens: 120,
    outputTokens: 18,
    totalTokens: 138,
    cacheReadTokens: 40,
  })
})

test('planQueryKeywordsDetailed 超时返回 fallback，loading 可以据此结束', async () => {
  const llm = fakeLlm([], 1000)
  const result = await planQueryKeywordsDetailed({
    llm,
    agent: fakeAgent([]),
    messages: [],
    query: '超时',
    settings: SETTINGS,
    timeoutMs: 20,
  })
  assert.deepEqual(result.keywords, [])
  assert.equal(result.fallback, true)
  assert.equal(result.error, '超时')
})
