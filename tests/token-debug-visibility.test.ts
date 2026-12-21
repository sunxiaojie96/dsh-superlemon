import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { RetrievalUserCard } from '../src/client/retrieval/RetrievalUserCard.tsx'
import {
  isRetrievalCardVisible,
  setRetrievalCardVisible,
  subscribeRetrievalCardVisible,
} from '../src/client/retrieval/visibility.ts'
import { createLemonMemoryClient } from '../src/client/data/lemon-memory-client.ts'
import type { LemonMemoryRemote } from '../src/client/data/lemon-memory-client.ts'
import {
  isTokenDebugVisible,
  setTokenDebugVisible,
  subscribeTokenDebugVisible,
} from '../src/client/token-debug/visibility.ts'
import { DEFAULT_CONTEXT_SETTINGS, type LemonMemorySettings } from '../src/shared/settings.ts'

function fakeClient(settings: LemonMemorySettings): ReturnType<typeof createLemonMemoryClient> {
  const remote = {
    getSettings: async () => ({ ok: true as const, value: settings }),
    saveContext: async (context: LemonMemorySettings['context']) => ({ ok: true as const, value: context }),
  } as unknown as LemonMemoryRemote
  return createLemonMemoryClient(() => remote)
}

const RETRIEVAL_CARD_SOURCE = {
  kind: 'user',
  retrieval: {
    mode: 'lexical',
    durationMs: 12,
    fallback: true,
    keywords: ['黑白'],
    hits: [{ module: 'dsh-superlemon:related-knowledge', id: 'K1', title: '标题' }],
  },
}

function renderRetrievalCard(): string {
  return renderToStaticMarkup(createElement(RetrievalUserCard, { source: RETRIEVAL_CARD_SOURCE }))
}

test('检索专属显隐默认关闭，值变化时通知订阅者', () => {
  assert.equal(isTokenDebugVisible(), false)
  assert.equal(isRetrievalCardVisible(), false)

  let calls = 0
  const unsubscribe = subscribeTokenDebugVisible(() => {
    calls += 1
  })
  let cardCalls = 0
  const unsubscribeCard = subscribeRetrievalCardVisible(() => {
    cardCalls += 1
  })
  try {
    setTokenDebugVisible(true)
    assert.equal(isTokenDebugVisible(), true)
    setTokenDebugVisible(true)
    assert.equal(calls, 1)
    setTokenDebugVisible(false)
    assert.equal(calls, 2)

    setRetrievalCardVisible(true)
    assert.equal(isRetrievalCardVisible(), true)
    setRetrievalCardVisible(true)
    assert.equal(cardCalls, 1)
    setRetrievalCardVisible(false)
    assert.equal(cardCalls, 2)
  } finally {
    unsubscribe()
    unsubscribeCard()
    setTokenDebugVisible(false)
    setRetrievalCardVisible(false)
  }
})

test('对话检索关闭时，旧配置里的 showTokenDebug=true 也不再显示分词检索 tab', async () => {
  setTokenDebugVisible(true)
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  const settings: LemonMemorySettings = {
    memoryDir: '.lemon',
    toolsMode: 'full',
    context: {
      ...base,
      enabled: true,
      brief: true,
      related: false,
      showTokenDebug: true,
      retrieval: { ...base.retrieval, showCard: true },
    },
  }
  try {
    await fakeClient(settings).getSettings()
    assert.equal(isTokenDebugVisible(), false)
    assert.equal(isRetrievalCardVisible(), false)
  } finally {
    setTokenDebugVisible(false)
    setRetrievalCardVisible(false)
  }
})

test('分词检索 tab 需要对话检索与 showTokenDebug 同时开启，关闭对话检索立即隐藏', async () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  const client = fakeClient({ memoryDir: '.lemon', toolsMode: 'full', context: base })
  try {
    await client.getSettings()
    assert.equal(isTokenDebugVisible(), false)

    const on = await client.saveContext({ ...base, related: true, showTokenDebug: true })
    assert.equal(on.showTokenDebug, true)
    assert.equal(isTokenDebugVisible(), true)
    assert.equal(isRetrievalCardVisible(), false)

    const hidden = await client.saveContext({ ...on, showTokenDebug: false })
    assert.equal(isTokenDebugVisible(), false)

    await client.saveContext({ ...on, related: false })
    assert.equal(isTokenDebugVisible(), false)

    await client.saveContext({ ...on, enabled: false, brief: false })
    assert.equal(isTokenDebugVisible(), false)
  } finally {
    setTokenDebugVisible(false)
    setRetrievalCardVisible(false)
  }
})

test('检索卡片默认隐藏；仅对话检索与 showCard 同时开启时显示，关闭后历史卡片也隐藏', async () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  const client = fakeClient({ memoryDir: '.lemon', toolsMode: 'full', context: base })
  try {
    await client.getSettings()
    assert.equal(isRetrievalCardVisible(), false)
    assert.equal(renderRetrievalCard(), '')

    const shown = await client.saveContext({
      ...base,
      related: true,
      retrieval: { ...base.retrieval, showCard: true },
    })
    assert.equal(isRetrievalCardVisible(), true)
    assert.match(renderRetrievalCard(), /data-lemon-retrieval-card/)

    await client.saveContext({ ...shown, retrieval: { ...shown.retrieval, showCard: false } })
    assert.equal(isRetrievalCardVisible(), false)
    assert.equal(renderRetrievalCard(), '')

    await client.saveContext({ ...shown, related: false })
    assert.equal(isRetrievalCardVisible(), false)
    assert.equal(renderRetrievalCard(), '')
  } finally {
    setTokenDebugVisible(false)
    setRetrievalCardVisible(false)
  }
})
