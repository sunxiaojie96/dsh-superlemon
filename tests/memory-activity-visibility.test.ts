import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { MemoryActivityCard } from '../src/client/conversation/MemoryActivityCard.tsx'
import type { MemoryActivityEventEntryLike } from '../src/client/conversation/memory-activity.ts'
import {
  isMemoryActivityVisible,
  setMemoryActivityVisible,
  subscribeMemoryActivityVisible,
} from '../src/client/conversation/visibility.ts'
import { createLemonMemoryClient } from '../src/client/data/lemon-memory-client.ts'
import type { LemonMemoryRemote } from '../src/client/data/lemon-memory-client.ts'
import { DEFAULT_CONTEXT_SETTINGS, type LemonMemorySettings } from '../src/shared/settings.ts'

function fakeClient(settings: LemonMemorySettings): ReturnType<typeof createLemonMemoryClient> {
  const remote = {
    getSettings: async () => ({ ok: true as const, value: settings }),
    saveContext: async (context: LemonMemorySettings['context']) => ({ ok: true as const, value: context }),
  } as unknown as LemonMemoryRemote
  return createLemonMemoryClient(() => remote)
}

test('showMemoryActivity 读取/保存会同步到卡片显隐状态', async () => {
  setMemoryActivityVisible(true)
  const settings: LemonMemorySettings = {
    memoryDir: '.lemon',
    toolsMode: 'full',
    context: { ...DEFAULT_CONTEXT_SETTINGS, showMemoryActivity: false },
  }
  const client = fakeClient(settings)

  await client.getSettings()
  assert.equal(isMemoryActivityVisible(), false)

  const next = await client.saveContext({ ...settings.context, showMemoryActivity: true })
  assert.equal(next.showMemoryActivity, true)
  assert.equal(isMemoryActivityVisible(), true)

  setMemoryActivityVisible(true)
})

test('visibility store 值变化时通知订阅者，重复设置不通知', () => {
  setMemoryActivityVisible(true)
  let calls = 0
  const unsubscribe = subscribeMemoryActivityVisible(() => {
    calls += 1
  })
  try {
    setMemoryActivityVisible(false)
    assert.equal(isMemoryActivityVisible(), false)
    setMemoryActivityVisible(false)
    assert.equal(calls, 1)
    setMemoryActivityVisible(true)
    assert.equal(calls, 2)
  } finally {
    unsubscribe()
    setMemoryActivityVisible(true)
  }
})

test('记忆活动卡片：关闭展示开关时隐藏，重新开启后恢复', () => {
  const entries: MemoryActivityEventEntryLike[] = [
    { type: 'event', event: { type: 'turn/start', seq: 1, data: { turn: 1 } } },
    {
      type: 'event',
      event: {
        type: 'tool/ptc-dispatch',
        seq: 6,
        data: {
          rootCallId: 'call-root',
          parentCallId: 'call-root',
          subCallId: 'call-root:ptc:1',
          name: 'lemon_memory_search',
          arguments: {},
          isError: false,
          content: [
            {
              type: 'text',
              text: '- [K12] 记忆面板布局（knowledge/items；2026-12-15；version 2）',
            },
          ],
        },
      },
    },
  ]
  const feed = { getSnapshot: () => ({ entries }), subscribe: () => () => {} }
  const props = {
    turn: { turn: 1, end: { seq: 7 } },
    seq: 7,
    t: (key: string) => key,
    onOpen: () => {},
    getEventFeed: () => feed,
  }
  setMemoryActivityVisible(false)
  try {
    const hidden = renderToStaticMarkup(createElement(MemoryActivityCard, props))
    assert.equal(hidden, '')
  } finally {
    setMemoryActivityVisible(true)
  }
  const shown = renderToStaticMarkup(createElement(MemoryActivityCard, props))
  assert.match(shown, /data-lemon-memory-activity/)
})
