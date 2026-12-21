import test from 'node:test'
import assert from 'node:assert/strict'
import z from '@deepseek-ai/schemastery'

import { Config } from '../src/index.ts'
import { normalizeContextSettings, readContextSettings, type ContextConfig } from '../src/host/config.ts'
import { DEFAULT_CONTEXT_SETTINGS } from '../src/shared/settings.ts'

test('插件配置默认值', () => {
  const [value] = z.resolve({}, Config, {})
  assert.equal(value.memoryDir, '.lemon')
  assert.equal(value.toolsMode, 'full')
  assert.equal(value.context.enabled.get(), true)
  assert.equal(value.context.brief.get(), true)
  assert.equal(value.context.related.get(), false)
  assert.deepEqual(
    {
      user: value.context.layers.user.get(),
      loops: value.context.layers.loops.get(),
      knowledge: value.context.layers.knowledge.get(),
      records: value.context.layers.records.get(),
    },
    { user: true, loops: true, knowledge: true, records: true },
  )
  assert.equal(value.context.budget.get(), 3000)
  assert.equal(value.context.dedupeWindow.get(), 10)
  assert.equal(value.context.showTokenDebug.get(), false)
  assert.equal(value.context.showMemoryActivity.get(), true)
  assert.equal(value.context.retrieval.showCard.get(), false)
  assert.equal(value.context.retrieval.mode.get(), 'lexical')
  assert.equal(value.context.retrieval.provider.get(), '')
  assert.equal(value.context.retrieval.model.get(), '')
  assert.equal(value.context.retrieval.reasoningEffort.get(), 'off')
  assert.equal(value.context.retrieval.contextTurns.get(), 3)
  assert.equal(value.context.retrieval.maxContextChars.get(), 2000)
  assert.equal(value.context.retrieval.maxKeywords.get(), 6)
})

test('插件配置拒绝非法工具档位', () => {
  assert.throws(() => z.resolve({ toolsMode: 'admin' }, Config, {}))
})

test('对话检索默认关闭，显式开启时保留', () => {
  const [defaults] = z.resolve({}, Config, {})
  assert.equal(defaults.context.related.get(), false)
  assert.equal(defaults.context.showTokenDebug.get(), false)
  assert.equal(defaults.context.retrieval.showCard.get(), false)
  assert.equal(DEFAULT_CONTEXT_SETTINGS.related, false)
  assert.equal(DEFAULT_CONTEXT_SETTINGS.showTokenDebug, false)
  assert.equal(DEFAULT_CONTEXT_SETTINGS.retrieval.showCard, false)
  const [enabled] = z.resolve({ context: { related: true } }, Config, {})
  assert.equal(enabled.context.related.get(), true)
})

test('去重窗口超出 0–50 时被归一化', () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  assert.equal(normalizeContextSettings({ ...base, dedupeWindow: 99 }).dedupeWindow, 50)
  assert.equal(normalizeContextSettings({ ...base, dedupeWindow: -1 }).dedupeWindow, 0)
  assert.equal(normalizeContextSettings({ ...base, dedupeWindow: 2.6 }).dedupeWindow, 3)
})

test('插件配置拒绝超出去重窗口范围的取值', () => {
  assert.throws(() => z.resolve({ context: { dedupeWindow: 51 } }, Config, {}))
})

test('readContextSettings 读取并收紧去重窗口', () => {
  const settings = readContextSettings({
    enabled: true,
    brief: true,
    related: true,
    layers: { user: true, loops: true, knowledge: true, records: true },
    budget: 3000,
    dedupeWindow: 77,
    showTokenDebug: true,
  } as unknown as ContextConfig)
  assert.equal(settings.dedupeWindow, 50)
})

test('检索卡片默认关闭，对话检索开启时保存 true/false 均保留', () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  assert.equal(base.retrieval.showCard, false)
  assert.equal(
    normalizeContextSettings({
      ...base,
      related: true,
      retrieval: { ...base.retrieval, showCard: true },
    }).retrieval.showCard,
    true,
  )
  assert.equal(
    normalizeContextSettings({
      ...base,
      related: true,
      retrieval: { ...base.retrieval, showCard: false },
    }).retrieval.showCard,
    false,
  )
})

