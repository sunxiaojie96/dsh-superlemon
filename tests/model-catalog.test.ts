import test from 'node:test'
import assert from 'node:assert/strict'

import { createDshModelCatalogClient } from '../src/client/data/dsh-model-catalog.ts'
import { buildModelCatalog, readModelCatalog, type ModelCatalogLlm } from '../src/host/model-catalog.ts'

const llm: ModelCatalogLlm = {
  listProviders: () => [
    { id: 'deepseek', name: 'DeepSeek' },
    { id: 'broken', name: 'Broken' },
  ],
  listModels: async (provider) => {
    if (provider === 'broken') throw new Error('catalog unavailable')
    return [{ id: 'chat', name: 'Chat', description: 'fast model' }]
  },
  resolveModelInfo: async () => ({
    reasoning: {
      efforts: [
        { id: 'off', name: 'Off' },
        { id: 'high', name: 'High', description: 'more thinking' },
      ],
      defaultEffort: 'off',
    },
  }),
}

test('模型目录：从宿主 llm 服务构建分组、推理档位与失败项', async () => {
  const catalog = await buildModelCatalog(llm, {
    provider: 'deepseek',
    model: 'chat',
    reasoningEffort: 'off',
  })
  assert.deepEqual(catalog.default, { provider: 'deepseek', model: 'chat', reasoningEffort: 'off' })
  assert.deepEqual(catalog.routableProviders, ['deepseek', 'broken'])
  assert.deepEqual(catalog.groups, [{
    id: 'deepseek',
    name: 'DeepSeek',
    models: [{
      id: 'chat',
      name: 'Chat',
      description: 'fast model',
      reasoning: {
        efforts: [
          { id: 'off', name: 'Off' },
          { id: 'high', name: 'High', description: 'more thinking' },
        ],
        defaultEffort: 'off',
      },
    }],
  }])
  assert.deepEqual(catalog.failures, [{
    id: 'broken',
    name: 'Broken',
    message: 'catalog unavailable',
  }])
})

test('模型目录：llm 不可用时明确报错，由客户端回退手输', async () => {
  await assert.rejects(
    () => buildModelCatalog(undefined, { provider: '', model: '' }),
    /llm 服务不可用/,
  )
})

test('模型目录：从 ctx 读取默认选择与 llm', async () => {
  const ctx = {
    get(name: string) {
      if (name === 'llm') return llm
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'deepseek', model: 'chat', reasoningEffort: 'high' }) }
      }
      return undefined
    },
  } as unknown as Parameters<typeof readModelCatalog>[0]
  const catalog = await readModelCatalog(ctx)
  assert.deepEqual(catalog.default, { provider: 'deepseek', model: 'chat', reasoningEffort: 'high' })
  assert.equal(catalog.groups.length, 1)
})

test('模型目录客户端：失败不缓存可重试，成功后缓存', async () => {
  let calls = 0
  const client = createDshModelCatalogClient(async () => {
    calls += 1
    if (calls === 1) throw new Error('not ready')
    return {
      default: { provider: '', model: '' },
      routableProviders: [],
      groups: [],
      failures: [],
    }
  })
  assert.equal(await client.load(), null)
  assert.equal(calls, 1)
  const value = await client.load()
  assert.ok(value !== null)
  assert.equal(calls, 2)
  assert.equal(await client.load(), value)
  assert.equal(calls, 2)
})
