import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { KnowledgeStore } from '../src/host/memory/knowledge.ts'
import {
  buildRelatedSections,
  relatedIndexStats,
  resetRelatedIndexCache,
  splitQuery,
} from '../src/host/retrieval/index.ts'

const FIXED = new Date(2026, 11, 12, 12, 0, 0)

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-superlemon-related-'))
}

async function seed(root: string, title: string, tags: string[], facts: string): Promise<void> {
  await new KnowledgeStore(root, () => FIXED).create({
    title,
    tags,
    sources: ['records/202612/2026-12-12.md'],
    sections: {
      概览: facts,
      机制和事实: facts,
      适用条件: '测试条件',
      局限性: '测试限制',
      依据来源: '- records/202612/2026-12-12.md：测试',
    },
  })
}

test('相关检索的多个词必须同时命中（严格 AND）', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    await seed(root, '关系图高亮跳转', ['前端', '关系图'], '关系图跳转后高亮目标卡片。')
    await seed(root, '关系图拖拽', ['前端', '关系图'], '关系图画布支持拖拽。')
    await seed(root, '高亮样式', ['前端', '高亮'], '高亮样式使用底色。')

    const sections = await buildRelatedSections({ root, query: '关系图 高亮' })
    const text = sections.flatMap((section) => section.text).join('\n')
    assert.match(text, /关系图高亮跳转/)
    assert.doesNotMatch(text, /关系图拖拽/)
    assert.doesNotMatch(text, /高亮样式/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('相关索引按指纹缓存，新增条目后重建', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    await seed(root, '缓存命中测试', ['测试', '缓存'], '缓存命中测试正文。')

    await buildRelatedSections({ root, query: '缓存' })
    const before = { ...relatedIndexStats }
    await buildRelatedSections({ root, query: '缓存' })
    assert.equal(relatedIndexStats.memory, before.memory + 1)
    assert.equal(relatedIndexStats.rebuild, before.rebuild)

    await seed(root, '新增条目', ['测试', '新增'], '新增条目正文。')
    await buildRelatedSections({ root, query: '缓存' })
    assert.equal(relatedIndexStats.rebuild, before.rebuild + 1)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('空查询直接返回空数组', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    assert.deepEqual(await buildRelatedSections({ root, query: '   ' }), [])
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('拆分整句：保留实词，丢掉 2-gram 噪声', () => {
  const result = splitQuery(
    '我重启了，然后我开了检索的功能，接下来应该会对我的这句话做检索，你来观察一下看看它的检索结果是什么样子的',
  )
  assert.ok(result.terms.length >= 2)
  assert.ok(result.terms.length <= 6)
  assert.ok(result.terms.includes('检索'))
  assert.ok(!result.terms.includes('话做'))
  assert.ok(!result.terms.includes('做检'))
})

test('relaxed 模式：拆词 + OR 召回，覆盖度不够的条目不注入', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    await seed(root, '重启后的检索功能观察', ['检索', '观察'], '重启后开启检索功能，观察检索结果。')
    await seed(root, '只沾一个词', ['其他', '检索'], '检索。')

    const query = '我重启了，然后开启了检索的功能，观察分页的结果'
    const strict = await buildRelatedSections({ root, query })
    assert.deepEqual(strict, [])

    const sections = await buildRelatedSections({ root, query, mode: 'relaxed' })
    const text = sections.flatMap((section) => section.text).join('\n')
    assert.match(text, /重启后的检索功能观察/)
    assert.doesNotMatch(text, /只沾一个词/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('模型关键词只命中一个主题词也保留，不被覆盖度门槛挡掉', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    await seed(root, '聊天视图怎么扩展', ['聊天视图', '扩展'], '聊天视图的扩展方式。')

    const sections = await buildRelatedSections({
      root,
      query: '聊天视图怎么拓展？',
      mode: 'relaxed',
      keywords: ['聊天视图', '拓展', '重启', '测试'],
    })
    const text = sections.flatMap((section) => section.text).join('\n')
    assert.match(text, /聊天视图怎么扩展/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('外部关键词直接用于检索，跳过原查询的本地拆词', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    await seed(root, '关系图超时处理', ['前端', '关系图'], '关系图超时时要先看慢查询。')

    const sections = await buildRelatedSections({
      root,
      query: '这句话和记忆毫无关系',
      mode: 'relaxed',
      keywords: ['关系图', '超时'],
    })
    const text = sections.flatMap((section) => section.text).join('\n')
    assert.match(text, /关系图超时处理/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('模型概念：required 组缺一个就不注入', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    await seed(root, '关系图超时处理', ['前端', '关系图', '超时'], '关系图超时时要先看慢查询。')
    await seed(root, '关系图渲染', ['前端', '关系图'], '关系图渲染优化。')

    const sections = await buildRelatedSections({
      root,
      query: '这句话不参与检索',
      mode: 'relaxed',
      concepts: [
        { terms: ['关系图'], required: true },
        { terms: ['超时'], required: true },
      ],
    })
    const text = sections.flatMap((section) => section.text).join('\n')
    assert.match(text, /关系图超时处理/)
    assert.doesNotMatch(text, /关系图渲染/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('模型概念：组内同义词 OR，optional 组只加分不限制命中', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    await seed(root, '聊天视图扩展', ['聊天视图', '扩展'], '聊天视图的扩展方式。')
    await seed(root, '聊天面板拖拽', ['聊天面板', '拖拽'], '聊天面板支持拖拽。')
    await seed(root, '无关条目', ['其他', '无关'], '完全无关的内容。')

    const sections = await buildRelatedSections({
      root,
      query: '这句话不参与检索',
      mode: 'relaxed',
      concepts: [
        { terms: ['聊天视图', '聊天面板'], required: true },
        { terms: ['扩展'], required: false },
      ],
    })
    const text = sections.flatMap((section) => section.text).join('\n')
    assert.match(text, /聊天视图扩展/)
    assert.match(text, /聊天面板拖拽/)
    assert.doesNotMatch(text, /无关条目/)
    assert.ok(text.indexOf('聊天视图扩展') < text.indexOf('聊天面板拖拽'))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})

test('词法模式：路径/编号等结构强信号必须精确命中', async () => {
  const root = await tempRoot()
  try {
    await mkdir(join(root, 'knowledge'), { recursive: true })
    resetRelatedIndexCache()
    await seed(root, '路径命中条目', ['src/foo/bar.ts', '路径'], '补丁修改 src/foo/bar.ts。')
    await seed(root, '普通词条目', ['说明', '文档'], '补充 文档 说明。')

    const sections = await buildRelatedSections({
      root,
      query: 'src/foo/bar.ts 补充 文档',
      mode: 'relaxed',
    })
    const text = sections.flatMap((section) => section.text).join('\n')
    assert.match(text, /路径命中条目/)
    assert.doesNotMatch(text, /普通词条目/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }
})