test('分词检索开关默认关闭，对话检索开启时保存 true/false 均保留', () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  assert.equal(base.showTokenDebug, false)
  assert.equal(normalizeContextSettings({ ...base, related: true, showTokenDebug: true }).showTokenDebug, true)
  assert.equal(normalizeContextSettings({ ...base, related: true, showTokenDebug: false }).showTokenDebug, false)
})

test('对话检索关闭时，检索卡片、分词详情及其余内部子开关一并关闭', () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  const raw = {
    ...base,
    enabled: true,
    brief: true,
    related: false,
    showTokenDebug: true,
    retrieval: { ...base.retrieval, showCard: true, mode: 'model' as const },
  }
  const relatedOff = normalizeContextSettings(raw)
  assert.equal(relatedOff.related, false)
  assert.equal(relatedOff.showTokenDebug, false)
  assert.equal(relatedOff.retrieval.showCard, false)

  const enabledOff = normalizeContextSettings({ ...raw, enabled: false, related: true })
  assert.equal(enabledOff.showTokenDebug, false)
  assert.equal(enabledOff.retrieval.showCard, false)

  const active = normalizeContextSettings({ ...raw, related: true })
  assert.equal(active.showTokenDebug, true)
  assert.equal(active.retrieval.showCard, true)
  assert.equal(active.retrieval.mode, 'model')
})

test('读取旧配置时，对话检索关闭同样不会带出检索子开关', () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  const config = {
    ...base,
    enabled: true,
    brief: true,
    related: false,
    showTokenDebug: true,
    retrieval: { ...base.retrieval, showCard: true, provider: 'deepseek', model: 'chat' },
  } as unknown as ContextConfig
  const off = readContextSettings(config)
  assert.equal(off.related, false)
  assert.equal(off.showTokenDebug, false)
  assert.equal(off.retrieval.showCard, false)
  assert.equal(off.showMemoryActivity, true)

  const disabled = readContextSettings({ ...config, enabled: false, related: true } as unknown as ContextConfig)
  assert.equal(disabled.showTokenDebug, false)
  assert.equal(disabled.retrieval.showCard, false)

  const on = readContextSettings({ ...config, related: true } as unknown as ContextConfig)
  assert.equal(on.showTokenDebug, true)
  assert.equal(on.retrieval.showCard, true)
  assert.equal(on.retrieval.provider, 'deepseek')
  assert.equal(on.retrieval.model, 'chat')
})

test('插件配置可单独关闭分词检索 tab', () => {
  const [value] = z.resolve({ context: { related: true, showTokenDebug: false } }, Config, {})
  assert.equal(value.context.showTokenDebug.get(), false)
  assert.equal(value.context.brief.get(), true)
})

test('记忆活动展示开关默认开启且保存时保留 false', () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  assert.equal(base.showMemoryActivity, true)
  assert.equal(normalizeContextSettings({ ...base, showMemoryActivity: false }).showMemoryActivity, false)
  assert.equal(normalizeContextSettings(base).showMemoryActivity, true)
})

test('插件配置可单独关闭记忆活动展示', () => {
  const [value] = z.resolve({ context: { showMemoryActivity: false } }, Config, {})
  assert.equal(value.context.showMemoryActivity.get(), false)
  assert.equal(value.context.brief.get(), true)
})

test('检索模式只接受 lexical / model，非法值被拒绝', () => {
  assert.throws(() => z.resolve({ context: { retrieval: { mode: 'semantic' } } }, Config, {}))
  const [value] = z.resolve({ context: { retrieval: { mode: 'model' } } }, Config, {})
  assert.equal(value.context.retrieval.mode.get(), 'model')
})

test('检索配置越界时被收紧，mode 缺省回 lexical', () => {
  const base = { ...DEFAULT_CONTEXT_SETTINGS }
  const normalized = normalizeContextSettings({
    ...base,
    related: true,
    retrieval: {
      mode: 'model',
      showCard: true,
      provider: '  deepseek  ',
      model: '  chat  ',
      reasoningEffort: ' off ',
      contextTurns: 99,
      timeoutSeconds: 999,
      maxContextChars: 1,
      maxKeywords: 0,
    },
  })
  assert.deepEqual(normalized.retrieval, {
    mode: 'model',
    showCard: true,
    provider: 'deepseek',
    model: 'chat',
    reasoningEffort: 'off',
    contextTurns: 10,
    timeoutSeconds: 120,
    maxContextChars: 500,
    maxKeywords: 1,
  })
})
