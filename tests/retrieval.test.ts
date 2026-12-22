import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ValidationError } from '../src/host/memory/errors.ts'
import { KnowledgeStore } from '../src/host/memory/knowledge.ts'
import {
  fingerprintOf,
  resetRetrievalCache,
  retrievalStats,
  searchDocuments,
  searchMemory,
  tokenizeText,
} from '../src/host/retrieval/index.ts'
import type { SearchDocument, SearchModuleId } from '../src/host/retrieval/index.ts'

const DOCS: SearchDocument[] = [
  {
    id: 'K1',
    module: 'knowledge',
    title: '关系图高亮重放',
    body: '从关系图跳转后，高亮会重放一次。',
    tags: ['面板', '高亮'],
    updated: '2026-12-12',
    status: 'items',
    version: 'k1',
  },
  {
    id: 'E1',
    module: 'experience',
    title: '跳转高亮修复',
    body: '用 active 清掉残留的高亮状态。',
    tags: ['面板', '高亮'],
    updated: '2026-12-11',
    version: 'e1',
  },
  {
    id: 'K2',
    module: 'knowledge',
    title: 'Worker 会话复用',
    body: '复用会话要避开人看，写句柄会被占用。',
    tags: ['Worker', '会话'],
    updated: '2026-12-10',
    status: 'items',
    version: 'k2',
  },
  {
    id: 'R1',
    module: 'records',
    title: '12:27 关系图时间轴',
    body: '关系图高亮重放的记录。',
    tags: ['面板'],
    updated: '2026-12-12',
    status: 'records',
    version: 'r1',
  },
]

async function seedKnowledge(
  root: string,
  title: string,
  tags: string[],
  summary: string,
): Promise<void> {
  const store = new KnowledgeStore(root, () => new Date('2026-12-12T00:00:00.000Z'))
  await store.create({
    title,
    tags,
    sources: ['records/202612/2026-12-12.md'],
    sections: {
      概览: summary,
      机制和事实: summary,
      适用条件: '测试。',
      局限性: '测试。',
      依据来源: '- records/202612/2026-12-12.md：测试。',
    },
  })
}

test('tokenizeText: 保留路径/编号、去停用词、空输入', () => {
  const tokens = tokenizeText('从关系图跳转高亮，见 src/host/relation.ts 和 K12')
  assert.ok(tokens.includes('关系'))
  assert.ok(tokens.includes('高亮'))
  assert.ok(tokens.includes('src/host/relation.ts'))
  assert.ok(tokens.includes('k12'))
  assert.ok(!tokens.includes('和'))
  assert.deepEqual(tokenizeText('，。 '), [])
})

test('searchDocuments: 标题优先、模块/标签/状态过滤与 limit', () => {
  const ranked = searchDocuments(DOCS, { query: '关系图 高亮' })
  assert.equal(ranked.hits[0]?.id, 'K1')
  assert.ok(ranked.total >= 2)

  const experienceOnly = searchDocuments(DOCS, { query: '高亮', modules: ['experience'] })
  assert.deepEqual(
    experienceOnly.hits.map((hit) => hit.id),
    ['E1'],
  )

  const tagged = searchDocuments(DOCS, { query: '高亮', filters: { tags: ['面板', '高亮'] } })
  assert.deepEqual(
    tagged.hits.map((hit) => hit.id).sort(),
    ['E1', 'K1'],
  )

  const items = searchDocuments(DOCS, { query: '高亮 面板', filters: { status: 'items' } })
  assert.ok(items.hits.length > 0)
  assert.ok(items.hits.every((hit) => hit.status === 'items'))

  const limited = searchDocuments(DOCS, { query: '高亮', limit: 1 })
  assert.equal(limited.hits.length, 1)
  assert.ok(limited.total > 1)
})

test('searchDocuments: 多词按 OR 召回，部分命中仍返回并由相关词排在前面', () => {
  const ranked = searchDocuments(DOCS, { query: '关系图 高亮' })
  assert.equal(ranked.hits[0]?.id, 'K1')
  // E1 只命中「高亮」也应返回，不再因为缺少「关系图」被整条筛掉。
  assert.ok(ranked.hits.some((hit) => hit.id === 'E1'))

  const partial = searchDocuments(DOCS, { query: '关系图 会话' })
  const ids = partial.hits.map((hit) => hit.id)
  assert.ok(ids.includes('K1'))
  assert.ok(ids.includes('K2'))

  const withUnmatched = searchDocuments(DOCS, { query: '关系图 完全不存在的词' })
  assert.ok(withUnmatched.hits.some((hit) => hit.id === 'K1'))
})

test('searchDocuments: 摘要包含命中词，且不是整条正文', () => {
  const hit = searchDocuments(DOCS, { query: '写句柄' }).hits[0]
  assert.ok(hit !== undefined)
  assert.ok(hit.snippet.includes('写句柄'))
  assert.ok(hit.snippet.length <= 130)
})

test('searchDocuments: 非法输入抛 ValidationError', () => {
  assert.throws(() => searchDocuments(DOCS, { query: '   ' }), ValidationError)
  assert.throws(
    () => searchDocuments(DOCS, { query: 'x', modules: ['nope' as SearchModuleId] }),
    ValidationError,
  )
  assert.throws(() => searchDocuments(DOCS, { query: 'x', limit: 0 }), ValidationError)
  assert.throws(() => searchDocuments(DOCS, { query: 'x', limit: 51 }), ValidationError)
})

test('fingerprintOf: 新增/删除文件都会改变指纹', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-superlemon-retrieval-'))
  try {
    await writeFile(join(dir, 'a.md'), 'a')
    const first = await fingerprintOf(dir)
    await writeFile(join(dir, 'b.md'), 'b')
    const second = await fingerprintOf(dir)
    assert.notEqual(second, first)
    await rm(join(dir, 'a.md'))
    const third = await fingerprintOf(dir)
    assert.notEqual(third, second)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('searchMemory: 读盘、模块过滤与缓存命中/失效', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-superlemon-retrieval-'))
  try {
    resetRetrievalCache()
    await seedKnowledge(root, '东财接口单次最多返回100条', ['东财', '接口'], '单次最多返回一百条信息，超过一百条需要分页。')

    const first = await searchMemory(root, { query: '东财 接口', modules: ['knowledge'] })
    assert.ok(first.hits.length > 0)
    assert.ok(first.hits.every((hit) => hit.module === 'knowledge'))
    assert.equal(retrievalStats.rebuild, 1)
    assert.equal(retrievalStats.memory, 0)

    const second = await searchMemory(root, { query: '东财', modules: ['knowledge'] })
    assert.equal(second.hits.length, first.hits.length)
    assert.equal(retrievalStats.rebuild, 1)
    assert.equal(retrievalStats.memory, 1)

    await seedKnowledge(root, '关系图高亮重放', ['面板', '高亮'], '从关系图跳转后高亮会重放一次。')
    const third = await searchMemory(root, { query: '高亮', modules: ['knowledge'] })
    assert.equal(retrievalStats.rebuild, 2)
    assert.equal(third.hits[0]?.title, '关系图高亮重放')
  } finally {
    resetRetrievalCache()
    await rm(root, { recursive: true, force: true })
  }
})
