import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

import { selectRankedItems } from '../src/client/panel/data/panel-search.ts'
import { LemonMemoryService } from '../src/host/lemon-memory-service.ts'
import { ExperienceStore } from '../src/host/memory/experience.ts'
import { ValidationError } from '../src/host/memory/errors.ts'
import { KnowledgeStore } from '../src/host/memory/knowledge.ts'
import { resetRetrievalCache } from '../src/host/retrieval/index.ts'
import type { LemonMemoryModule } from '../src/shared/memory.ts'

test('selectRankedItems: 按宿主相关度取条目，过滤时不下沉其他命中', () => {
  const items = [{ id: 'K1' }, { id: 'K2' }, { id: 'K3' }]
  const ids = (hitIds: readonly string[] | null, accept?: (item: { id: string }) => boolean): string[] =>
    selectRankedItems(items, hitIds, (item) => item.id, accept).map((item) => item.id)

  assert.deepEqual(ids(null), [])
  assert.deepEqual(ids(['K3', 'missing', 'K1']), ['K3', 'K1'])
  assert.deepEqual(ids(['K3', 'K2', 'K1'], (item) => item.id !== 'K2'), ['K3', 'K1'])
})

test('searchEntries: 面板走宿主相关度排序，保留完整命中并映射客户端模块', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-panel-search-'))
  const root = join(workspace, '.lemon', 'memory')
  const ctx = {
    reflect: { provide: () => () => {} },
    get: (name: string) =>
      name === 'workspaceRegistry'
        ? { list: () => [{ id: 'project', title: '项目', path: workspace }] }
        : undefined,
  } as unknown as Context
  try {
    resetRetrievalCache()
    const knowledge = new KnowledgeStore(root, () => new Date('2026-12-22T00:00:00.000Z'))
    for (let index = 1; index <= 55; index += 1) {
      await knowledge.create({
        title: `分页策略 ${index}`,
        tags: ['分页', '测试'],
        sources: ['records/202612/2026-12-22.md'],
        sections: {
          概览: `分页策略正文 ${index}。`,
          机制和事实: '统一由宿主相关度排序。',
          适用条件: '面板非空搜索。',
          局限性: '仅词法检索。',
          依据来源: '- records/202612/2026-12-22.md：测试。',
        },
      })
    }
    const experience = new ExperienceStore(root, () => new Date('2026-12-22T00:00:00.000Z'))
    await experience.create({
      title: '分页失败重试',
      tags: ['分页', '测试'],
      sources: ['records/202612/2026-12-22.md'],
      sections: {
        概览: '分页失败后重试。',
        经验: '保留分页上下文。',
        适用范围: '面板测试。',
        限制: '测试数据。',
      },
    })

    const service = new LemonMemoryService(ctx, '.lemon', 'full')
    const onlyKnowledge = await service.searchEntries({ query: '分页', modules: ['knowledge'] })
    assert.equal(onlyKnowledge.total, 55)
    assert.equal(onlyKnowledge.hits.length, 55)
    assert.ok(onlyKnowledge.hits.every((hit) => hit.module === 'knowledge'))

    const onlyExperience = await service.searchEntries({ query: '分页', modules: ['experience'] })
    assert.equal(onlyExperience.total, 1)
    assert.equal(onlyExperience.hits[0]?.id, 'E1')
    assert.equal(onlyExperience.hits[0]?.module, 'experience')

    const all = await service.searchEntries({ query: '分页' })
    assert.equal(all.total, 56)
    assert.equal(all.hits.length, 56)
    assert.deepEqual(new Set(all.hits.map((hit) => hit.module)), new Set(['knowledge', 'experience']))

    await assert.rejects(
      service.searchEntries({ query: '分页', modules: ['unknown' as LemonMemoryModule] }),
      ValidationError,
    )
  } finally {
    resetRetrievalCache()
    await rm(workspace, { recursive: true, force: true })
  }
})
